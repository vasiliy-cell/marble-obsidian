import { describe, expect, it } from "vitest";
import { computeUniformGroupResize, computeUniformScaleFromHandleDrag, resizeFrameFromParams } from "./resizeFrame.js";

const MIN_SIZE = { width: 240, height: 120 };

// CLIENT-063 (docs/client/Canvas.md: "dragging a top or left handle grows/
// shrinks the card in that direction ... never the reverse"). CardNode.tsx
// and GroupNode.tsx both route `NodeResizer`'s `onResizeEnd` (commit) through
// this one function — the live preview itself is React Flow's own node
// wrapper's job (see CardNode.tsx/GroupNode.tsx's own CLIENT-063 comments for
// why these components stopped separately re-deriving it in local state: a
// prior version doing so double-applied the drag offset on top of the
// wrapper's own live-updated position, which is what actually caused the
// reported resize-flip regression). A genuine d3-drag pointer sequence isn't
// reliably simulatable in jsdom (see Canvas.test.tsx's "resize handles
// (CLIENT-049)" describe, which documents the same limitation for the
// resize-then-persist behavior this builds on), so this is "the clearest
// test this tooling supports" for the commit shape itself.
describe("resizeFrameFromParams (CLIENT-063)", () => {
  it("derives a { size, position } shape directly from NodeResizer's onResizeEnd params", () => {
    const params = { width: 300, height: 150, x: 40, y: 20 };

    const frame = resizeFrameFromParams(params);

    expect(frame).toEqual({
      size: { width: 300, height: 150 },
      position: { x: 40, y: 20 },
    });
  });

  // Dragging a top-left corner: NodeResizer reports a smaller x/y (the box's
  // new top-left corner moved up/left) alongside a larger width/height (the
  // box grew) — this proves the derived `position` moves in the same
  // direction its `size` grows, rather than staying pinned at the original
  // top-left corner.
  it("moves position up/left exactly when size grows, for a simulated top-left-handle drag", () => {
    const before = { width: 200, height: 100, x: 50, y: 50 };
    const afterDraggingTopLeftOutward = { width: 260, height: 160, x: 20, y: 20 };

    const beforeFrame = resizeFrameFromParams(before);
    const afterFrame = resizeFrameFromParams(afterDraggingTopLeftOutward);

    expect(afterFrame.size.width).toBeGreaterThan(beforeFrame.size.width);
    expect(afterFrame.size.height).toBeGreaterThan(beforeFrame.size.height);
    expect(afterFrame.position.x).toBeLessThan(beforeFrame.position.x);
    expect(afterFrame.position.y).toBeLessThan(beforeFrame.position.y);
  });
});

// Project-owner report 2026-12-11: a reference recording of real native
// Obsidian Canvas showed a 2+ card selection gets exactly one resize handle
// set, on the selection's own bounding box, and dragging it uniformly scales
// every selected card's position *and* size from the opposite corner/edge --
// not the "one card dragged, siblings react" model four prior revisions of
// this file tried (see git history / docs/client/Canvas.md's own "Resize a
// multi-selection" entry for that whole saga). This describe block replaces
// all of those tests with ones for the actual native-matching model.
describe("computeUniformGroupResize (multi-select resize, 2026-12-11 rewrite to match native Obsidian Canvas)", () => {
  it("scales every selected card's position and size by the same factor from a fixed anchor", () => {
    const cards = [
      { id: "card-1", size: { width: 100, height: 50 }, position: { x: 0, y: 0 } },
      { id: "card-2", size: { width: 50, height: 50 }, position: { x: 200, y: 100 } },
    ];

    const resizes = computeUniformGroupResize({
      cards,
      selectedCardIds: new Set(["card-1", "card-2"]),
      anchor: { x: 0, y: 0 }, // top-left corner, e.g. a bottom-right-handle drag
      scaleX: 2,
      scaleY: 2,
      minSize: { width: 10, height: 10 },
    });

    expect(resizes).toEqual(
      expect.arrayContaining([
        { cardId: "card-1", size: { width: 200, height: 100 }, position: { x: 0, y: 0 } },
        { cardId: "card-2", size: { width: 100, height: 100 }, position: { x: 400, y: 200 } },
      ]),
    );
  });

  // The gap between any two selected cards scales by the exact same factor
  // as everything else -- a direct consequence of scaling every position
  // from one shared anchor, which is also why this can never produce an
  // overlap that didn't already exist (an order-preserving affine map).
  it("scales the gap between two cards by the same factor as their sizes", () => {
    const cards = [
      { id: "card-1", size: { width: 100, height: 50 }, position: { x: 0, y: 0 } },
      { id: "card-2", size: { width: 100, height: 50 }, position: { x: 200, y: 0 } }, // gap = 100
    ];

    const resizes = computeUniformGroupResize({
      cards,
      selectedCardIds: new Set(["card-1", "card-2"]),
      anchor: { x: 0, y: 0 },
      scaleX: 3,
      scaleY: 1,
      minSize: { width: 10, height: 10 },
    });

    const card1 = resizes.find((r) => r.cardId === "card-1")!;
    const card2 = resizes.find((r) => r.cardId === "card-2")!;
    const newGap = card2.position.x - (card1.position.x + card1.size.width);
    expect(newGap).toBe(300); // old gap (100) * scaleX (3)
  });

  it("shrinks every selected card together toward the anchor", () => {
    const cards = [
      { id: "card-1", size: { width: 200, height: 100 }, position: { x: 0, y: 0 } },
      { id: "card-2", size: { width: 200, height: 100 }, position: { x: 400, y: 0 } },
    ];

    const resizes = computeUniformGroupResize({
      cards,
      selectedCardIds: new Set(["card-1", "card-2"]),
      anchor: { x: 0, y: 0 },
      scaleX: 0.5,
      scaleY: 0.5,
      minSize: { width: 10, height: 10 },
    });

    const card2 = resizes.find((r) => r.cardId === "card-2")!;
    expect(card2.size).toEqual({ width: 100, height: 50 });
    expect(card2.position).toEqual({ x: 200, y: 0 });
  });

  // Matches a single card's own `NodeResizer`: the live drag itself is
  // capped at `minWidth`/`minHeight`, not just the committed result. Here
  // the whole *group's* scale is capped together, as one unit, the instant
  // the smallest selected card would otherwise cross its own floor -- not
  // per-card independently (which would break the "every card scales by the
  // same factor" guarantee the moment one member is smaller than the rest).
  it("caps the whole group's scale together once the smallest card would go below minSize", () => {
    const cards = [
      { id: "card-1", size: { width: 500, height: 300 }, position: { x: 0, y: 0 } },
      { id: "card-2", size: { width: 250, height: 130 }, position: { x: 500, y: 0 } }, // the smaller one
    ];

    const resizes = computeUniformGroupResize({
      cards,
      selectedCardIds: new Set(["card-1", "card-2"]),
      anchor: { x: 0, y: 0 },
      scaleX: 0.04, // would shrink card-2 to width 10, well below minSize
      scaleY: 0.04,
      minSize: MIN_SIZE,
    });

    const card1 = resizes.find((r) => r.cardId === "card-1")!;
    const card2 = resizes.find((r) => r.cardId === "card-2")!;
    // card-2 (the binding constraint) lands exactly at minSize...
    expect(card2.size).toEqual(MIN_SIZE);
    // ...and card-1 is capped at the *same* effective scale (minSize.width /
    // 250 = 0.96), not independently clamped to its own floor -- it stays
    // much bigger than its own minSize, proportionally matching card-2.
    expect(card1.size.width).toBeCloseTo(500 * (MIN_SIZE.width / 250));
    expect(card1.size.height).toBeCloseTo(300 * (MIN_SIZE.height / 130));
  });

  it("falls back to minSize as a card's own footprint when it has no stored size yet", () => {
    const cards = [
      { id: "card-1", position: { x: 0, y: 0 } }, // no `size`
      { id: "card-2", size: { width: 240, height: 120 }, position: { x: 500, y: 0 } },
    ];

    const resizes = computeUniformGroupResize({
      cards,
      selectedCardIds: new Set(["card-1", "card-2"]),
      anchor: { x: 0, y: 0 },
      scaleX: 2,
      scaleY: 2,
      minSize: MIN_SIZE,
    });

    const card1 = resizes.find((r) => r.cardId === "card-1")!;
    expect(card1.size).toEqual({ width: 480, height: 240 }); // MIN_SIZE * 2
  });

  it("omits a selected id that no longer has a matching card", () => {
    const cards = [{ id: "card-1", size: { width: 240, height: 120 }, position: { x: 0, y: 0 } }];

    const resizes = computeUniformGroupResize({
      cards,
      selectedCardIds: new Set(["card-1", "card-missing"]),
      anchor: { x: 0, y: 0 },
      scaleX: 1.5,
      scaleY: 1.5,
      minSize: MIN_SIZE,
    });

    expect(resizes).toEqual([{ cardId: "card-1", size: { width: 360, height: 180 }, position: { x: 0, y: 0 } }]);
  });
});

// The glue between Canvas.tsx's bounding-box handle overlay (a plain
// pointer-drag div, not a React Flow `NodeResizer`, so not reproducible via
// a simulated gesture in this repo's jsdom harness -- same limitation
// Canvas.test.tsx's own "resize handles (CLIENT-049)" describe documents)
// and `computeUniformGroupResize` above: given which handle was grabbed and
// how far the pointer has moved (in flow units), this derives the anchor and
// per-axis scale factor.
describe("computeUniformScaleFromHandleDrag", () => {
  const bounds = { x: 0, y: 0, width: 200, height: 100 };

  it("se (bottom-right corner): anchors at the top-left, scales both axes", () => {
    const result = computeUniformScaleFromHandleDrag("se", bounds, 200, 100);
    expect(result).toEqual({ anchor: { x: 0, y: 0 }, scaleX: 2, scaleY: 2 });
  });

  it("nw (top-left corner): anchors at the bottom-right, scales both axes in the opposite screen direction", () => {
    // Dragging the top-left handle outward (up/left) means a *negative*
    // pointer delta grows the box -- matching a single card's own
    // top-left-handle NodeResizer behavior (CLIENT-063 above).
    const result = computeUniformScaleFromHandleDrag("nw", bounds, -200, -100);
    expect(result).toEqual({ anchor: { x: 200, y: 100 }, scaleX: 2, scaleY: 2 });
  });

  it("e (right edge): scales only X, Y untouched", () => {
    const result = computeUniformScaleFromHandleDrag("e", bounds, 200, 9999);
    expect(result.anchor.x).toBe(0);
    expect(result.scaleX).toBe(2);
    expect(result.scaleY).toBe(1);
  });

  it("s (bottom edge): scales only Y, X untouched", () => {
    const result = computeUniformScaleFromHandleDrag("s", bounds, 9999, 100);
    expect(result.anchor.y).toBe(0);
    expect(result.scaleY).toBe(2);
    expect(result.scaleX).toBe(1);
  });

  it("w (left edge): anchors at the right edge, scales only X", () => {
    const result = computeUniformScaleFromHandleDrag("w", bounds, -100, 9999);
    expect(result.anchor.x).toBe(200);
    expect(result.scaleX).toBeCloseTo(1.5);
    expect(result.scaleY).toBe(1);
  });

  it("never lets the scale go to zero or negative, even for a drag that would invert the box", () => {
    const result = computeUniformScaleFromHandleDrag("se", bounds, -10000, -10000);
    expect(result.scaleX).toBeGreaterThan(0);
    expect(result.scaleY).toBeGreaterThan(0);
  });
});
