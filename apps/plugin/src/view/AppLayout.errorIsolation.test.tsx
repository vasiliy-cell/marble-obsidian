// docs/client/Client.md, "Error isolation": "If chat fails, the Canvas
// keeps working." A separate file from AppLayout.test.tsx because
// `vi.mock` is file-scoped — every other AppLayout test needs the real
// ChatMessages, only this one needs it to throw.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Plugin } from "obsidian";
import type { Card } from "@marble/types";
import { AppLayout } from "./AppLayout.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";

vi.mock("./ChatMessages.js", () => ({
  ChatMessages: () => {
    throw new Error("chat render boom");
  },
}));

function fakeObsidianEnv(): { app: App; plugin: Plugin } {
  const disk = new Map<string, string>();
  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
        async read(path: string): Promise<string> {
          const data = disk.get(path);
          if (data === undefined) throw new Error(`no such file: ${path}`);
          return data;
        },
        async write(path: string, data: string): Promise<void> {
          disk.set(path, data);
        },
      },
    },
  } as unknown as App;
  const plugin = { manifest: { dir: ".obsidian/plugins/marble" } } as unknown as Plugin;
  return { app, plugin };
}

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderLayout(container: HTMLElement, root: Root, store: AppStore) {
  const { app, plugin } = fakeObsidianEnv();
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
          <AppLayout />
        </ObsidianProvider>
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

function toggleButton(container: HTMLElement): HTMLButtonElement {
  return container.querySelector(".marble-chat-panel__toggle") as HTMLButtonElement;
}

describe("AppLayout error isolation (CLIENT-023)", () => {
  it("a chat render crash shows a fallback in the panel but leaves the Canvas mounted and editable", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      // Chat blew up — the panel shows a fallback instead of a blank/broken UI.
      expect(container.querySelector(".marble-error-boundary")?.getAttribute("data-boundary")).toBe("Chat");

      // The Canvas never unmounted and stays interactive.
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
