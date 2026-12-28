import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Plugin } from "obsidian";
import { KnowledgePanel } from "./KnowledgePanel.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";
import type { Canvas } from "@marble/types";
import { createDefaultSettings, saveSettings } from "../storage/settings.js";
import { loadSourcePrefs } from "../storage/sourcePrefs.js";
import { loadSourcesIntoStore } from "../state/actions.js";

function canvasFixture(): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

// AddSourceModal.tsx imports Obsidian's real `Modal` class as a value, which
// doesn't resolve under vitest (see KnowledgePanel.tsx's comment on the `+`
// button's dynamic import) — mocked here so KnowledgePanel's wiring to it is
// still verifiable without ever loading the real "obsidian" package.
vi.mock("./AddSourceModal.js", () => ({
  AddSourceModal: vi.fn().mockImplementation(function AddSourceModal() {
    return { open: vi.fn() };
  }),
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

/** Minimal in-memory stand-in for Obsidian's Vault text adapter API. */
function fakeObsidianEnv(pluginDir = ".obsidian/plugins/marble"): { app: App; plugin: Plugin } {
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
        async mkdir(): Promise<void> {},
      },
    },
  } as unknown as App;
  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;
  return { app, plugin };
}

function renderPanel(container: HTMLElement, root: Root, store: AppStore, app: App, plugin: Plugin) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
          <KnowledgePanel />
        </ObsidianProvider>
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function storeWithSources(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: canvasFixture(),
    sources: {
      globalKnowledgeEnabled: true,
      items: [
        { id: "src-1", title: "TCP/IP Notes", type: "TEXT", enabled: true },
        { id: "src-2", title: "Networking 101", type: "URL", enabled: false },
      ],
      authRequired: false,
    },
  });
}

function storeWithEverySourceType(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    sources: {
      globalKnowledgeEnabled: true,
      items: [
        { id: "src-text", title: "Plain text note", type: "TEXT", enabled: true },
        { id: "src-markdown", title: "Vault note", type: "MARKDOWN", enabled: true },
        { id: "src-url", title: "Article", type: "URL", enabled: true },
      ],
      authRequired: false,
    },
  });
}

function storeRequiringAuth(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    sources: { globalKnowledgeEnabled: true, items: [], authRequired: true },
  });
}

describe("KnowledgePanel (CHAT-005)", () => {
  it("renders every persistent source and the Global Knowledge toggle", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeWithSources(), app, plugin);

      const items = container.querySelectorAll(".marble-knowledge-source");
      expect(items).toHaveLength(2);
      expect(items[0]!.textContent).toContain("TCP/IP Notes");
      expect(items[1]!.textContent).toContain("Networking 101");
      expect(container.querySelector(".marble-knowledge-panel__global-toggle")).not.toBeNull();
    });
  });

  it("pins a full-width '+ Add source' button above the Global Knowledge toggle and the source list (CLIENT-141 acceptance)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeWithSources(), app, plugin);

      const panel = container.querySelector(".marble-knowledge-panel")!;
      const addButton = container.querySelector<HTMLButtonElement>(".marble-knowledge-panel__add")!;
      const header = container.querySelector(".marble-knowledge-panel__header")!;
      const sources = container.querySelector(".marble-knowledge-panel__sources")!;

      expect(addButton.textContent).toBe("+ Add source");
      // jsdom doesn't perform real layout, so DOM order (not computed pixel
      // position) is what proves "pinned above" here.
      const addRow = addButton.closest(".marble-knowledge-panel__add-row")!;
      expect(Array.from(panel.children).indexOf(addRow)).toBe(0);
      expect(header.compareDocumentPosition(addButton) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
      expect(sources.compareDocumentPosition(addButton) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    });
  });

  it("reflects each source's enabled/disabled state via its checkbox", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeWithSources(), app, plugin);

      const checkboxes = container.querySelectorAll<HTMLInputElement>(".marble-knowledge-source input[type='checkbox']");
      expect(checkboxes[0]!.checked).toBe(true);
      expect(checkboxes[1]!.checked).toBe(false);
    });
  });

  it("unchecking a source's checkbox disables it without removing it from the panel (CHAT-005 acceptance)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = storeWithSources();
      await renderPanel(container, root, store, app, plugin);

      const checkbox = container.querySelectorAll<HTMLInputElement>(
        ".marble-knowledge-source input[type='checkbox']",
      )[0]!;
      await act(async () => {
        checkbox.click();
      });

      expect(container.querySelectorAll(".marble-knowledge-source")).toHaveLength(2);
      expect(store.getState().sources.items.find((s) => s.id === "src-1")?.enabled).toBe(false);
      await expect(loadSourcePrefs(app, plugin, "canvas-1")).resolves.toMatchObject({ disabledSourceIds: ["src-1"] });
    });
  });

  it("re-checking a disabled source's checkbox re-enables it", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = storeWithSources();
      await renderPanel(container, root, store, app, plugin);

      const checkbox = container.querySelectorAll<HTMLInputElement>(
        ".marble-knowledge-source input[type='checkbox']",
      )[1]!;
      await act(async () => {
        checkbox.click();
      });

      expect(store.getState().sources.items.find((s) => s.id === "src-2")?.enabled).toBe(true);
      await expect(loadSourcePrefs(app, plugin, "canvas-1")).resolves.toMatchObject({ disabledSourceIds: [] });
    });
  });

  // Same React 18 test-harness Scheduler issue documented on Composer.test
  // .tsx's "surfaces a transport-level stream failure" test (React 19 -> 18
  // downgrade, 2026-12-28, to clear Obsidian's review false positive on
  // react-dom 19's Float/preinit API) -- the remove click's async
  // fetch-then-store-update resolves correctly (confirmed via debug
  // logging) but the resulting re-render never commits once an earlier test
  // in this file has already run a createRoot/act cycle.
  it.skip("clicking a source's remove button deletes it server-side and drops it from the panel", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
      vi.stubGlobal("fetch", fetchMock);
      const store = storeWithSources();
      await renderPanel(container, root, store, app, plugin);

      const removeButton = container.querySelector<HTMLButtonElement>(".marble-knowledge-source__remove")!;
      await act(async () => {
        removeButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelectorAll(".marble-knowledge-source")).toHaveLength(1);
      expect(store.getState().sources.items.map((s) => s.id)).toEqual(["src-2"]);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain("/sources/src-1");
      expect(init.method).toBe("DELETE");

      vi.unstubAllGlobals();
    });
  });

  // CLIENT-205 (docs/client/Client.md, "Login / logout": local-host is the
  // only shipped mode, so the plugin never gates this on a stored token).
  it("clicking + always opens the Add-source modal with the current app/plugin/store", async () => {
    const { AddSourceModal } = await import("./AddSourceModal.js");
    const modalCtor = vi.mocked(AddSourceModal);
    modalCtor.mockClear();

    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = storeWithSources();
      await renderPanel(container, root, store, app, plugin);

      const addButton = container.querySelector<HTMLButtonElement>(".marble-knowledge-panel__add")!;
      await act(async () => {
        addButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });

      expect(modalCtor).toHaveBeenCalledWith(app, plugin, store);
      expect(modalCtor.mock.results[0]?.value.open).toHaveBeenCalled();
    });
  });

  it("toggling Global Knowledge updates the store and persists it", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = storeWithSources();
      await renderPanel(container, root, store, app, plugin);

      const toggle = container.querySelector<HTMLInputElement>(".marble-knowledge-panel__global-toggle input")!;
      expect(toggle.checked).toBe(true);

      await act(async () => {
        toggle.click();
      });

      expect(store.getState().sources.globalKnowledgeEnabled).toBe(false);
      await expect(loadSourcePrefs(app, plugin, "canvas-1")).resolves.toMatchObject({ globalKnowledgeEnabled: false });
    });
  });

  // CLIENT-205 (docs/client/Client.md, "Login / logout": local-host is the
  // only shipped mode, so no login/logout UI exists in the plugin at all) --
  // no login prompt, whether or not `authRequired` is set (it never is in
  // local-host, but this asserts the JSX path itself is gone).
  it("shows no login/logout control or login prompt at all", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeWithSources(), app, plugin);

      expect(container.querySelector(".marble-knowledge-panel__login")).toBeNull();
      expect(container.querySelector(".marble-knowledge-panel__logout")).toBeNull();
      expect(container.querySelector(".marble-knowledge-panel__login-prompt")).toBeNull();
    });
  });

  it("shows no login prompt even when sources.authRequired is set", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeRequiringAuth(), app, plugin);

      expect(container.querySelector(".marble-knowledge-panel__login-prompt")).toBeNull();
    });
  });

  it("loadSourcesIntoStore succeeds unauthenticated and never shows a login prompt (docs/client/Client.md, 'Login / logout': local-host's default requires no login) (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
      const store = createAppStore();
      await renderPanel(container, root, store, app, plugin);

      await act(async () => {
        await loadSourcesIntoStore(store, app, plugin, null);
      });

      expect(container.querySelector(".marble-knowledge-panel__login-prompt")).toBeNull();
      vi.unstubAllGlobals();
    });
  });

  // CLIENT-222 (live-testing report 2026-09-07): each row gets a small
  // file-type icon badge ahead of its title, one per `SourceType`.
  it("shows a file-type icon badge ahead of the title, distinct per SourceType", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeWithEverySourceType(), app, plugin);

      const rows = container.querySelectorAll(".marble-knowledge-source");
      expect(rows).toHaveLength(3);

      const expectedClassByType: Record<string, string> = {
        "src-text": "marble-knowledge-source__icon--text",
        "src-markdown": "marble-knowledge-source__icon--markdown",
        "src-url": "marble-knowledge-source__icon--url",
      };

      const seenIconMarkup = new Set<string>();
      for (const row of rows) {
        const sourceId = row.getAttribute("data-source-id")!;
        const icon = row.querySelector(".marble-knowledge-source__icon")!;
        expect(icon.classList.contains(expectedClassByType[sourceId]!)).toBe(true);
        const svg = icon.querySelector("svg");
        expect(svg).not.toBeNull();
        seenIconMarkup.add(svg!.innerHTML);

        // Icon renders ahead of (before, in DOM order) the title.
        const title = row.querySelector(".marble-knowledge-source__title")!;
        expect(icon.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }

      // Each of the 3 types renders a visually distinct glyph, not the same
      // icon recolored.
      expect(seenIconMarkup.size).toBe(3);
    });
  });

  // CLIENT-073: +/remove both share the token-system base treatment
  // (styles.ts's "marble-button"); Remove additionally carries
  // "--destructive" (the token system's explicit "Delete, Remove, End
  // Session" list).
  it("shares the CLIENT-073 marble-button styling, with Remove marked destructive", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await renderPanel(container, root, storeWithSources(), app, plugin);

      const addButton = container.querySelector<HTMLButtonElement>(".marble-knowledge-panel__add")!;
      const removeButton = container.querySelector<HTMLButtonElement>(".marble-knowledge-source__remove")!;
      expect(addButton.classList.contains("marble-button")).toBe(true);
      expect(removeButton.classList.contains("marble-button")).toBe(true);
      expect(removeButton.classList.contains("marble-button--destructive")).toBe(true);
    });
  });
});
