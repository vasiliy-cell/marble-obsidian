// Pending Canvas crash-recovery persistence (docs/storage/Storage.md, "plugin.db
// (SQLite)": "Pending changes — the current Pending Canvas and its operations,
// so a crash mid-generation can be recovered (client/Canvas.md)."). A pure SQL
// layer over an already-open PluginDatabase — only
// services/pendingPersistenceService.ts is meant to call this module directly
// (docs/client/Client.md: "everything goes through services").
import type { Canvas, Edge } from "@marble/types";
import type { PluginDatabase } from "./pluginDb.js";

const TABLE = "pending_canvas";

/** Tolerant normalize for a Pending Canvas persisted before INFRA-016 —
 * pre-existing local dev data may still have `Edge.fromCardId`/`toCardId`
 * (now `fromId`/`toId`) and no `notes` array at all. Keeps that data loading
 * rather than crashing crash-recovery on an old row (docs/data-model/
 * Canvas.md, `.relief`'s identical "old file loads with the new field
 * defaulted" precedent). */
function normalizeLegacyCanvas(raw: unknown): Canvas {
  const canvas = raw as Canvas;
  return {
    ...canvas,
    edges: canvas.edges.map((edge) => {
      const legacy = edge as Edge & { fromCardId?: string; toCardId?: string };
      return { ...edge, fromId: legacy.fromId ?? legacy.fromCardId, toId: legacy.toId ?? legacy.toCardId };
    }),
    notes: canvas.notes ?? [],
  };
}

/** Everything `services/pendingCanvas.ts`'s `PendingApplyContext` plus
 * `state/types.ts`'s `PendingState` need to reconstruct a running generation
 * — `active` isn't stored: a row's mere existence for a `canvas_id` means a
 * generation was in progress or awaiting review when the app last closed. */
export interface PersistedPending {
  canvas: Canvas;
  refMap: Record<string, string>;
  layoutOriginX: number;
  nextTempCardIndex: number;
  defaultReviewMode: boolean;
  partial: boolean;
}

/** Creates the pending-canvas table if it doesn't already exist. Safe to call
 * on every plugin load. */
export function ensurePendingTable(db: PluginDatabase): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      canvas_id TEXT PRIMARY KEY,
      canvas TEXT NOT NULL,
      ref_map TEXT NOT NULL,
      layout_origin_x REAL NOT NULL,
      next_temp_card_index INTEGER NOT NULL,
      default_review_mode INTEGER NOT NULL,
      partial INTEGER NOT NULL
    )
  `);
}

/** Upserts the one active Pending Canvas for `canvasId` — only one generation
 * is ever in flight per Canvas at a time (docs/client/Canvas.md, "Editing
 * lock during generation"), so each save replaces the previous row rather
 * than appending. Called on every streamed tool call (state/actions.ts's
 * `applyPendingToolCall`), so a crash at any point mid-generation loses at
 * most the one tool call in flight when it happened. */
export function savePendingState(db: PluginDatabase, canvasId: string, pending: PersistedPending): void {
  db.run(
    `INSERT INTO ${TABLE} (canvas_id, canvas, ref_map, layout_origin_x, next_temp_card_index, default_review_mode, partial)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(canvas_id) DO UPDATE SET
       canvas = excluded.canvas,
       ref_map = excluded.ref_map,
       layout_origin_x = excluded.layout_origin_x,
       next_temp_card_index = excluded.next_temp_card_index,
       default_review_mode = excluded.default_review_mode,
       partial = excluded.partial`,
    [
      canvasId,
      JSON.stringify(pending.canvas),
      JSON.stringify(pending.refMap),
      pending.layoutOriginX,
      pending.nextTempCardIndex,
      pending.defaultReviewMode ? 1 : 0,
      pending.partial ? 1 : 0,
    ],
  );
}

/** Loads `canvasId`'s persisted Pending Canvas, if a generation was in
 * progress or awaiting review when the app last closed or crashed. */
export function loadPendingState(db: PluginDatabase, canvasId: string): PersistedPending | undefined {
  const result = db.exec(
    `SELECT canvas, ref_map, layout_origin_x, next_temp_card_index, default_review_mode, partial
     FROM ${TABLE} WHERE canvas_id = ?`,
    [canvasId],
  );
  const row = result[0]?.values[0];
  if (!row) return undefined;
  const [canvas, refMap, layoutOriginX, nextTempCardIndex, defaultReviewMode, partial] = row;
  return {
    canvas: normalizeLegacyCanvas(JSON.parse(canvas as string)),
    refMap: JSON.parse(refMap as string) as Record<string, string>,
    layoutOriginX: layoutOriginX as number,
    nextTempCardIndex: nextTempCardIndex as number,
    defaultReviewMode: Boolean(defaultReviewMode),
    partial: Boolean(partial),
  };
}

/** Deletes `canvasId`'s persisted Pending Canvas — Accept/Reject/Regenerate
 * all end by clearing Pending (docs/client/Canvas.md's Pending Canvas table),
 * so recovery must clear it here too or a already-resolved generation would
 * keep reappearing after every future crash. */
export function clearPendingState(db: PluginDatabase, canvasId: string): void {
  db.run(`DELETE FROM ${TABLE} WHERE canvas_id = ?`, [canvasId]);
}
