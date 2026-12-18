// Shared path resolution for the plugin-managed local backend, used by both
// services/localServerBootstrap.ts (CLIENT-209: venv/deps/migrations) and
// services/localServerManager.ts (CLIENT-210: spawning/stopping uvicorn) --
// factored out so the two agree on exactly where the venv/db/server source
// live rather than keeping two copies that could drift.
import type { App, FileSystemAdapter, Plugin } from "obsidian";
import { access, constants as fsConstants } from "node:fs/promises";
import * as path from "node:path";

export const SERVER_ASSET_DIRNAME = "server";
export const VENV_DIRNAME = "venv";
export const DB_FILENAME = "marble.db";
/** Where `embedding.py`'s zero-key local model (fastembed, BACKEND-029)
 * downloads its weights to once and loads from on every use after --
 * alongside the venv/db under the plugin's own data directory, matching
 * `docs/backend/LocalHost.md`'s "everything Marble owns lives together,
 * uninstall is a folder delete" property. */
export const EMBEDDING_CACHE_DIRNAME = "embedding-cache";

/** Absolute filesystem path to this plugin's own storage folder.
 * `plugin.manifest.dir` (used elsewhere, e.g. storage/settings.ts) is
 * vault-relative -- fine for `app.vault.adapter`'s own read/write calls, but
 * `child_process.spawn` needs a real filesystem path, which only the
 * desktop `FileSystemAdapter`'s `getBasePath()` can supply. Structural check
 * (not `instanceof`) so this stays free of a runtime "obsidian" import. */
export function absolutePluginDir(app: App, plugin: Plugin): string {
  const dir = plugin.manifest.dir;
  if (!dir) {
    throw new Error("Plugin manifest has no storage directory (plugin not installed in a vault).");
  }
  const adapter = app.vault.adapter as Partial<FileSystemAdapter>;
  if (typeof adapter.getBasePath !== "function") {
    throw new Error("This requires the desktop app (no filesystem access on this platform).");
  }
  return path.join(adapter.getBasePath(), dir);
}

export function venvPythonPath(venvDir: string): string {
  return process.platform === "win32" ? path.join(venvDir, "Scripts", "python.exe") : path.join(venvDir, "bin", "python3");
}

export async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export interface LocalServerPaths {
  pluginDir: string;
  serverSourceDir: string;
  venvDir: string;
  venvPython: string;
  dbPath: string;
  embeddingCacheDir: string;
  logPath: string;
  /** Reliability audit 2026-09-08: records the {pid, port} of whatever this
   * plugin last spawned, so a fresh plugin load (after an Obsidian crash or
   * force-quit skipped `stopLocalServer`'s own cleanup) can detect and reap
   * that orphan before spawning a new one, rather than accumulating one per
   * session indefinitely (confirmed live: 20 orphaned servers across one
   * week of dev sessions, ports 8000-8019). */
  pidFilePath: string;
}

export function resolveLocalServerPaths(app: App, plugin: Plugin): LocalServerPaths {
  const pluginDir = absolutePluginDir(app, plugin);
  const venvDir = path.join(pluginDir, VENV_DIRNAME);
  return {
    pluginDir,
    serverSourceDir: path.join(pluginDir, SERVER_ASSET_DIRNAME),
    venvDir,
    venvPython: venvPythonPath(venvDir),
    dbPath: path.join(pluginDir, DB_FILENAME),
    embeddingCacheDir: path.join(pluginDir, EMBEDDING_CACHE_DIRNAME),
    logPath: path.join(pluginDir, "local-server.log"),
    pidFilePath: path.join(pluginDir, "local-server.pid.json"),
  };
}
