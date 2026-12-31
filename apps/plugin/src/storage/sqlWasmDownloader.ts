// First-run download of the bundled `sql-wasm.wasm` binary (docs/storage/
// Storage.md, "plugin.db (SQLite)"). Same root cause and fix shape as
// services/serverAssetsDownloader.ts's server-assets.zip fallback: Obsidian's
// own Community Plugins installer downloads only main.js/manifest.json/
// styles.css, never the sibling `sql-wasm.wasm` esbuild.config.mjs's own
// build-time copy step ships for a dev/manual install -- without it,
// `PluginDatabase.load` (pluginDb.ts) has nothing to hand sql.js and local
// storage (settings, pending-canvas state, chats) can never initialize, on
// every single official-directory install. This module is the one-time
// fallback `PluginDatabase.load` reaches for when `sql-wasm.wasm` isn't
// already sitting in the plugin's own storage folder: fetches it from this
// version's GitHub Release, verifies its SHA-256 against `sqlWasmSha256`
// embedded in that same manifest.json (one of the three files Obsidian's own
// installer already vets and trusts), and only then writes it via the
// official Vault adapter -- never a raw Node `fs` path, matching this
// module's own "official plugin storage APIs, never hardcoded paths" rule.
import { requestUrl, type App } from "obsidian";
import { createHash } from "node:crypto";

/** Same public repo `serverAssetsDownloader.ts` ships Release assets from --
 * kept as its own copy rather than a shared import so each downloader
 * states its own trust boundary explicitly. */
const RELEASE_REPO = "vasiliy-cell/marble-obsidian";
const SQL_WASM_FILENAME = "sql-wasm.wasm";

export interface DownloadSqlWasmOptions {
  onProgress?: (message: string) => void;
}

export interface DownloadSqlWasmResult {
  ok: boolean;
  /** Set when `ok` is `false` -- a readable message, safe to show verbatim
   * in a `Notice`. */
  error?: string;
}

/** The subset of Obsidian's `PluginManifest` this module reads.
 * `sqlWasmSha256` is set only by the release build, never the source-
 * controlled manifest.json (it depends on the exact upstream `sql.js`
 * release's binary bytes). */
export interface ManifestWithSqlWasmHash {
  version: string;
  sqlWasmSha256?: string;
}

/**
 * Downloads this plugin version's `sql-wasm.wasm` from its matching GitHub
 * Release and writes it to `destinationPath` (a Vault-relative path, written
 * through `app.vault.adapter.writeBinary` -- same storage API every other
 * plugin-owned file uses). Refuses to write if the manifest carries no
 * expected hash (a source checkout, not an official Release build) or if the
 * downloaded bytes don't match it.
 */
export async function downloadSqlWasm(
  app: App,
  manifest: ManifestWithSqlWasmHash,
  destinationPath: string,
  options: DownloadSqlWasmOptions = {},
): Promise<DownloadSqlWasmResult> {
  const notify = options.onProgress ?? ((): void => {});
  try {
    const expectedHash = manifest.sqlWasmSha256;
    if (!expectedHash) {
      throw new Error("this build has no recorded sql-wasm checksum -- reinstall from an official Release, not a source checkout.");
    }

    const url = `https://github.com/${RELEASE_REPO}/releases/download/${manifest.version}/${SQL_WASM_FILENAME}`;
    notify("Marble: downloading local database engine (one-time)...");
    // CLIENT-264 (live-testing report 2026-12-31: a fresh Community Plugins
    // install failed to load entirely, DevTools console: "Access to fetch
    // at '...github.com...' from origin 'app://obsidian.md' has been
    // blocked by CORS policy"): the browser `fetch()` global enforces CORS
    // like any other renderer code, and GitHub's release-asset redirect
    // chain carries no `Access-Control-Allow-Origin` permitting an
    // arbitrary custom-scheme origin. `requestUrl` is Obsidian's own
    // documented fetch-alternative built for exactly this -- "request a URL
    // using HTTP/HTTPS, without any CORS restrictions" -- so it reaches the
    // same bytes without ever going through the browser's CORS check.
    // `throw: false` keeps this module's own explicit status check/error
    // message below instead of `requestUrl`'s own default throw-on-4xx+.
    const response = await requestUrl({ url, throw: false });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`download failed (${response.status}) -- ${url}`);
    }
    const buffer = new Uint8Array(response.arrayBuffer);

    notify("Marble: verifying local database engine...");
    const actualHash = createHash("sha256").update(buffer).digest("hex");
    if (actualHash !== expectedHash) {
      throw new Error("downloaded sql-wasm.wasm failed checksum verification -- not saving it.");
    }

    await app.vault.adapter.writeBinary(destinationPath, buffer.buffer as ArrayBuffer);
    notify("Marble: local database engine ready.");
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify(`Marble: failed to download local database engine -- ${message}`);
    return { ok: false, error: message };
  }
}
