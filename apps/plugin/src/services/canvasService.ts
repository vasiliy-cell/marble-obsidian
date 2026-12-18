// Storage-layer service: the only sanctioned caller of storage/reliefFile.ts
// (Vault I/O) from Application State actions (docs/client/Client.md layers:
// React -> Application State -> ... -> Storage; "Never calls SQLite or the
// backend directly; everything goes through services"). Components and
// store actions call this module — never storage/reliefFile.ts or the Vault
// API directly.
import type { App, TFile } from "obsidian";
import type { Canvas } from "@marble/types";
import { createCanvasFile, loadCanvas, saveCanvas, saveCanvasSync, type LoadedCanvas } from "../storage/reliefFile.js";

export type { LoadedCanvas };

export async function fetchCanvas(app: App, file: TFile): Promise<LoadedCanvas> {
  return loadCanvas(app, file);
}

export async function persistCanvas(app: App, file: TFile, canvas: Canvas): Promise<void> {
  return saveCanvas(app, file, canvas);
}

/** CLIENT-237: synchronous counterpart to `persistCanvas`, for the
 * beforeunload last-chance flush only — see `storage/reliefFile.ts`'s
 * `saveCanvasSync` for why this needs to bypass the normal async path. */
export function persistCanvasSync(app: App, file: TFile, canvas: Canvas): void {
  saveCanvasSync(app, file, canvas);
}

export async function createCanvas(app: App, path: string, canvas: Canvas): Promise<TFile> {
  return createCanvasFile(app, path, canvas);
}
