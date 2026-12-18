// FSRS/learning-state persistence (docs/storage/Storage.md, "plugin.db
// (SQLite)": "FSRS / learning history — one card_learning row per
// review-enabled card, keyed by card id ... A disabled card's row is
// tombstoned (not deleted) until reviewGraceDays elapses"). A pure SQL layer
// over an already-open PluginDatabase — only services/cardLearningService.ts
// is meant to call this module directly (docs/client/Client.md: "everything
// goes through services").
//
// REVIEW-009 adds `canvas_id` (scopes hydration/sweeps to the Canvas being
// loaded) and `disabled_at` (the disable/re-enable tombstone, docs/data-model/
// Learning.md, "Disabling and re-enabling review") on top of REVIEW-008's
// minimal `CardLearningState`-only schema.
import type { PluginDatabase } from "./pluginDb.js";
import type { CardLearningState } from "@marble/types";

const TABLE = "card_learning";

function hasColumn(db: PluginDatabase, table: string, column: string): boolean {
  const rows = db.exec(`PRAGMA table_info(${table})`)[0];
  if (!rows) return false;
  return rows.values.some((row) => row[1] === column);
}

/** Adds `column` to `table` if an earlier CREATE TABLE (or an older plugin
 * version) didn't already have it. */
function ensureColumn(db: PluginDatabase, table: string, column: string, ddl: string): void {
  if (!hasColumn(db, table, column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}

/** Creates the card_learning table if it doesn't already exist, and adds any
 * columns a prior version of this table didn't have yet. Safe to call on
 * every plugin load. */
export function ensureCardLearningTable(db: PluginDatabase): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      card_id TEXT PRIMARY KEY,
      stability REAL NOT NULL,
      difficulty REAL NOT NULL,
      due_date TEXT NOT NULL,
      last_review TEXT NOT NULL,
      repetitions INTEGER NOT NULL,
      lapses INTEGER NOT NULL
    )
  `);
  // Both nullable: SQLite's ALTER TABLE ADD COLUMN can't add a NOT NULL
  // column without a default, and rows written before this migration have
  // neither. Every write path from here on always sets canvas_id, so a
  // pre-existing row self-heals to non-null the next time it's graded or
  // re-imported; disabled_at is nullable by design (NULL = not tombstoned).
  ensureColumn(db, TABLE, "canvas_id", "canvas_id TEXT");
  ensureColumn(db, TABLE, "disabled_at", "disabled_at TEXT");
}

/** Inserts a card's learning state only if no row exists yet for that card id
 * — the one-time legacy-`.relief`-import path (REVIEW-008). Never clobbers a
 * row that live grading (or an earlier import) already wrote, so re-opening
 * an already-migrated file can't silently reset newer scheduling. */
export function importCardLearningIfAbsent(
  db: PluginDatabase,
  cardId: string,
  canvasId: string,
  state: CardLearningState,
): void {
  db.run(
    `INSERT OR IGNORE INTO ${TABLE} (card_id, canvas_id, stability, difficulty, due_date, last_review, repetitions, lapses)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [cardId, canvasId, state.stability, state.difficulty, state.dueDate, state.lastReview, state.repetitions, state.lapses],
  );
}

/** Upserts a card's current learning state — the live grading write path.
 * Never touches `disabled_at`: grading a card is orthogonal to its
 * enable/disable tombstone, which only `setCardLearningDisabledAt` below
 * changes. */
export function upsertCardLearning(
  db: PluginDatabase,
  cardId: string,
  canvasId: string,
  state: CardLearningState,
): void {
  db.run(
    `INSERT INTO ${TABLE} (card_id, canvas_id, stability, difficulty, due_date, last_review, repetitions, lapses)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(card_id) DO UPDATE SET
       canvas_id = excluded.canvas_id,
       stability = excluded.stability,
       difficulty = excluded.difficulty,
       due_date = excluded.due_date,
       last_review = excluded.last_review,
       repetitions = excluded.repetitions,
       lapses = excluded.lapses`,
    [cardId, canvasId, state.stability, state.difficulty, state.dueDate, state.lastReview, state.repetitions, state.lapses],
  );
}

/** Sets (or clears, with `null`) a card's disable tombstone (docs/data-model/
 * Learning.md, "Disabling and re-enabling review"). A no-op if the card has
 * no row yet. */
export function setCardLearningDisabledAt(db: PluginDatabase, cardId: string, disabledAt: string | null): void {
  db.run(`UPDATE ${TABLE} SET disabled_at = ? WHERE card_id = ?`, [disabledAt, cardId]);
}

/** Purges a card's learning state outright — past-grace-window re-enable
 * (fresh start) or any other case that must not resume prior progress. */
export function deleteCardLearning(db: PluginDatabase, cardId: string): void {
  db.run(`DELETE FROM ${TABLE} WHERE card_id = ?`, [cardId]);
}

/** The opportunistic sweep docs/data-model/Learning.md allows ("checked only
 * when a card is re-enabled (or opportunistically swept on canvas load)"):
 * purges every row for this Canvas that's been tombstoned longer than the
 * grace window. `cutoffIso` is `now - reviewGraceDays`, computed by the
 * caller (services/cardLearningService.ts) since this module has no notion
 * of "now" or settings. Matches rows with no canvas_id too, so a row written
 * before this migration (see `ensureCardLearningTable`) still gets swept
 * instead of lingering forever under a NULL that never matches `canvas_id`. */
export function purgeExpiredDisabledCardLearning(db: PluginDatabase, canvasId: string, cutoffIso: string): void {
  db.run(
    `DELETE FROM ${TABLE}
     WHERE (canvas_id = ? OR canvas_id IS NULL) AND disabled_at IS NOT NULL AND disabled_at < ?`,
    [canvasId, cutoffIso],
  );
}

/** Loads every persisted card_learning row for `canvasId` into a
 * card-id-keyed map (also matching legacy rows with no `canvas_id` yet, per
 * `ensureCardLearningTable`'s migration note — card ids are globally unique,
 * so this can't cross-match a different Canvas's card). */
export function loadAllCardLearning(db: PluginDatabase, canvasId: string): Map<string, CardLearningState> {
  const result = db.exec(
    `SELECT card_id, stability, difficulty, due_date, last_review, repetitions, lapses
     FROM ${TABLE} WHERE canvas_id = ? OR canvas_id IS NULL`,
    [canvasId],
  );
  const map = new Map<string, CardLearningState>();
  const rows = result[0];
  if (!rows) return map;
  for (const [cardId, stability, difficulty, dueDate, lastReview, repetitions, lapses] of rows.values) {
    map.set(cardId as string, {
      stability: stability as number,
      difficulty: difficulty as number,
      dueDate: dueDate as string,
      lastReview: lastReview as string,
      repetitions: repetitions as number,
      lapses: lapses as number,
    });
  }
  return map;
}

/** Loads every currently-tombstoned card's `disabled_at` for `canvasId`, so
 * state/learning.ts can hydrate resume/purge decisions at Canvas load
 * without a further per-card query. */
export function loadDisabledCardLearning(db: PluginDatabase, canvasId: string): Map<string, string> {
  const result = db.exec(
    `SELECT card_id, disabled_at FROM ${TABLE}
     WHERE (canvas_id = ? OR canvas_id IS NULL) AND disabled_at IS NOT NULL`,
    [canvasId],
  );
  const map = new Map<string, string>();
  const rows = result[0];
  if (!rows) return map;
  for (const [cardId, disabledAt] of rows.values) map.set(cardId as string, disabledAt as string);
  return map;
}
