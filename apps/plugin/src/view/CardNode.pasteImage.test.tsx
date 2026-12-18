// CLIENT-204 (docs/client/Canvas.md, "Editing": image paste, both editor
// paths). Component-level coverage that a pasted image is actually saved
// as a vault attachment and its `![[...]]` embed lands in the editor at
// the cursor -- pasteImageAttachment.test.ts covers the pure
// clipboard-parsing/vault-write helpers directly; this file drives the
// real onPaste wiring in CardNode.tsx against a mocked `app.fileManager`/
// `app.vault`. The live-preview describe block mocks `./embeddedMarkdownEditor.js`
// the same way CardNode.livePreviewEditor.test.tsx does, for the same
// reason (no real Obsidian `embedRegistry` under vitest); the fallback
// describe block deliberately doesn't, so `isEmbeddedMarkdownEditorAvailable`
// naturally resolves false against a plain `{}` app and the textarea path
// renders, exactly like every other fallback-path test in this codebase.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";
import type { App, Plugin, TFile } from "obsidian";
import type { EmbeddedMarkdownEditorHandle } from "./embeddedMarkdownEditor.js";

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

function CardHarness({ locked = false }: { locked?: boolean }): React.JSX.Element {
  const store = useAppStore();
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return (
    <ReactFlow
      nodes={cardsToFlowNodes(canvas.cards, selection, locked)}
      nodeTypes={{ card: CardNode }}
      onNodeDoubleClick={(_event, node) => enterCardEditMode(store, node.id)}
    />
  );
}

async function renderCard(container: HTMLElement, root: Root, store: AppStore, app: App, plugin: Plugin, locked = false) {
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ObsidianProvider app={app} plugin={plugin} getFile={() => ({ path: "Notes/Current.relief" }) as unknown as TFile}>
          <ReactFlowProvider>
            <CardHarness locked={locked} />
          </ReactFlowProvider>
        </ObsidianProvider>
      </AppStoreProvider>,
    );
  });
}

/** Dispatches a real, bubbling "paste" event carrying an image file --
 *  `Object.defineProperty` overrides `clipboardData` since it's a read-only
 *  getter on a real `ClipboardEvent`/`Event` instance, the standard way to
 *  fake clipboard contents under jsdom (no native `ClipboardEvent`/
 *  `DataTransfer` construction path supports attaching a real `File`
 *  otherwise). */
function pasteImageEvent(file: File): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { items: [{ kind: "file", type: file.type, getAsFile: () => file }], files: [file] },
    configurable: true,
  });
  return event;
}

function pasteTextEvent(text: string): Event {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      items: [{ kind: "string", type: "text/plain", getAsFile: () => null }],
      files: [],
      getData: () => text,
    },
    configurable: true,
  });
  return event;
}

function fakeAttachmentApp(): { app: App; createBinary: ReturnType<typeof vi.fn> } {
  const createBinary = vi.fn(async () => ({}) as never);
  const app = {
    fileManager: {
      getAvailablePathForAttachment: vi.fn(async (filename: string) => `attachments/${filename}`),
    },
    vault: { createBinary },
  } as unknown as App;
  return { app, createBinary };
}

beforeEach(() => {
  createEmbeddedMarkdownEditor.mockReset();
  isEmbeddedMarkdownEditorAvailable.mockReset();
});

describe("CardNode image paste -- textarea fallback (CLIENT-204)", () => {
  beforeEach(() => {
    isEmbeddedMarkdownEditorAvailable.mockReturnValue(false);
  });

  it("saves a pasted image as a vault attachment and inserts a wikilink embed at the cursor", async () => {
    await withContainer(async (container, root) => {
      const { app, createBinary } = fakeAttachmentApp();
      const plugin = {} as unknown as Plugin;
      const store = storeWithCard(cardFixture({ front: "before after" }));
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const textarea = container.querySelector<HTMLTextAreaElement>(".marble-card-node__editor")!;
      textarea.setSelectionRange(7, 7); // caret right after "before "
      const file = new File(["binary content"], "image.png", { type: "image/png" });

      await act(async () => {
        textarea.dispatchEvent(pasteImageEvent(file));
      });
      // The save is async (file.arrayBuffer(), vault.createBinary) -- flush it.
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(createBinary).toHaveBeenCalledTimes(1);
      const [savedPath] = createBinary.mock.calls[0] as [string];
      expect(store.getState().canvas!.cards[0].front).toBe(`before ![[${savedPath}]]after`);
    });
  });

  it("leaves a plain-text paste completely unhandled (native browser paste still applies)", async () => {
    await withContainer(async (container, root) => {
      const { app, createBinary } = fakeAttachmentApp();
      const plugin = {} as unknown as Plugin;
      const store = storeWithCard(cardFixture({ front: "front one" }));
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const textarea = container.querySelector<HTMLTextAreaElement>(".marble-card-node__editor")!;
      const event = pasteTextEvent("some text");
      await act(async () => {
        textarea.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(createBinary).not.toHaveBeenCalled();
      // Store is untouched by the paste handler itself -- the browser's own
      // native insertion (which jsdom doesn't simulate for a raw dispatched
      // Event) is what would drive onChange in a real browser.
      expect(store.getState().canvas!.cards[0].front).toBe("front one");
    });
  });

  it("does not touch the vault while the editing lock is active", async () => {
    await withContainer(async (container, root) => {
      const { app, createBinary } = fakeAttachmentApp();
      const plugin = {} as unknown as Plugin;
      const store = storeWithCard(cardFixture({ front: "front one" }));
      await renderCard(container, root, store, app, plugin, true);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const textarea = container.querySelector<HTMLTextAreaElement>(".marble-card-node__editor")!;
      const file = new File(["binary content"], "image.png", { type: "image/png" });
      await act(async () => {
        textarea.dispatchEvent(pasteImageEvent(file));
      });

      expect(createBinary).not.toHaveBeenCalled();
    });
  });
});

describe("CardNode image paste -- live-preview embedded editor (CLIENT-204)", () => {
  function fakeHandle(initialValue: string) {
    let value = initialValue;
    const handle: EmbeddedMarkdownEditorHandle = {
      getValue: vi.fn(() => value),
      setValue: vi.fn((next: string) => {
        value = next;
      }),
      focusAt: vi.fn(),
      posAtCoords: vi.fn(() => null),
      insertAtCursor: vi.fn(),
      destroy: vi.fn(),
    };
    return handle;
  }

  beforeEach(() => {
    isEmbeddedMarkdownEditorAvailable.mockReturnValue(true);
  });

  it("saves a pasted image and inserts the embed via the handle's insertAtCursor", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, createBinary } = fakeAttachmentApp();
      const plugin = {} as unknown as Plugin;
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const host = container.querySelector<HTMLElement>(".marble-card-node__editor")!;
      const file = new File(["binary content"], "image.png", { type: "image/png" });
      await act(async () => {
        host.dispatchEvent(pasteImageEvent(file));
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(createBinary).toHaveBeenCalledTimes(1);
      const [savedPath] = createBinary.mock.calls[0] as [string];
      expect(handle.insertAtCursor).toHaveBeenCalledWith(`![[${savedPath}]]`);
    });
  });

  it("leaves a plain-text paste alone -- never calls insertAtCursor or preventDefault", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("front one");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const { app, createBinary } = fakeAttachmentApp();
      const plugin = {} as unknown as Plugin;
      const store = storeWithCard(cardFixture());
      await renderCard(container, root, store, app, plugin);
      await act(async () => {
        enterCardEditMode(store, "card-1");
      });

      const host = container.querySelector<HTMLElement>(".marble-card-node__editor")!;
      const event = pasteTextEvent("some text");
      await act(async () => {
        host.dispatchEvent(event);
      });

      expect(event.defaultPrevented).toBe(false);
      expect(createBinary).not.toHaveBeenCalled();
      expect(handle.insertAtCursor).not.toHaveBeenCalled();
    });
  });
});
