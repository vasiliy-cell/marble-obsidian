// CLIENT-149 (docs/client/Review.md, "Default side": Review Mode reveals the
// side *opposite* `defaultSide` -- back when defaultSide is front, front when
// defaultSide is back -- never a side hardcoded regardless of what
// defaultSide actually is). CardNode.tsx previously hardcoded "front" for
// every review-enabled card during an active session, which showed the
// card's own answer instead of the recall-testing question for nearly every
// card (defaultSide is front by default). These tests cover both defaultSide
// directions plus the "restores defaultSide on exit" and "non-review-enabled
// cards stay untouched" cases from the task's acceptance list.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";

// CLIENT-189 (docs/client/Client.md, "Markdown"): CardNode.tsx now renders
// both faces through the CLIENT-188 `ObsidianMarkdown` host, which can only
// ever call the real `MarkdownRenderer.render()` outside vitest/jsdom
// (obsidianMarkdownRuntime.ts's own comment: the "obsidian" package ships
// no runtime JS at all) -- same stand-in Canvas.test.tsx uses, so these
// review-side content assertions (which only care *which side's* raw text
// shows, never how it's formatted) keep working without a live Obsidian
// app.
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
    reviewEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWithCard(card: Card, reviewActive: boolean): AppStore {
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
    review: { ...initial.review, active: reviewActive, queue: reviewActive ? [card.id] : [] },
  });
}

function CardHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return <ReactFlow nodes={cardsToFlowNodes(canvas.cards, selection)} nodeTypes={{ card: CardNode }} />;
}

async function renderCard(container: HTMLElement, root: Root, store: AppStore) {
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

// CLIENT-165: both faces are permanently mounted -- the flipper's own
// rotation modifier (not which `.marble-card-node` happens to exist) decides
// which face is actually showing.
function contentText(container: HTMLElement): string {
  const showingBack = container
    .querySelector(".marble-card-node__flipper")
    ?.classList.contains("marble-card-node__flipper--back");
  const faceClass = showingBack ? ".marble-card-node--back" : ".marble-card-node--front";
  return container.querySelector(`${faceClass} .marble-card-node__content`)!.textContent ?? "";
}

describe("CardNode review-side rendering (CLIENT-149)", () => {
  it("shows back content when defaultSide is front and Review Mode is active", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture({ defaultSide: "front" }), true);
      await renderCard(container, root, store);

      expect(contentText(container)).toContain("back-content");
      expect(contentText(container)).not.toContain("front-content");
    });
  });

  it("shows front content when defaultSide is back and Review Mode is active", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture({ defaultSide: "back" }), true);
      await renderCard(container, root, store);

      expect(contentText(container)).toContain("front-content");
      expect(contentText(container)).not.toContain("back-content");
    });
  });

  it("leaves a non-review-enabled card on its own defaultSide during an active session", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture({ defaultSide: "front", reviewEnabled: false }), true);
      await renderCard(container, root, store);

      expect(contentText(container)).toContain("front-content");
      expect(contentText(container)).not.toContain("back-content");
    });
  });

  it("restores the card's own defaultSide once Review Mode ends", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard(cardFixture({ defaultSide: "front" }), true);
      await renderCard(container, root, store);
      expect(contentText(container)).toContain("back-content");

      await act(async () => {
        store.setState((state) => ({ ...state, review: { ...state.review, active: false } }));
      });

      expect(contentText(container)).toContain("front-content");
      expect(contentText(container)).not.toContain("back-content");
    });
  });
});
