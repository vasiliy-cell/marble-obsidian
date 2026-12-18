// Storage-layer service: the only sanctioned caller of storage/reviewLog.ts
// (docs/client/Client.md: "everything goes through services"). Builds the
// `ReviewHistoryPersistence` sink that state/reviewHistory.ts's
// `attachReviewHistoryPersistence` takes — nothing else should reach into
// storage/reviewLog.ts or the PluginDatabase directly for review history.
import type { PluginDatabase } from "../storage/pluginDb.js";
import type { ReviewHistoryPersistence, ReviewSessionRecord } from "../state/reviewHistory.js";
import { ensureReviewLogTable, insertReviewSession, loadReviewSessionsForCanvas } from "../storage/reviewLog.js";

/** Builds a SQLite-backed `ReviewHistoryPersistence` sink (docs/storage/
 * Storage.md: "FSRS / learning history ... plus review sessions"). Pass the
 * result to `attachReviewHistoryPersistence` (state/reviewHistory.ts). */
export function createReviewHistoryPersistence(db: PluginDatabase): ReviewHistoryPersistence {
  ensureReviewLogTable(db);
  return {
    save(canvasId: string, session: ReviewSessionRecord): void {
      insertReviewSession(db, canvasId, session);
    },
  };
}

/** Loads a Canvas's persisted session history, oldest first. */
export function loadReviewHistory(db: PluginDatabase, canvasId: string): ReviewSessionRecord[] {
  ensureReviewLogTable(db);
  return loadReviewSessionsForCanvas(db, canvasId);
}
