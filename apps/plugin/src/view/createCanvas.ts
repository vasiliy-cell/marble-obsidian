// "Create new canvas" (CLIENT-029): builds a fresh `.relief` file and opens
// it in the Canvas view. Entry points live in main.ts (file-explorer
// context menu + left ribbon, docs/client/Client.md: "open .relief files");
// this module holds the testable logic behind them.
import type { App, TFolder } from "obsidian";
import { createEmptyCanvas } from "../state/actions.js";
import { createCanvas as createCanvasFile } from "../services/canvasService.js";
import { activateCanvasView } from "./activateCanvasView.js";

const DEFAULT_TITLE = "Untitled";
const ROOT_PATH = "/";

/**
 * Picks a `.relief` path inside `folderPath` that doesn't collide with an
 * existing Vault file, mirroring Obsidian's own "New note" naming
 * (`Untitled.relief`, `Untitled 1.relief`, ...).
 */
export function findAvailableCanvasPath(app: App, folderPath: string): string {
  const prefix = folderPath ? `${folderPath}/` : "";
  let candidate = `${prefix}${DEFAULT_TITLE}.relief`;
  for (let suffix = 1; app.vault.getAbstractFileByPath(candidate); suffix++) {
    candidate = `${prefix}${DEFAULT_TITLE} ${suffix}.relief`;
  }
  return candidate;
}

/**
 * Creates a new empty `.relief` file — inside `folder`, or at the Vault
 * root when omitted (the ribbon entry point has no folder context) — and
 * opens it in the Canvas view (acceptance: "The new file opens in the
 * canvas view").
 */
export async function createNewCanvas(app: App, folder?: TFolder): Promise<void> {
  const folderPath = folder && folder.path !== ROOT_PATH ? folder.path : "";
  const path = findAvailableCanvasPath(app, folderPath);
  const canvas = createEmptyCanvas(DEFAULT_TITLE);
  const file = await createCanvasFile(app, path, canvas);
  await activateCanvasView(app, file);
}
