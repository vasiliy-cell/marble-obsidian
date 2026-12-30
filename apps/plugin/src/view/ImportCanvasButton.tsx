// Import-an-Obsidian-Canvas call to action (CLIENT-256, docs/client/
// Canvas.md "Importing an Obsidian Canvas"): offered on a brand-new, truly
// empty Canvas (no cards, groups, or notes yet) as an alternative starting
// point to asking Chat to generate one from scratch. Renders nothing once
// the Canvas has any content, same "only while the Canvas needs a visible
// nudge" convention StartReviewButton.tsx's own sibling (the retired
// GenerateMapButton) used to follow — and renders nothing at all outside a
// real Obsidian environment (no vault to pick a `.canvas` file from), same
// guard ContextMenu.tsx's "Add note from vault" item already applies.
//
// CLIENT-263 (live-testing report 2026-12-30, screenshot: the bottom-left
// zoom-in/zoom-out/fit-view stack partly covered by this button on a new
// Canvas): originally sat at `bottom: 8, left: 8`, the exact corner React
// Flow's own `<Controls>` occupies (`Canvas.tsx`'s `CONTROLS_MARGIN`) --
// confirmed live via chrome-devtools-mcp that the two rects genuinely
// overlap. Moved to `top: 48, left: 8` instead: the literal slot
// GenerateMapButton used to hold directly below StartReviewButton's own
// fixed `top: 8` (see that file's own CLIENT-098/CLIENT-250 history) before
// CLIENT-250 removed it entirely — already a vacant, purpose-built "second
// action button in this stack" position, not a new ad-hoc coordinate.
import { useAppState, useAppStore, useOptionalObsidian } from "../state/context.js";
import { ImportCanvasModal } from "./ImportCanvasModal.js";

export function ImportCanvasButton(): React.JSX.Element | null {
  const store = useAppStore();
  const obsidian = useOptionalObsidian();
  const canvas = useAppState((state) => state.canvas);

  const isEmpty = canvas && canvas.cards.length === 0 && canvas.groups.length === 0 && canvas.notes.length === 0;
  if (!isEmpty || !obsidian) return null;

  return (
    <button
      type="button"
      className="marble-button marble-import-canvas-button marble-canvas-action-button"
      style={{ position: "absolute", top: 48, left: 8, zIndex: 10 }}
      onClick={() => new ImportCanvasModal(obsidian.app, obsidian.plugin, store).open()}
    >
      Import Obsidian Canvas
    </button>
  );
}
