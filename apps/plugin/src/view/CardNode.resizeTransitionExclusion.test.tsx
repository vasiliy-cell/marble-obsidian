// CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- project-owner
// decision 2026-07-25, live testing: resizing a card didn't visibly grow/
// shrink until the mouse was released). CLIENT-146 gave `.react-flow__node`
// a CSS transition on transform/width/height, excluded during an actual
// resize via a `marble-node-resizing` class this component toggled through
// local `isResizing` state -- but no state change was actually needed for
// that exclusion to be safe (this component's own local state re-render
// never touched Canvas.tsx's controlled `nodes` prop), and removing the
// transition itself entirely (styles.ts) makes the class moot either way:
// there's nothing left to except a resize from. `onResizeEnd` remains the
// one prop with a real job -- committing the final size/position via
// resizeCard -- which this file now covers directly.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";

let latestResizerProps: { onResizeEnd?: (event: unknown, params: unknown) => void } = {};

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    NodeResizer: (props: { onResizeEnd?: (event: unknown, params: unknown) => void }) => {
      latestResizerProps = props;
      return null;
    },
  };
});

const { CardNode } = await import("./CardNode.js");
const { cardsToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, useAppState } = await import("../state/context.js");
const { selectCard } = await import("../state/actions.js");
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

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "Card One",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWithCard(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [cardFixture()],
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

function CardHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return <ReactFlow nodes={cardsToFlowNodes(canvas.cards, selection)} nodeTypes={{ card: CardNode }} />;
}

async function renderSelectedCard(container: HTMLElement, root: Root, store: AppStore) {
  selectCard(store, "card-1");
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ReactFlowProvider>
          <CardHarness />
        </ReactFlowProvider>
      </AppStoreProvider>,
    );
  });
}

describe("CardNode commits a resize's final size/position via onResizeEnd (CLIENT-063/161)", () => {
  it("commits the final size and position via the real resizeCard action", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderSelectedCard(container, root, store);

      await act(async () => {
        latestResizerProps.onResizeEnd?.(undefined, { x: 0, y: 0, width: 300, height: 200 });
      });

      expect(store.getState().canvas?.cards[0]?.size).toEqual({ width: 300, height: 200 });
    });
  });
});
