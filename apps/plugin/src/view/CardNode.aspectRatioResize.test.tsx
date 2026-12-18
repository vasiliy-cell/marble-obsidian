// CLIENT-194 (docs/client/Canvas.md TODO / owner decision 2026-08-22: "holding
// Shift while dragging any of a card's resize handles preserves the card's
// aspect ratio at gesture start"). This wiring delegates the actual ratio/
// clamp math to `@xyflow/react`'s own `NodeResizer`/`XYResizer`
// (`keepAspectRatio` prop) rather than duplicating it -- see CardNode.tsx's
// own CLIENT-194 comment for why. What CardNode.tsx *does* own, and what this
// file covers, is deriving that boolean prop from live Shift-key state: false
// by default, true only while Shift is held, reactive mid-gesture (a toggle
// while the resizer is shown updates the prop without unmounting it), and
// reset whenever the resizer (re)appears rather than trusting a stale value
// from before it was last hidden. Same mock/harness pattern
// CardNode.resizeTransitionExclusion.test.tsx (CLIENT-063/161) already
// established for jsdom's inability to drive a real NodeResizer drag.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";

let latestResizerProps: { keepAspectRatio?: boolean; minWidth?: number; minHeight?: number } = {};

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    NodeResizer: (props: { keepAspectRatio?: boolean; minWidth?: number; minHeight?: number }) => {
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
const { selectCard, clearSelection } = await import("../state/actions.js");
const { ASSUMED_CARD_WIDTH, ASSUMED_CARD_HEIGHT } = await import("@marble/shared");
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

function pressShift() {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift" }));
}

function releaseShift() {
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift" }));
}

describe("CardNode Shift+resize aspect-ratio lock (CLIENT-194)", () => {
  it("passes keepAspectRatio=false to NodeResizer while Shift is not held", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderSelectedCard(container, root, store);

      expect(latestResizerProps.keepAspectRatio).toBe(false);
    });
  });

  it("flips keepAspectRatio to true the instant Shift is pressed, live (no re-selection needed)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderSelectedCard(container, root, store);

      await act(async () => {
        pressShift();
      });

      expect(latestResizerProps.keepAspectRatio).toBe(true);
    });
  });

  it("flips back to false on Shift release, supporting a mid-gesture toggle", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderSelectedCard(container, root, store);

      await act(async () => {
        pressShift();
      });
      expect(latestResizerProps.keepAspectRatio).toBe(true);

      await act(async () => {
        releaseShift();
      });
      expect(latestResizerProps.keepAspectRatio).toBe(false);

      await act(async () => {
        pressShift();
      });
      expect(latestResizerProps.keepAspectRatio).toBe(true);
    });
  });

  it("does not leak a held-Shift lock across deselect/reselect once Shift is no longer down", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderSelectedCard(container, root, store);

      await act(async () => {
        pressShift();
      });
      expect(latestResizerProps.keepAspectRatio).toBe(true);

      await act(async () => {
        releaseShift();
        clearSelection(store);
      });

      await act(async () => {
        selectCard(store, "card-1");
      });

      expect(latestResizerProps.keepAspectRatio).toBe(false);
    });
  });

  it("still passes the existing minimum-footprint clamp through unchanged", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderSelectedCard(container, root, store);

      expect(latestResizerProps.minWidth).toBe(ASSUMED_CARD_WIDTH);
      expect(latestResizerProps.minHeight).toBe(ASSUMED_CARD_HEIGHT);
    });
  });
});
