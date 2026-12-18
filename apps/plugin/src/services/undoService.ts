// Storage-layer service: the only sanctioned caller of storage/undoLog.ts
// (docs/client/Client.md: "everything goes through services"). Builds the
// `TransactionPersistence` sink that state/undo.ts's `attachUndoPersistence`
// takes — nothing else should reach into storage/undoLog.ts or the
// PluginDatabase directly for undo history.
import type { PluginDatabase } from "../storage/pluginDb.js";
import type { Transaction, TransactionPersistence } from "../state/undo.js";
import {
  ensureUndoLogTable,
  insertTransaction,
  loadTransactionsForCanvas,
  setTransactionUndone,
} from "../storage/undoLog.js";

/** Builds a SQLite-backed `TransactionPersistence` sink for one Canvas's
 * undo history (docs/storage/Storage.md: "Undo / redo — transactional
 * history for efficient rollback"). Pass the result to
 * `attachUndoPersistence` (state/undo.ts). */
export function createUndoPersistence(db: PluginDatabase, canvasId: string): TransactionPersistence {
  ensureUndoLogTable(db);
  return {
    save(transaction: Transaction): void {
      insertTransaction(db, canvasId, transaction);
    },
    setUndone(transactionId: string, undone: boolean): void {
      setTransactionUndone(db, transactionId, undone);
    },
  };
}

/** Loads a Canvas's persisted transaction history, oldest first. */
export function loadUndoHistory(db: PluginDatabase, canvasId: string): Transaction[] {
  ensureUndoLogTable(db);
  return loadTransactionsForCanvas(db, canvasId);
}
