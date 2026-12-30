// Obsidian integration only — no business logic (docs/client/Client.md,
// "Plugin" layer).
import { Notice, Plugin, TFolder } from "obsidian";
import { CanvasView, VIEW_TYPE_CANVAS } from "./view/CanvasView.js";
import { activateCanvasView } from "./view/activateCanvasView.js";
import { createNewCanvas } from "./view/createCanvas.js";
import { MarbleSettingsTab } from "./view/SettingsTab.js";
import { fetchServerHealth } from "./services/healthService.js";
import { bootstrapLocalServer } from "./services/localServerBootstrap.js";
import { startLocalServer, stopLocalServer, type LocalServerHandle, type StartLocalServerResult } from "./services/localServerManager.js";
import { fetchSettings } from "./services/settingsService.js";
import { closePluginDatabase, openPluginDatabase } from "./services/dbService.js";
import type { PluginDatabase } from "./storage/pluginDb.js";
import {
  getFocusedCanvasStore,
  redoFocusedCanvas,
  startReviewFocusedCanvas,
  undoFocusedCanvas,
} from "./view/canvasCommands.js";
import { ImportCanvasModal } from "./view/ImportCanvasModal.js";
import { handleVaultDelete, handleVaultRename } from "./view/canvasFileEvents.js";

export default class MarblePlugin extends Plugin {
  private database: PluginDatabase | undefined;
  private localServer: LocalServerHandle | undefined;
  // Reliability audit 2026-09-08, gap 1a: `ensureLocalServerRunning`
  // (auto-triggered by the first AI action) and `startLocalServerCommand`
  // (auto-start-on-load, or the manual command) each independently
  // health-checked `settings.apiBaseUrl` and, finding it unreachable while
  // the *other* one's spawn was already mid-flight (uvicorn's own import
  // chain takes real seconds), raced to spawn a *second* uvicorn on the next
  // free port -- confirmed live (two orphaned processes bound simultaneously
  // within the same Obsidian session). Every caller that might need to spawn
  // now awaits this same in-flight promise instead of racing its own.
  private startInFlight: Promise<StartLocalServerResult> | null = null;

  async onload(): Promise<void> {
    this.database = await openPluginDatabase(this.app, this);
    // Component.register runs on unload, including a forced app quit — this
    // is what makes the debounced sql.js flush (storage/pluginDb.ts) durable
    // (docs/storage/Storage.md: "force a flush on plugin unload").
    this.register(() => {
      if (this.database) void closePluginDatabase(this.database);
    });

    // Stop the plugin-managed local server cleanly on unload (CLIENT-210,
    // docs/backend/LocalHost.md "Automatic (default)" step 2: "stopped
    // cleanly on plugin unload"; acceptance: "no orphaned process left
    // running after Obsidian quits"). Fire-and-forget (`void`), same pattern
    // as the database flush above — Component.register's teardown hooks
    // aren't awaited by Obsidian, so this sends SIGTERM immediately rather
    // than blocking unload on the process actually exiting.
    this.register(() => {
      void stopLocalServer(this.localServer);
    });

    // Threaded into CanvasView (CLIENT-030) so it can wire up undo/review
    // history persistence (CLIENT-014/REVIEW-007) once a Canvas is loaded.
    // `this` (the Plugin instance) is threaded through too (CHAT-002) so
    // CanvasView can resolve `plugin.manifest.dir` for per-canvas Chat
    // Session storage the same way settings.ts/pluginDb.ts already do.
    this.registerView(VIEW_TYPE_CANVAS, (leaf) => new CanvasView(leaf, this.database, this));

    // CLIENT-178 (project-owner report 2026-08-03, live testing: clicking an
    // existing .relief file in Obsidian's own file explorer sidebar prompted
    // "choose an application to open" instead of opening it in Marble).
    // Root cause: `registerView` above only tells Obsidian how to construct
    // a CanvasView once something has already decided to open one -- it
    // does not tell Obsidian which *file extension* routes to that view.
    // Without a matching `registerExtensions` call, Obsidian has no rule for
    // ".relief" at all and falls through to its own "unrecognized file type"
    // handling, which offers to hand the file to an external OS application.
    // This never surfaced in earlier live testing because every .relief this
    // plugin had opened so far went through its own explicit entry points
    // (the ribbon icon / "New Marble canvas" command / activateCanvasView.ts,
    // all of which call `setViewState`/`openFile` against VIEW_TYPE_CANVAS
    // directly) or Obsidian's own remembered workspace layout (which
    // reopens an already-open leaf by its last view type, not by resolving
    // the extension again) -- neither path exercises Obsidian's own
    // extension-to-view routing the way a fresh file-explorer click does.
    this.registerExtensions(["relief"], VIEW_TYPE_CANVAS);

    // Settings tab (CLIENT-024/CLIENT-094) — API endpoint, provider/model,
    // Default Review Mode, review grace period, canvas full-snapshot
    // threshold override, double-click-creates-card, UI preferences.
    // Reads/writes settings.json directly (view/SettingsTab.tsx).
    this.addSettingTab(new MarbleSettingsTab(this.app, this));

    this.addRibbonIcon("network", "Open Marble canvas", () => {
      void activateCanvasView(this.app);
    });

    // New canvas (CLIENT-029) — ribbon entry point. Vault root, since the
    // ribbon has no folder context; the file-explorer entry point below
    // supplies one.
    this.addRibbonIcon("file-plus-2", "New Marble canvas", () => {
      void createNewCanvas(this.app);
    });

    // New canvas (CLIENT-029) — file-explorer context menu entry point,
    // "new .relief in the current folder" (only offered for folders, same
    // as core Obsidian's "New note").
    this.registerEvent(
      this.app.workspace.on("file-menu", (menu, file) => {
        if (!(file instanceof TFolder)) return;
        menu.addItem((item) =>
          item
            .setTitle("New Marble canvas")
            .setIcon("file-plus-2")
            .onClick(() => void createNewCanvas(this.app, file)),
        );
      }),
    );

    this.addCommand({
      id: "marble-open-canvas",
      name: "Marble: Open canvas",
      callback: () => {
        void activateCanvasView(this.app);
      },
    });

    // Undo/redo (CLIENT-040, docs/client/Client.md "Undo / Redo") — the
    // command palette entry points; the platform-standard Cmd/Ctrl+Z and
    // Shift+Cmd/Ctrl+Z shortcuts themselves are wired on CanvasView's own
    // `scope` (only receives key events while that view is focused, so they
    // can never hijack the shortcut elsewhere — Obsidian's own per-view
    // hotkey mechanism, not duplicated here). Both route through
    // `canvasCommands.ts` so they're no-ops (not errors) when no Marble view
    // is focused; `undo`/`redo` (state/actions.ts) separately no-op
    // mid-generation or with an empty stack.
    this.addCommand({
      id: "marble-undo",
      name: "Marble: Undo",
      callback: () => undoFocusedCanvas(this.app),
    });
    this.addCommand({
      id: "marble-redo",
      name: "Marble: Redo",
      callback: () => redoFocusedCanvas(this.app),
    });

    // Start review (REVIEW-011, docs/client/Review.md, "Review session":
    // "also exposed as an Obsidian command") — the command-palette entry
    // point alongside the visible Start Review control
    // (view/StartReviewButton.tsx). A Notice surfaces the same "nothing
    // due"/"no canvas focused" outcomes the button communicates visually,
    // since the command has no persistent surface of its own to show them on.
    this.addCommand({
      id: "marble-start-review",
      name: "Marble: Start review",
      callback: () => {
        const outcome = startReviewFocusedCanvas(this.app);
        if (outcome === "nothing-due") new Notice("No cards are due for review.");
        else if (outcome === "no-canvas-focused") new Notice("Open a Marble canvas to start a review.");
      },
    });

    // Import an Obsidian Canvas (CLIENT-256, docs/client/Canvas.md
    // "Importing an Obsidian Canvas") — the command-palette entry point
    // alongside ImportCanvasButton.tsx's own empty-Canvas call-to-action
    // (that one only ever needs to open on an already-focused, already-
    // empty Canvas; this one must work from the command palette against
    // whatever Canvas happens to be focused, empty or not — importing is
    // additive either way).
    this.addCommand({
      id: "marble-import-canvas",
      name: "Marble: Import Obsidian Canvas",
      callback: () => {
        const store = getFocusedCanvasStore(this.app);
        if (!store) {
          new Notice("Open a Marble canvas to import into.");
          return;
        }
        new ImportCanvasModal(this.app, this, store).open();
      },
    });

    // Set up local server (CLIENT-209, docs/backend/LocalHost.md
    // "Automatic (default)") — the manual entry point for the plugin-managed
    // local backend bootstrap (venv + deps + `alembic upgrade head`),
    // callable any time and safe to re-run. Progress and failure both
    // surface via `Notice` (bootstrapLocalServer's own `onProgress`
    // callback) rather than the silent hang CLAUDE.md/CLIENT-202 forbid.
    this.addCommand({
      id: "marble-setup-local-server",
      name: "Marble: Set up local server",
      callback: () => {
        void bootstrapLocalServer(this.app, this, {
          onProgress: (message) => new Notice(message),
        }).then((result) => {
          if (result.ok) void this.notifyIfGeminiKeyMissing();
        });
      },
    });

    // Start/stop local server (CLIENT-210, docs/backend/LocalHost.md
    // "Automatic (default)" step 3: "Marble: Start local server" /
    // "Marble: Stop local server" commands "for anyone who wants to manage
    // it by hand"). Independent of the "Auto-start local server on launch"
    // toggle — that toggle only gates the automatic call below, not these.
    this.addCommand({
      id: "marble-start-local-server",
      name: "Marble: Start local server",
      callback: () => {
        void this.startLocalServerCommand();
      },
    });
    this.addCommand({
      id: "marble-stop-local-server",
      name: "Marble: Stop local server",
      callback: () => {
        void this.stopLocalServerCommand();
      },
    });

    // Remove-chat-session-on-canvas-delete (CHAT-012, docs/client/Chat.md,
    // "Chat Session"). "rename" keeps services/canvasIdRegistry.ts's
    // path->canvas id mapping correct across a move/rename so a later delete
    // still resolves; "delete" is the hook itself, gated on the Settings tab
    // toggle (view/canvasFileEvents.ts).
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => handleVaultRename(file, oldPath)));
    this.registerEvent(this.app.vault.on("delete", (file) => void handleVaultDelete(this.app, this, file)));

    fetchServerHealth()
      .then((result) => console.log("Marble server reachable:", result))
      .catch((err) => console.warn("Marble server unreachable:", err));

    // Auto-start (CLIENT-210, docs/backend/LocalHost.md "Automatic
    // (default)" step 2: "Every subsequent load" spawns uvicorn
    // automatically) — gated on bootstrap having succeeded at least once
    // (nothing to start otherwise; services/localServerManager.ts's own
    // `startLocalServer` would just fail with a readable error) and the
    // "Auto-start local server on launch" toggle.
    const settings = await fetchSettings(this.app, this);
    if (settings.localServerBootstrapped && settings.autoStartLocalServerOnLaunch) {
      void this.startLocalServerCommand();
    }
  }

  onunload(): void {}

  /** Ensures the plugin-managed local backend is reachable before an AI
   * request is made (docs/backend/LocalHost.md "Automatic (default)" step 1:
   * "the first time an AI feature is invoked ... the plugin bootstraps a
   * local Python environment"). Before this, that promise was only honored
   * via the hidden "Marble: Set up local server" command -- a first AI
   * request from a fresh install just failed with a network error instead,
   * since nothing had ever bootstrapped or started uvicorn (live-testing
   * report: CLI provider selection did nothing, backend said "failed to
   * fetch"). Health-checks first -- a no-op if something is already serving
   * `apiBaseUrl` (auto-start-on-load, the manual command, or an externally
   * run server), so this never double-bootstraps or double-spawns. Called
   * from the UI entry point that actually issues `/ai/*` requests
   * (Composer.tsx) via `ObsidianEnv.plugin`, through the same
   * `Notice`-surfacing contract as the manual command
   * (CLAUDE.md/CLIENT-202: no silent multi-second hang). */
  async ensureLocalServerRunning(onProgress?: (message: string) => void): Promise<boolean> {
    const settings = await fetchSettings(this.app, this);
    try {
      await fetchServerHealth(settings.apiBaseUrl);
      return true;
    } catch {
      // Not reachable yet -- fall through to bootstrap/start below.
    }
    if (!settings.localServerBootstrapped) {
      const bootstrapResult = await bootstrapLocalServer(this.app, this, { onProgress });
      if (!bootstrapResult.ok) return false;
      await this.notifyIfGeminiKeyMissing();
    }
    const result = await this.startLocalServerDeduped(onProgress);
    return result.ok;
  }

  /** Shared spawn path for `ensureLocalServerRunning` and
   * `startLocalServerCommand` (see `startInFlight`'s own comment for why
   * this dedup exists) -- a concurrent caller awaits the same in-flight
   * spawn instead of racing its own. */
  private async startLocalServerDeduped(onProgress?: (message: string) => void): Promise<StartLocalServerResult> {
    if (!this.startInFlight) {
      this.startInFlight = startLocalServer(this.app, this, { onProgress }).finally(() => {
        this.startInFlight = null;
      });
    }
    const result = await this.startInFlight;
    if (result.ok && result.handle) this.localServer = result.handle;
    return result;
  }

  /** CLIENT-215, docs/backend/LocalHost.md "Automatic (default)" step 4: "On
   * first bootstrap, if GEMINI_API_KEY is unset, the Settings tab prompts
   * for it the same way any other provider key is entered." A one-way
   * `Notice` pointing at the new Settings field -- there is no existing
   * modal-input-prompt pattern in this plugin (CLIENT-205 removed the last
   * one, the login form) to resurrect for this. Fires right after a
   * successful bootstrap, ahead of the 502/500 the user would otherwise only
   * see on their first real request. */
  private async notifyIfGeminiKeyMissing(): Promise<void> {
    const settings = await fetchSettings(this.app, this);
    if (!settings.geminiApiKey) {
      new Notice("Marble: add a Gemini API key in Settings → Marble to enable source embedding and chat.");
    }
  }

  /** Shared by the auto-start-on-load path and the "Marble: Start local
   * server" command. A no-op (with a `Notice`) if a server this plugin
   * spawned is already running — never double-spawns a second uvicorn on
   * whatever port happens to be next free. Named distinctly from the
   * imported `startLocalServer` (services/localServerManager.js) it calls,
   * to keep the two unambiguous at every call site. */
  private async startLocalServerCommand(): Promise<void> {
    if (this.localServer && this.localServer.childProcess.exitCode === null && !this.localServer.childProcess.killed) {
      new Notice("Marble: local server is already running.");
      return;
    }
    await this.startLocalServerDeduped((message) => new Notice(message));
  }

  /** The "Marble: Stop local server" command's callback. */
  private async stopLocalServerCommand(): Promise<void> {
    if (!this.localServer) {
      new Notice("Marble: local server is not running.");
      return;
    }
    await stopLocalServer(this.localServer);
    this.localServer = undefined;
    new Notice("Marble: local server stopped.");
  }
}
