import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Canvas, Card, Group } from "@marble/types";
import { ContextPills } from "./ContextPills.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import { addContextPillForSelection, selectCard, selectGroup } from "../state/actions.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderPills(container: HTMLElement, root: Root, store: AppStore) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ContextPills />
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function card(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "TCP",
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

function group(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Networking",
    color: "#ff0000",
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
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

describe("ContextPills", () => {
  it("renders nothing with no pills active", async () => {
    await withContainer(async (container, root) => {
      await renderPills(container, root, createAppStore());
      expect(container.querySelectorAll(".marble-context-pill")).toHaveLength(0);
    });
  });

  it("removing a pill drops it from the store's chat.pills (CHAT-004 acceptance: 'Removing a pill drops it from the next request')", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()], [group()]) });
      selectCard(store, "card-1");
      addContextPillForSelection(store);
      selectGroup(store, "group-1");
      addContextPillForSelection(store);
      expect(store.getState().chat.pills).toHaveLength(2);

      await renderPills(container, root, store);
      const [firstPill] = Array.from(container.querySelectorAll(".marble-context-pill"));
      const removeButton = firstPill!.querySelector<HTMLButtonElement>(".marble-context-pill__remove")!;

      await act(async () => {
        removeButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().chat.pills).toHaveLength(1);
      expect(store.getState().chat.pills[0]!.label).toBe("Selected Group");
      expect(container.querySelectorAll(".marble-context-pill")).toHaveLength(1);
    });
  });

  it("keeps multiple pills active at once, each independently removable", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasWith([card()], [group()]) });
      selectCard(store, "card-1");
      addContextPillForSelection(store);
      selectGroup(store, "group-1");
      addContextPillForSelection(store);

      await renderPills(container, root, store);

      const labels = Array.from(container.querySelectorAll(".marble-context-pill__label")).map((el) => el.textContent);
      expect(labels).toEqual(["Selected Card", "Selected Group"]);
    });
  });
});
