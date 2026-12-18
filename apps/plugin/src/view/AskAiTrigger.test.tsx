import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Canvas, Card, Group } from "@marble/types";
import { AskAiTrigger } from "./AskAiTrigger.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import { selectCard, selectEdge, selectGroup, selectText } from "../state/actions.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderTrigger(container: HTMLElement, root: Root, store: AppStore, onInvoke: () => void) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <AskAiTrigger onInvoke={onInvoke} />
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function card(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "TCP",
    front: "front markdown",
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

function group(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Networking",
    color: "#ffffff",
    position: { x: 0, y: 0 },
    size: { width: 200, height: 150 },
    cardIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function canvasWith(cards: Card[] = [], groups: Group[] = []): Canvas {
  return {
    id: "canvas-1",
    title: "Test",
    cards,
    edges: [],
    groups,
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("AskAiTrigger (CHAT-011)", () => {
  it("renders nothing with no selection", async () => {
    await withContainer(async (container, root) => {
      await renderTrigger(container, root, createAppStore(), vi.fn());
      expect(container.querySelector(".marble-ask-ai-trigger")).toBeNull();
    });
  });

  // CLIENT-085: a selected Card now gets Ask AI from its own floating
  // toolbar (CardNode.tsx's CardToolbar, via the shared SelectionToolbar
  // shell) instead — rendering this separately-anchored trigger for the
  // same selection too would be exactly the "two floating things over the
  // same object, drifting/overlapping" bug docs/client/Canvas.md's
  // "Selection toolbars" section calls out. Card, Edge, and (CLIENT-089)
  // Group selections all now carry this exact same toolbar-hosted Ask AI
  // action, so only a "text" selection (no toolbar of its own to migrate
  // onto) is left to exercise this component's generic behavior — the
  // remaining tests below select text via `selectText` instead of a Card/
  // Group.
  it("renders nothing when a card is selected (its own toolbar's Ask AI action covers this instead)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()]) });
      selectCard(store, "card-1");
      await renderTrigger(container, root, store, vi.fn());

      expect(container.querySelector(".marble-ask-ai-trigger")).toBeNull();
    });
  });

  // CLIENT-088: a selected Edge now gets Ask AI from its own floating
  // toolbar (MarbleEdge.tsx's EdgeToolbar, via the shared SelectionToolbar
  // shell) instead — same "two floating things over the same object" bug
  // this component's own CLIENT-085 comment already documents for Cards.
  it("renders nothing when an edge is selected (its own toolbar's Ask AI action covers this instead)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: {
          ...canvasWith([card(), card({ id: "card-2" })]),
          edges: [
            {
              id: "edge-1",
              fromId: "card-1",
              toId: "card-2",
              type: "RELATED_TO",
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      });
      selectEdge(store, "edge-1");
      await renderTrigger(container, root, store, vi.fn());

      expect(container.querySelector(".marble-ask-ai-trigger")).toBeNull();
    });
  });

  // CLIENT-089: a selected Group now gets Ask AI from its own floating
  // toolbar (GroupNode.tsx's GroupToolbar, via the shared SelectionToolbar
  // shell) instead — same "two floating things over the same object" bug
  // this component's own CLIENT-085 comment already documents for Cards.
  it("renders nothing when a group is selected (its own toolbar's Ask AI action covers this instead)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([], [group()]) });
      selectGroup(store, "group-1");
      await renderTrigger(container, root, store, vi.fn());

      expect(container.querySelector(".marble-ask-ai-trigger")).toBeNull();
    });
  });

  it("shows the trigger once a text selection exists (docs/client/Chat.md flow: 'Select ... -> Ask AI')", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()]) });
      selectText(store, "card-1", "front", "hello world");
      await renderTrigger(container, root, store, vi.fn());

      expect(container.querySelector(".marble-ask-ai-trigger")).not.toBeNull();
    });
  });

  // CLIENT-073: shares the token-system button treatment (styles.ts's
  // "marble-button marble-button--primary") with the other primary-action
  // controls the design pass lists.
  it("shares the marble-button primary styling", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()]) });
      selectText(store, "card-1", "front", "hello world");
      await renderTrigger(container, root, store, vi.fn());

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      expect(button.classList.contains("marble-button")).toBe(true);
      expect(button.classList.contains("marble-button--primary")).toBe(true);
    });
  });

  it("clicking it creates a removable pill for the current selection and invokes onInvoke", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()]) });
      selectText(store, "card-1", "front", "hello world");
      const onInvoke = vi.fn();
      await renderTrigger(container, root, store, onInvoke);

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().chat.pills).toHaveLength(1);
      expect(store.getState().chat.pills[0]).toMatchObject({
        label: "Selected Text",
        context: { type: "text", cardId: "card-1", side: "front", text: "hello world" },
      });
      expect(onInvoke).toHaveBeenCalledTimes(1);
    });
  });

  it("creates a [Selected Text] pill for a text selection (acceptance: 'Ask AI on a text selection creates a [Selected Text x] pill')", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()]) });
      selectText(store, "card-1", "front", "hello world");
      const onInvoke = vi.fn();
      await renderTrigger(container, root, store, onInvoke);

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().chat.pills).toHaveLength(1);
      expect(store.getState().chat.pills[0]).toMatchObject({
        label: "Selected Text",
        context: { type: "text", cardId: "card-1", side: "front", text: "hello world" },
      });
    });
  });

  it("renders positioned at the selected text's card's on-screen position, not a fixed coordinate (CLIENT-060)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: canvasWith([card({ id: "card-1", position: { x: 100, y: 50 } })]),
      });
      selectText(store, "card-1", "front", "hello");
      await renderTrigger(container, root, store, vi.fn());

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      expect(button.style.left).toBe("100px");
      expect(button.style.top).toBe("50px");
    });
  });

  // CLIENT-135 (docs/client/Chat.md, "Context Pills": the trigger "renders a
  // clear ~15px above whatever is selected ... never glued flush to it").
  // `top` is still pinned exactly to the selection's own top edge (assertion
  // above); the gap itself lives in the transform, not a CSS margin (this
  // file's own top comment explains why a margin on the trailing edge would
  // never actually move it).
  it("keeps a real ~15px gap above the selection instead of sitting flush against it (CLIENT-135 acceptance)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: canvasWith([card({ id: "card-1", position: { x: 100, y: 50 } })]),
      });
      selectText(store, "card-1", "front", "hello");
      await renderTrigger(container, root, store, vi.fn());

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      expect(button.style.transform).toBe("translateY(calc(-100% - 15px))");
    });
  });

  it("tracks a different selected text's card position instead of staying put", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: canvasWith([
          card({ id: "card-1", position: { x: 100, y: 50 } }),
          card({ id: "card-2", position: { x: 400, y: 300 } }),
        ]),
      });
      selectText(store, "card-2", "front", "hello");
      await renderTrigger(container, root, store, vi.fn());

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      expect(button.style.left).toBe("400px");
      expect(button.style.top).toBe("300px");
    });
  });

  it("does not blur the currently focused element on mousedown (preserves a mid-editing text selection)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()]) });
      selectText(store, "card-1", "front", "hello");
      await renderTrigger(container, root, store, vi.fn());

      const button = container.querySelector<HTMLButtonElement>(".marble-ask-ai-trigger")!;
      const prevented = !button.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      expect(prevented).toBe(true);
    });
  });
});
