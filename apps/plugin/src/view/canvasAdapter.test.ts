import { describe, expect, it } from "vitest";
import { MarkerType } from "@xyflow/react";
import type { Card, Edge, Group, NoteNode } from "@marble/types";
import { ASSUMED_CARD_WIDTH, ASSUMED_CARD_HEIGHT } from "@marble/shared";
import {
  cardsToFlowNodes,
  edgesToFlowEdges,
  groupsToFlowNodes,
  notesToFlowNodes,
  computeNoteToolbarAnchor,
  toFlowViewport,
  fromFlowViewport,
  computePendingChanges,
  computeSelectionToolbarPosition,
  computeAskAiTriggerPosition,
  computeShiftAxisLock,
  applyAxisLock,
} from "./canvasAdapter.js";

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "Photosynthesis",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 12, y: 34 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Photosynthesis Basics",
    color: "#4287f5",
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
    cardIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeEdge(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "edge-1",
    fromId: "card-1",
    toId: "card-2",
    type: "RELATED_TO",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeNote(overrides: Partial<NoteNode> = {}): NoteNode {
  return {
    id: "note-1",
    filePath: "notes/existing.md",
    position: { x: 0, y: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("cardsToFlowNodes", () => {
  it("maps each Card to a 'card' React Flow node at its Canvas position, carrying the full Card, unselected, unlocked, and not pending by default", () => {
    const card = makeCard();
    const nodes = cardsToFlowNodes([card]);
    expect(nodes).toEqual([
      {
        id: "card-1",
        type: "card",
        position: { x: 12, y: 34 },
        width: ASSUMED_CARD_WIDTH,
        height: ASSUMED_CARD_HEIGHT,
        measured: { width: ASSUMED_CARD_WIDTH, height: ASSUMED_CARD_HEIGHT },
        selected: false,
        draggable: true,
        data: { card, editing: false, editingTitle: false, locked: false, pending: false },
      },
    ]);
  });

  // CLIENT-063 (docs/client/Canvas.md: "dragging a top or left handle grows/
  // shrinks the card in that direction ... never the reverse"): React Flow's
  // own node wrapper needs an authoritative `width`/`height` from the first
  // render for `NodeResizer`'s live-resize preview to have a correct
  // baseline to grow from (see CardNode.tsx's own CLIENT-063 comment for the
  // full trace of why this matters).
  it("gives a node the Card's own recorded size when it has been resized before, not just the assumed fallback", () => {
    const card = makeCard({ size: { width: 500, height: 260 } });
    const [node] = cardsToFlowNodes([card]);
    expect(node!.width).toBe(500);
    expect(node!.height).toBe(260);
  });

  // CLIENT-167 (project-owner report 2026-08-02, live testing: edges
  // disappear entirely while a card is being dragged). `measured` tells
  // @xyflow/system's own `adoptUserNodes` this node's handleBounds don't
  // need remeasuring on every re-render -- see this file's own comment for
  // the full trace of why an unset `measured` caused that flicker.
  it("marks a node as already measured, at its own declared size, so its handleBounds survive a re-render", () => {
    const card = makeCard({ size: { width: 500, height: 260 } });
    const [node] = cardsToFlowNodes([card]);
    expect(node!.measured).toEqual({ width: 500, height: 260 });
  });

  it("marks a node non-draggable when locked (docs/client/Canvas.md, Editing lock during generation)", () => {
    const nodes = cardsToFlowNodes([makeCard()], undefined, true);
    expect(nodes[0]!.draggable).toBe(false);
    expect(nodes[0]!.data.locked).toBe(true);
  });

  it("marks a node pending when its id is in the given pending id set", () => {
    const cards = [makeCard({ id: "card-1" }), makeCard({ id: "card-2" })];
    const nodes = cardsToFlowNodes(cards, undefined, false, new Set(["card-2"]));
    expect(nodes.map((node) => [node.id, node.data.pending])).toEqual([
      ["card-1", false],
      ["card-2", true],
    ]);
  });

  it("maps an empty Card list to an empty node list", () => {
    expect(cardsToFlowNodes([])).toEqual([]);
  });

  it("marks a node selected when its id matches selection.context (single-click, docs/data-model/Card.md)", () => {
    const cards = [makeCard({ id: "card-1" }), makeCard({ id: "card-2" })];
    const selection = {
      context: { type: "card" as const, id: "card-2" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const nodes = cardsToFlowNodes(cards, selection);

    expect(nodes.map((node) => [node.id, node.selected])).toEqual([
      ["card-1", false],
      ["card-2", true],
    ]);
  });

  it("leaves cards unselected when selection.context is an edge or group (exactly one selection context, docs/client/Canvas.md)", () => {
    const cards = [makeCard({ id: "card-1" }), makeCard({ id: "card-2" })];
    const selection = {
      context: { type: "edge" as const, id: "card-2" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const nodes = cardsToFlowNodes(cards, selection);

    expect(nodes.map((node) => [node.id, node.selected])).toEqual([
      ["card-1", false],
      ["card-2", false],
    ]);
  });

  it("marks a node editing when its id is selection.editingCardId (double-click, docs/data-model/Card.md)", () => {
    const cards = [makeCard({ id: "card-1" }), makeCard({ id: "card-2" })];
    const selection = {
      context: { type: "card" as const, id: "card-2" },
      editingCardId: "card-2",
      editingTitleCardId: null,
    };

    const nodes = cardsToFlowNodes(cards, selection);

    expect(nodes.map((node) => [node.id, node.data.editing])).toEqual([
      ["card-1", false],
      ["card-2", true],
    ]);
  });

  it("marks a node editingTitle when its id is selection.editingTitleCardId (CLIENT-037, title double-click)", () => {
    const cards = [makeCard({ id: "card-1" }), makeCard({ id: "card-2" })];
    const selection = {
      context: { type: "card" as const, id: "card-2" },
      editingCardId: null,
      editingTitleCardId: "card-2",
    };

    const nodes = cardsToFlowNodes(cards, selection);

    expect(nodes.map((node) => [node.id, node.data.editingTitle])).toEqual([
      ["card-1", false],
      ["card-2", true],
    ]);
  });
});

describe("groupsToFlowNodes", () => {
  it("maps an empty Group list to an empty node list", () => {
    expect(groupsToFlowNodes([])).toEqual([]);
  });

  // CLIENT-050 (docs/client/Canvas.md: "Groups have their own independent
  // bounds (position + size), not merely a box recomputed from member cards
  // every render") — a Group always renders from its own stored bounds,
  // never recomputed from its member Cards.
  it("renders from the Group's own stored position/size, regardless of member cards", () => {
    const group = makeGroup({ position: { x: 10, y: 20 }, size: { width: 300, height: 200 } });

    const nodes = groupsToFlowNodes([group]);

    expect(nodes).toEqual([
      {
        id: "group-1",
        type: "group",
        position: { x: 10, y: 20 },
        width: 300,
        height: 200,
        measured: { width: 300, height: 200 },
        selected: false,
        selectable: true,
        draggable: true,
        dragHandle: ".marble-group-node__drag-handle",
        zIndex: 1,
        data: { group, pending: false, locked: false },
      },
    ]);
  });

  // CLIENT-063: same reasoning as `cardsToFlowNodes`' own coverage above —
  // React Flow's node wrapper needs an authoritative `width`/`height` from
  // the first render for `NodeResizer`'s live-resize preview to have a
  // correct baseline to grow from.
  it("gives a node the Group's own recorded size", () => {
    const group = makeGroup({ size: { width: 400, height: 150 } });
    const [node] = groupsToFlowNodes([group]);
    expect(node!.width).toBe(400);
    expect(node!.height).toBe(150);
  });

  // CLIENT-247 (nested Groups, "группа групп"): a parent Group's box
  // necessarily overlaps every Group it contains -- without a lower
  // z-index, paint order between two overlapping Group nodes would be
  // arbitrary (array order), sometimes drawing the bigger parent fill over
  // a smaller child.
  it("gives a parent Group (has childGroupIds) a lower zIndex than a plain Group", () => {
    const plain = makeGroup({ id: "group-1" });
    const parent = makeGroup({ id: "group-2", childGroupIds: ["group-1"] });
    const [plainNode, parentNode] = groupsToFlowNodes([plain, parent]);
    expect(parentNode!.zIndex).toBeLessThan(plainNode!.zIndex as number);
  });

  // CLIENT-077 (docs/client/Canvas.md, "Groups": "A group's only interactive
  // surface is a border band ... plus its title label; the rest of its
  // interior is inert") — React Flow only restricts where a drag can start
  // (not a plain click) via a node's own `dragHandle`; GroupNode.tsx renders
  // matching `.marble-group-node__drag-handle` bands plus gives the title
  // the same class, and `styles.ts` disables pointer events on the rest of
  // the node's own wrapper so a click on the open interior never reaches it.
  it("restricts the drag gesture to the border/title band, not the whole node (CLIENT-077)", () => {
    const group = makeGroup();
    const [node] = groupsToFlowNodes([group]);
    expect(node!.dragHandle).toBe(".marble-group-node__drag-handle");
  });

  it("marks a node non-draggable when locked (docs/client/Canvas.md, Editing lock during generation)", () => {
    const group = makeGroup();
    const [node] = groupsToFlowNodes([group], undefined, true);
    expect(node!.draggable).toBe(false);
    expect(node!.data.locked).toBe(true);
  });

  it("marks a node selected when its id matches selection.context (CLIENT-039)", () => {
    const groupA = makeGroup({ id: "group-1" });
    const groupB = makeGroup({ id: "group-2" });
    const selection = {
      context: { type: "group" as const, id: "group-2" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const nodes = groupsToFlowNodes([groupA, groupB], selection);

    expect(nodes.map((node) => [node.id, node.selected])).toEqual([
      ["group-1", false],
      ["group-2", true],
    ]);
  });

  it("leaves groups unselected when selection.context is a card or edge (exactly one selection context, docs/client/Canvas.md)", () => {
    const group = makeGroup({ id: "group-1" });
    const selection = {
      context: { type: "card" as const, id: "group-1" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const nodes = groupsToFlowNodes([group], selection);

    expect(nodes[0]!.selected).toBe(false);
  });

  it("marks a group node pending when its id is in the given pending id set", () => {
    const group = makeGroup();
    const [node] = groupsToFlowNodes([group], undefined, false, new Set([group.id]));
    expect(node!.data.pending).toBe(true);
  });

  it("carries the full Group in node.data for the GroupNode component to render (title, color)", () => {
    const group = makeGroup({ title: "Cell Biology", color: "#00ff00" });

    const [node] = groupsToFlowNodes([group]);

    expect(node!.data.group).toEqual(group);
    expect(node!.type).toBe("group");
  });

  // CLIENT-089: a Group's own toolbar now hosts Ask AI (GroupToolbar,
  // GroupNode.tsx), migrated off AskAiTrigger.tsx's fixed-position trigger
  // the same way CLIENT-088 already threaded `onAskAi` through
  // `edgesToFlowEdges` for edges -- see that describe block's own identical
  // `data.onAskAi` wiring test.
  it("threads onAskAi through data", () => {
    const group = makeGroup();
    const onAskAi = () => {};
    const [node] = groupsToFlowNodes([group], undefined, false, undefined, onAskAi);
    expect(node!.data.onAskAi).toBe(onAskAi);
  });
});

// CLIENT-190 (docs/data-model/NoteNode.md: "movable/resizable/colorable like
// other nodes; has connection handles like a Card and can be connected via
// Edge"). Mirrors `cardsToFlowNodes`' own coverage shape -- same
// width/height/measured fallback, same single-selection-context wiring, same
// `editing` flag (CLIENT-208, off `editingNoteId` instead of `editingCardId`)
// -- minus anything Card-only (`pending`), since a NoteNode has none of those
// (not AI-writable). `onAskAi` (CLIENT-225) is threaded through the same way
// `cardsToFlowNodes`/`groupsToFlowNodes` already do -- see this describe
// block's own dedicated wiring test below.
describe("notesToFlowNodes", () => {
  it("maps an empty NoteNode list to an empty node list", () => {
    expect(notesToFlowNodes([])).toEqual([]);
  });

  it("maps each NoteNode to a 'note' React Flow node at its Canvas position, carrying the full NoteNode, unselected, unlocked", () => {
    const note = makeNote({ position: { x: 5, y: 9 } });

    const nodes = notesToFlowNodes([note]);

    expect(nodes).toEqual([
      {
        id: "note-1",
        type: "note",
        position: { x: 5, y: 9 },
        width: ASSUMED_CARD_WIDTH,
        height: ASSUMED_CARD_HEIGHT,
        measured: { width: ASSUMED_CARD_WIDTH, height: ASSUMED_CARD_HEIGHT },
        selected: false,
        selectable: true,
        draggable: true,
        data: { note, locked: false, editing: false },
      },
    ]);
  });

  it("gives a node the NoteNode's own recorded size when present", () => {
    const note = makeNote({ size: { width: 250, height: 180 } });
    const [node] = notesToFlowNodes([note]);
    expect(node!.width).toBe(250);
    expect(node!.height).toBe(180);
  });

  it("marks a node non-draggable when locked", () => {
    const note = makeNote();
    const [node] = notesToFlowNodes([note], undefined, true);
    expect(node!.draggable).toBe(false);
    expect(node!.data.locked).toBe(true);
  });

  it("marks a node selected only when selection.context is a matching note (one selection context at a time)", () => {
    const noteA = makeNote({ id: "note-1" });
    const noteB = makeNote({ id: "note-2" });
    const selection = {
      context: { type: "note" as const, id: "note-2" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const nodes = notesToFlowNodes([noteA, noteB], selection);

    expect(nodes.map((node) => [node.id, node.selected])).toEqual([
      ["note-1", false],
      ["note-2", true],
    ]);
  });

  it("leaves notes unselected when selection.context is a card (exactly one selection context, docs/client/Canvas.md)", () => {
    const note = makeNote({ id: "note-1" });
    const selection = {
      context: { type: "card" as const, id: "note-1" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const [node] = notesToFlowNodes([note], selection);

    expect(node!.selected).toBe(false);
  });

  it("marks a node editing when its id is selection.editingNoteId (double-click, CLIENT-208)", () => {
    const noteA = makeNote({ id: "note-1" });
    const noteB = makeNote({ id: "note-2" });
    const selection = {
      context: { type: "note" as const, id: "note-2" },
      editingCardId: null,
      editingTitleCardId: null,
      editingNoteId: "note-2",
    };

    const nodes = notesToFlowNodes([noteA, noteB], selection);

    expect(nodes.map((node) => [node.id, node.data.editing])).toEqual([
      ["note-1", false],
      ["note-2", true],
    ]);
  });

  // CLIENT-225: NoteNode's own toolbar now hosts Ask AI too (NoteToolbar,
  // NoteNode.tsx) -- threaded through exactly like `cardsToFlowNodes`'/
  // `groupsToFlowNodes`' own identical `data.onAskAi` wiring.
  it("threads onAskAi through data", () => {
    const note = makeNote();
    const onAskAi = () => {};
    const [node] = notesToFlowNodes([note], undefined, false, onAskAi);
    expect(node!.data.onAskAi).toBe(onAskAi);
  });
});

describe("computeNoteToolbarAnchor", () => {
  const viewport = { zoom: 1, pan: { x: 0, y: 0 } };

  it("anchors to the NoteNode's own rect, falling back to the assumed footprint with no real size yet", () => {
    const note = makeNote({ position: { x: 10, y: 20 } });
    expect(computeNoteToolbarAnchor(note, viewport)).toEqual({
      centerX: 10 + ASSUMED_CARD_WIDTH / 2,
      topY: 20,
      bottomY: 20 + ASSUMED_CARD_HEIGHT,
    });
  });

  it("uses the NoteNode's own recorded size when present", () => {
    const note = makeNote({ position: { x: 0, y: 0 }, size: { width: 200, height: 100 } });
    expect(computeNoteToolbarAnchor(note, viewport)).toEqual({ centerX: 100, topY: 0, bottomY: 100 });
  });
});

describe("edgesToFlowEdges", () => {
  it("maps each Edge's fromId/toId to source/target, unselected by default", () => {
    const edge = makeEdge({ label: "requires" });
    const edges = edgesToFlowEdges([edge]);
    expect(edges).toEqual([
      {
        id: "edge-1",
        type: "relationship",
        source: "card-1",
        target: "card-2",
        label: "requires",
        selected: false,
        style: undefined,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 10,
          height: 10,
          color: "var(--xy-edge-stroke, var(--xy-edge-stroke-default))",
        },
        data: { edge, locked: false, onAskAi: undefined },
      },
    ]);
  });

  it("marks an edge selected when its id matches selection.context (CLIENT-038)", () => {
    const edges = [makeEdge({ id: "edge-1" }), makeEdge({ id: "edge-2" })];
    const selection = {
      context: { type: "edge" as const, id: "edge-2" },
      editingCardId: null,
      editingTitleCardId: null,
    };

    const flowEdges = edgesToFlowEdges(edges, undefined, selection);

    expect(flowEdges.map((edge) => [edge.id, edge.selected])).toEqual([
      ["edge-1", false],
      ["edge-2", true],
    ]);
  });

  it("leaves edges unselected when selection.context is a card or group (exactly one selection context)", () => {
    const flowEdges = edgesToFlowEdges([makeEdge({ id: "edge-1" })], undefined, {
      context: { type: "card", id: "edge-1" },
      editingCardId: null,
      editingTitleCardId: null,
    });

    expect(flowEdges[0]?.selected).toBe(false);
  });

  // CLIENT-088 (docs/client/Canvas.md, "Edges": "the arrowhead itself should
  // read clearly at a normal zoom level"). CLIENT-104: 10px is up from React
  // Flow's own 12.5px bundled default (`@xyflow/react`'s `Marker` component)
  // once the marker's own `markerUnits="strokeWidth"` default scales it
  // against MarbleEdge.tsx's 2.5px path -- see canvasAdapter.ts's own
  // CLIENT-104 comment for the full "10 * 2.5 vs bare-default's 12.5 * 1"
  // trace -- applied unconditionally, independent of any per-edge lineStyle
  // choice.
  it("gives every edge a bolder-than-default arrowhead marker to convey direction", () => {
    const edges = edgesToFlowEdges([makeEdge()]);
    expect(edges[0]?.markerEnd).toEqual({
      type: MarkerType.ArrowClosed,
      width: 10,
      height: 10,
      color: "var(--xy-edge-stroke, var(--xy-edge-stroke-default))",
    });
  });

  // CLIENT-104 (docs/client/Canvas.md, "Edges": "Changing an edge's color
  // must recolor its arrowhead marker along with the line itself -- the two
  // are one visual unit, never independently colored"). CLIENT-088 set the
  // line's `style.stroke` from `edge.color` but never threaded it into
  // `markerEnd.color`, so `@xyflow/system`'s `createMarkerIds` always fell
  // back to React Flow's own shared default marker color regardless of the
  // edge's own color -- the arrowhead silently stayed uncolored.
  it("carries the edge's own color on its arrowhead marker, matching the line (CLIENT-104)", () => {
    const edges = edgesToFlowEdges([makeEdge({ color: "#6ca0e5" })]);
    expect(edges[0]?.markerEnd).toEqual({ type: MarkerType.ArrowClosed, width: 10, height: 10, color: "#6ca0e5" });
  });

  // CLIENT-166: `color: undefined` isn't safe to pass through as-is --
  // `@xyflow/react`'s own `ArrowClosedSymbol` treats an `undefined` color
  // prop as its own default param `'none'`, which inline-styles the
  // marker invisible regardless of the CSS fallback rule. The literal CSS
  // variable chain (matching the edge path's own fallback, style.css)
  // sidesteps that entirely -- the browser resolves it, so the arrowhead
  // still tracks the theme's default edge color live.
  it("falls back the arrowhead marker's color to the CSS default-edge-stroke variable when the edge has no color", () => {
    const edges = edgesToFlowEdges([makeEdge()]);
    expect(edges[0]?.markerEnd).toMatchObject({
      color: "var(--xy-edge-stroke, var(--xy-edge-stroke-default))",
    });
  });

  // CLIENT-195 (docs/data-model/Edge.md): `arrowStyle` unset/"forward"
  // renders byte-identical to CLIENT-088/104's original single-`markerEnd`
  // behavior -- an existing .relief file with no `arrowStyle` at all must
  // render exactly as before this task.
  describe("arrowStyle (CLIENT-195)", () => {
    it("unset arrowStyle keeps the original forward-only markerEnd, no markerStart", () => {
      const edges = edgesToFlowEdges([makeEdge()]);
      expect(edges[0]?.markerStart).toBeUndefined();
      expect(edges[0]?.markerEnd).toEqual({
        type: MarkerType.ArrowClosed,
        width: 10,
        height: 10,
        color: "var(--xy-edge-stroke, var(--xy-edge-stroke-default))",
      });
    });

    it('explicit "forward" arrowStyle matches unset (default) behavior', () => {
      const withDefault = edgesToFlowEdges([makeEdge()]);
      const withForward = edgesToFlowEdges([makeEdge({ arrowStyle: "forward" })]);
      expect(withForward[0]?.markerStart).toEqual(withDefault[0]?.markerStart);
      expect(withForward[0]?.markerEnd).toEqual(withDefault[0]?.markerEnd);
    });

    it('"none" arrowStyle strips the arrowhead off both ends', () => {
      const edges = edgesToFlowEdges([makeEdge({ arrowStyle: "none" })]);
      expect(edges[0]?.markerStart).toBeUndefined();
      expect(edges[0]?.markerEnd).toBeUndefined();
    });

    it('"both" arrowStyle adds a markerStart matching markerEnd, both following the edge color', () => {
      const edges = edgesToFlowEdges([makeEdge({ arrowStyle: "both", color: "#6ca0e5" })]);
      const expectedMarker = { type: MarkerType.ArrowClosed, width: 10, height: 10, color: "#6ca0e5" };
      expect(edges[0]?.markerStart).toEqual(expectedMarker);
      expect(edges[0]?.markerEnd).toEqual(expectedMarker);
    });
  });

  // CLIENT-088: every edge now renders through the "relationship" custom
  // edge type (MarbleEdge.tsx) -- the one place `lineStyle` picks a path
  // shape and the Selected-state toolbar/inline label live -- rather than
  // conditionally opting in.
  it("always sets the 'relationship' custom edge type", () => {
    const edges = edgesToFlowEdges([makeEdge()]);
    expect(edges[0]?.type).toBe("relationship");
  });

  // CLIENT-088 (docs/data-model/Edge.md: "color ... unset falls back to the
  // theme's own default edge color"). No inline `style` at all when `color`
  // is unset -- not even a `stroke: undefined` -- so the theme's own default
  // (styles.ts) reads through exactly as it did before this task, matching
  // the acceptance item "no behavior change for existing canvases."
  it("carries no inline style when the edge has no color", () => {
    const edges = edgesToFlowEdges([makeEdge()]);
    expect(edges[0]?.style).toBeUndefined();
  });

  it("carries the edge's color as an inline stroke style when set", () => {
    const edges = edgesToFlowEdges([makeEdge({ color: "#6ca0e5" })]);
    expect(edges[0]?.style).toEqual({ stroke: "#6ca0e5" });
  });

  // CLIENT-088: MarbleEdge.tsx reads the full Edge (for lineStyle/color/
  // label), the editing lock, and the Ask AI callback straight off `data` --
  // mirrors `cardsToFlowNodes`' identical `data.card`/`data.locked`/
  // `data.onAskAi` wiring.
  it("threads the full Edge, the editing lock, and onAskAi through data", () => {
    const edge = makeEdge({ id: "edge-1" });
    const onAskAi = () => {};
    const edges = edgesToFlowEdges([edge], undefined, undefined, true, onAskAi);
    expect(edges[0]?.data).toEqual({ edge, locked: true, onAskAi });
  });

  it("carries no pending className by default", () => {
    const edges = edgesToFlowEdges([makeEdge()]);
    expect(edges[0]?.className).toBeUndefined();
  });

  it("marks an edge pending via className when its id is in the given pending id set", () => {
    const edges = edgesToFlowEdges([makeEdge({ id: "edge-1" })], new Set(["edge-1"]));
    expect(edges[0]?.className).toBe("marble-edge--pending");
  });

  it("maps an empty Edge list to an empty edge list", () => {
    expect(edgesToFlowEdges([])).toEqual([]);
  });

  // CLIENT-064, docs/client/Canvas.md, "Manual creation and deletion":
  // manually-drawn edges attach to the exact side dragged from/dropped on.
  // A reload replays this same conversion from the persisted Edge, so the
  // resulting FlowEdge's sourceHandle/targetHandle must carry the Edge's own
  // fromSide/toSide, not leave React Flow to auto-choose.
  it("maps an Edge's fromSide/toSide to the FlowEdge's sourceHandle/targetHandle", () => {
    const edges = edgesToFlowEdges([makeEdge({ fromSide: "right", toSide: "left" })]);
    expect(edges[0]).toMatchObject({ sourceHandle: "right", targetHandle: "left" });
  });

  it("leaves sourceHandle/targetHandle undefined for an edge with no recorded side (AI-generated) when no card/note geometry is passed", () => {
    const edges = edgesToFlowEdges([makeEdge()]);
    expect(edges[0]?.sourceHandle).toBeUndefined();
    expect(edges[0]?.targetHandle).toBeUndefined();
  });

  // CLIENT-224 (live-testing report: edges "bend badly"/loop back on
  // themselves): confirmed via direct inspection of a live-rendered map
  // that every AI-generated edge was landing on the same hardcoded "top"
  // handle on both ends regardless of where the other node actually was --
  // this function's own comment above `autoHandleSides` has the full
  // root-cause trace. These pin the fix: given the two endpoints' real
  // positions, the Edge's own `fromSide`/`toSide` (AI-generated edges never
  // set them) are resolved to whichever side actually faces the other node.
  describe("auto-picks a geometrically sensible side for an AI-generated edge with no fromSide/toSide (CLIENT-224)", () => {
    it("picks right/left for two cards offset mostly horizontally", () => {
      const cards = [
        makeCard({ id: "card-1", position: { x: 0, y: 0 } }),
        makeCard({ id: "card-2", position: { x: 400, y: 10 } }),
      ];
      const edges = edgesToFlowEdges([makeEdge()], undefined, undefined, undefined, undefined, cards);
      expect(edges[0]).toMatchObject({ sourceHandle: "right", targetHandle: "left" });
    });

    it("picks bottom/top for two cards offset mostly vertically", () => {
      const cards = [
        makeCard({ id: "card-1", position: { x: 0, y: 0 } }),
        makeCard({ id: "card-2", position: { x: 10, y: 400 } }),
      ];
      const edges = edgesToFlowEdges([makeEdge()], undefined, undefined, undefined, undefined, cards);
      expect(edges[0]).toMatchObject({ sourceHandle: "bottom", targetHandle: "top" });
    });

    it("picks the opposite side on the target from whatever side the source resolved to, for a vertically-offset pair in the other direction", () => {
      const cards = [
        makeCard({ id: "card-1", position: { x: 0, y: 400 } }),
        makeCard({ id: "card-2", position: { x: 10, y: 0 } }),
      ];
      const edges = edgesToFlowEdges([makeEdge()], undefined, undefined, undefined, undefined, cards);
      expect(edges[0]).toMatchObject({ sourceHandle: "top", targetHandle: "bottom" });
    });

    it("resolves a side for an edge whose endpoint is a NoteNode, not just Cards", () => {
      const cards = [makeCard({ id: "card-1", position: { x: 0, y: 0 } })];
      const notes = [makeNote({ id: "note-1", position: { x: 400, y: 10 } })];
      const edges = edgesToFlowEdges(
        [makeEdge({ fromId: "card-1", toId: "note-1" })],
        undefined,
        undefined,
        undefined,
        undefined,
        cards,
        notes,
      );
      expect(edges[0]).toMatchObject({ sourceHandle: "right", targetHandle: "left" });
    });

    it("still honors a manually-drawn edge's own recorded fromSide/toSide over the geometric guess", () => {
      const cards = [
        makeCard({ id: "card-1", position: { x: 0, y: 0 } }),
        makeCard({ id: "card-2", position: { x: 400, y: 10 } }),
      ];
      const edges = edgesToFlowEdges(
        [makeEdge({ fromSide: "top", toSide: "bottom" })],
        undefined,
        undefined,
        undefined,
        undefined,
        cards,
      );
      expect(edges[0]).toMatchObject({ sourceHandle: "top", targetHandle: "bottom" });
    });

    it("falls back to undefined for an edge referencing a card that doesn't exist, without crashing", () => {
      const cards = [makeCard({ id: "card-1", position: { x: 0, y: 0 } })];
      const edges = edgesToFlowEdges(
        [makeEdge({ fromId: "card-1", toId: "missing-card" })],
        undefined,
        undefined,
        undefined,
        undefined,
        cards,
      );
      expect(edges[0]?.sourceHandle).toBeUndefined();
      expect(edges[0]?.targetHandle).toBeUndefined();
    });
  });
});

describe("toFlowViewport / fromFlowViewport", () => {
  it("converts ViewportState's nested pan into React Flow's flat x/y", () => {
    const flowViewport = toFlowViewport({ zoom: 1.5, pan: { x: 10, y: -20 } });
    expect(flowViewport).toEqual({ x: 10, y: -20, zoom: 1.5 });
  });

  it("round-trips back to ViewportState, preserving focusedCardId", () => {
    const previous = { zoom: 1, pan: { x: 0, y: 0 }, focusedCardId: "card-1" };
    const flowViewport = toFlowViewport(previous);
    const result = fromFlowViewport(flowViewport, previous);
    expect(result).toEqual(previous);
  });

  it("updates zoom/pan from a React Flow viewport change without touching focusedCardId", () => {
    const previous = { zoom: 1, pan: { x: 0, y: 0 }, focusedCardId: "card-7" };
    const result = fromFlowViewport({ x: 100, y: 200, zoom: 2 }, previous);
    expect(result).toEqual({ zoom: 2, pan: { x: 100, y: 200 }, focusedCardId: "card-7" });
  });
});

// CLIENT-052, docs/client/Canvas.md, "Selection": the multi-select Group
// toolbar is "anchored to the on-screen bounding box of the current
// selection" (tracking pan/zoom), not a fixed screen coordinate — replacing
// the previous hardcoded `{top:48,left:8}` that collided with
// StartReviewButton.tsx's own identical fixed position.
describe("computeSelectionToolbarPosition", () => {
  it("anchors to the top-left corner of the selected cards' bounding box at zoom 1 / no pan", () => {
    const cards = [
      makeCard({ id: "card-1", position: { x: 100, y: 50 } }),
      makeCard({ id: "card-2", position: { x: 20, y: 200 } }),
    ];
    const position = computeSelectionToolbarPosition(
      cards,
      new Set(["card-1", "card-2"]),
      { zoom: 1, pan: { x: 0, y: 0 } },
    );
    expect(position).toEqual({ x: 20, y: 50 });
  });

  it("applies the current pan/zoom, tracking the viewport rather than a fixed screen coordinate", () => {
    const cards = [makeCard({ id: "card-1", position: { x: 100, y: 50 } })];
    const position = computeSelectionToolbarPosition(cards, new Set(["card-1"]), {
      zoom: 2,
      pan: { x: 10, y: -20 },
    });
    expect(position).toEqual({ x: 100 * 2 + 10, y: 50 * 2 - 20 });
  });

  it("ignores cards not present in the selection", () => {
    const cards = [
      makeCard({ id: "card-1", position: { x: 5, y: 5 } }),
      makeCard({ id: "card-2", position: { x: 999, y: 999 } }),
    ];
    const position = computeSelectionToolbarPosition(cards, new Set(["card-1"]), {
      zoom: 1,
      pan: { x: 0, y: 0 },
    });
    expect(position).toEqual({ x: 5, y: 5 });
  });

  it("returns null when no selected id resolves to a real Card (nothing to anchor to)", () => {
    const position = computeSelectionToolbarPosition([], new Set(["ghost"]), {
      zoom: 1,
      pan: { x: 0, y: 0 },
    });
    expect(position).toBeNull();
  });
});

// CLIENT-193, docs/client/Canvas.md, "Node rendering": "holding Shift during
// a card/group drag locks movement to the dominant axis (horizontal or
// vertical, chosen from the drag's initial direction)".
describe("computeShiftAxisLock (CLIENT-193)", () => {
  const start = { x: 100, y: 100 };
  const THRESHOLD = 5;

  it("returns null (unconstrained) when Shift isn't held", () => {
    const axis = computeShiftAxisLock(start, { x: 140, y: 10 }, null, false, THRESHOLD);
    expect(axis).toBeNull();
  });

  it("returns null until total displacement clears the threshold, even with Shift held", () => {
    const axis = computeShiftAxisLock(start, { x: 102, y: 101 }, null, true, THRESHOLD);
    expect(axis).toBeNull();
  });

  it("locks to 'x' once cleared displacement is more horizontal than vertical", () => {
    const axis = computeShiftAxisLock(start, { x: 130, y: 108 }, null, true, THRESHOLD);
    expect(axis).toBe("x");
  });

  it("locks to 'y' once cleared displacement is more vertical than horizontal", () => {
    const axis = computeShiftAxisLock(start, { x: 108, y: 130 }, null, true, THRESHOLD);
    expect(axis).toBe("y");
  });

  it("breaks the horizontal/vertical tie toward 'x'", () => {
    const axis = computeShiftAxisLock(start, { x: 130, y: 130 }, null, true, THRESHOLD);
    expect(axis).toBe("x");
  });

  it("stays locked to the already-resolved axis for the rest of a continuous Shift-hold, even once the raw displacement swings to favor the other axis", () => {
    const axis = computeShiftAxisLock(start, { x: 102, y: 200 }, "x", true, THRESHOLD);
    expect(axis).toBe("x");
  });

  it("resets to null the instant Shift is released mid-drag, freeing movement again", () => {
    const axis = computeShiftAxisLock(start, { x: 130, y: 10 }, "x", false, THRESHOLD);
    expect(axis).toBeNull();
  });

  it("re-locks fresh (from the current position, not the stale pre-toggle axis) once Shift is pressed again", () => {
    // Simulates the caller's own per-frame loop: Shift released (axis -> null)
    // partway through a drag that had locked to 'x', then re-pressed once the
    // pointer has since moved mostly vertically -- the fresh lock reflects
    // *that* direction, not the earlier 'x'.
    const released = computeShiftAxisLock(start, { x: 130, y: 60 }, "x", false, THRESHOLD);
    expect(released).toBeNull();
    const relocked = computeShiftAxisLock(start, { x: 130, y: 160 }, released, true, THRESHOLD);
    expect(relocked).toBe("y");
  });
});

describe("applyAxisLock (CLIENT-193)", () => {
  const start = { x: 100, y: 100 };

  it("passes the raw position through unchanged when no axis is locked", () => {
    expect(applyAxisLock({ x: 250, y: -40 }, start, null)).toEqual({ x: 250, y: -40 });
  });

  it("holds y at the drag's start value when locked to 'x', continuously tracking x", () => {
    expect(applyAxisLock({ x: 250, y: -40 }, start, "x")).toEqual({ x: 250, y: 100 });
  });

  it("holds x at the drag's start value when locked to 'y', continuously tracking y", () => {
    expect(applyAxisLock({ x: 250, y: -40 }, start, "y")).toEqual({ x: 100, y: -40 });
  });
});

// docs/client/Canvas.md, "Pending Canvas (rendering)": "changed objects are
// highlighted, animated, and visually marked as pending" — computePendingChanges
// is what decides "changed" (id-diffed against the Real Canvas), since
// services/pendingCanvas.ts stamps no per-object pending flag of its own.
describe("computePendingChanges", () => {
  function makeCanvas(overrides: { cards?: Card[]; edges?: Edge[]; groups?: Group[] } = {}) {
    return {
      id: "canvas-1",
      title: "Test",
      cards: overrides.cards ?? [],
      edges: overrides.edges ?? [],
      groups: overrides.groups ?? [],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
  }

  it("flags a Card present in Pending but absent from Real as changed (new)", () => {
    const real = makeCanvas();
    const pending = makeCanvas({ cards: [makeCard({ id: "card-new" })] });

    const changes = computePendingChanges(pending, real);

    expect(changes.cardIds.has("card-new")).toBe(true);
  });

  it("flags a Card present in both but with different content as changed (updated)", () => {
    const real = makeCanvas({ cards: [makeCard({ id: "card-1", front: "original" })] });
    const pending = makeCanvas({ cards: [makeCard({ id: "card-1", front: "edited by AI" })] });

    const changes = computePendingChanges(pending, real);

    expect(changes.cardIds.has("card-1")).toBe(true);
  });

  it("does not flag a Card that is byte-identical between Pending and Real (untouched)", () => {
    const card = makeCard({ id: "card-1" });
    const real = makeCanvas({ cards: [card] });
    const pending = makeCanvas({ cards: [{ ...card }] });

    const changes = computePendingChanges(pending, real);

    expect(changes.cardIds.has("card-1")).toBe(false);
  });

  it("diffs Edges and Groups the same way as Cards", () => {
    const real = makeCanvas();
    const pending = makeCanvas({
      edges: [makeEdge({ id: "edge-new" })],
      groups: [makeGroup({ id: "group-new" })],
    });

    const changes = computePendingChanges(pending, real);

    expect(changes.edgeIds.has("edge-new")).toBe(true);
    expect(changes.groupIds.has("group-new")).toBe(true);
  });

  it("treats a null Real Canvas as empty, so every Pending object is new", () => {
    const pending = makeCanvas({ cards: [makeCard({ id: "card-1" })] });
    const changes = computePendingChanges(pending, null);
    expect(changes.cardIds.has("card-1")).toBe(true);
  });
});

describe("computeAskAiTriggerPosition (CLIENT-060)", () => {
  const noPan = { zoom: 1, pan: { x: 0, y: 0 } };

  it("anchors to a selected card's own position, not a fixed coordinate", () => {
    const cards = [makeCard({ id: "card-1", position: { x: 100, y: 50 } })];
    const position = computeAskAiTriggerPosition(cards, [], [], { type: "card", id: "card-1" }, noPan);
    expect(position).toEqual({ x: 100, y: 50 });
  });

  it("tracks a different card's position rather than staying put", () => {
    const cards = [
      makeCard({ id: "card-1", position: { x: 100, y: 50 } }),
      makeCard({ id: "card-2", position: { x: 400, y: 300 } }),
    ];
    const position = computeAskAiTriggerPosition(cards, [], [], { type: "card", id: "card-2" }, noPan);
    expect(position).toEqual({ x: 400, y: 300 });
  });

  it("applies the current pan/zoom, tracking the viewport rather than a fixed screen coordinate", () => {
    const cards = [makeCard({ id: "card-1", position: { x: 100, y: 50 } })];
    const position = computeAskAiTriggerPosition(
      cards,
      [],
      [],
      { type: "card", id: "card-1" },
      { zoom: 2, pan: { x: 10, y: -20 } },
    );
    expect(position).toEqual({ x: 100 * 2 + 10, y: 50 * 2 - 20 });
  });

  it("anchors a text selection to the card containing it, the same as selecting that card", () => {
    const cards = [makeCard({ id: "card-1", position: { x: 100, y: 50 } })];
    const position = computeAskAiTriggerPosition(
      cards,
      [],
      [],
      { type: "text", cardId: "card-1", side: "front", text: "hello" },
      noPan,
    );
    expect(position).toEqual({ x: 100, y: 50 });
  });

  it("anchors to a selected group's own independent position, not its members'", () => {
    const groups = [makeGroup({ id: "group-1", position: { x: 5, y: 15 } })];
    const position = computeAskAiTriggerPosition([], groups, [], { type: "group", id: "group-1" }, noPan);
    expect(position).toEqual({ x: 5, y: 15 });
  });

  it("anchors a selected edge to the top-left corner of its two endpoint cards' bounding box", () => {
    const cards = [
      makeCard({ id: "card-1", position: { x: 100, y: 200 } }),
      makeCard({ id: "card-2", position: { x: 20, y: 50 } }),
    ];
    const edges = [makeEdge({ id: "edge-1", fromId: "card-1", toId: "card-2" })];
    const position = computeAskAiTriggerPosition(cards, [], edges, { type: "edge", id: "edge-1" }, noPan);
    expect(position).toEqual({ x: 20, y: 50 });
  });

  // INFRA-016 (docs/data-model/Edge.md: endpoint identity is node-kind-
  // agnostic) -- an edge endpoint may be a Note, not just a Card; the
  // bounding box must still resolve using the Note's own position.
  it("anchors a selected edge with a Note endpoint using the Note's position", () => {
    const cards = [makeCard({ id: "card-1", position: { x: 100, y: 200 } })];
    const notes = [makeNote({ id: "note-1", position: { x: 20, y: 50 } })];
    const edges = [makeEdge({ id: "edge-1", fromId: "card-1", toId: "note-1" })];
    const position = computeAskAiTriggerPosition(cards, [], edges, { type: "edge", id: "edge-1" }, noPan, notes);
    expect(position).toEqual({ x: 20, y: 50 });
  });

  it("anchors a selected edge between two Notes using both Notes' positions", () => {
    const notes = [
      makeNote({ id: "note-1", position: { x: 100, y: 200 } }),
      makeNote({ id: "note-2", position: { x: 20, y: 50 } }),
    ];
    const edges = [makeEdge({ id: "edge-1", fromId: "note-1", toId: "note-2" })];
    const position = computeAskAiTriggerPosition([], [], edges, { type: "edge", id: "edge-1" }, noPan, notes);
    expect(position).toEqual({ x: 20, y: 50 });
  });

  it("returns null when the selected object no longer resolves to a real entity", () => {
    expect(computeAskAiTriggerPosition([], [], [], { type: "card", id: "missing" }, noPan)).toBeNull();
    expect(computeAskAiTriggerPosition([], [], [], { type: "group", id: "missing" }, noPan)).toBeNull();
    expect(computeAskAiTriggerPosition([], [], [], { type: "edge", id: "missing" }, noPan)).toBeNull();
  });

  it("returns null for 'none' -- nothing to anchor to", () => {
    expect(computeAskAiTriggerPosition([], [], [], { type: "none" }, noPan)).toBeNull();
  });
});
