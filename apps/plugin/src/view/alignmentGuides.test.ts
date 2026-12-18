import { describe, expect, it } from "vitest";
import { computeAlignmentSnap } from "./alignmentGuides.js";

describe("computeAlignmentSnap (alignment/snap guides, project-owner request 2026-12-09)", () => {
  it("snaps to a matching left edge within threshold and draws a vertical guide", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 103, y: 500 }, size: { width: 240, height: 120 } },
      others: [{ id: "b", position: { x: 100, y: 0 }, size: { width: 240, height: 120 } }],
      thresholdFlowUnits: 8,
    });

    expect(result.delta).toEqual({ x: -3, y: 0 });
    expect(result.guides).toEqual([{ orientation: "vertical", at: 100, from: 0, to: 620 }]);
  });

  it("snaps one card's right edge to another's left edge (placed touching side by side)", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 495, y: 0 }, size: { width: 240, height: 120 } },
      others: [{ id: "b", position: { x: 740, y: 0 }, size: { width: 240, height: 120 } }],
      thresholdFlowUnits: 8,
    });

    // dragged's right edge (495+240=735) should snap to b's left edge (740).
    expect(result.delta.x).toBe(5);
  });

  it("snaps centers to each other (centered alignment)", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 0, y: 0 }, size: { width: 200, height: 100 } }, // centerX 100
      others: [{ id: "b", position: { x: 90, y: 300 }, size: { width: 20, height: 20 } }], // centerX 100
      thresholdFlowUnits: 8,
    });

    expect(result.delta.x).toBe(0);
    expect(result.guides.find((g) => g.orientation === "vertical")?.at).toBe(100);
  });

  it("snaps X and Y independently to two different targets at once", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 103, y: 202 }, size: { width: 240, height: 120 } },
      others: [
        { id: "b", position: { x: 100, y: 900 }, size: { width: 240, height: 120 } }, // left edge 100
        { id: "c", position: { x: -900, y: 200 }, size: { width: 240, height: 120 } }, // top edge 200
      ],
      thresholdFlowUnits: 8,
    });

    expect(result.delta).toEqual({ x: -3, y: -2 });
    expect(result.guides).toHaveLength(2);
  });

  it("does nothing beyond the threshold", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 150, y: 0 }, size: { width: 240, height: 120 } },
      // Deliberately far apart on Y too (not just X) so neither axis has a
      // coincidental near-match of its own.
      others: [{ id: "b", position: { x: 100, y: 5000 }, size: { width: 240, height: 120 } }],
      thresholdFlowUnits: 8,
    });

    expect(result.delta).toEqual({ x: 0, y: 0 });
    expect(result.guides).toEqual([]);
  });

  it("ignores a box sharing the dragged box's own id (never snaps to itself)", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 100, y: 100 }, size: { width: 240, height: 120 } },
      others: [{ id: "a", position: { x: 100, y: 100 }, size: { width: 240, height: 120 } }],
      thresholdFlowUnits: 8,
    });

    expect(result.delta).toEqual({ x: 0, y: 0 });
    expect(result.guides).toEqual([]);
  });

  it("picks the closest match when multiple targets are within threshold", () => {
    const result = computeAlignmentSnap({
      dragged: { id: "a", position: { x: 105, y: 0 }, size: { width: 240, height: 120 } },
      // Large widths keep each one's own right edge/center far outside the
      // threshold, so only the left-left comparison is ever in range for
      // either -- isolates "closest wins" from the cross-edge-type matching
      // the other tests above exercise. Y kept far apart from both.
      others: [
        { id: "b", position: { x: 100, y: 5000 }, size: { width: 1000, height: 10 } }, // left diff -5
        { id: "c", position: { x: 107, y: 9000 }, size: { width: 1000, height: 10 } }, // left diff 2, closer
      ],
      thresholdFlowUnits: 8,
    });

    expect(result.delta.x).toBe(2);
  });
});
