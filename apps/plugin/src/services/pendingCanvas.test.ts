import { describe, expect, it } from "vitest";
import type { Canvas, Card, Edge, Group } from "@marble/types";
import type { ToolCall } from "@marble/protocol";
import { ASSUMED_CARD_WIDTH, ASSUMED_CARD_HEIGHT, MAX_CARD_WIDTH, MAX_CARD_HEIGHT } from "@marble/shared";
import { applyToolCall, startPendingCanvas, type PendingApplyContext } from "./pendingCanvas.js";

const NOW = new Date("2026-01-01T00:00:00.000Z");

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

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-real-1",
    title: "Newton's First Law",
    front: "What is inertia?",
    back: "An object in motion stays in motion.",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2025-12-01T00:00:00.000Z",
    updatedAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function groupFixture(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-real-1",
    title: "Mechanics",
    color: "blue",
    position: { x: 0, y: 0 },
    size: { width: 400, height: 300 },
    cardIds: [],
    createdAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function edgeFixture(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "edge-real-1",
    fromId: "card-real-1",
    toId: "card-real-2",
    type: "RELATED_TO",
    createdAt: "2025-12-01T00:00:00.000Z",
    ...overrides,
  };
}

let mintCounter = 0;
function sequentialMintId(): () => string {
  mintCounter = 0;
  return () => `minted-${++mintCounter}`;
}

function apply(context: PendingApplyContext, toolCall: ToolCall, defaultReviewMode = false): PendingApplyContext {
  return applyToolCall(context, toolCall, { defaultReviewMode, now: NOW, mintId: sequentialMintId() });
}

/** Applies a whole ordered sequence with one shared, incrementing mint sequence — mirrors how a real stream mints a fresh id per create_* call. */
function applySequence(context: PendingApplyContext, toolCalls: ToolCall[], defaultReviewMode = false): PendingApplyContext {
  let mintCount = 0;
  const mintId = () => `minted-${++mintCount}`;
  return toolCalls.reduce(
    (ctx, toolCall) => applyToolCall(ctx, toolCall, { defaultReviewMode, now: NOW, mintId }),
    context,
  );
}

describe("startPendingCanvas", () => {
  it("clones the Canvas — the original is never mutated by later applyToolCall calls", () => {
    const original = canvasFixture({ cards: [cardFixture()] });
    const context = startPendingCanvas(original);

    applySequence(context, [
      { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "New", front: "f", back: "b" } },
    ]);

    expect(original.cards).toHaveLength(1);
    expect(context.canvas).not.toBe(original);
    expect(context.canvas.cards).not.toBe(original.cards);
  });

  it("computes a layout origin past every existing Card's x position", () => {
    const original = canvasFixture({ cards: [cardFixture({ position: { x: 500, y: 0 } })] });
    const context = startPendingCanvas(original);
    expect(context.layoutOriginX).toBeGreaterThan(500);
  });

  it("uses origin 0 for an empty Canvas", () => {
    const context = startPendingCanvas(canvasFixture());
    expect(context.layoutOriginX).toBe(0);
  });

  // CLIENT-056: the origin used to clear the fixed 240px assumed width past
  // the rightmost Card's `position.x` regardless of its real `size`
  // (CLIENT-049) — a Card resized wider than that default could still
  // overlap the new temp grid's first column.
  it("clears a resized (wider-than-default) Card's real right edge, not just the fixed assumed width (CLIENT-056)", () => {
    const original = canvasFixture({
      cards: [cardFixture({ position: { x: 500, y: 0 }, size: { width: 900, height: 120 } })],
    });
    const context = startPendingCanvas(original);
    // Real right edge is 500 + 900 = 1400 — well past what the fixed 240px
    // assumed width would have cleared (500 + 240 = 740).
    expect(context.layoutOriginX).toBeGreaterThan(1400);
  });
});

describe("applyToolCall: create_card", () => {
  it("mints a real UUID, maps the tmp_ id, and never mutates the real Canvas", () => {
    const context = startPendingCanvas(canvasFixture());
    const next = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "TCP", front: "What is TCP?", back: "Transmission Control Protocol" },
    });

    expect(next.canvas.cards).toHaveLength(1);
    const card = next.canvas.cards[0];
    expect(card.id).toBe("minted-1");
    expect(card.id).not.toMatch(/^tmp_/);
    expect(next.refMap["tmp_1"]).toBe("minted-1");
    expect(card.title).toBe("TCP");
    expect(card.defaultSide).toBe("front");
    expect(card.tags).toEqual([]);
  });

  it("inherits reviewEnabled from the Default Review Mode option", () => {
    const context = startPendingCanvas(canvasFixture());
    const onCard = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: "f", back: "b" },
    }, true).canvas.cards[0];
    const offCard = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: "f", back: "b" },
    }, false).canvas.cards[0];

    expect(onCard.reviewEnabled).toBe(true);
    expect(offCard.reviewEnabled).toBe(false);
  });

  it("never puts scheduling data on a new Card (docs/data-model/Card.md: no scheduling on the Card)", () => {
    const context = startPendingCanvas(canvasFixture());
    const card = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: "f", back: "b" },
    }).canvas.cards[0];
    expect(card).not.toHaveProperty("learning");
  });

  // CLIENT-156 (docs/client/Canvas.md, "Auto-layout (AI-generated cards)"):
  // a generated Card's own footprint fits its front/back content instead of
  // always landing at the fixed assumed default.
  it("sizes a short front/back close to the fixed default", () => {
    const context = startPendingCanvas(canvasFixture());
    const card = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: "Paris", back: "Capital of France" },
    }).canvas.cards[0];

    expect(card.size).toEqual({ width: ASSUMED_CARD_WIDTH, height: ASSUMED_CARD_HEIGHT });
  });

  it("sizes a long front/back measurably larger than the fixed default, capped at the maximum", () => {
    const context = startPendingCanvas(canvasFixture());
    const longText = Array.from({ length: 40 }, (_, i) => `This is line number ${i} of a very long card body.`).join("\n");
    const card = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: longText, back: "short" },
    }).canvas.cards[0];

    expect(card.size!.width).toBeGreaterThan(ASSUMED_CARD_WIDTH);
    expect(card.size!.height).toBeGreaterThan(ASSUMED_CARD_HEIGHT);
    expect(card.size!.width).toBeLessThanOrEqual(MAX_CARD_WIDTH);
    expect(card.size!.height).toBeLessThanOrEqual(MAX_CARD_HEIGHT);
    expect(card.size!.height).toBe(MAX_CARD_HEIGHT); // enough lines to actually hit the cap
  });

  it("sizes to fit whichever of front/back needs more room", () => {
    const context = startPendingCanvas(canvasFixture());
    const longBack = Array.from({ length: 40 }, (_, i) => `Back-side line ${i} with a fair amount of text on it.`).join("\n");
    const card = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: "short", back: longBack },
    }).canvas.cards[0];

    expect(card.size!.height).toBe(MAX_CARD_HEIGHT);
  });

  it("uses the model's explicit position when given", () => {
    const context = startPendingCanvas(canvasFixture());
    const card = apply(context, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "A", front: "f", back: "b", position: { x: 42, y: 7 } },
    }).canvas.cards[0];
    expect(card.position).toEqual({ x: 42, y: 7 });
  });

  it("places Cards without a position on a non-overlapping temporary grid", () => {
    const context = startPendingCanvas(canvasFixture());
    const toolCalls: ToolCall[] = Array.from({ length: 5 }, (_, i) => ({
      id: `tc-${i}`,
      type: "create_card",
      payload: { id: `tmp_${i}`, title: `Card ${i}`, front: "f", back: "b" },
    }));
    const next = applySequence(context, toolCalls);

    const positions = next.canvas.cards.map((card) => `${card.position.x},${card.position.y}`);
    expect(new Set(positions).size).toBe(5); // no two new cards land on the same spot
  });

  it("does not advance the temp-grid index for a Card with an explicit position", () => {
    const context = startPendingCanvas(canvasFixture());
    const withExplicit = applySequence(context, [
      { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "A", front: "f", back: "b", position: { x: 9, y: 9 } } },
      { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "B", front: "f", back: "b" } },
    ]);
    const withoutExplicit = applySequence(context, [
      { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "B", front: "f", back: "b" } },
    ]);
    expect(withExplicit.canvas.cards[1].position).toEqual(withoutExplicit.canvas.cards[0].position);
  });
});

describe("applyToolCall: update_card", () => {
  it("resolves a real id and applies partial changes", () => {
    const context = startPendingCanvas(canvasFixture({ cards: [cardFixture({ id: "card-1" })] }));
    const next = apply(context, {
      id: "tc-1",
      type: "update_card",
      payload: { id: "card-1", changes: { back: "Updated text" } },
    });
    expect(next.canvas.cards[0].back).toBe("Updated text");
    expect(next.canvas.cards[0].front).toBe("What is inertia?");
  });

  it("assigns a Card to a Group created earlier in the same stream and syncs cardIds", () => {
    const context = startPendingCanvas(canvasFixture({ cards: [cardFixture({ id: "card-1" })] }));
    const next = applySequence(context, [
      { id: "tc-1", type: "create_group", payload: { id: "tmp_g1", title: "Networking", color: "blue" } },
      { id: "tc-2", type: "update_card", payload: { id: "card-1", changes: { groupId: "tmp_g1" } } },
    ]);
    const group = next.canvas.groups[0];
    expect(next.canvas.cards[0].groupId).toBe(group.id);
    expect(group.cardIds).toEqual(["card-1"]);
  });

  it("moves a Card from its previous Group to a new one", () => {
    const oldGroup = groupFixture({ id: "old-group", cardIds: ["card-1"] });
    const newGroup = groupFixture({ id: "new-group", cardIds: [] });
    const context = startPendingCanvas(
      canvasFixture({ cards: [cardFixture({ id: "card-1", groupId: "old-group" })], groups: [oldGroup, newGroup] }),
    );
    const next = apply(context, {
      id: "tc-1",
      type: "update_card",
      payload: { id: "card-1", changes: { groupId: "new-group" } },
    });
    expect(next.canvas.groups.find((g) => g.id === "old-group")?.cardIds).toEqual([]);
    expect(next.canvas.groups.find((g) => g.id === "new-group")?.cardIds).toEqual(["card-1"]);
  });

  it("is a no-op when the target id doesn't resolve to an existing Card", () => {
    const context = startPendingCanvas(canvasFixture({ cards: [cardFixture({ id: "card-1" })] }));
    const next = apply(context, {
      id: "tc-1",
      type: "update_card",
      payload: { id: "card-does-not-exist", changes: { back: "x" } },
    });
    expect(next.canvas.cards).toEqual(context.canvas.cards);
  });
});

describe("applyToolCall: delete_card", () => {
  it("removes the Card, its connected edges, and its Group membership", () => {
    const context = startPendingCanvas(
      canvasFixture({
        cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
        edges: [edgeFixture({ id: "edge-1", fromId: "card-1", toId: "card-2" })],
        groups: [groupFixture({ id: "group-1", cardIds: ["card-1", "card-2"] })],
      }),
    );
    const next = apply(context, { id: "tc-1", type: "delete_card", payload: { id: "card-1" } });

    expect(next.canvas.cards.map((c) => c.id)).toEqual(["card-2"]);
    expect(next.canvas.edges).toEqual([]);
    expect(next.canvas.groups[0].cardIds).toEqual(["card-2"]);
  });
});

describe("applyToolCall: move_card", () => {
  it("updates a Card's position", () => {
    const context = startPendingCanvas(canvasFixture({ cards: [cardFixture({ id: "card-1" })] }));
    const next = apply(context, {
      id: "tc-1",
      type: "move_card",
      payload: { id: "card-1", position: { x: 500, y: 120 } },
    });
    expect(next.canvas.cards[0].position).toEqual({ x: 500, y: 120 });
  });
});

describe("applyToolCall: edges", () => {
  it("create_edge resolves tmp_ from/to references minted earlier in the same stream", () => {
    const context = startPendingCanvas(canvasFixture());
    const next = applySequence(context, [
      { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
      { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "IP", front: "f", back: "b" } },
      {
        id: "tc-3",
        type: "create_edge",
        payload: { id: "tmp_e1", from: "tmp_1", to: "tmp_2", type: "USES", label: "uses" },
      },
    ]);
    const [card1, card2] = next.canvas.cards;
    const edge = next.canvas.edges[0];
    expect(edge.fromId).toBe(card1.id);
    expect(edge.toId).toBe(card2.id);
    expect(edge.id).not.toMatch(/^tmp_/);
    expect(next.refMap["tmp_e1"]).toBe(edge.id);
  });

  // Live-testing report 2026-12-14: an AI-generated conspectus's edges cut
  // diagonally across unrelated cards (the real default, bezier) and read
  // as illegible visual noise -- orthogonal routing reads much more like a
  // deliberate "this connects to that" story.
  it("create_edge defaults a newly generated edge to step (orthogonal) line style", () => {
    const context = startPendingCanvas(canvasFixture());
    const next = applySequence(context, [
      { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
      { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "IP", front: "f", back: "b" } },
      { id: "tc-3", type: "create_edge", payload: { id: "tmp_e1", from: "tmp_1", to: "tmp_2", type: "USES" } },
    ]);
    expect(next.canvas.edges[0].lineStyle).toBe("step");
  });

  it("create_edge lets a real snapshot id pass through unchanged alongside a tmp_ id", () => {
    const context = startPendingCanvas(canvasFixture({ cards: [cardFixture({ id: "card-real-2" })] }));
    const next = applySequence(context, [
      { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
      { id: "tc-2", type: "create_edge", payload: { id: "tmp_e1", from: "tmp_1", to: "card-real-2", type: "RELATED_TO" } },
    ]);
    expect(next.canvas.edges[0].toId).toBe("card-real-2");
  });

  it("update_edge applies partial changes", () => {
    const context = startPendingCanvas(canvasFixture({ edges: [edgeFixture({ id: "edge-1" })] }));
    const next = apply(context, {
      id: "tc-1",
      type: "update_edge",
      payload: { id: "edge-1", changes: { label: "new label" } },
    });
    expect(next.canvas.edges[0].label).toBe("new label");
  });

  it("delete_edge removes the edge without touching its Cards", () => {
    const context = startPendingCanvas(
      canvasFixture({ cards: [cardFixture({ id: "card-1" })], edges: [edgeFixture({ id: "edge-1" })] }),
    );
    const next = apply(context, { id: "tc-1", type: "delete_edge", payload: { id: "edge-1" } });
    expect(next.canvas.edges).toEqual([]);
    expect(next.canvas.cards).toHaveLength(1);
  });

  it("throws when an edge references a tmp_ id that was never created (protocol violation)", () => {
    const context = startPendingCanvas(canvasFixture());
    expect(() =>
      apply(context, {
        id: "tc-1",
        type: "create_edge",
        payload: { id: "tmp_e1", from: "tmp_never_created", to: "tmp_also_never_created", type: "RELATED_TO" },
      }),
    ).toThrow(/Unresolved tmp id/);
  });
});

describe("applyToolCall: groups", () => {
  it("create_group mints an id and starts with no members", () => {
    const context = startPendingCanvas(canvasFixture());
    const next = apply(context, {
      id: "tc-1",
      type: "create_group",
      payload: { id: "tmp_g1", title: "Networking", color: "blue" },
    });
    const group = next.canvas.groups[0];
    expect(group.id).not.toMatch(/^tmp_/);
    expect(group.title).toBe("Networking");
    expect(group.cardIds).toEqual([]);
    expect(next.refMap["tmp_g1"]).toBe(group.id);
  });

  it("update_group applies partial changes", () => {
    const context = startPendingCanvas(canvasFixture({ groups: [groupFixture({ id: "group-1" })] }));
    const next = apply(context, {
      id: "tc-1",
      type: "update_group",
      payload: { id: "group-1", changes: { title: "Renamed", color: "red" } },
    });
    expect(next.canvas.groups[0]).toMatchObject({ title: "Renamed", color: "red" });
  });

  it("delete_group removes the Group but keeps its Cards, clearing their groupId", () => {
    const context = startPendingCanvas(
      canvasFixture({
        cards: [cardFixture({ id: "card-1", groupId: "group-1" })],
        groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
      }),
    );
    const next = apply(context, { id: "tc-1", type: "delete_group", payload: { id: "group-1" } });
    expect(next.canvas.groups).toEqual([]);
    expect(next.canvas.cards[0].groupId).toBeUndefined();
  });
});

describe("applyToolCall: ordering", () => {
  it("applies a full ordered sequence — create, then reference, then update, then delete", () => {
    const context = startPendingCanvas(canvasFixture());
    const next = applySequence(context, [
      { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
      { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "IP", front: "f", back: "b" } },
      { id: "tc-3", type: "create_edge", payload: { id: "tmp_e1", from: "tmp_1", to: "tmp_2", type: "USES" } },
      { id: "tc-4", type: "update_card", payload: { id: "tmp_1", changes: { title: "TCP (updated)" } } },
      { id: "tc-5", type: "delete_card", payload: { id: "tmp_2" } },
    ]);

    expect(next.canvas.cards.map((c) => c.title)).toEqual(["TCP (updated)"]);
    expect(next.canvas.edges).toEqual([]); // cascaded away when tmp_2's real card was deleted
  });
});
