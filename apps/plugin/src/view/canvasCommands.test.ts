import { describe, expect, it } from "vitest";
import type { App, WorkspaceLeaf } from "obsidian";
import type { Canvas, Card } from "@marble/types";
import { createAppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { createCard, startPendingGeneration } from "../state/actions.js";
import { isEditableTarget, redoFocusedCanvas, startReviewFocusedCanvas, undoFocusedCanvas } from "./canvasCommands.js";
import { hydrateCardLearning } from "../state/learning.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

function canvasFixture(): Canvas {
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
  };
}

function cardFixtureDue(id: string): Card {
  return {
    id,
    title: "t",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Minimal in-memory stand-in for Obsidian's App/Workspace, same style as
 * activateCanvasView.test.ts — a fake `CanvasView` matched by
 * `getViewType()`, never the real (untestable, real-Obsidian-only) class. */
function fakeAppWithFocusedCanvasView(store: ReturnType<typeof createAppStore>) {
  const view = { getViewType: () => VIEW_TYPE_CANVAS, getStore: () => store };
  const leaf = { view } as unknown as WorkspaceLeaf;
  const app = { workspace: { activeLeaf: leaf } } as unknown as App;
  return app;
}

function fakeAppWithNoCanvasViewFocused() {
  const view = { getViewType: () => "markdown", getStore: () => undefined };
  const leaf = { view } as unknown as WorkspaceLeaf;
  const app = { workspace: { activeLeaf: leaf } } as unknown as App;
  return app;
}

function fakeAppWithNoFocusedLeaf() {
  return { workspace: { activeLeaf: null } } as unknown as App;
}

describe("undoFocusedCanvas / redoFocusedCanvas (CLIENT-040)", () => {
  it("undoes on the focused Canvas view's store", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    createCard(store, {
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
    });
    expect(store.getState().canvas?.cards).toHaveLength(1);

    undoFocusedCanvas(fakeAppWithFocusedCanvasView(store));

    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("redoes on the focused Canvas view's store", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    createCard(store, {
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
    });
    undoFocusedCanvas(fakeAppWithFocusedCanvasView(store));
    expect(store.getState().canvas?.cards).toEqual([]);

    redoFocusedCanvas(fakeAppWithFocusedCanvasView(store));

    expect(store.getState().canvas?.cards).toHaveLength(1);
  });

  it("is a no-op, not an error, when the focused leaf isn't a Marble view (acceptance: doesn't hijack elsewhere)", () => {
    expect(() => undoFocusedCanvas(fakeAppWithNoCanvasViewFocused())).not.toThrow();
    expect(() => redoFocusedCanvas(fakeAppWithNoCanvasViewFocused())).not.toThrow();
  });

  it("is a no-op, not an error, when nothing is focused at all", () => {
    expect(() => undoFocusedCanvas(fakeAppWithNoFocusedLeaf())).not.toThrow();
    expect(() => redoFocusedCanvas(fakeAppWithNoFocusedLeaf())).not.toThrow();
  });

  it("undo is a no-op while the focused canvas's generation is streaming (acceptance)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    createCard(store, {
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
    });
    startPendingGeneration(store, false);

    undoFocusedCanvas(fakeAppWithFocusedCanvasView(store));

    expect(store.getState().canvas?.cards).toHaveLength(1);
  });
});

// REVIEW-011, docs/client/Review.md, "Review session": "also exposed as an
// Obsidian command" — same nothing-due guard as the visible Start Review
// control (view/StartReviewButton.tsx).
describe("startReviewFocusedCanvas (REVIEW-011)", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  it("starts a session on the focused Canvas view's store when cards are due", () => {
    const canvas: Canvas = { ...canvasFixture(), cards: [{ ...cardFixtureDue("card-1") }] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(
      store,
      new Map([["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }]]),
    );

    const outcome = startReviewFocusedCanvas(fakeAppWithFocusedCanvasView(store), now);

    expect(outcome).toBe("started");
    expect(store.getState().review.active).toBe(true);
    expect(store.getState().review.queue).toEqual(["card-1"]);
  });

  it("reports 'nothing-due' and does not start a session when no cards are due", () => {
    const canvas: Canvas = { ...canvasFixture(), cards: [] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const outcome = startReviewFocusedCanvas(fakeAppWithFocusedCanvasView(store), now);

    expect(outcome).toBe("nothing-due");
    expect(store.getState().review.active).toBe(false);
  });

  it("reports 'no-canvas-focused' when the focused leaf isn't a Marble view", () => {
    const outcome = startReviewFocusedCanvas(fakeAppWithNoCanvasViewFocused(), now);

    expect(outcome).toBe("no-canvas-focused");
  });

  it("reports 'no-canvas-focused' when nothing is focused at all", () => {
    const outcome = startReviewFocusedCanvas(fakeAppWithNoFocusedLeaf(), now);

    expect(outcome).toBe("no-canvas-focused");
  });
});

describe("isEditableTarget (CLIENT-040)", () => {
  it("is true for a keydown on an <input>", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    const evt = new KeyboardEvent("keydown", { key: "z" });
    Object.defineProperty(evt, "target", { value: input });

    expect(isEditableTarget(evt)).toBe(true);
  });

  it("is true for a keydown on a <textarea> (Card front/back editor, CLIENT-037)", () => {
    const textarea = document.createElement("textarea");
    document.body.appendChild(textarea);
    const evt = new KeyboardEvent("keydown", { key: "z" });
    Object.defineProperty(evt, "target", { value: textarea });

    expect(isEditableTarget(evt)).toBe(true);
  });

  it("is false for a keydown elsewhere in the Canvas (e.g. the view's root div)", () => {
    const div = document.createElement("div");
    document.body.appendChild(div);
    const evt = new KeyboardEvent("keydown", { key: "z" });
    Object.defineProperty(evt, "target", { value: div });

    expect(isEditableTarget(evt)).toBe(false);
  });
});
