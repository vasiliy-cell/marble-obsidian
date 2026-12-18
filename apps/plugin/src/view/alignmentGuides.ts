// Alignment/snap guides while dragging a Card, Group, or NoteNode
// (project-owner request 2026-12-09, matching native Obsidian Canvas:
// "dragging a node, its edges and center snap to the edges and centers of
// other items on screen, and guide lines show what it lined up with").
// Pure geometry only -- Canvas.tsx owns wiring this into the live drag path
// (`onNodesChange`'s per-frame position echo) and rendering the returned
// guide lines; this module knows nothing about React Flow, the store, or
// screen/flow coordinate conversion (that's canvasAdapter.ts's existing
// `x * viewport.zoom + viewport.pan.x` convention, applied by the caller).
import type { Position, Size } from "@marble/types";

export interface AlignmentBox {
  id: string;
  position: Position;
  size: Size;
}

export interface GuideLine {
  orientation: "vertical" | "horizontal";
  /** Flow-space x (vertical line) or y (horizontal line) the guide sits at. */
  at: number;
  /** Flow-space extent the drawn line segment spans (perpendicular axis). */
  from: number;
  to: number;
}

export interface AlignmentSnapResult {
  /** Flow-space offset to add to the dragged box's raw position so it lands
   * exactly on the matched guide(s) -- `{ x: 0, y: 0 }` when nothing matched
   * on that axis. */
  delta: Position;
  guides: GuideLine[];
}

function edges(box: AlignmentBox): { left: number; right: number; centerX: number; top: number; bottom: number; centerY: number } {
  return {
    left: box.position.x,
    right: box.position.x + box.size.width,
    centerX: box.position.x + box.size.width / 2,
    top: box.position.y,
    bottom: box.position.y + box.size.height,
    centerY: box.position.y + box.size.height / 2,
  };
}

/**
 * Finds the single closest alignment on each axis independently (X and Y
 * snap to different targets freely, same as native Canvas/Figma-style
 * guides) between `dragged`'s current (raw, pre-snap) box and every box in
 * `others`, within `thresholdFlowUnits` of each other. Any one of
 * left/right/center on `dragged` may match any one of left/right/center on
 * an `other` (not just the same edge type) -- this is what makes "place two
 * cards touching side by side" snap, not just "line up their left edges."
 * Ties (multiple equally-close matches) keep whichever was found first;
 * `others` order is the caller's to decide.
 */
export function computeAlignmentSnap(params: {
  dragged: AlignmentBox;
  others: readonly AlignmentBox[];
  thresholdFlowUnits: number;
}): AlignmentSnapResult {
  const { dragged, others, thresholdFlowUnits } = params;
  const draggedEdges = edges(dragged);

  let bestX: { diff: number; guide: GuideLine } | undefined;
  let bestY: { diff: number; guide: GuideLine } | undefined;

  for (const other of others) {
    if (other.id === dragged.id) continue;
    const otherEdges = edges(other);

    for (const draggedX of [draggedEdges.left, draggedEdges.right, draggedEdges.centerX]) {
      for (const otherX of [otherEdges.left, otherEdges.right, otherEdges.centerX]) {
        const diff = otherX - draggedX;
        if (Math.abs(diff) <= thresholdFlowUnits && (!bestX || Math.abs(diff) < Math.abs(bestX.diff))) {
          bestX = {
            diff,
            guide: {
              orientation: "vertical",
              at: otherX,
              from: Math.min(draggedEdges.top, otherEdges.top),
              to: Math.max(draggedEdges.bottom, otherEdges.bottom),
            },
          };
        }
      }
    }

    for (const draggedY of [draggedEdges.top, draggedEdges.bottom, draggedEdges.centerY]) {
      for (const otherY of [otherEdges.top, otherEdges.bottom, otherEdges.centerY]) {
        const diff = otherY - draggedY;
        if (Math.abs(diff) <= thresholdFlowUnits && (!bestY || Math.abs(diff) < Math.abs(bestY.diff))) {
          bestY = {
            diff,
            guide: {
              orientation: "horizontal",
              at: otherY,
              from: Math.min(draggedEdges.left, otherEdges.left),
              to: Math.max(draggedEdges.right, otherEdges.right),
            },
          };
        }
      }
    }
  }

  const guides: GuideLine[] = [];
  if (bestX) guides.push(bestX.guide);
  if (bestY) guides.push(bestY.guide);

  return {
    delta: { x: bestX?.diff ?? 0, y: bestY?.diff ?? 0 },
    guides,
  };
}
