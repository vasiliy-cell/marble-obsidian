// .relief file I/O via Obsidian's Vault API — never a hardcoded fs path
// (docs/storage/Storage.md, "Local Plugin Storage": "must use the official
// plugin storage APIs, never hardcoded paths"). Pure mapping lives in relief.ts.
import type { App, TFile } from "obsidian";
import { writeFileSync } from "node:fs";
import type { Canvas } from "@marble/types";
import { canvasToRelief, extractLegacyCardLearning, reliefToCanvas, type LegacyCardLearning, type ReliefFile } from "./relief.js";

export interface LoadedCanvas {
  canvas: Canvas;
  /** Legacy embedded FSRS state found in a `.relief` file predating
   * REVIEW-008 (empty once a file has been migrated). The caller decides
   * whether/how to import it — services/cardLearningService.ts. */
  legacyLearning: LegacyCardLearning[];
}

/** Read a `.relief` file from the Vault and parse it into a Canvas. */
export async function loadCanvas(app: App, file: TFile): Promise<LoadedCanvas> {
  const raw = await app.vault.read(file);
  const relief = JSON.parse(raw) as ReliefFile;
  return { canvas: reliefToCanvas(relief), legacyLearning: extractLegacyCardLearning(relief) };
}

/** Serialize a Canvas and overwrite an existing `.relief` file in the Vault. */
export async function saveCanvas(app: App, file: TFile, canvas: Canvas): Promise<void> {
  const relief = canvasToRelief(canvas);
  await app.vault.modify(file, JSON.stringify(relief, null, 2));
}

/** Serialize a Canvas and create a new `.relief` file in the Vault. */
export async function createCanvasFile(app: App, path: string, canvas: Canvas): Promise<TFile> {
  const relief = canvasToRelief(canvas);
  return app.vault.create(path, JSON.stringify(relief, null, 2));
}

interface SyncPathAdapter {
  getFullPath(normalizedPath: string): string;
}

function isSyncPathAdapter(adapter: unknown): adapter is SyncPathAdapter {
  return !!adapter && typeof (adapter as { getFullPath?: unknown }).getFullPath === "function";
}

/**
 * CLIENT-237: a synchronous counterpart to `saveCanvas`, for exactly one
 * caller — the beforeunload/visibilitychange last-chance flush
 * (`view/unloadFlush.ts`) — which cannot await `saveCanvas`'s own async
 * `vault.modify` and survive the renderer teardown that follows it (a
 * `beforeunload` handler can't block on a Promise; by the time it would
 * resolve, the process may already be gone). Vault's own async write
 * *queue* is what's unsafe here, not the *path* — `FileSystemAdapter.
 * getFullPath` (duck-typed below, not imported as a value, so this file
 * stays free of runtime Obsidian imports per its own top comment) is
 * Obsidian's own official path-resolution API, resolving the exact same
 * absolute path `vault.modify` targets internally; only the final write
 * becomes a synchronous `fs.writeFileSync` instead of queued async I/O.
 * Safe specifically for this one last-chance-before-teardown case: Vault's
 * in-memory cache going briefly stale until Obsidian's own vault-folder
 * file-watcher notices the external change doesn't matter to a renderer
 * that's reloading/closing regardless. Falls back to the normal async
 * `vault.modify` (fire-and-forget — nothing left to usefully await by the
 * time this runs) if the adapter has no `getFullPath` (e.g. a future
 * mobile build, `docs/client/Client.md`'s "mobile optimization" explicitly
 * non-MVP item).
 */
export function saveCanvasSync(app: App, file: TFile, canvas: Canvas): void {
  const relief = canvasToRelief(canvas);
  const json = JSON.stringify(relief, null, 2);
  const adapter: unknown = app.vault.adapter;
  if (isSyncPathAdapter(adapter)) {
    writeFileSync(adapter.getFullPath(file.path), json, "utf8");
    return;
  }
  void app.vault.modify(file, json);
}
