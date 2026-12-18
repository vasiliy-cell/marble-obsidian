// Extracted from main.ts so the ribbon icon / command callback (INFRA-011)
// is testable without instantiating a real Obsidian Plugin/Workspace at
// runtime (docs/client/Client.md: "Plugin" layer stays tiny, no business
// logic — this is the one bit of leaf-selection logic behind that glue).
import type { App, TFile } from "obsidian";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/**
 * Reveals the single Marble canvas leaf (MVP v1 has no multi-canvas UI yet —
 * docs/client/Client.md, "Future extensions": "Multiple canvases" is future
 * work), creating one if none is open. When `file` is given (CLIENT-029:
 * "the new file opens in the canvas view"), it's passed as the leaf's view
 * state so CanvasView loads that `.relief` file — on a fresh leaf or by
 * replacing whatever the existing leaf was showing.
 */
export async function activateCanvasView(app: App, file?: TFile): Promise<void> {
  const existing = app.workspace.getLeavesOfType(VIEW_TYPE_CANVAS);
  const leaf = existing[0] ?? app.workspace.getLeaf(true);

  if (existing.length === 0 || file) {
    await leaf.setViewState({
      type: VIEW_TYPE_CANVAS,
      active: true,
      ...(file ? { state: { file: file.path } } : {}),
    });
  }
  await app.workspace.revealLeaf(leaf);
}
