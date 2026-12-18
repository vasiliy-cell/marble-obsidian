// docs/client/Canvas.md, "Manual creation and deletion": "Ctrl/Cmd+C copies
// the current card selection (single or multi); Ctrl/Cmd+X cuts it (copy,
// then delete, same integrity cascade as Delete/Backspace); Ctrl/Cmd+V
// pastes a duplicate of whatever was last copied/cut, offset from the
// original position, minting fresh ids — matching native Obsidian Canvas's
// own copy/cut/paste-as-duplicate behavior for selected nodes." A separate
// file from Canvas.test.tsx for the same reason Canvas.nativeShortcuts.
// test.tsx is (CLIENT-053's own comment) — none of these need a mocked
// dependency, but grouping CLIENT-059's whole surface together keeps it
// easy to find.
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Card } from "@marble/types";
import { Canvas } from "./Canvas.js";
import { createAppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
type AppStore = ReturnType<typeof createAppStore>;

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderCanvas(container: HTMLElement, root: Root, store: AppStore) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <Canvas />
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function card(id: string, x: number, overrides: Partial<Card> = {}): Card {
  return {
    id,
    title: id,
    front: `front ${id}`,
    back: `back ${id}`,
    tags: [],
    position: { x, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function twoCardCanvasStore(overrides: Partial<Card> = {}): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [card("card-1", 0, overrides), card("card-2", 400)],
      edges: [],
      groups: [],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

function ctrlKeydown(key: string, extra: KeyboardEventInit = {}): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, ...extra }));
}

describe("copy/cut/paste for selected cards (CLIENT-059)", () => {
  it("copy-then-paste: Ctrl+C then Ctrl+V duplicates the selected card with a fresh id, offset position, and selects it", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(store.getState().selection.context).toEqual({ type: "card", id: "card-1" });

      await act(async () => {
        ctrlKeydown("c");
      });
      // No visible side effect from copy alone.
      expect(store.getState().canvas?.cards).toHaveLength(2);

      await act(async () => {
        ctrlKeydown("v");
      });

      const cards = store.getState().canvas!.cards;
      expect(cards).toHaveLength(3);
      const duplicate = cards.find((c) => c.id !== "card-1" && c.id !== "card-2")!;
      expect(duplicate.front).toBe("front card-1");
      expect(duplicate.position).not.toEqual({ x: 0, y: 0 });
      // The new card becomes the selection.
      expect(store.getState().selection.context).toEqual({ type: "card", id: duplicate.id });
    });
  });

  it("cut-then-paste: Ctrl+X removes the card (via the delete integrity cascade) and Ctrl+V re-creates a duplicate", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      // Give card-1 a connected edge so the cascade has something to prove.
      store.setState({
        canvas: {
          ...store.getState().canvas!,
          edges: [{ id: "edge-1", fromId: "card-1", toId: "card-2", type: "RELATED_TO", createdAt: "2026-01-01T00:00:00.000Z" }],
        },
      });
      await renderCanvas(container, root, store);

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      await act(async () => {
        ctrlKeydown("x");
      });

      expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-2"]);
      expect(store.getState().canvas?.edges).toEqual([]);
      expect(store.getState().selection.context).toEqual({ type: "none" });

      await act(async () => {
        ctrlKeydown("v");
      });

      const cards = store.getState().canvas!.cards;
      expect(cards).toHaveLength(2);
      const duplicate = cards.find((c) => c.id !== "card-2")!;
      expect(duplicate.front).toBe("front card-1");
      expect(store.getState().selection.context).toEqual({ type: "card", id: duplicate.id });
    });
  });

  it("copies and pastes a multi-card selection together, selecting both duplicates", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode, secondNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        secondNode!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      });

      await act(async () => {
        ctrlKeydown("c");
      });
      await act(async () => {
        ctrlKeydown("v");
      });

      const cards = store.getState().canvas!.cards;
      expect(cards).toHaveLength(4);
      const newIds = cards.filter((c) => c.id !== "card-1" && c.id !== "card-2").map((c) => c.id);
      expect(newIds).toHaveLength(2);

      const groupButton = container.querySelector<HTMLButtonElement>(".marble-group-button");
      expect(groupButton?.textContent).toBe("Group (2 cards)");
    });
  });

  it("does not fire from typing inside a card's inline editor (native text copy/paste stays unaffected)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      const textarea = firstNode!.querySelector<HTMLTextAreaElement>(".marble-card-node__editor")!;

      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "c", ctrlKey: true, bubbles: true }));
      });
      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "x", ctrlKey: true, bubbles: true }));
      });
      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
      });

      // Nothing was copied, cut, or pasted -- both cards are exactly as they
      // started, and the card being edited is still there.
      expect(store.getState().canvas?.cards.map((c) => c.id).sort()).toEqual(["card-1", "card-2"]);
      expect(store.getState().selection.editingCardId).toBe("card-1");
    });
  });

  it("Ctrl+V is a no-op with nothing on the clipboard", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        ctrlKeydown("v");
      });

      expect(store.getState().canvas?.cards).toHaveLength(2);
    });
  });

  it("Ctrl+C with nothing selected does not throw and has no effect", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        ctrlKeydown("c");
      });
      await act(async () => {
        ctrlKeydown("v");
      });

      expect(store.getState().canvas?.cards).toHaveLength(2);
    });
  });

  it("Ctrl+X does nothing while the Canvas is locked (generation streaming/pending review)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      await act(async () => {
        store.setState({
          pending: { ...store.getState().pending, active: true, canvas: store.getState().canvas },
        });
      });

      await act(async () => {
        ctrlKeydown("x");
      });

      // Real Canvas untouched while locked.
      expect(store.getState().canvas?.cards).toHaveLength(2);
    });
  });
});
