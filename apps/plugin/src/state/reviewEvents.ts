// Bounded per-card grading-event log (docs/storage/Storage.md, "Review
// log"). Mirrors state/reviewHistory.ts's attach-a-sink shape: an optional
// `ReviewEventPersistence` sink (services/reviewEventsService.ts) is
// attached per-store in a WeakMap, so grading works with no sink attached
// (docs/client/Client.md, "Error isolation") — this log is a write-only
// side effect of grading, not something the UI reads back out of
// Application State (unlike `review.summary`).
import type { AppStore } from "./appStore.js";
import type { Grade } from "../services/reviewEngine.js";

export interface ReviewEventPersistence {
  record(cardId: string, grade: Grade, timestamp: string): void;
}

const sinks = new WeakMap<AppStore, ReviewEventPersistence>();

/** Attaches a SQLite-backed sink (services/reviewEventsService.ts) so
 * grading events persist; without this, grading still works, it just isn't
 * logged. */
export function attachReviewEventPersistence(store: AppStore, persistence: ReviewEventPersistence): void {
  sinks.set(store, persistence);
}

/** Records one grading event to whichever sink (if any) is attached. */
export function recordReviewEvent(store: AppStore, cardId: string, grade: Grade, timestamp: string): void {
  sinks.get(store)?.record(cardId, grade, timestamp);
}
