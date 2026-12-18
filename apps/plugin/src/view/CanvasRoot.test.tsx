import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Plugin } from "obsidian";
import { CanvasRoot } from "./CanvasRoot.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";
import { createAppStore } from "../state/appStore.js";

/** Minimal in-memory stand-in for Obsidian's Vault text adapter API — the
 * Knowledge Panel (CHAT-005) reads settings.json via `useObsidian()`. */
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

describe("CanvasRoot", () => {
  // CLIENT-114 (docs/client/Canvas.md, "Responsibilities": "The Canvas fills
  // the entire Marble view, edge to edge"): the outer div React mounts onto
  // Obsidian's `.view-content` used to rely on a plain `width/height: 100%`,
  // which fell short at the bottom of the real view because `.view-content`
  // is an ambient box this plugin doesn't control. `position: absolute;
  // inset: 0` pins it directly to that parent's edges instead, matching the
  // idiom CLIENT-099 already uses one level down for `.marble-app-layout__canvas`.
  it("fills its parent edge-to-edge via position: absolute; inset: 0, not a percentage-height chain", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      const store = createAppStore();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
              <CanvasRoot />
            </ObsidianProvider>
          </AppStoreProvider>,
        );
      });

      const canvasRoot = container.querySelector<HTMLElement>(".marble-canvas-root")!;
      expect(canvasRoot).not.toBeNull();
      expect(canvasRoot.style.position).toBe("absolute");
      expect(canvasRoot.style.inset).toBe("0px");
      expect(canvasRoot.style.width).toBe("");
      expect(canvasRoot.style.height).toBe("");
    });
  });

  // CLIENT-122: `position: absolute; inset: 0` above only pins to the
  // parent's own edges if that parent actually establishes a CSS
  // positioning context -- a plain `<div>` (this test's `container`, standing
  // in for Obsidian's `.view-content`) defaults to `position: static`, the
  // one case CanvasRoot must now fix up itself rather than assume away.
  it("gives its own (initially static) parent a positioning context, so its inset:0 pins to the right box", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      const store = createAppStore();
      expect(getComputedStyle(container).position).toBe("static");

      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
              <CanvasRoot />
            </ObsidianProvider>
          </AppStoreProvider>,
        );
      });

      expect(getComputedStyle(container).position).toBe("relative");
    });
  });

  it("leaves an already-positioned parent alone, rather than overriding an intentional non-static value", async () => {
    await withContainer(async (container, root) => {
      container.style.position = "absolute";
      const { app, plugin } = fakeObsidianEnv();
      const store = createAppStore();

      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
              <CanvasRoot />
            </ObsidianProvider>
          </AppStoreProvider>,
        );
      });

      expect(getComputedStyle(container).position).toBe("absolute");
    });
  });
});
