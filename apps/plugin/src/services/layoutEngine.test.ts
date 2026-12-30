import { describe, expect, it } from "vitest";
import type { Canvas, Card, Edge, Group } from "@marble/types";
import { MAX_CARD_WIDTH, MAX_CARD_HEIGHT } from "@marble/shared";
import { computeAutoLayout } from "./layoutEngine.js";

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "Card",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function edgeFixture(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "edge-1",
    fromId: "card-1",
    toId: "card-2",
    type: "RELATED_TO",
    createdAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function groupFixture(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Group",
    color: "#fff",
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
    cardIds: [],
    createdAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function canvasFixture(overrides: Partial<Canvas> = {}): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const CARD_WIDTH = 240;
const CARD_HEIGHT = 120;

function overlaps(a: Card, b: Card): boolean {
  const aRight = a.position.x + CARD_WIDTH;
  const aBottom = a.position.y + CARD_HEIGHT;
  const bRight = b.position.x + CARD_WIDTH;
  const bBottom = b.position.y + CARD_HEIGHT;
  return a.position.x < bRight && aRight > b.position.x && a.position.y < bBottom && aBottom > b.position.y;
}

/** Same as `overlaps` above, but reads each Card's own real footprint
 * (CLIENT-049's `size`, falling back to the fixed assumed one) instead of
 * always assuming the fixed default — used by the CLIENT-056 tests below,
 * where a resized Card's real footprint is exactly what's under test. */
function overlapsFootprint(a: Card, b: Card): boolean {
  const aWidth = a.size?.width ?? CARD_WIDTH;
  const aHeight = a.size?.height ?? CARD_HEIGHT;
  const bWidth = b.size?.width ?? CARD_WIDTH;
  const bHeight = b.size?.height ?? CARD_HEIGHT;
  const aRight = a.position.x + aWidth;
  const aBottom = a.position.y + aHeight;
  const bRight = b.position.x + bWidth;
  const bBottom = b.position.y + bHeight;
  return a.position.x < bRight && aRight > b.position.x && a.position.y < bBottom && aBottom > b.position.y;
}

describe("computeAutoLayout", () => {
  it("is a no-op on an empty canvas", async () => {
    const canvas = canvasFixture();
    const result = await computeAutoLayout(canvas);
    expect(result).toBe(canvas);
  });

  it("produces no overlapping cards for a set of ungrouped, unconnected cards", async () => {
    const cards = Array.from({ length: 6 }, (_, i) =>
      cardFixture({ id: `card-${i}`, position: { x: 0, y: 0 } }),
    );
    const canvas = canvasFixture({ cards });

    const result = await computeAutoLayout(canvas);

    for (let i = 0; i < result.cards.length; i++) {
      for (let j = i + 1; j < result.cards.length; j++) {
        expect(overlaps(result.cards[i], result.cards[j])).toBe(false);
      }
    }
  });

  it("produces no overlapping cards when cards are connected by edges", async () => {
    const cards = [
      cardFixture({ id: "card-1", position: { x: 5, y: 5 } }),
      cardFixture({ id: "card-2", position: { x: 5, y: 5 } }),
      cardFixture({ id: "card-3", position: { x: 5, y: 5 } }),
    ];
    const edges = [
      edgeFixture({ id: "edge-1", fromId: "card-1", toId: "card-2" }),
      edgeFixture({ id: "edge-2", fromId: "card-2", toId: "card-3" }),
    ];
    const canvas = canvasFixture({ cards, edges });

    const result = await computeAutoLayout(canvas);

    expect(overlaps(result.cards[0], result.cards[1])).toBe(false);
    expect(overlaps(result.cards[1], result.cards[2])).toBe(false);
    expect(overlaps(result.cards[0], result.cards[2])).toBe(false);
  });

  it("clusters cards in the same group within that group's laid-out bounds, separate from ungrouped cards", async () => {
    const groupedCards = [
      cardFixture({ id: "g-card-1", groupId: "group-1", position: { x: 0, y: 0 } }),
      cardFixture({ id: "g-card-2", groupId: "group-1", position: { x: 0, y: 0 } }),
    ];
    const outsideCard = cardFixture({ id: "outside-card", position: { x: 0, y: 0 } });
    const group = groupFixture({ id: "group-1", cardIds: ["g-card-1", "g-card-2"] });
    const canvas = canvasFixture({ cards: [...groupedCards, outsideCard], groups: [group] });

    const result = await computeAutoLayout(canvas);

    const resultGroup = result.groups.find((g) => g.id === "group-1")!;
    const gCard1 = result.cards.find((c) => c.id === "g-card-1")!;
    const gCard2 = result.cards.find((c) => c.id === "g-card-2")!;
    const outside = result.cards.find((c) => c.id === "outside-card")!;

    const withinGroupBounds = (card: Card) =>
      card.position.x >= resultGroup.position.x &&
      card.position.y >= resultGroup.position.y &&
      card.position.x + CARD_WIDTH <= resultGroup.position.x + resultGroup.size.width &&
      card.position.y + CARD_HEIGHT <= resultGroup.position.y + resultGroup.size.height;

    expect(withinGroupBounds(gCard1)).toBe(true);
    expect(withinGroupBounds(gCard2)).toBe(true);
    expect(withinGroupBounds(outside)).toBe(false);
    expect(overlaps(gCard1, gCard2)).toBe(false);
  });

  it("treats a card whose groupId points at a nonexistent group as ungrouped, without crashing", async () => {
    const cards = [cardFixture({ id: "card-1", groupId: "missing-group" })];
    const canvas = canvasFixture({ cards });

    const result = await computeAutoLayout(canvas);

    expect(result.cards).toHaveLength(1);
    expect(Number.isFinite(result.cards[0].position.x)).toBe(true);
    expect(Number.isFinite(result.cards[0].position.y)).toBe(true);
  });

  // Live-testing report 2026-12-13: the AI generated a PART_OF edge from a
  // card straight to a Group's own id (instead of calling update_card with
  // changes.groupId, the only documented membership mechanism) -- the Group
  // ended up with zero real members, got excluded from the elk graph by
  // `memberIdsByGroup` above, and the dangling edge then crashed elk's JSON
  // import entirely (`Referenced shape does not exist`), aborting layout for
  // the WHOLE canvas and leaving every card on its raw pre-layout position.
  it("drops an edge that targets an empty group's id instead of crashing the whole layout", async () => {
    const cards = [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })];
    const group = groupFixture({ id: "group-1", cardIds: [] });
    const edges = [edgeFixture({ id: "edge-1", fromId: "card-1", toId: "group-1" })];
    const canvas = canvasFixture({ cards, edges, groups: [group] });

    const result = await computeAutoLayout(canvas);

    expect(result.cards).toHaveLength(2);
    for (const card of result.cards) {
      expect(Number.isFinite(card.position.x)).toBe(true);
      expect(Number.isFinite(card.position.y)).toBe(true);
    }
  });

  it("leaves an empty group's stored position/size untouched (canvasAdapter's render-time fallback)", async () => {
    const group = groupFixture({ id: "group-1", cardIds: [], position: { x: 42, y: 42 } });
    const canvas = canvasFixture({ cards: [cardFixture()], groups: [group] });

    const result = await computeAutoLayout(canvas);

    expect(result.groups[0].position).toEqual({ x: 42, y: 42 });
  });

  // CLIENT-056: elk graph nodes used to be sized with the fixed 240x120
  // assumed footprint regardless of a Card's real `size` (CLIENT-049) — a
  // resized Card could end up overlapping a neighbor that elk only spaced
  // apart assuming the smaller default footprint.
  it("produces no overlapping cards (by real footprint) when a resized card is laid out among default-size cards (CLIENT-056)", async () => {
    const cards = [
      cardFixture({ id: "card-1", position: { x: 5, y: 5 }, size: { width: 600, height: 500 } }),
      cardFixture({ id: "card-2", position: { x: 5, y: 5 } }),
      cardFixture({ id: "card-3", position: { x: 5, y: 5 } }),
    ];
    const canvas = canvasFixture({ cards });

    const result = await computeAutoLayout(canvas);

    for (let i = 0; i < result.cards.length; i++) {
      for (let j = i + 1; j < result.cards.length; j++) {
        expect(overlapsFootprint(result.cards[i], result.cards[j])).toBe(false);
      }
    }
  });

  it("sizes a Group's laid-out bounds around a resized member Card's real footprint, not the fixed assumed one (CLIENT-056)", async () => {
    const cards = [
      cardFixture({ id: "g-card-1", groupId: "group-1", position: { x: 0, y: 0 }, size: { width: 600, height: 500 } }),
    ];
    const group = groupFixture({ id: "group-1", cardIds: ["g-card-1"] });
    const canvas = canvasFixture({ cards, groups: [group] });

    const result = await computeAutoLayout(canvas);

    const resultGroup = result.groups.find((g) => g.id === "group-1")!;
    const member = result.cards.find((c) => c.id === "g-card-1")!;
    expect(member.position.x + 600).toBeLessThanOrEqual(resultGroup.position.x + resultGroup.size.width);
    expect(member.position.y + 500).toBeLessThanOrEqual(resultGroup.position.y + resultGroup.size.height);
  });

  // CLIENT-156 (docs/client/Canvas.md, "Auto-layout (AI-generated cards)"):
  // a generated Card's content-fit `size` (services/pendingCanvas.ts's
  // `applyCreateCard`) is just another real `size` by the time it reaches
  // the elkjs pass — this proves cards sized up near the new content-fit
  // maximum still get spaced apart correctly among default-size neighbors.
  it("produces no overlapping cards among content-fit-sized (max-footprint) generated cards and default-size cards", async () => {
    const cards = [
      cardFixture({ id: "card-1", position: { x: 5, y: 5 }, size: { width: MAX_CARD_WIDTH, height: MAX_CARD_HEIGHT } }),
      cardFixture({ id: "card-2", position: { x: 5, y: 5 } }),
      cardFixture({ id: "card-3", position: { x: 5, y: 5 } }),
    ];
    const canvas = canvasFixture({ cards });

    const result = await computeAutoLayout(canvas);

    for (let i = 0; i < result.cards.length; i++) {
      for (let j = i + 1; j < result.cards.length; j++) {
        expect(overlapsFootprint(result.cards[i], result.cards[j])).toBe(false);
      }
    }
  });

  // CLIENT-257 (live-testing report 2026-12-28: a real generated map's cards
  // "sat in flat undifferentiated rows, no visible hierarchy"): proves the
  // layout engine now produces a genuinely tree-shaped arrangement -- not
  // just non-overlapping -- for a graph with real branching (one root, two
  // children, one grandchild under the first child).
  it("arranges a tree-shaped graph with visible depth and branching, not a flat row (CLIENT-257)", async () => {
    const cards = [
      cardFixture({ id: "root" }),
      cardFixture({ id: "child-a" }),
      cardFixture({ id: "child-b" }),
      cardFixture({ id: "grandchild" }),
    ];
    const edges = [
      edgeFixture({ id: "e1", fromId: "root", toId: "child-a" }),
      edgeFixture({ id: "e2", fromId: "root", toId: "child-b" }),
      edgeFixture({ id: "e3", fromId: "child-a", toId: "grandchild" }),
    ];
    const canvas = canvasFixture({ cards, edges });

    const result = await computeAutoLayout(canvas);
    const byId = new Map(result.cards.map((card) => [card.id, card]));
    const root = byId.get("root")!;
    const childA = byId.get("child-a")!;
    const childB = byId.get("child-b")!;
    const grandchild = byId.get("grandchild")!;

    // Depth is visible along the layout direction: each generation sits
    // strictly further along than its parent's.
    expect(childA.position.x).toBeGreaterThan(root.position.x);
    expect(childB.position.x).toBeGreaterThan(root.position.x);
    expect(grandchild.position.x).toBeGreaterThan(childA.position.x);

    // Siblings share their parent's depth (same generation) but branch
    // apart on the cross axis -- a flat single-file row would instead put
    // every card at a different depth, one after another.
    expect(childA.position.x).toBe(childB.position.x);
    expect(childA.position.y).not.toBe(childB.position.y);
  });
});
