import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Plugin } from "obsidian";
import type { Canvas } from "@marble/types";
import { ImportCanvasButton } from "./ImportCanvasButton.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function fakeObsidianEnv(): { app: App; plugin: Plugin } {
  const app = { vault: { getFiles: () => [] } } as unknown as App;
  const plugin = { manifest: { dir: ".obsidian/plugins/marble" } } as unknown as Plugin;
  return { app, plugin };
}

function canvasFixture(overrides: Partial<Canvas> = {}): Canvas {
  return {
    id: "canvas-1",
    title: "Untitled",
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderButton(container: HTMLElement, root: Root, store: AppStore, withObsidian = true) {
  const { app, plugin } = fakeObsidianEnv();
  return act(async () => {
    root.render(
      withObsidian ? (
        <AppStoreProvider store={store}>
          <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
            <ImportCanvasButton />
          </ObsidianProvider>
        </AppStoreProvider>
      ) : (
        <AppStoreProvider store={store}>
          <ImportCanvasButton />
        </AppStoreProvider>
      ),
    );
  }).then(() => container);
}

describe("ImportCanvasButton (CLIENT-256)", () => {
  it("renders on a truly empty Canvas (no cards, groups, or notes)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      await renderButton(container, root, store);
      expect(container.querySelector(".marble-import-canvas-button")).not.toBeNull();
    });
  });

  it("renders nothing once the Canvas has any card", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: canvasFixture({
          cards: [
            {
              id: "c1",
              title: "t",
              front: "f",
              back: "b",
              tags: [],
              position: { x: 0, y: 0 },
              defaultSide: "front",
              reviewEnabled: false,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      });
      await renderButton(container, root, store);
      expect(container.querySelector(".marble-import-canvas-button")).toBeNull();
    });
  });

  it("renders nothing once the Canvas has any group", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: canvasFixture({
          groups: [
            {
              id: "g1",
              title: "g",
              color: "#94a3b8",
              position: { x: 0, y: 0 },
              size: { width: 100, height: 100 },
              cardIds: [],
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      });
      await renderButton(container, root, store);
      expect(container.querySelector(".marble-import-canvas-button")).toBeNull();
    });
  });

  it("renders nothing once the Canvas has any note", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: canvasFixture({
          notes: [
            {
              id: "note-1",
              filePath: "a.md",
              position: { x: 0, y: 0 },
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        }),
      });
      await renderButton(container, root, store);
      expect(container.querySelector(".marble-import-canvas-button")).toBeNull();
    });
  });

  it("renders nothing with no Canvas loaded at all", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderButton(container, root, store);
      expect(container.querySelector(".marble-import-canvas-button")).toBeNull();
    });
  });

  it("renders nothing outside a real Obsidian environment (no vault to pick a .canvas file from)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      await renderButton(container, root, store, false);
      expect(container.querySelector(".marble-import-canvas-button")).toBeNull();
    });
  });

  // CLIENT-263 (live-testing report 2026-12-30): this button used to sit at
  // `bottom: 8, left: 8`, the exact corner React Flow's own zoom/pan
  // Controls occupy (`Canvas.tsx`'s `CONTROLS_MARGIN`) -- confirmed live via
  // chrome-devtools-mcp that the two rects genuinely overlapped on a real
  // empty Canvas. Pins the new slot (StartReviewButton's own vacant
  // `top: 48` -- the retired GenerateMapButton's old position, CLIENT-098/
  // CLIENT-250) so this regression can't silently come back.
  it("renders at the vacant top: 48/left: 8 stacking slot, not the bottom-left corner Controls occupies (CLIENT-263)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      await renderButton(container, root, store);
      const button = container.querySelector<HTMLElement>(".marble-import-canvas-button");
      expect(button?.style.top).toBe("48px");
      expect(button?.style.left).toBe("8px");
      expect(button?.style.bottom).toBe("");
    });
  });
});
