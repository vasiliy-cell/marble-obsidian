// Undo/redo transaction log persistence (docs/storage/Storage.md, "plugin.db
// (SQLite)": "Undo / redo — transactional history for efficient rollback
// (client/Client.md)."). A pure SQL layer over an already-open
// PluginDatabase — only services/undoService.ts is meant to call this
// module directly (docs/client/Client.md: "everything goes through
// services").
import type { Edge } from "@marble/types";
import type { PluginDatabase } from "./pluginDb.js";
import type { EntityChange, Transaction } from "../state/undo.js";

const TABLE = "transactions";

/** Creates the transaction log table if it doesn't already exist. Safe to
 * call on every plugin load. */
export function ensureUndoLogTable(db: PluginDatabase): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id TEXT PRIMARY KEY,
      canvas_id TEXT NOT NULL,
      op TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      changes TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0
    )
  `);
}

/** Appends one recorded transaction, scoped to the Canvas it happened on. */
export function insertTransaction(db: PluginDatabase, canvasId: string, transaction: Transaction): void {
  db.run(`INSERT INTO ${TABLE} (id, canvas_id, op, timestamp, changes, undone) VALUES (?, ?, ?, ?, ?, 0)`, [
    transaction.id,
    canvasId,
    transaction.op,
    transaction.timestamp,
    JSON.stringify(transaction.changes),
  ]);
}

/** Flags a transaction as undone/redone, so a reload can tell which side of
 * the undo/redo stack it currently belongs on. */
export function setTransactionUndone(db: PluginDatabase, transactionId: string, undone: boolean): void {
  db.run(`UPDATE ${TABLE} SET undone = ? WHERE id = ?`, [undone ? 1 : 0, transactionId]);
}

/** Tolerant normalize for an `edge`-kind EntityChange persisted before
 * INFRA-016 — pre-existing local dev data may still carry `Edge.fromCardId`/
 * `toCardId` (now `fromId`/`toId`) on its `prev`/`next` snapshots. Keeps
 * that history loading rather than crashing undo/redo on an old row. */
function normalizeLegacyChange(change: EntityChange): EntityChange {
  if (change.kind !== "edge") return change;
  const normalizeEdge = (edge: (Edge & { fromCardId?: string; toCardId?: string }) | null) =>
    edge ? { ...edge, fromId: edge.fromId ?? edge.fromCardId, toId: edge.toId ?? edge.toCardId } : edge;
  return { ...change, prev: normalizeEdge(change.prev as Edge | null), next: normalizeEdge(change.next as Edge | null) };
}

/** Loads a Canvas's transaction history in recorded order (oldest first). */
export function loadTransactionsForCanvas(db: PluginDatabase, canvasId: string): Transaction[] {
  const result = db.exec(`SELECT id, op, timestamp, changes FROM ${TABLE} WHERE canvas_id = ? ORDER BY rowid ASC`, [
    canvasId,
  ]);
  const rows = result[0];
  if (!rows) return [];
  return rows.values.map(([id, op, timestamp, changes]) => ({
    id: id as string,
    op: op as string,
    timestamp: timestamp as string,
    changes: (JSON.parse(changes as string) as EntityChange[]).map(normalizeLegacyChange),
  }));
}
