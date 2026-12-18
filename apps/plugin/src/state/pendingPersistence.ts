// Pending Canvas crash-recovery sink (docs/storage/Storage.md, "Pending
// changes — the current Pending Canvas and its operations, so a crash
// mid-generation can be recovered (client/Canvas.md)."). Mirrors
// state/undo.ts's attached-sink shape: the sink lives in a WeakMap keyed by
// AppStore rather than a new AppState field, and SQLite persistence
// (services/pendingPersistenceService.ts) is an optional attached sink —
// Pending itself works entirely in-memory with no sink attached, so a
// storage failure never disables generation (docs/client/Client.md, "Error
// isolation").
import type { AppStore } from "./appStore.js";
import type { PendingState } from "./types.js";

export interface PendingPersistenceSink {
  save(canvasId: string, pending: PendingState): void;
  clear(canvasId: string): void;
}

interface Attached {
  canvasId: string;
  sink: PendingPersistenceSink;
}

const attached = new WeakMap<AppStore, Attached>();

/** Attaches (or rebinds, on a file switch) a SQLite-backed sink for `canvasId`
 * (docs/client/Client.md, matching `attachUndoPersistence`'s rebind-on-switch
 * behavior — CanvasView.tsx's `attachCanvasPersistence` calls this again
 * every time a different Canvas is loaded). */
export function attachPendingPersistence(store: AppStore, canvasId: string, sink: PendingPersistenceSink): void {
  attached.set(store, { canvasId, sink });
}

/** Persists (or clears, once Pending goes back to inactive) the current
 * Pending state for whichever Canvas `attachPendingPersistence` last bound.
 * A no-op if nothing is attached (no `db`, e.g. `PluginDatabase.load` failed
 * — docs/client/Client.md, "Error isolation"). Call after every
 * `store.setState({ pending: ... })` in state/actions.ts's Pending actions. */
export function persistPendingState(store: AppStore, pending: PendingState): void {
  const entry = attached.get(store);
  if (!entry) return;
  if (pending.active && pending.canvas) {
    entry.sink.save(entry.canvasId, pending);
  } else {
    entry.sink.clear(entry.canvasId);
  }
}
