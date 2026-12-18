// CLIENT-213 (docs/client/Canvas.md, "Node rendering" -- project-owner
// decision 2026-08-30, revised 2026-08-31 after a second live pass): a
// card's read-mode content div used to carry React Flow's `nowheel` class
// unconditionally, so any wheel gesture over an unfocused/unselected card
// with overflowing content scrolled its content internally instead of
// panning the Canvas, unlike native Obsidian Canvas (which only captures
// scroll once a card has actually been clicked). The first fix gated
// `nowheel` on `data.editing` only, which went too far the other way: a
// single click (select, not yet Editing) left the card's wheel gesture
// captured by neither the card nor the Canvas pan. Fixed by gating on
// `selected || data.editing`, matching NoteNode.tsx's own `selected` gate
// (a NoteNode has no edit mode). The already-correct editor-mode behavior
// (CardEditor's own textarea/live-preview host always carrying `nowheel`
// since it only exists while editing) is untouched and not re-asserted here
// -- CLIENT-079/CLIENT-199 already cover it.
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";

const { CardNode } = await import("./CardNode.js");
const { cardsToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, useAppState } = await import("../state/context.js");
const { selectCard, enterCardEditMode } = await import("../state/actions.js");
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
    front: "front content",
    back: "back content",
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

async function renderCard(container: HTMLElement, root: Root, store: AppStore) {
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

describe("CardNode read-mode content div gates 'nowheel' on selected || data.editing (CLIENT-213)", () => {
  it("carries no 'nowheel' class while untouched (never clicked) -- wheel gesture must pass through to Canvas pan", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderCard(container, root, store);

      const contents = container.querySelectorAll(".marble-card-node__content");
      expect(contents.length).toBeGreaterThan(0);
      contents.forEach((el) => expect(el.classList.contains("nowheel")).toBe(false));
    });
  });

  it("gains 'nowheel' once merely selected (single click, not yet Editing)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderCard(container, root, store);
      await act(async () => {
        selectCard(store, "card-1");
      });

      const contents = container.querySelectorAll(".marble-card-node__content");
      expect(contents.length).toBeGreaterThan(0);
      contents.forEach((el) => expect(el.classList.contains("nowheel")).toBe(true));
    });
  });

  it("gains 'nowheel' once the card enters Editing, including on the currently-hidden face's own content div", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderCard(container, root, store);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      // The shown (front, default side) face swaps to CardEditor entirely --
      // only the hidden back face still renders `.marble-card-node__content`.
      const contents = container.querySelectorAll(".marble-card-node__content");
      expect(contents.length).toBe(1);
      expect(contents[0]?.classList.contains("nowheel")).toBe(true);
      expect(container.querySelector(".marble-card-node__editor")).not.toBeNull();
    });
  });
});
