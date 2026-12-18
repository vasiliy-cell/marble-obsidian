// CLIENT-234 (live-testing report 2026-09-08: "кнопка цвета карточки
// перестала работать" -- the card's color-change button stopped working).
// A prior cycle's static read of CardNode.tsx's toolbar-color-toggle/
// ColorPresetSwatches/setCardColor wiring found nothing obviously broken,
// and flagged GroupNode.test.tsx's CLIENT-105 regression test (a real past
// bug of exactly this class -- the toolbar rendered inside a
// `pointer-events: none` node wrapper, so real clicks silently fell through
// even though `setGroupColor` itself was never a no-op) as a plausible
// precedent. This suite mirrors that harness for CardNode's own Change
// Color toggle -- a store-backed, portal-aware click-through test the repo
// had no equivalent of for cards -- to get real dispatch/store/render
// evidence instead of another guess.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";

// Same stand-in reviewSide.test.tsx already uses -- ObsidianMarkdown can
// only call the real MarkdownRenderer outside jsdom.
vi.mock("./ObsidianMarkdown.js", () => ({
  ObsidianMarkdown: ({ markdown, className }: { markdown: string; className?: string }) => (
    <div className={className ?? "marble-obsidian-markdown"}>
      <p>{markdown}</p>
    </div>
  ),
}));

const { CardNode } = await import("./CardNode.js");
const { cardsToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, useAppState } = await import("../state/context.js");
const { selectCard } = await import("../state/actions.js");
const { SelectionToolbarPortalContext } = await import("./SelectionToolbarPortal.js");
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
    front: "front-content",
    back: "back-content",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWithCard(card: Card): AppStore {
  const initial = createInitialAppState();
  return createAppStore({
    ...initial,
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [card],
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

// CLIENT-100: CardToolbar (via the shared SelectionToolbar shell) portals
// into whatever DOM node SelectionToolbarPortalContext provides -- pointing
// it at this harness's own `container` keeps every `container.querySelector`
// assertion below valid, same convention GroupNode.test.tsx/MarbleEdge.test.tsx
// already use.
async function renderSelectedCard(container: HTMLElement, root: Root, store: AppStore) {
  selectCard(store, "card-1");
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <SelectionToolbarPortalContext.Provider value={container}>
          <ReactFlowProvider>
            <CardHarness />
          </ReactFlowProvider>
        </SelectionToolbarPortalContext.Provider>
      </AppStoreProvider>,
    );
  });
}

describe("CardNode Change Color toolbar (CLIENT-234 regression coverage)", () => {
  it("renders the toolbar outside any pointer-events-disabled node wrapper, so Change Color is actually reachable by a real click", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture());
      await renderSelectedCard(container, root, store);

      const nodeWrapper = container.querySelector(".react-flow__node-card");
      expect(nodeWrapper).not.toBeNull();
      expect(nodeWrapper!.querySelector(".marble-card-node__toolbar")).toBeNull();
      expect(nodeWrapper!.querySelector(".marble-card-node__toolbar-color-toggle")).toBeNull();
      expect(container.querySelector(".marble-card-node__toolbar-color-toggle")).not.toBeNull();
    });
  });

  it("Change Color opens a submenu with exactly 5 presets plus the full picker; a preset applies via setCardColor", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture());
      await renderSelectedCard(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-card-node__toolbar-color-toggle");
      expect(toggle).not.toBeNull();
      expect(toggle!.disabled).toBe(false);

      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const presets = container.querySelectorAll<HTMLButtonElement>(".marble-toolbar-color-preset");
      expect(presets).toHaveLength(5);

      await act(async () => {
        presets[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.cards[0]?.color).toBeTruthy();
      // Submenu closes once a preset is picked, same as Group's/Edge's own.
      expect(container.querySelector(".marble-toolbar-color-preset")).toBeNull();
    });
  });

  it("picking a preset color end to end (dispatch -> store -> re-render) visibly changes the card's rendered background", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture());
      await renderSelectedCard(container, root, store);

      const cardBox = container.querySelector<HTMLElement>(".marble-card-node")!;
      const backgroundBefore = cardBox.style.backgroundColor;

      const toggle = container.querySelector<HTMLButtonElement>(".marble-card-node__toolbar-color-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const preset = container.querySelector<HTMLButtonElement>(".marble-toolbar-color-preset");
      await act(async () => {
        preset!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const newColor = store.getState().canvas?.cards[0]?.color;
      expect(newColor).toBeTruthy();

      const cardBoxAfter = container.querySelector<HTMLElement>(".marble-card-node")!;
      expect(cardBoxAfter.style.backgroundColor).not.toBe(backgroundBefore);
      expect(cardBoxAfter.style.backgroundColor).toContain(`color-mix(in srgb, ${newColor}`);
    });
  });

  it("the full color picker also applies via setCardColor", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture());
      await renderSelectedCard(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-card-node__toolbar-color-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const picker = container.querySelector<HTMLInputElement>(".marble-card-node__toolbar-color");
      expect(picker).not.toBeNull();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(picker, "#123456");
        picker!.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(store.getState().canvas?.cards[0]?.color).toBe("#123456");
    });
  });
});
