// Custom FileView that mounts a React root and nothing else
// (docs/client/Client.md, "ItemView" layer: "a Marble view is always backed
// by a `.relief` file, it should be Obsidian's `FileView`"). The view owns
// the Application State store instance and provides it to React via
// context; React components underneath only ever read through useAppState
// (see state/context.tsx) — they never own core data or call storage/
// services directly.
import { FileView, Scope, type Plugin, type TAbstractFile, type TFile, type WorkspaceLeaf } from "obsidian";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";
import {
  attachCanvasPersistence,
  loadCanvasIntoStore,
  loadChatSessionIntoStore,
  loadSourcesIntoStore,
  redo,
  renameNoteFilePath,
  saveCanvasFromStore,
  saveChatSessionFromStore,
  undo,
} from "../state/actions.js";
import { attachCanvasAutosave, type AutosaveHandle } from "../state/autosave.js";
import { attachChatSessionAutosave, type ChatSessionAutosaveHandle } from "../state/chatAutosave.js";
import { attachNoteSourceSync, type NoteSourceSyncHandle } from "../state/noteSourceSync.js";
import type { PluginDatabase } from "../services/dbService.js";
import { fetchSettings } from "../services/settingsService.js";
import { persistCanvasSync } from "../services/canvasService.js";
import { rememberCanvasId } from "../services/canvasIdRegistry.js";
import { resolveCanvasIdCollision } from "../services/canvasIdCollisionGuard.js";
import { wireTitleRename } from "./titleRename.js";
import { syncNoteSourceContent } from "../services/sourcesService.js";
import { findOtherLeavesWithSameFile } from "./duplicateCanvasGuard.js";
import { CanvasRoot } from "./CanvasRoot.js";
import { isEditableTarget } from "./canvasCommands.js";
import { registerUnloadFlush } from "./unloadFlush.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/** Structural `TFile` check (not `instanceof` — see actions.ts's own
 * identical helper's doc comment: the "obsidian" package ships zero runtime
 * JS under vitest). */
function isTFile(file: TAbstractFile | null): file is TFile {
  return !!file && "extension" in file;
}

export { VIEW_TYPE_CANVAS };

export class CanvasView extends FileView {
  private root: Root | null = null;
  private readonly store: AppStore = createAppStore();
  private autosave: AutosaveHandle | null = null;
  private chatAutosave: ChatSessionAutosaveHandle | null = null;
  private noteSourceSync: NoteSourceSyncHandle | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly database: PluginDatabase | undefined,
    private readonly plugin: Plugin,
  ) {
    super(leaf);
    // The leaf can be revealed with no `.relief` file at all (e.g. the
    // "Open Marble canvas" ribbon icon when no Marble leaf exists yet and
    // none is passed via activateCanvasView) — FileView defaults to
    // treating that as invalid unless a subclass opts in.
    this.allowNoFile = true;
  }

  getViewType(): string {
    return VIEW_TYPE_CANVAS;
  }

  getDisplayText(): string {
    return this.file?.basename ?? "Marble";
  }

  /** Exposes this view's Application State store to Obsidian-glue callers
   * outside the React tree (CLIENT-040's "Marble: Undo"/"Marble: Redo"
   * commands, via view/canvasCommands.ts) — everything under the React tree
   * keeps going through `useAppState` instead (see this file's own top
   * comment). */
  getStore(): AppStore {
    return this.store;
  }

  async onOpen(): Promise<void> {
    // Undo/redo keyboard shortcuts (CLIENT-040, docs/client/Client.md
    // "Undo / Redo": "respond to the platform-standard Cmd/Ctrl+Z and
    // Shift+Cmd/Ctrl+Z ... whenever the Marble view has focus"). A view's
    // own `scope` only receives key events while that view is the focused
    // leaf (Obsidian's own per-view hotkey mechanism — see `View.scope`'s
    // doc comment in obsidian.d.ts), so this can never fire from another
    // view/editor and never needs its own focus check. `isEditableTarget`
    // steps aside for a Card title/front/back editor mid-edit (see its own
    // doc comment) so this doesn't steal that field's native text undo.
    this.scope = new Scope(this.app.scope);
    this.scope.register(["Mod"], "z", (evt) => {
      if (isEditableTarget(evt)) return;
      evt.preventDefault();
      undo(this.store);
    });
    this.scope.register(["Mod", "Shift"], "z", (evt) => {
      if (isEditableTarget(evt)) return;
      evt.preventDefault();
      redo(this.store);
    });

    // CLIENT-219: a reload/quit that lands inside autosave's debounce
    // window (state/autosave.ts, state/chatAutosave.ts) never reaches
    // `onUnloadFile` below -- that only fires on file switch or this view's
    // own graceful close, not on a window reload tearing the renderer down.
    // `registerUnloadFlush` reads `this.autosave`/`this.chatAutosave` at
    // fire time, so it always flushes whichever is currently attached even
    // though `onLoadFile` reassigns both on every file switch.
    //
    // CLIENT-237 (live-testing report: card sizes/positions still reset
    // after a reload, despite CLIENT-219 above): `this.autosave?.flush()`
    // is async (`persistCanvas` -> `vault.modify`'s real I/O) and
    // deliberately not awaited here -- a `beforeunload` handler can't
    // await and survive the teardown that follows anyway. For a reload
    // method where the renderer is torn down before that Promise's
    // microtask queue ever drains, this made the whole flush a no-op in
    // practice although correctly wired and unit-tested. `flushSync()`
    // (state/autosave.ts) calls `persistCanvasSync` (synchronous
    // `fs.writeFileSync`, `storage/reliefFile.ts`) directly, in this same
    // tick, closing that race -- scoped to the Canvas only (this task's
    // actual repro); chat session autosave keeps its existing async
    // best-effort flush, unchanged.
    this.register(
      registerUnloadFlush(window, document, () => {
        this.autosave?.flushSync();
        void this.chatAutosave?.flush();
      }),
    );

    this.root = createRoot(this.contentEl);
    this.root.render(
      <StrictMode>
        <AppStoreProvider store={this.store}>
          <ObsidianProvider app={this.app} plugin={this.plugin} getFile={() => this.file}>
            <CanvasRoot />
          </ObsidianProvider>
        </AppStoreProvider>
      </StrictMode>,
    );
    // CLIENT-190 (docs/data-model/NoteNode.md, "File lifecycle": "Renamed:
    // the NoteNode follows the rename"). Registered per-view (via `View`'s
    // own `Component.registerEvent`, so it's automatically unregistered on
    // close) rather than globally in main.ts like view/canvasFileEvents.ts's
    // `.relief`-file rename hook -- a NoteNode's `filePath` lives inside
    // *this* view's own Application State (`this.store`), not a
    // filesystem-path-keyed registry any view could resolve, so each open
    // Canvas needs its own listener over its own store. `renameNoteFilePath`
    // itself is a no-op unless this Canvas actually has a NoteNode
    // referencing the old path.
    this.registerEvent(
      this.app.vault.on("rename", (file, oldPath) => {
        renameNoteFilePath(this.store, oldPath, file.path);
      }),
    );

    // CLIENT-197 (docs/data-model/NoteNode.md, "Content stays in sync": "the
    // NoteNode's Source re-syncs: editing the underlying vault note
    // re-uploads and re-embeds its content (debounced, not per-keystroke)").
    // Registered per-view for the same reason the "rename" listener above
    // is: a NoteNode's `filePath`/`sourceId` live inside *this* view's own
    // Application State, not a path-keyed registry any view could resolve.
    // `notifyFileModified` is a no-op unless this Canvas actually has a
    // NoteNode (with a registered `sourceId`) referencing the modified path.
    this.noteSourceSync = attachNoteSourceSync(this.store, {
      readFile: async (filePath) => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        if (!isTFile(file)) throw new Error(`Note not found: ${filePath}`);
        return this.app.vault.cachedRead(file);
      },
      getFileMtime: (filePath) => {
        const file = this.app.vault.getAbstractFileByPath(filePath);
        return isTFile(file) ? file.stat.mtime : null;
      },
      syncContent: (sourceId, content) => syncNoteSourceContent(this.app, this.plugin, sourceId, content),
    });
    this.registerEvent(
      this.app.vault.on("modify", (file) => {
        this.noteSourceSync?.notifyFileModified(file.path);
      }),
    );

    // Live-testing report 2026-12-24: clicking the header title (titleRename.ts's
    // own doc comment: Obsidian's native click-to-rename only applies to
    // MarkdownView, never a custom FileView like this one) did nothing. The
    // title element lives in the leaf's header chrome, a sibling of this
    // view's own `containerEl`, not inside it -- already present by the time
    // `onOpen` runs (the header is set up when the leaf itself is, before
    // the view's own lifecycle). A no-op, not an error, if Obsidian's own
    // header markup ever changes shape and this selector stops matching.
    const titleEl = this.containerEl.parentElement?.querySelector<HTMLElement>(".view-header-title");
    if (titleEl) this.register(wireTitleRename(titleEl, this.app, () => this.file));
  }

  async onClose(): Promise<void> {
    if (this.file) await this.onUnloadFile();
    this.noteSourceSync?.dispose();
    this.noteSourceSync = null;
    this.root?.unmount();
    this.root = null;
  }

  /**
   * FileView's own per-file lifecycle hook (fired after `this.file` is
   * already updated to the new file, and only when the file actually
   * changes — e.g. `activateCanvasView`'s `{ file: path }` view state, or
   * Obsidian restoring a workspace layout). Loads `file`'s Canvas into
   * Application State and attaches autosave and undo/review-history
   * persistence for it. `attachCanvasPersistence` (CLIENT-030) rebinds
   * CLIENT-014's undo sink and REVIEW-007's review-history sink to the
   * newly-loaded Canvas's id every time this runs, so a later file switch
   * doesn't keep saving under the previous Canvas's id. Skipped entirely
   * when `this.database` is unavailable (e.g. `PluginDatabase.load` failed
   * in `onload`) — the Canvas itself must stay usable without it
   * (docs/client/Client.md, "Error isolation").
   *
   * Also loads that Canvas's own isolated Chat Session (CHAT-002,
   * docs/client/Chat.md: "Each Canvas owns exactly one Chat Session") and
   * attaches its autosave the same way.
   *
   * `reviewGraceDays` is read from settings.json here (CLIENT-024's Settings
   * tab is what lets the user actually change it) rather than
   * `loadCanvasIntoStore`'s own `DEFAULT_REVIEW_GRACE_DAYS` fallback, so the
   * grace-window sweep this runs actually reflects the user's setting.
   *
   * Renaming the open file (native tab-rename UI or file explorer) is *not*
   * a file change from FileView's perspective — Obsidian mutates the same
   * `TFile` object's `path`/`basename` in place rather than swapping it for
   * a new one, so `onLoadFile`/`onUnloadFile` don't re-fire, the tab title
   * (`getDisplayText`, reading `this.file.basename` live) updates on its
   * own, and this method's `file` closures (`saveCanvasFromStore`) keep
   * reading the current path automatically. The one exception is
   * `canvasIdRegistry`'s path -> canvasId map (`rememberCanvasId` below),
   * which snapshots a path string rather than an object reference — that
   * one is already re-keyed on rename independently of this view, by
   * `main.ts`'s `Vault.on("rename")` -> `canvasFileEvents.handleVaultRename`
   * -> `renameCanvasPath`. No `onRename` override is needed here: it would
   * only duplicate what FileView's default already does for the tab title,
   * and the one path-keyed exception is already owned end-to-end by
   * canvasFileEvents.ts at the Plugin level, not per-view.
   */
  async onLoadFile(file: TFile): Promise<void> {
    // Live-testing report 2026-12-24 (duplicateCanvasGuard.ts's own doc
    // comment): opening the same Canvas in two leaves at once has no
    // conflict detection in the autosave path below, so a stale tab can
    // silently clobber real content the other tab just wrote. Can't be
    // prevented here, only warned about loudly -- a persistent (duration 0)
    // Notice rather than one that auto-dismisses, since missing it means
    // silently losing work later.
    const duplicates = findOtherLeavesWithSameFile(this.app, this.leaf, file.path);
    if (duplicates.length > 0) {
      const { showErrorNotice } = await import("./notice.js");
      showErrorNotice(
        `Marble: "${file.basename}" is already open in another tab. Editing it in both at once can silently lose content — close one of them.`,
        0,
      );
    }

    // Live-testing report 2026-12-24 (canvasIdCollisionGuard.ts's own doc
    // comment): must run before `loadCanvasIntoStore` below -- that call is
    // exactly what recovers a Pending Canvas, chat session, and source prefs
    // by this file's embedded canvas id, so a collision has to be resolved
    // (and persisted) first, or this load would inherit another file's state.
    await resolveCanvasIdCollision(this.app, file);

    const { reviewGraceDays } = await fetchSettings(this.app, this.plugin);
    await loadCanvasIntoStore(this.store, this.app, file, this.database, reviewGraceDays);
    if (this.database) attachCanvasPersistence(this.store, this.database);
    this.autosave = attachCanvasAutosave(this.store, () => saveCanvasFromStore(this.store, this.app, file), {
      saveSync: (canvas) => persistCanvasSync(this.app, file, canvas),
    });

    const canvasId = this.store.getState().canvas?.id;
    if (canvasId) {
      // CHAT-012: records this `.relief` path -> canvas id pairing while both
      // are known, so a later Vault "delete" event (main.ts, via
      // view/canvasFileEvents.ts) can resolve which Chat Session to remove
      // (services/canvasIdRegistry.ts's own doc comment explains why the
      // lookup can't happen at delete time instead).
      rememberCanvasId(file.path, canvasId);
      await loadChatSessionIntoStore(this.store, this.app, this.plugin, canvasId);
      this.chatAutosave = attachChatSessionAutosave(this.store, () =>
        saveChatSessionFromStore(this.store, this.app, this.plugin, canvasId),
      );
    }
    // Per-Canvas as of project-owner decision 2026-12-24 (live-testing
    // report: a source enabled on one Canvas stayed enabled on every other
    // one, including a brand-new Canvas) — re-run on every file switch, same
    // as `loadChatSessionIntoStore` above, not a one-time view-open load
    // anymore. Never blocks the Canvas from opening; failure modes are
    // `loadSourcesIntoStore`'s own concern (state/actions.ts, CLIENT-042: an
    // auth failure sets `sources.authRequired` instead of throwing, anything
    // else is swallowed here, leaving the Knowledge Panel empty rather than
    // crashing the view, docs/client/Client.md "Error isolation").
    void loadSourcesIntoStore(this.store, this.app, this.plugin, canvasId ?? null).catch(() => {});

    // CLIENT-197 (docs/data-model/NoteNode.md, acceptance: "Opening a canvas
    // with a NoteNode whose file is newer than its last-synced timestamp
    // triggers one catch-up sync"). Fire-and-forget — a sync failure is
    // already swallowed inside `attachNoteSourceSync` itself (fails silently,
    // retried on the next modify/open) and must never block the Canvas from
    // opening.
    void this.noteSourceSync?.catchUp();
  }

  /** FileView's own per-file lifecycle hook — fires before switching to a
   * different file (or on close, via `onClose` above) so one Canvas's
   * autosave/chat-autosave never keeps writing over another's after the
   * switch. */
  async onUnloadFile(): Promise<void> {
    await this.autosave?.flush();
    this.autosave?.dispose();
    this.autosave = null;
    await this.chatAutosave?.flush();
    this.chatAutosave?.dispose();
    this.chatAutosave = null;
  }
}
