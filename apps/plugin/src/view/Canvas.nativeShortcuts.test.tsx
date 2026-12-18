// docs/client/Canvas.md, "Input bindings": "Shift+1 fits the whole Canvas in
// view; Shift+2 fits the current selection, matching native Canvas."
// A separate file from Canvas.test.tsx (CLIENT-053) because `vi.mock` is
// file-scoped — every other Canvas test needs React Flow's real
// `useReactFlow().fitView`, only this one needs it wrapped in a spy.
// Wrapping (not replacing) the real implementation is deliberate: jsdom's
// stubbed `ResizeObserver` (vitest.setup.ts) means React Flow never measures
// a real container size, so calling through to the real `fitView` here would
// be a silent no-op with nothing to assert on either way — spying on the
// call itself is what proves Shift+1/Shift+2 are wired to it, the same way
// Canvas.errorIsolation.test.tsx mocks a single dependency to observe a call
// rather than a pixel effect.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Card } from "@marble/types";

const fitView = vi.fn();

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    useReactFlow: () => ({ ...actual.useReactFlow(), fitView }),
  };
});

const { Canvas } = await import("./Canvas.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider } = await import("../state/context.js");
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

function card(id: string, x: number): Card {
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
  };
}

function twoCardCanvasStore(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [card("card-1", 0), card("card-2", 400)],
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

describe("native-parity shortcuts: zoom to fit / zoom to selection (CLIENT-053)", () => {
  it("Shift+1 fits the whole Canvas (fitView called with no node scope)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);
      fitView.mockClear();

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit1", shiftKey: true, bubbles: true }));
      });

      expect(fitView).toHaveBeenCalledTimes(1);
      expect(fitView).toHaveBeenCalledWith();
    });
  });

  it("Shift+2 fits the current single-card selection", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      fitView.mockClear();

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit2", shiftKey: true, bubbles: true }));
      });

      expect(fitView).toHaveBeenCalledTimes(1);
      expect(fitView).toHaveBeenCalledWith({ nodes: [{ id: "card-1" }] });
    });
  });

  it("Shift+2 fits the current multi-select batch (2+ shift-clicked cards)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode, secondNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
        secondNode!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
      });
      fitView.mockClear();

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit2", shiftKey: true, bubbles: true }));
      });

      expect(fitView).toHaveBeenCalledTimes(1);
      const call = fitView.mock.calls[0]![0] as { nodes: Array<{ id: string }> };
      expect(call.nodes.map((n) => n.id).sort()).toEqual(["card-1", "card-2"]);
    });
  });

  it("Shift+2 fits the entire Canvas when nothing is selected (acceptance: pick one, cover with a test)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);
      fitView.mockClear();

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit2", shiftKey: true, bubbles: true }));
      });

      expect(fitView).toHaveBeenCalledTimes(1);
      expect(fitView).toHaveBeenCalledWith(undefined);
    });
  });

  it("does not fire from typing inside a card's inline editor (acceptance: no conflict with editing)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      const textarea = firstNode!.querySelector<HTMLTextAreaElement>(".marble-card-node__editor")!;
      fitView.mockClear();

      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit1", shiftKey: true, bubbles: true }));
      });

      expect(fitView).not.toHaveBeenCalled();
    });
  });

  it("a plain '1'/'2' press (no Shift) does not trigger fitView", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);
      fitView.mockClear();

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit1", bubbles: true }));
        document.dispatchEvent(new KeyboardEvent("keydown", { code: "Digit2", bubbles: true }));
      });

      expect(fitView).not.toHaveBeenCalled();
    });
  });
});
