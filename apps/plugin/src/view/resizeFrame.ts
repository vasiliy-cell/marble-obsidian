// Shared by CardNode.tsx and GroupNode.tsx: `@xyflow/react`'s `NodeResizer`
// (CLIENT-049/050) fires `onResizeEnd` once on release with a
// `{ width, height, x, y }` shape — `x`/`y` are the node's new absolute
// position (not a delta), included because dragging a top/left handle moves
// the position to keep the opposite edge/corner fixed, not just the size.
//
// CLIENT-063: the live preview itself (growing the box in the right
// direction *during* the drag, not just once it ends) is React Flow's own
// node wrapper's job — its `NodeResizer`/`ResizeControl` already live-updates
// the node's position/dimensions in its own internal store on every drag
// frame, independent of anything CardNode.tsx/GroupNode.tsx do (see their own
// CLIENT-063 comments). This function only shapes `onResizeEnd`'s params
// into what `resizeCard`/`resizeGroup` (state/actions.ts) expect to commit.
export interface ResizeFrameParams {
  width: number;
  height: number;
  x: number;
  y: number;
}

export function resizeFrameFromParams(params: ResizeFrameParams): {
  size: { width: number; height: number };
  position: { x: number; y: number };
} {
  return {
    size: { width: params.width, height: params.height },
    position: { x: params.x, y: params.y },
  };
}

interface ResizableCard {
  id: string;
  size?: { width: number; height: number };
  position: { x: number; y: number };
}

/**
 * Project-owner request 2026-12-09 (docs/client/Canvas.md, "Input
 * bindings"): resizing a 2+ card multi-selection resizes every selected
 * card together -- mirrors the existing multi-select *move* behavior
 * (CLIENT-051).
 *
 * FIFTH revision, 2026-12-11 -- the first four all tried to model this as
 * "the user drags one *card's own* resize handle, the rest react,"
 * including per-card clamping/chain logic to avoid overlap. A reference
 * recording of real native Obsidian Canvas (the project owner's own "вот
 * так должно выглядеть") showed this was the wrong interaction model
 * *entirely*: native Canvas gives a 2+ selection exactly one resize handle
 * set, on the selection's own bounding box -- not one per card -- and
 * dragging it is a textbook uniform scale (every selected card's position
 * *and* size transformed by the same factor from the opposite, fixed
 * corner/edge of that bounding box). No individual card is ever "the
 * dragged one" with everyone else reacting to it; there's nothing to
 * overlap, since a uniform positive scale from one shared anchor can never
 * make two cards that didn't already overlap cross each other. Canvas.tsx
 * now renders that single handle set (not CardNode.tsx's own per-card
 * `NodeResizer`, suppressed during a 2+ selection) and drives this
 * function directly from the drag; `computeUniformScaleFromHandleDrag`
 * below turns a specific handle + pointer delta into the `anchor`/
 * `scaleX`/`scaleY` this expects.
 *
 * The only remaining guard is `minSize`: the whole group's scale is capped
 * together (not per-card) at whatever factor keeps the *smallest* selected
 * card at or above `minSize` -- so the group stops shrinking as one unit
 * once any member would otherwise go below the floor, the same way a
 * single card's own `NodeResizer` already caps its live drag at its own
 * `minWidth`/`minHeight`.
 */
export function computeUniformGroupResize(params: {
  cards: readonly ResizableCard[];
  selectedCardIds: ReadonlySet<string>;
  anchor: { x: number; y: number };
  scaleX: number;
  scaleY: number;
  minSize: { width: number; height: number };
}): { cardId: string; size: { width: number; height: number }; position: { x: number; y: number } }[] {
  const { cards, selectedCardIds, anchor, minSize } = params;
  const selected = cards.filter((c) => selectedCardIds.has(c.id));
  const footprint = (c: ResizableCard): { width: number; height: number } => ({
    width: c.size?.width ?? minSize.width,
    height: c.size?.height ?? minSize.height,
  });
  const minRatioX = selected.reduce((max, c) => Math.max(max, minSize.width / footprint(c).width), 0);
  const minRatioY = selected.reduce((max, c) => Math.max(max, minSize.height / footprint(c).height), 0);
  const scaleX = Math.max(params.scaleX, minRatioX);
  const scaleY = Math.max(params.scaleY, minRatioY);

  return selected.map((c) => {
    const f = footprint(c);
    return {
      cardId: c.id,
      size: { width: f.width * scaleX, height: f.height * scaleY },
      position: {
        x: anchor.x + (c.position.x - anchor.x) * scaleX,
        y: anchor.y + (c.position.y - anchor.y) * scaleY,
      },
    };
  });
}

export type GroupResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/**
 * Turns a specific handle on the selection's bounding-box resize overlay
 * (Canvas.tsx) plus how far the pointer has moved (already converted to
 * flow units, i.e. divided by the current zoom) into the `anchor`/
 * `scaleX`/`scaleY` `computeUniformGroupResize` expects -- matching single-
 * card `NodeResizer` semantics: a corner handle scales both axes, an edge
 * handle (n/s/e/w) scales only the one axis it's on, anchored at the
 * opposite, untouched corner/edge. A small positive floor on each scale
 * (rather than letting it go to 0 or negative) just prevents the live
 * bounding box from inverting mid-drag -- `computeUniformGroupResize`'s
 * own `minSize` floor is what actually governs the real lower bound.
 */
export function computeUniformScaleFromHandleDrag(
  handle: GroupResizeHandle,
  startBounds: { x: number; y: number; width: number; height: number },
  deltaX: number,
  deltaY: number,
): { anchor: { x: number; y: number }; scaleX: number; scaleY: number } {
  const left = startBounds.x;
  const top = startBounds.y;
  const right = startBounds.x + startBounds.width;
  const bottom = startBounds.y + startBounds.height;
  const controlsLeft = handle === "nw" || handle === "w" || handle === "sw";
  const controlsRight = handle === "ne" || handle === "e" || handle === "se";
  const controlsTop = handle === "nw" || handle === "n" || handle === "ne";
  const controlsBottom = handle === "sw" || handle === "s" || handle === "se";

  let anchorX = right;
  let scaleX = 1;
  if (controlsLeft) {
    scaleX = (left + deltaX - right) / (left - right);
  } else if (controlsRight) {
    anchorX = left;
    scaleX = (right + deltaX - left) / (right - left);
  }

  let anchorY = bottom;
  let scaleY = 1;
  if (controlsTop) {
    scaleY = (top + deltaY - bottom) / (top - bottom);
  } else if (controlsBottom) {
    anchorY = top;
    scaleY = (bottom + deltaY - top) / (bottom - top);
  }

  return { anchor: { x: anchorX, y: anchorY }, scaleX: Math.max(scaleX, 0.01), scaleY: Math.max(scaleY, 0.01) };
}
