// plugin.db (sql.js) persistence via Obsidian's official plugin storage APIs
// (docs/storage/Storage.md, "Local Plugin Storage": "must use the official
// plugin storage APIs, never hardcoded paths"; "plugin.db (SQLite)": sql.js
// runs in memory, so durability requires an explicit load-on-startup,
// debounced export-on-change, and a force-flush on unload).
//
// `plugin.manifest.dir` is Obsidian's own path to this plugin's storage
// folder — resolved by Obsidian, not hardcoded here. The bundled
// `sql-wasm.wasm` asset (copied alongside main.js by the build) lives in the
// same folder and is read the same way; sqlWasmDownloader.ts is the one-time
// fallback for an install that never got that sibling file (every install
// via Obsidian's own Community Plugins browser).
import type { App, Plugin } from "obsidian";
import type { BindParams, Database, QueryExecResult } from "sql.js";
import { exportDatabase, initSqlJsEngine, openDatabase } from "./sqlite.js";
import { downloadSqlWasm } from "./sqlWasmDownloader.js";

const DB_FILENAME = "plugin.db";
const WASM_FILENAME = "sql-wasm.wasm";
const FLUSH_DEBOUNCE_MS = 1000;

function requireManifestDir(plugin: Plugin): string {
  const dir = plugin.manifest.dir;
  if (!dir) {
    throw new Error("Plugin manifest has no storage directory (plugin not installed in a vault).");
  }
  return dir;
}

/** Join a plugin storage dir with a filename, collapsing any doubled slash. */
function joinPluginPath(dir: string, filename: string): string {
  return `${dir}/${filename}`.replace(/\/+/g, "/");
}

function dbPath(dir: string): string {
  return joinPluginPath(dir, DB_FILENAME);
}

function wasmPath(dir: string): string {
  return joinPluginPath(dir, WASM_FILENAME);
}

async function readSavedDbBytes(app: App, dir: string): Promise<Uint8Array | undefined> {
  const path = dbPath(dir);
  if (!(await app.vault.adapter.exists(path))) return undefined;
  const buf = await app.vault.adapter.readBinary(path);
  return new Uint8Array(buf);
}

async function writeDbBytes(app: App, dir: string, bytes: Uint8Array): Promise<void> {
  const copy = new Uint8Array(bytes);
  await app.vault.adapter.writeBinary(dbPath(dir), copy.buffer);
}

/**
 * Owns the in-memory sql.js `Database` for one plugin session: loads saved
 * bytes on startup, tracks writes, and persists on a debounce plus a
 * force-flush on `close()` (call from plugin unload).
 */
export class PluginDatabase {
  private readonly app: App;
  private readonly dir: string;
  private readonly db: Database;
  private dirty = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingFlush: Promise<void> = Promise.resolve();

  private constructor(app: App, dir: string, db: Database) {
    this.app = app;
    this.dir = dir;
    this.db = db;
  }

  static async load(app: App, plugin: Plugin): Promise<PluginDatabase> {
    const dir = requireManifestDir(plugin);
    const wasmFilePath = wasmPath(dir);
    if (!(await app.vault.adapter.exists(wasmFilePath))) {
      // Normal for a Community Plugins-browser install (BACKEND-032): that
      // installer only places main.js/manifest.json/styles.css, never the
      // sibling sql-wasm.wasm a dev/manual install gets from
      // esbuild.config.mjs's own copy step. Fetch it from this version's
      // GitHub Release before giving up.
      const download = await downloadSqlWasm(app, plugin.manifest, wasmFilePath);
      if (!download.ok || !(await app.vault.adapter.exists(wasmFilePath))) {
        throw new Error(
          `Bundled sql-wasm.wasm is missing (expected ${wasmFilePath}) and the first-run download did not recover it${download.error ? `: ${download.error}` : ""} -- reinstall the Marble plugin.`,
        );
      }
    }
    const wasmBuf = await app.vault.adapter.readBinary(wasmFilePath);
    const [sqlJs, savedBytes] = await Promise.all([
      initSqlJsEngine(wasmBuf),
      readSavedDbBytes(app, dir),
    ]);
    return new PluginDatabase(app, dir, openDatabase(sqlJs, savedBytes));
  }

  run(sql: string, params?: BindParams): void {
    this.db.run(sql, params ?? undefined);
    this.scheduleFlush();
  }

  exec(sql: string, params?: BindParams): QueryExecResult[] {
    return this.db.exec(sql, params ?? undefined);
  }

  private scheduleFlush(): void {
    this.dirty = true;
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.pendingFlush = this.flush();
    }, FLUSH_DEBOUNCE_MS);
  }

  /** Export and persist the current DB state immediately, bypassing the debounce. */
  async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    if (!this.dirty) return;
    this.dirty = false;
    await writeDbBytes(this.app, this.dir, exportDatabase(this.db));
  }

  /** Force-flush any pending writes, then release the database. Call on plugin unload. */
  async close(): Promise<void> {
    await this.pendingFlush;
    await this.flush();
    this.db.close();
  }
}
