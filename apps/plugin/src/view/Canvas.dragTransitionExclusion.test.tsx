// CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- project-owner
// decision 2026-07-25, live testing + a live MutationObserver trace against
// the actual running plugin: a real move/resize drag changed a card's DOM
// `style` exactly once, at the very end, never mid-gesture). Two prior
// attempts (CLIENT-146/150) chased this as a CSS-transition timing problem;
// the real cause was that Canvas.tsx never wired an `onNodesChange` handler,
// which is the one channel @xyflow/react's own per-frame internal drag/
// resize position update actually flows through (its own `error015` warns
// exactly about this: "dragging a node that is not initialized. Please use
// onNodesChange"). This file covers both halves of the real fix: the live
// echo (`onNodesChange` populating `liveNodeOverrides`, reflected into
// `flowNodes`) and the existing final commit (`onNodeDragStop` ->
// moveCards/moveGroupWithMembers, CLIENT-050/051).
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Card, Group } from "@marble/types";
import type { Node, NodeChange } from "@xyflow/react";

let latestDragStop: ((event: MouseEvent | TouchEvent, node: Node, nodes: Node[]) => void) | undefined;
let latestNodesChange: ((changes: NodeChange[]) => void) | undefined;

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: (props: React.ComponentProps<typeof actual.ReactFlow>) => {
      latestDragStop = props.onNodeDragStop;
      latestNodesChange = props.onNodesChange;
      return <actual.ReactFlow {...props} />;
    },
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

function groupedCanvasStore(): AppStore {
  const group: Group = {
    id: "group-1",
    title: "Group",
    color: "#4287f5",
    position: { x: 0, y: 0 },
    size: { width: 200, height: 200 },
    cardIds: ["card-1"],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [card("card-1", 0)],
      edges: [],
      groups: [group],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

function fakeNode(id: string, type: "card" | "group", position = { x: 0, y: 0 }): Node {
  return { id, type, position, data: {} };
}

// `onNodeDragStop` never reads its own `event` argument (Canvas.tsx only
// uses `node`/`nodes`) -- a real `MouseEvent` instance satisfies the type
// without needing per-call values.
const fakeDragEvent = new MouseEvent("mousemove");

describe("Canvas echoes a live drag/resize into rendered node position/size (CLIENT-161)", () => {
  it("reflects a position change's live coordinates while dragging: true, before any commit to Application State", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestNodesChange?.([{ id: "card-1", type: "position", position: { x: 77, y: 88 }, dragging: true }]);
      });

      const node = container.querySelector('.react-flow__node[data-id="card-1"]')!;
      expect(node.getAttribute("style")).toContain("translate(77px,88px)");
      // Application State itself is untouched until onNodeDragStop commits.
      expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 0, y: 0 });
    });
  });

  it("clears the live echo once dragging turns false, handing rendering back to Application State's own committed position", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestNodesChange?.([{ id: "card-1", type: "position", position: { x: 77, y: 88 }, dragging: true }]);
      });
      await act(async () => {
        latestNodesChange?.([{ id: "card-1", type: "position", position: { x: 77, y: 88 }, dragging: false }]);
        latestDragStop?.(fakeDragEvent, fakeNode("card-1", "card", { x: 77, y: 88 }), [
          fakeNode("card-1", "card", { x: 77, y: 88 }),
        ]);
      });

      const node = container.querySelector('.react-flow__node[data-id="card-1"]')!;
      expect(node.getAttribute("style")).toContain("translate(77px,88px)");
      expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 77, y: 88 });
    });
  });

  it("reflects a dimensions change's live width/height while resizing: true", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestNodesChange?.([
          { id: "card-1", type: "dimensions", dimensions: { width: 333, height: 222 }, resizing: true },
        ]);
      });

      const node = container.querySelector('.react-flow__node[data-id="card-1"]')!;
      expect(node.getAttribute("style")).toContain("width: 333px");
      expect(node.getAttribute("style")).toContain("height: 222px");
      expect(store.getState().canvas?.cards[0]?.size).toBeUndefined();
    });
  });

  it("ignores a dimensions change with no resizing flag (an ordinary content-measurement event, not a live gesture)", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestNodesChange?.([{ id: "card-1", type: "dimensions", dimensions: { width: 999, height: 999 } }]);
      });

      const node = container.querySelector('.react-flow__node[data-id="card-1"]')!;
      expect(node.getAttribute("style")).not.toContain("width: 999px");
    });
  });

  // project-owner decision 2026-07-25 (live testing): resizing from the
  // top/left handle grew the card in the wrong direction because its own
  // accompanying position shift arrives with `dragging` left `undefined`
  // (not a move-drag's explicit `true`/`false`) and was being silently
  // dropped.
  it("reflects a resize-driven position change even when its dragging flag is left undefined", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestNodesChange?.([
          { id: "card-1", type: "position", position: { x: -40, y: 0 } },
          { id: "card-1", type: "dimensions", dimensions: { width: 280, height: 120 }, resizing: true },
        ]);
      });

      const node = container.querySelector('.react-flow__node[data-id="card-1"]')!;
      expect(node.getAttribute("style")).toContain("translate(-40px,0px)");
      expect(node.getAttribute("style")).toContain("width: 280px");
      expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 0, y: 0 });
    });
  });
});

describe("Canvas commits a move drag's final position via onNodeDragStop (CLIENT-050/051/161)", () => {
  it("moves every card in the drag's own node set via moveCards once onNodeDragStop fires", async () => {
    await withContainer(async (container, root) => {
      const store = twoCardCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestDragStop?.(fakeDragEvent, fakeNode("card-1", "card", { x: 10, y: 20 }), [
          fakeNode("card-1", "card", { x: 10, y: 20 }),
          fakeNode("card-2", "card", { x: 410, y: 20 }),
        ]);
      });

      expect(store.getState().canvas?.cards.map((c) => c.position)).toEqual([
        { x: 10, y: 20 },
        { x: 410, y: 20 },
      ]);
    });
  });

  it("moves a Group and its members via moveGroupWithMembers once its own body-drag commits", async () => {
    await withContainer(async (container, root) => {
      const store = groupedCanvasStore();
      await renderCanvas(container, root, store);

      await act(async () => {
        latestDragStop?.(fakeDragEvent, fakeNode("group-1", "group", { x: 50, y: 50 }), [
          fakeNode("group-1", "group", { x: 50, y: 50 }),
        ]);
      });

      expect(store.getState().canvas?.groups[0]?.position).toEqual({ x: 50, y: 50 });
    });
  });
});
