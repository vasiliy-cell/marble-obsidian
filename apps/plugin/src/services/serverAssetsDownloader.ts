// First-run download of the bundled apps/server source (docs/backend/
// LocalHost.md "Automatic (default)"): Obsidian's own Community Plugins
// installer downloads only main.js/manifest.json/styles.css -- it has no
// mechanism to fetch an extra sibling `server/` folder, unlike this repo's
// own esbuild.config.mjs dev-deploy convention (copies it straight from
// apps/server) or a manual from-source install. A community-directory
// install is therefore missing `server/` entirely on first load;
// localServerBootstrap.ts's own "Bundled server source is missing" error was
// previously the only outcome. This module is the fallback
// bootstrapLocalServer reaches for in exactly that case: it fetches the
// matching GitHub Release's `server-assets.zip` (its download URL is fully
// derived from the plugin's own loaded manifest.version -- a Release's tag
// always matches its manifest version, the same convention the release
// build enforces), verifies its SHA-256 against `serverAssetsSha256`
// embedded in that same manifest.json (one of the three files Obsidian's
// own installer already vets and trusts), and only then extracts it --
// never on a hash mismatch.
import { requestUrl } from "obsidian";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { unzipSync } from "fflate";

/** Public GitHub repo this plugin's own Releases ship `server-assets.zip`
 * from. A constant, not configurable -- changing where Marble is published
 * is a source change, not a runtime setting. */
const RELEASE_REPO = "vasiliy-cell/marble-obsidian";
const SERVER_ASSETS_FILENAME = "server-assets.zip";

export interface DownloadServerAssetsOptions {
  /** Called with a short human-readable status after each step starts, so a
   * caller can surface it via `Notice` (same contract as
   * `LocalServerBootstrapOptions.onProgress`). */
  onProgress?: (message: string) => void;
}

export interface DownloadServerAssetsResult {
  ok: boolean;
  /** Set when `ok` is `false` -- a readable message, safe to show verbatim
   * in a `Notice`. */
  error?: string;
}

/** The subset of Obsidian's `PluginManifest` this module reads.
 * `serverAssetsSha256` is set only by the release build (not the source-
 * controlled manifest.json) that produced the exact `server-assets.zip` a
 * given version's Release carries -- it depends on that zip's final bytes,
 * which don't exist yet at commit time. */
export interface ManifestWithServerAssetsHash {
  version: string;
  serverAssetsSha256?: string;
}

/**
 * Downloads and extracts this plugin version's `server-assets.zip` from its
 * matching GitHub Release into `serverSourceDir`. Refuses to extract if the
 * manifest carries no expected hash (a source checkout, not an official
 * Release build) or if the downloaded archive's hash doesn't match, and
 * refuses to write any entry whose path would resolve outside
 * `serverSourceDir` (a malformed or tampered archive must never be able to
 * write anywhere else on disk).
 */
export async function downloadServerAssets(
  manifest: ManifestWithServerAssetsHash,
  serverSourceDir: string,
  options: DownloadServerAssetsOptions = {},
): Promise<DownloadServerAssetsResult> {
  const notify = options.onProgress ?? ((): void => {});
  try {
    const expectedHash = manifest.serverAssetsSha256;
    if (!expectedHash) {
      throw new Error(
        "this build has no recorded server-assets checksum -- reinstall from an official Release, not a source checkout.",
      );
    }

    const url = `https://github.com/${RELEASE_REPO}/releases/download/${manifest.version}/${SERVER_ASSETS_FILENAME}`;
    notify("Marble: downloading bundled server assets (one-time)...");
    // CLIENT-264 (live-testing report 2026-12-31: a fresh Community Plugins
    // install failed to load entirely, DevTools console: "Access to fetch
    // at '...github.com...' from origin 'app://obsidian.md' has been
    // blocked by CORS policy"): same root cause and fix as
    // storage/sqlWasmDownloader.ts's own identical comment -- `requestUrl`
    // is Obsidian's own documented fetch-alternative built for exactly this
    // ("without any CORS restrictions"). `throw: false` keeps this module's
    // own explicit status check/error message below.
    const response = await requestUrl({ url, throw: false });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`download failed (${response.status}) -- ${url}`);
    }
    const buffer = new Uint8Array(response.arrayBuffer);

    notify("Marble: verifying server assets...");
    const actualHash = createHash("sha256").update(buffer).digest("hex");
    if (actualHash !== expectedHash) {
      throw new Error("downloaded server-assets.zip failed checksum verification -- not extracting.");
    }

    notify("Marble: extracting server assets...");
    const entries = unzipSync(buffer);
    const resolvedRoot = path.resolve(serverSourceDir);
    for (const [entryPath, data] of Object.entries(entries)) {
      if (entryPath.endsWith("/")) continue; // directory entry, nothing to write
      const destination = path.resolve(resolvedRoot, entryPath);
      if (destination !== resolvedRoot && !destination.startsWith(resolvedRoot + path.sep)) {
        throw new Error(`refusing to extract entry outside the target directory: ${entryPath}`);
      }
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, data);
    }

    notify("Marble: server assets ready.");
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify(`Marble: failed to download server assets -- ${message}`);
    return { ok: false, error: message };
  }
}
