// Storage-layer service: the only sanctioned caller of storage/
// reviewEvents.ts (docs/client/Client.md: "everything goes through
// services"). Builds the `ReviewEventPersistence` sink that
// state/reviewEvents.ts's `attachReviewEventPersistence` takes — nothing
// else should reach into storage/reviewEvents.ts or the PluginDatabase
// directly for the per-grade event log.
import type { PluginDatabase } from "../storage/pluginDb.js";
import type { ReviewEventPersistence } from "../state/reviewEvents.js";
import { ensureReviewEventsTable, insertReviewEvent, loadReviewEventsForCard, type ReviewEventRecord } from "../storage/reviewEvents.js";

/** Builds a SQLite-backed `ReviewEventPersistence` sink (docs/storage/
 * Storage.md: "Review log — a bounded, append-only log of individual
 * grading events"). Pass the result to `attachReviewEventPersistence`
 * (state/reviewEvents.ts). */
export function createReviewEventsPersistence(db: PluginDatabase): ReviewEventPersistence {
  ensureReviewEventsTable(db);
  return {
    record(cardId, grade, timestamp): void {
      insertReviewEvent(db, cardId, grade, timestamp);
    },
  };
}

/** Loads one card's bounded grading history, oldest first. */
export function loadReviewEvents(db: PluginDatabase, cardId: string): ReviewEventRecord[] {
  ensureReviewEventsTable(db);
  return loadReviewEventsForCard(db, cardId);
}
