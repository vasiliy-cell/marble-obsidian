// Live-testing report 2026-12-24: the same `.relief` file was open in two
// leaves/tabs at once, and pressing Accept in one wiped the other's real
// content -- `state/autosave.ts`'s full-file overwrite (and
// storage/reliefFile.ts's `persistCanvas`) has no read-before-write/
// conflict check, so each tab's own debounced/30s-safety-net flush can
// clobber whatever the other tab already wrote with its own stale in-memory
// snapshot. This can't be prevented from inside one FileView -- Obsidian
// opens a new leaf/split for a file generically (native "open in new tab"/
// "split right", the quick switcher, etc.), never through any hook a single
// View can intercept or refuse. The sanctioned mitigation is a loud,
// impossible-to-miss warning instead of silent data loss; true conflict
// resolution (merge, lock, or refuse-to-open) is a separate, not-yet-scoped
// follow-up.
import type { App, WorkspaceLeaf } from "obsidian";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/** Other open leaves (besides `currentLeaf`) already showing the exact same
 * `.relief` file at `filePath`. Structural check on `leaf.view`'s own `file`
 * field (not `instanceof CanvasView`) so this stays resolvable under vitest
 * without a real Obsidian runtime, matching this codebase's established
 * convention elsewhere (e.g. `canvasFileEvents.ts`'s `isReliefFile`). */
export function findOtherLeavesWithSameFile(app: App, currentLeaf: WorkspaceLeaf, filePath: string): WorkspaceLeaf[] {
  return app.workspace.getLeavesOfType(VIEW_TYPE_CANVAS).filter((leaf) => {
    if (leaf === currentLeaf) return false;
    const view = leaf.view as { file?: { path?: string } };
    return view.file?.path === filePath;
  });
}
