// Review session history persistence (docs/storage/Storage.md, "plugin.db
// (SQLite)": "FSRS / learning history ... plus review sessions"). A pure SQL
// layer over an already-open PluginDatabase — only
// services/reviewHistoryService.ts is meant to call this module directly
// (docs/client/Client.md: "everything goes through services"). Mirrors
// storage/undoLog.ts's table-per-concern shape.
import type { PluginDatabase } from "./pluginDb.js";
import type { ReviewSessionRecord } from "../state/reviewHistory.js";

const TABLE = "review_sessions";

/** Creates the review session history table if it doesn't already exist.
 * Safe to call on every plugin load. */
export function ensureReviewLogTable(db: PluginDatabase): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id TEXT PRIMARY KEY,
      canvas_id TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      completed_count INTEGER NOT NULL,
      grade_counts TEXT NOT NULL,
      next_review_date TEXT
    )
  `);
}

/** Appends one completed session, scoped to the Canvas it happened on. */
export function insertReviewSession(db: PluginDatabase, canvasId: string, session: ReviewSessionRecord): void {
  db.run(
    `INSERT INTO ${TABLE} (id, canvas_id, completed_at, completed_count, grade_counts, next_review_date) VALUES (?, ?, ?, ?, ?, ?)`,
    [
      session.id,
      canvasId,
      session.completedAt,
      session.completedCount,
      JSON.stringify(session.gradeCounts),
      session.nextReviewDate,
    ],
  );
}

/** Loads a Canvas's session history in recorded order (oldest first). */
export function loadReviewSessionsForCanvas(db: PluginDatabase, canvasId: string): ReviewSessionRecord[] {
  const result = db.exec(
    `SELECT id, completed_at, completed_count, grade_counts, next_review_date FROM ${TABLE} WHERE canvas_id = ? ORDER BY rowid ASC`,
    [canvasId],
  );
  const rows = result[0];
  if (!rows) return [];
  return rows.values.map(([id, completedAt, completedCount, gradeCounts, nextReviewDate]) => ({
    id: id as string,
    completedAt: completedAt as string,
    completedCount: completedCount as number,
    gradeCounts: JSON.parse(gradeCounts as string),
    nextReviewDate: nextReviewDate as string | null,
  }));
}
