// Review session history persistence (docs/storage/Storage.md, "plugin.db
// (SQLite)": "FSRS / learning history — scheduling fields ... plus review
// sessions, recalls, streaks, difficult cards, time studied. Enables fully
// offline review."). Mirrors state/undo.ts's attach-a-sink shape: an
// optional `ReviewHistoryPersistence` sink (services/reviewHistoryService.ts)
// is attached per-store in a WeakMap, so a completed session's summary
// always lands in Application State even with no sink attached — SQLite
// durability is an add-on, not a requirement for the summary itself to work
// (docs/client/Client.md, "Error isolation").
import type { AppStore } from "./appStore.js";
import type { Grade } from "../services/reviewEngine.js";

/** One completed Review session, as persisted to SQLite. `completedAt`/`id`
 * exist only for the persisted record — the in-memory `ReviewSessionSummary`
 * (state/types.ts) the UI reads doesn't need either. */
export interface ReviewSessionRecord {
  id: string;
  completedAt: string;
  completedCount: number;
  gradeCounts: Record<Grade, number>;
  nextReviewDate: string | null;
}

export interface ReviewHistoryPersistence {
  save(canvasId: string, session: ReviewSessionRecord): void;
}

const sinks = new WeakMap<AppStore, ReviewHistoryPersistence>();

/** Attaches a SQLite-backed sink (services/reviewHistoryService.ts) so
 * completed sessions persist; without this, session summaries still work
 * purely in Application State for this store's lifetime. */
export function attachReviewHistoryPersistence(store: AppStore, persistence: ReviewHistoryPersistence): void {
  sinks.set(store, persistence);
}

/** Records one completed session to whichever sink (if any) is attached. */
export function recordReviewSession(store: AppStore, canvasId: string, session: ReviewSessionRecord): void {
  sinks.get(store)?.save(canvasId, session);
}
