// Per-grading-event log persistence (docs/storage/Storage.md, "plugin.db
// (SQLite)": "Review log — a bounded, append-only log of individual grading
// events (card id, grade, timestamp), capped to a fixed number of most-
// recent entries per card (pruned on write, no separate cleanup job).").
// A pure SQL layer over an already-open PluginDatabase — only
// services/reviewEventsService.ts is meant to call this module directly
// (docs/client/Client.md: "everything goes through services").
//
// Distinct from storage/reviewLog.ts's `review_sessions` table (completed
// *session* summaries — REVIEW-007): this is the finer-grained "what
// happened" log docs/data-model/Learning.md's "Learning History (broader)"
// describes, one row per individual grade rather than per finished session.
import type { PluginDatabase } from "./pluginDb.js";
import type { Grade } from "../services/reviewEngine.js";

const TABLE = "review_log";

/** "Not a full audit trail, just enough recent history" (docs/storage/
 * Storage.md) — capped per card, oldest rows dropped first. */
const MAX_EVENTS_PER_CARD = 50;

/** Creates the review_log table if it doesn't already exist. Safe to call on
 * every plugin load. */
export function ensureReviewEventsTable(db: PluginDatabase): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL,
      grade TEXT NOT NULL,
      timestamp TEXT NOT NULL
    )
  `);
}

/** Appends one grading event, then prunes that card's history back down to
 * `MAX_EVENTS_PER_CARD` most-recent rows — pruned on write, no separate
 * cleanup job (docs/storage/Storage.md). */
export function insertReviewEvent(db: PluginDatabase, cardId: string, grade: Grade, timestamp: string): void {
  db.run(`INSERT INTO ${TABLE} (card_id, grade, timestamp) VALUES (?, ?, ?)`, [cardId, grade, timestamp]);
  db.run(
    `DELETE FROM ${TABLE} WHERE card_id = ? AND id NOT IN (
       SELECT id FROM ${TABLE} WHERE card_id = ? ORDER BY id DESC LIMIT ?
     )`,
    [cardId, cardId, MAX_EVENTS_PER_CARD],
  );
}

export interface ReviewEventRecord {
  grade: Grade;
  timestamp: string;
}

/** Loads one card's bounded grading history, oldest first. `grade` is
 * numeric (ts-fsrs's `Rating` enum) but the column has TEXT affinity, so
 * sql.js hands it back as a string — `Number(...)` restores the real type
 * rather than leaking a stringly-typed `Grade` out of this module. */
export function loadReviewEventsForCard(db: PluginDatabase, cardId: string): ReviewEventRecord[] {
  const result = db.exec(`SELECT grade, timestamp FROM ${TABLE} WHERE card_id = ? ORDER BY id ASC`, [cardId]);
  const rows = result[0];
  if (!rows) return [];
  return rows.values.map(([grade, timestamp]) => ({ grade: Number(grade) as Grade, timestamp: timestamp as string }));
}
