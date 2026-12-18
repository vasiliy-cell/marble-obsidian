// Autosave (docs/client/Client.md, "Autosave": "The client periodically
// saves the canvas, SQLite state, and settings. The user should almost
// never need to save manually."). SQLite already autosaves itself — every
// write through PluginDatabase.run schedules its own debounced flush
// (storage/pluginDb.ts) — and settings are written straight through on
// change (storage/settings.ts). The gap this module closes is the
// Canvas: manual edits (state/actions.ts) only ever update Application
// State, so without something watching the store, `saveCanvasFromStore`
// would never run unless the user explicitly triggered it.
//
// Modeled after state/undo.ts's attached-sink shape: `attachCanvasAutosave`
// takes an injected `save` callback rather than importing Obsidian types
// here, so this stays testable without a real Vault and doesn't reach into
// "which file is this Canvas" — that's CLIENT-029's job, not autosave's. A
// future caller (once a Canvas file is wired up) passes
// `(canvas) => saveCanvasFromStore(store, app, file)`.
import type { Canvas } from "@marble/types";
import type { AppStore } from "./appStore.js";

export interface AutosaveOptions {
  /** Quiet period after the last canvas change before saving (default 2000ms). */
  debounceMs?: number;
  /** Safety-net interval: force a save this often while still dirty, so a
   * save is never indefinitely postponed by continuous activity that keeps
   * resetting the debounce (default 30000ms). */
  intervalMs?: number;
  /** Called (non-throwing) whenever `save` rejects, so a storage failure
   * never crashes the app (docs/client/Client.md, "Error isolation"). */
  onError?: (error: unknown) => void;
  /** CLIENT-237: an optional *synchronous* save path, used only by
   * `flushSync()` below — `save` above stays the normal async path for
   * every other caller (the debounce/interval timers, and `flush()`
   * itself). Omit if no synchronous storage path exists; `flushSync()`
   * then simply no-ops rather than falling back to the async `save`,
   * which would defeat its entire point (see `flushSync`'s own comment). */
  saveSync?: (canvas: Canvas) => void;
}

export interface AutosaveHandle {
  /** Saves immediately if dirty, bypassing the debounce/interval timers.
   * Call on view close / plugin unload, the same reason
   * PluginDatabase.close() force-flushes rather than waiting on its debounce. */
  flush(): Promise<void>;
  /** CLIENT-237: a true synchronous last-chance flush, for `beforeunload`
   * specifically — that handler can't await a Promise and survive the
   * renderer teardown that follows (by the time `flush()`'s own Promise
   * would resolve, the process may already be gone, docs/client/Client.md's
   * autosave guarantee notwithstanding). Calls `saveSync` (if the caller
   * provided one) directly, in the same synchronous tick, before this
   * function returns — not merely "started before returning," the way
   * `flush()`'s own fire-and-forget callers already were. No-op if not
   * dirty, or if `attachCanvasAutosave` was never given a `saveSync`. */
  flushSync(): void;
  /** Stops watching the store and clears any pending timers. */
  dispose(): void;
}

const DEFAULT_DEBOUNCE_MS = 2000;
const DEFAULT_INTERVAL_MS = 30000;

/**
 * Watches `store` for Canvas changes and calls `save` once they settle (or
 * at latest every `intervalMs` while still dirty), so Canvas edits persist
 * without an explicit save action (acceptance: "Changes survive a reload
 * without manual save"). Attach after the initial Canvas load so the
 * freshly-loaded Canvas itself isn't treated as a pending change.
 */
export function attachCanvasAutosave(
  store: AppStore,
  save: (canvas: Canvas) => Promise<void>,
  options: AutosaveOptions = {},
): AutosaveHandle {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;

  let lastSavedCanvas = store.getState().canvas;
  let lastSavedViewport = store.getState().viewport;
  let dirty = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSave: Promise<void> = Promise.resolve();

  // CLIENT-237 (live-testing report: a reloaded Canvas's cards sit way off
  // the visible viewport -- "my camera is just below these cards"): pan/
  // zoom lives in its own top-level `AppState.viewport` slice, not inside
  // `canvas` (docs/client/Client.md's state shape; `Canvas.viewport` is the
  // *persisted* copy) -- `state/actions.ts`'s `setViewport` only ever
  // touches the former, deliberately (its own comment: replacing `canvas`
  // on every pan/zoom tick would be needlessly expensive and would clobber
  // camera.ts's own tween-interruption reference). That left `canvas.
  // viewport` frozen at whatever it was when the file was last *loaded* --
  // live panning/zooming was never reflected in what actually gets saved,
  // for the entire life of every session, independent of anything to do
  // with Card sizing. This snapshot merges the live viewport into the
  // canvas object right before it's handed to `save`/`saveSync`, without
  // ever replacing the long-lived `canvas` object merely to update it --
  // only when the two have actually diverged (skipped on every call before
  // the first real pan/zoom, since `loadCanvasIntoStore` seeds both from
  // the exact same reference).
  function snapshotCanvas(): Canvas | undefined {
    const { canvas, viewport } = store.getState();
    if (!canvas) return undefined;
    return canvas.viewport === viewport ? canvas : { ...canvas, viewport };
  }

  async function runSave(): Promise<void> {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    const canvas = snapshotCanvas();
    if (!canvas || !dirty) return;
    dirty = false;
    lastSavedCanvas = store.getState().canvas;
    lastSavedViewport = store.getState().viewport;
    pendingSave = save(canvas).catch((error: unknown) => {
      // A failed save leaves the canvas dirty again so the next change (or
      // the safety-net interval) retries it, instead of silently losing it.
      dirty = true;
      options.onError?.(error);
    });
    await pendingSave;
  }

  const unsubscribe = store.subscribe(() => {
    const { canvas, viewport } = store.getState();
    if (canvas === lastSavedCanvas && viewport === lastSavedViewport) return;
    dirty = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void runSave(), debounceMs);
  });

  const intervalTimer = setInterval(() => {
    if (dirty) void runSave();
  }, intervalMs);

  return {
    async flush(): Promise<void> {
      await runSave();
      await pendingSave;
    },
    flushSync(): void {
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      const canvas = snapshotCanvas();
      if (!canvas || !dirty || !options.saveSync) return;
      try {
        options.saveSync(canvas);
        dirty = false;
        lastSavedCanvas = store.getState().canvas;
        lastSavedViewport = store.getState().viewport;
      } catch (error) {
        options.onError?.(error);
      }
    },
    dispose(): void {
      unsubscribe();
      if (debounceTimer) clearTimeout(debounceTimer);
      clearInterval(intervalTimer);
    },
  };
}
