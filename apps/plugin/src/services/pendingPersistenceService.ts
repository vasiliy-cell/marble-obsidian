// Storage-layer service: the only sanctioned caller of
// storage/pendingLog.ts (docs/client/Client.md: "everything goes through
// services"). Builds the `PendingPersistenceSink` that
// state/pendingPersistence.ts's `attachPendingPersistence` takes, and loads
// a Canvas's recoverable Pending state — nothing else should reach into
// storage/pendingLog.ts or the PluginDatabase directly for this.
import type { PluginDatabase } from "../storage/pluginDb.js";
import type { PendingPersistenceSink } from "../state/pendingPersistence.js";
import type { PendingState } from "../state/types.js";
import { clearPendingState, ensurePendingTable, loadPendingState, savePendingState } from "../storage/pendingLog.js";

/** Builds a SQLite-backed `PendingPersistenceSink` for crash recovery
 * (docs/storage/Storage.md: "Pending changes — the current Pending Canvas and
 * its operations, so a crash mid-generation can be recovered"). Pass the
 * result to `attachPendingPersistence` (state/pendingPersistence.ts). */
export function createPendingPersistence(db: PluginDatabase): PendingPersistenceSink {
  ensurePendingTable(db);
  return {
    save(canvasId, pending): void {
      if (!pending.canvas) return;
      savePendingState(db, canvasId, {
        canvas: pending.canvas,
        refMap: pending.refMap,
        layoutOriginX: pending.layoutOriginX,
        nextTempCardIndex: pending.nextTempCardIndex,
        defaultReviewMode: pending.defaultReviewMode,
        partial: pending.partial,
      });
    },
    clear(canvasId): void {
      clearPendingState(db, canvasId);
    },
  };
}

/** Loads `canvasId`'s persisted Pending Canvas, if any generation was in
 * progress or awaiting review when the app last closed or crashed
 * (acceptance: "After a simulated crash, Pending is restored for review").
 * Returns `null` when nothing was persisted — the ordinary case. */
export function loadPersistedPending(db: PluginDatabase, canvasId: string): PendingState | null {
  ensurePendingTable(db);
  const record = loadPendingState(db, canvasId);
  if (!record) return null;
  return {
    active: true,
    canvas: record.canvas,
    refMap: record.refMap,
    layoutOriginX: record.layoutOriginX,
    nextTempCardIndex: record.nextTempCardIndex,
    defaultReviewMode: record.defaultReviewMode,
    partial: record.partial,
    // The request that produced this Pending belonged to the session that
    // crashed and was never persisted (CLIENT-036) — Regenerate can't
    // reissue it, so view/ReviewBanner.tsx doesn't offer Regenerate on a
    // recovered Pending.
    sourceRequest: null,
  };
}
