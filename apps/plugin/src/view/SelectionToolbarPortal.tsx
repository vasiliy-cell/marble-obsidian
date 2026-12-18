// Portal target for SelectionToolbar (CLIENT-100, docs/client/Canvas.md,
// "Selection toolbars": the toolbar and its submenus must render "at the
// highest z-index in the view ... above every other floating element (other
// panels, banners, anything) with no exception"). A CSS `z-index` on a
// descendant of `.react-flow__viewport` can never achieve that: React Flow's
// own `transform` on that pane creates a new CSS stacking context (per spec,
// confirmed against @xyflow/react's shipped `base.css`), so no descendant
// z-index -- however high -- can paint above a sibling *outside* that
// context (Chat/Sources, the Canvas-level overlay buttons in AppLayout.tsx).
//
// Canvas.tsx already has a working escape hatch for exactly this problem --
// its own right-click context menu and multi-select Group button are both
// plain siblings rendered *after* `</ReactFlow>`, hand-projecting screen
// coordinates instead of relying on ambient CSS positioning inside the
// viewport. This context lets every `SelectionToolbar` consumer (nested deep
// inside `<ReactFlow>`'s node/edge tree) reach that same escape-hatch
// sibling via `createPortal`, without each of Card/Edge/Group/Review's own
// toolbar hosts needing to duplicate the plumbing. Canvas.tsx mounts the
// actual DOM node (a sibling of `<ReactFlow>`, itself never wrapped in a
// transform/z-index-bearing ancestor up through AppLayout.tsx, so this node's
// own z-index compares directly against Chat/Sources and every Canvas-level
// overlay button in one flattened stacking context) and provides it here;
// `useSelectionToolbarPortalNode` is what `SelectionToolbar.tsx` reads.
import { createContext, useContext } from "react";

export const SelectionToolbarPortalContext = createContext<HTMLElement | null>(null);

export function useSelectionToolbarPortalNode(): HTMLElement | null {
  return useContext(SelectionToolbarPortalContext);
}
