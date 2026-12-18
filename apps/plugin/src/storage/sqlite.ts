// sql.js (SQLite compiled to WASM) engine lifecycle — pure, no Obsidian
// dependency. File I/O (loading/writing plugin.db via the Vault) lives in
// pluginDb.ts. Canonical: docs/storage/Storage.md, "plugin.db (SQLite)".
import initSqlJs, { type Database, type SqlJsStatic } from "sql.js";

/**
 * Initialize the sql.js WASM engine. `wasmBinary` must be the raw bytes of
 * the bundled `sql-wasm.wasm` asset — passing it directly skips sql.js's
 * default fetch/locateFile lookup, which has no meaningful path inside an
 * Obsidian plugin bundle.
 */
export function initSqlJsEngine(wasmBinary: ArrayBuffer): Promise<SqlJsStatic> {
  return initSqlJs({ wasmBinary });
}

/** Open a database from previously-saved bytes, or create an empty one. */
export function openDatabase(sqlJs: SqlJsStatic, savedBytes?: Uint8Array): Database {
  return new sqlJs.Database(savedBytes);
}

/** Export the current in-memory database state to bytes for persistence. */
export function exportDatabase(db: Database): Uint8Array {
  return db.export();
}
