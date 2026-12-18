// Debounced NoteNode Source re-sync (CLIENT-197, docs/data-model/NoteNode.md,
// "Content stays in sync": "editing the underlying vault note re-uploads and
// re-embeds its content (debounced, not per-keystroke)"). API-010's own
// `PUT /sources/:id/content` (services/sourcesService.ts's `syncNoteSourceContent`)
// is the backend half; this module is the client-side scheduling half.
//
// Modeled after autosave.ts's attached-sink shape: the actual vault
// read/mtime/PUT calls are injected as `deps` rather than importing "obsidian"
// here, so this stays testable with a fake vault/clock (this task's own
// acceptance) instead of a real Obsidian runtime. CanvasView.tsx (Obsidian
// glue only, per main.ts's own top comment) is the one place that wires a
// real `app`/`plugin` into `deps` and forwards `Vault.on("modify", ...)`
// events into `notifyFileModified`.
import type { NoteNode } from "@marble/types";
import type { AppStore } from "./appStore.js";

export interface NoteSourceSyncDeps {
  /** Reads a vault-relative file's current text content. Rejects (or the
   * returned promise rejects) if the file no longer exists — treated the
   * same as any other sync failure by `runSync` below (fails silently,
   * retried on the next trigger). */
  readFile(filePath: string): Promise<string>;
  /** The vault-relative file's last-modified time (epoch ms), or `null` if
   * the file doesn't exist (deleted/missing note — nothing to catch up). */
  getFileMtime(filePath: string): number | null;
  /** `PUT /sources/:id/content` (services/sourcesService.ts's
   * `syncNoteSourceContent`), re-syncing `sourceId`'s content in place. */
  syncContent(sourceId: string, content: string): Promise<void>;
}

export interface NoteSourceSyncOptions {
  /** Quiet period after the last vault "modify" event for a given file
   * before re-syncing its Source (default 12000ms — Obsidian's own autosave
   * fires "modify" on its own ~2s cadence per the task description, so this
   * sits comfortably above that to avoid re-chunking/re-embedding on every
   * keystroke-adjacent save). */
  debounceMs?: number;
  /** Called (non-throwing) whenever a sync attempt fails, so a network
   * failure never surfaces as a user-facing error interrupting editing
   * (docs/data-model/NoteNode.md: "Sync failures ... fail silently"). */
  onError?: (error: unknown) => void;
}

export interface NoteSourceSyncHandle {
  /** Forward every `Vault.on("modify", file)` event here (CanvasView.tsx).
   * A no-op unless `path` currently backs a NoteNode with a registered
   * `sourceId` on this view's own Canvas — mirrors `renameNoteFilePath`'s
   * own "no-op unless this Canvas actually has a NoteNode referencing
   * [path]" framing (state/actions.ts). */
  notifyFileModified(path: string): void;
  /** Canvas-open catch-up (docs/data-model/NoteNode.md's "Editing" clause,
   * this task's own acceptance: "Opening a canvas with a NoteNode whose file
   * is newer than its last-synced timestamp triggers one catch-up sync").
   * Call once after a Canvas (and its NoteNodes) finish loading. */
  catchUp(): Promise<void>;
  /** Cancels every pending debounce timer. Call on view close, same reason
   * autosave.ts's `dispose()` does. */
  dispose(): void;
}

const DEFAULT_DEBOUNCE_MS = 12_000;

/**
 * Watches for vault-modify notifications and Canvas-open catch-up checks,
 * calling `deps.syncContent` at most once per debounce window per Source (and
 * once more on catch-up if the file changed since the last successful sync).
 * A successful sync records `Date.now()` as that Source's last-synced time;
 * a failed one leaves it untouched, so the very next "modify" or catch-up
 * call retries it (docs/data-model/NoteNode.md: "retry on the next
 * modify/open").
 */
export function attachNoteSourceSync(
  store: AppStore,
  deps: NoteSourceSyncDeps,
  options: NoteSourceSyncOptions = {},
): NoteSourceSyncHandle {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastSyncedAt = new Map<string, number>();

  function findNoteByFilePath(filePath: string): NoteNode | undefined {
    return store.getState().canvas?.notes.find((note) => note.filePath === filePath);
  }

  async function runSync(sourceId: string, filePath: string): Promise<void> {
    try {
      const content = await deps.readFile(filePath);
      await deps.syncContent(sourceId, content);
      lastSyncedAt.set(sourceId, Date.now());
    } catch (error) {
      options.onError?.(error);
    }
  }

  function notifyFileModified(path: string): void {
    const note = findNoteByFilePath(path);
    if (!note?.sourceId) return;
    const sourceId = note.sourceId;

    const existing = debounceTimers.get(sourceId);
    if (existing) clearTimeout(existing);
    debounceTimers.set(
      sourceId,
      setTimeout(() => {
        debounceTimers.delete(sourceId);
        void runSync(sourceId, path);
      }, debounceMs),
    );
  }

  async function catchUp(): Promise<void> {
    const notes = store.getState().canvas?.notes ?? [];
    for (const note of notes) {
      if (!note.sourceId) continue;
      const mtime = deps.getFileMtime(note.filePath);
      if (mtime === null) continue;
      const last = lastSyncedAt.get(note.sourceId) ?? 0;
      if (mtime > last) {
        await runSync(note.sourceId, note.filePath);
      }
    }
  }

  return {
    notifyFileModified,
    catchUp,
    dispose(): void {
      debounceTimers.forEach((timer) => clearTimeout(timer));
      debounceTimers.clear();
    },
  };
}
