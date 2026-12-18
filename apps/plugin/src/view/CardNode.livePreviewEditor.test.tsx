// CLIENT-199 (docs/client/Canvas.md "Editing"; docs/client/Client.md's
// Markdown table: native Live Preview via CLIENT-198's
// `embeddedMarkdownEditor`, textarea fallback preserved). This file covers
// the acceptance items Canvas.test.tsx's own existing CardEditor suite
// can't: that suite deliberately never provides an `app` with a real
// `embedRegistry`, so `createEmbeddedMarkdownEditor` always naturally
// resolves to `null` there and every one of those tests exercises the
// textarea fallback path unmodified (acceptance item 1) -- proven by that
// suite still passing byte-for-byte unchanged after this task landed.
// `./embeddedMarkdownEditor.js` is mocked *only in this file* (`vi.mock` is
// file-scoped) so these tests can drive the live-preview branch directly,
// without needing a real Obsidian `embedRegistry`/internal editor class.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";
import type { App, Plugin } from "obsidian";
import type {
  EmbeddedMarkdownEditorHandle,
  EmbeddedMarkdownEditorOptions,
} from "./embeddedMarkdownEditor.js";

vi.mock("./ObsidianMarkdown.js", () => ({
  ObsidianMarkdown: ({ markdown, className }: { markdown: string; className?: string }) => (
    <div className={className ?? "marble-obsidian-markdown"}>
      <p>{markdown}</p>
    </div>
  ),
}));

const createEmbeddedMarkdownEditor = vi.fn();
const isEmbeddedMarkdownEditorAvailable = vi.fn();
vi.mock("./embeddedMarkdownEditor.js", () => ({
  createEmbeddedMarkdownEditor: (...args: unknown[]) => createEmbeddedMarkdownEditor(...args),
  isEmbeddedMarkdownEditorAvailable: (...args: unknown[]) => isEmbeddedMarkdownEditorAvailable(...args),
}));

const { CardNode } = await import("./CardNode.js");
const { cardsToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, ObsidianProvider, useAppState, useAppStore } = await import("../state/context.js");
const { enterCardEditMode } = await import("../state/actions.js");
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
    front: "front one",
    back: "back one",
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
  return createAppStore({
    ...createInitialAppState(),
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

function fakeObsidianEnv(): { app: App; plugin: Plugin } {
  return { app: {} as unknown as App, plugin: {} as unknown as Plugin };
}

function CardHarness({ locked = false }: { locked?: boolean }): React.JSX.Element {
  const store = useAppStore();
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return (
    <ReactFlow
      nodes={cardsToFlowNodes(canvas.cards, selection, locked)}
      nodeTypes={{ card: CardNode }}
      // Mirrors Canvas.tsx's own wiring: a double-click bubbles from
      // CardNode's content div (which captures cursor/click-point refs)
      // up to this same-event `onNodeDoubleClick`, which is what actually
      // dispatches `enterCardEditMode` (docs/client/Canvas.md, "Reading").
      onNodeDoubleClick={(_event, node) => enterCardEditMode(store, node.id)}
    />
  );
}

async function renderCard(container: HTMLElement, root: Root, store: AppStore, app: App, plugin: Plugin, locked = false) {
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
          <ReactFlowProvider>
            <CardHarness locked={locked} />
          </ReactFlowProvider>
        </ObsidianProvider>
      </AppStoreProvider>,
    );
  });
}

/** A fake handle whose `onChange`/`onBlur`/`onEscape` are captured from the
 *  options `createEmbeddedMarkdownEditor` is called with, and whose own
 *  `getValue`/`setValue`/`focusAt`/`posAtCoords`/`destroy` are spies a test
 *  can assert on -- mirrors `EmbeddedMarkdownEditorHandle`'s real contract
 *  (embeddedMarkdownEditor.ts) closely enough to drive CardNode.tsx's
 *  `LivePreviewCardEditor` exactly as the real module would. */
function fakeHandle(initialValue: string, posAtCoordsResult: number | null = null) {
  let value = initialValue;
  const handle: EmbeddedMarkdownEditorHandle = {
    getValue: vi.fn(() => value),
    setValue: vi.fn((next: string) => {
      value = next;
    }),
    focusAt: vi.fn(),
    posAtCoords: vi.fn(() => posAtCoordsResult),
    insertAtCursor: vi.fn(),
    destroy: vi.fn(),
  };
  return handle;
}

beforeEach(() => {
  createEmbeddedMarkdownEditor.mockReset();
  isEmbeddedMarkdownEditorAvailable.mockReset();
  isEmbeddedMarkdownEditorAvailable.mockReturnValue(true);
});

describe("CardNode live-preview editor (CLIENT-199)", () => {
  it("mounts the embedded editor into a nodrag/nowheel host and never renders the fallback textarea", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);

      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const editor = container.querySelector(".marble-card-node__editor")!;
      expect(editor.tagName).toBe("DIV");
      expect(editor.classList.contains("nodrag")).toBe(true);
      expect(editor.classList.contains("nowheel")).toBe(true);
      expect(container.querySelector("textarea")).toBeNull();
      expect(createEmbeddedMarkdownEditor).toHaveBeenCalledTimes(1);
    });
  });

  it("typing (the embedded editor's own onChange) persists to the store", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onChange?.("typed content");
      });

      expect(store.getState().canvas!.cards[0].front).toBe("typed content");
    });
  });

  it("paste (a bulk onChange, same seam as typing) persists to the store", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onChange?.("a whole pasted paragraph, all at once");
      });

      expect(store.getState().canvas!.cards[0].front).toBe("a whole pasted paragraph, all at once");
    });
  });

  it("undo (an external store change) pushes the new value into the editor via setValue", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      await act(async () => {
        store.setState((state) => ({
          ...state,
          canvas: {
            ...state.canvas!,
            cards: [{ ...state.canvas!.cards[0], front: "restored from undo" }],
          },
        }));
      });

      expect(handle.setValue).toHaveBeenCalledWith("restored from undo");
    });
  });

  it("does not call setValue for this editor's own local typing (CLIENT-182 parity)", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onChange?.("typed content");
      });

      expect(handle.setValue).not.toHaveBeenCalled();
    });
  });

  it("the generation editing-lock keeps the embedded editor's own onChange from persisting", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      // A locked+editing combination Canvas.tsx wouldn't normally produce
      // (it keeps a locked card out of edit mode), exercised directly here
      // as the same belt-and-suspenders case the fallback textarea's own
      // `if (locked) return` already covers.
      await renderCard(container, root, store, app, plugin, true);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onChange?.("should never persist");
      });

      expect(store.getState().canvas!.cards[0].front).toBe("front one");
    });
  });

  it("blur exits edit mode", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });
      expect(store.getState().selection.editingCardId).toBe("card-1");

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onBlur?.();
      });

      expect(store.getState().selection.editingCardId).toBeNull();
    });
  });

  it("the internal editor's own Escape handling exits edit mode", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onEscape?.();
      });

      expect(store.getState().selection.editingCardId).toBeNull();
    });
  });

  it("places the cursor via posAtCoords when a double-click point is known", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one", 4);
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);

      const content = container.querySelector(".marble-card-node__content")!;
      await act(async () => {
        content.dispatchEvent(
          new MouseEvent("dblclick", { bubbles: true, clientX: 12, clientY: 34 }),
        );
      });

      expect(handle.posAtCoords).toHaveBeenCalledWith(12, 34);
      expect(handle.focusAt).toHaveBeenCalledWith(4);
    });
  });

  it("falls back to end-of-text focus when posAtCoords can't resolve a position and no click is known", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one", null);
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);

      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      expect(handle.focusAt).toHaveBeenCalledWith("front one".length);
    });
  });

  it("destroys the handle on unmount (exiting edit mode)", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onBlur?.();
      });

      expect(handle.destroy).toHaveBeenCalledTimes(1);
    });
  });

  it("falls back to the plain textarea when isEmbeddedMarkdownEditorAvailable is false, without ever calling createEmbeddedMarkdownEditor", async () => {
    await withContainer(async (container, root) => {
      isEmbeddedMarkdownEditorAvailable.mockReturnValue(false);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const editor = container.querySelector(".marble-card-node__editor")!;
      expect(editor.tagName).toBe("TEXTAREA");
      expect(createEmbeddedMarkdownEditor).not.toHaveBeenCalled();
    });
  });

  it("falls back to the plain textarea when createEmbeddedMarkdownEditor itself returns null (a genuine instantiation failure)", async () => {
    await withContainer(async (container, root) => {
      createEmbeddedMarkdownEditor.mockReturnValue(null);
      const { app, plugin } = fakeObsidianEnv();
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const editor = container.querySelector(".marble-card-node__editor")!;
      expect(editor.tagName).toBe("TEXTAREA");
      expect((editor as HTMLTextAreaElement).value).toBe("front one");
    });
  });
});
