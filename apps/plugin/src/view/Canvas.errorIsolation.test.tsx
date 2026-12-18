// docs/client/Client.md, "Error isolation": "If review crashes, the Canvas
// stays editable." A separate file from Canvas.test.tsx because `vi.mock`
// is file-scoped — every other Canvas test needs the real ReviewBanner,
// only this one needs it to throw.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Card } from "@marble/types";
import { Canvas } from "./Canvas.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";

vi.mock("./ReviewBanner.js", () => ({
  ReviewBanner: () => {
    throw new Error("review render boom");
  },
}));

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

function card(id: string): Card {
  return {
    id,
    title: "Photosynthesis",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function storeWithCard(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [card("card-1")],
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

describe("Canvas error isolation (CLIENT-023)", () => {
  it("a review render crash shows a fallback but leaves React Flow mounted and editable", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderCanvas(container, root, store);

      // Review blew up — a fallback shows instead of a blank/broken overlay.
      expect(container.querySelector(".marble-error-boundary")?.getAttribute("data-boundary")).toBe("Review");

      // React Flow never unmounted and the Canvas stays editable: selecting
      // a card still updates Application State.
      expect(container.querySelector(".react-flow")).not.toBeNull();
      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(store.getState().selection.context).toEqual({ type: "card", id: "card-1" });
    });
    consoleError.mockRestore();
  });
});
