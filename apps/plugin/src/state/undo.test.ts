import { describe, expect, it } from "vitest";
import type { Canvas, Card, Edge, Group, NoteNode } from "@marble/types";
import { createAppStore } from "./appStore.js";
import { createInitialAppState } from "./types.js";
import {
  attachUndoPersistence,
  canRedo,
  canUndo,
  diffCanvas,
  recordCanvasTransaction,
  redoLastTransaction,
  undoLastTransaction,
  type Transaction,
} from "./undo.js";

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
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "Newton's First Law",
    front: "What is inertia?",
    back: "An object in motion stays in motion.",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function edgeFixture(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "edge-1",
    fromId: "card-1",
    toId: "card-2",
    type: "RELATED_TO",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function groupFixture(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Mechanics",
    color: "#ff0000",
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
    cardIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function noteFixture(overrides: Partial<NoteNode> = {}): NoteNode {
  return {
    id: "note-1",
    filePath: "notes/existing.md",
    position: { x: 0, y: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("diffCanvas", () => {
  it("reports a created card as prev: null", () => {
    const prev = canvasFixture();
    const next = canvasFixture({ cards: [cardFixture()] });

    expect(diffCanvas(prev, next)).toEqual([{ kind: "card", id: "card-1", prev: null, next: cardFixture() }]);
  });

  it("reports a deleted edge as next: null", () => {
    const prev = canvasFixture({ edges: [edgeFixture()] });
    const next = canvasFixture();

    expect(diffCanvas(prev, next)).toEqual([{ kind: "edge", id: "edge-1", prev: edgeFixture(), next: null }]);
  });

  it("reports an updated group with both prev and next", () => {
    const prev = canvasFixture({ groups: [groupFixture({ position: { x: 0, y: 0 } })] });
    const next = canvasFixture({ groups: [groupFixture({ position: { x: 50, y: 50 } })] });

    expect(diffCanvas(prev, next)).toEqual([
      {
        kind: "group",
        id: "group-1",
        prev: groupFixture({ position: { x: 0, y: 0 } }),
        next: groupFixture({ position: { x: 50, y: 50 } }),
      },
    ]);
  });

  it("reports nothing for entities untouched between snapshots", () => {
    const card = cardFixture();
    const prev = canvasFixture({ cards: [card] });
    const next = canvasFixture({ cards: [card] });

    expect(diffCanvas(prev, next)).toEqual([]);
  });

  // CLIENT-190: "note" is a full undoable entity kind alongside card/edge/
  // group (docs/data-model/NoteNode.md: "movable/resizable/colorable like
  // other nodes") -- without this, a NoteNode mutation would silently
  // record an empty (and therefore dropped, `UndoManager.record`'s own
  // `changes.length === 0` guard) transaction.
  it("reports an updated note with both prev and next", () => {
    const prev = canvasFixture({ notes: [noteFixture({ position: { x: 0, y: 0 } })] });
    const next = canvasFixture({ notes: [noteFixture({ position: { x: 40, y: 60 } })] });

    expect(diffCanvas(prev, next)).toEqual([
      {
        kind: "note",
        id: "note-1",
        prev: noteFixture({ position: { x: 0, y: 0 } }),
        next: noteFixture({ position: { x: 40, y: 60 } }),
      },
    ]);
  });
});

describe("recordCanvasTransaction / undoLastTransaction / redoLastTransaction", () => {
  it("undo reverts the previous transaction (acceptance)", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const withCard = { ...canvas, cards: [cardFixture()] };
    store.setState({ canvas: withCard });
    recordCanvasTransaction(store, "createCard", canvas, withCard);

    expect(undoLastTransaction(store)).toBe(true);
    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("undo/redo round-trips a NoteNode transaction (CLIENT-190)", () => {
    const canvas = canvasFixture({ notes: [noteFixture({ position: { x: 0, y: 0 } })] });
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const moved = { ...canvas, notes: [noteFixture({ position: { x: 40, y: 60 } })] };
    store.setState({ canvas: moved });
    recordCanvasTransaction(store, "moveNote", canvas, moved);

    expect(undoLastTransaction(store)).toBe(true);
    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 0, y: 0 });

    expect(redoLastTransaction(store)).toBe(true);
    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 40, y: 60 });
  });

  it("undoes multiple transactions in LIFO order", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const withCard1 = { ...canvas, cards: [cardFixture({ id: "card-1" })] };
    store.setState({ canvas: withCard1 });
    recordCanvasTransaction(store, "createCard", canvas, withCard1);

    const withCard2 = { ...withCard1, cards: [...withCard1.cards, cardFixture({ id: "card-2" })] };
    store.setState({ canvas: withCard2 });
    recordCanvasTransaction(store, "createCard", withCard1, withCard2);

    undoLastTransaction(store);
    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);

    undoLastTransaction(store);
    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("redo re-applies an undone transaction", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const withCard = { ...canvas, cards: [cardFixture()] };
    store.setState({ canvas: withCard });
    recordCanvasTransaction(store, "createCard", canvas, withCard);

    undoLastTransaction(store);
    expect(store.getState().canvas?.cards).toEqual([]);

    expect(redoLastTransaction(store)).toBe(true);
    expect(store.getState().canvas?.cards).toEqual([cardFixture()]);
  });

  it("a new transaction clears the redo stack", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const withCard1 = { ...canvas, cards: [cardFixture({ id: "card-1" })] };
    store.setState({ canvas: withCard1 });
    recordCanvasTransaction(store, "createCard", canvas, withCard1);
    undoLastTransaction(store);
    expect(canRedo(store)).toBe(true);

    const withGroup = { ...canvas, groups: [groupFixture()] };
    store.setState({ canvas: withGroup });
    recordCanvasTransaction(store, "createGroup", canvas, withGroup);

    expect(canRedo(store)).toBe(false);
    expect(redoLastTransaction(store)).toBe(false);
  });

  it("undoing with nothing recorded is a no-op", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    expect(undoLastTransaction(store)).toBe(false);
    expect(canUndo(store)).toBe(false);
  });

  it("skips recording when nothing actually changed", () => {
    const canvas = canvasFixture({ cards: [cardFixture()] });
    const store = createAppStore({ ...createInitialAppState(), canvas });

    recordCanvasTransaction(store, "noop", canvas, canvas);

    expect(canUndo(store)).toBe(false);
  });

  it("attached persistence receives each saved and undone transaction", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const saved: Transaction[] = [];
    const undoneCalls: Array<{ id: string; undone: boolean }> = [];
    attachUndoPersistence(store, {
      save: (transaction) => saved.push(transaction),
      setUndone: (id, undone) => undoneCalls.push({ id, undone }),
    });

    const withCard = { ...canvas, cards: [cardFixture()] };
    store.setState({ canvas: withCard });
    recordCanvasTransaction(store, "createCard", canvas, withCard);

    expect(saved).toHaveLength(1);
    expect(saved[0].op).toBe("createCard");

    undoLastTransaction(store);
    expect(undoneCalls).toEqual([{ id: saved[0].id, undone: true }]);

    redoLastTransaction(store);
    expect(undoneCalls).toEqual([
      { id: saved[0].id, undone: true },
      { id: saved[0].id, undone: false },
    ]);
  });
});
