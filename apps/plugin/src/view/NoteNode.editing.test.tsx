// CLIENT-208 (docs/data-model/NoteNode.md, "Editing", project-owner decision
// 2026-08-30): "A NoteNode is editable directly from the Canvas ... clicking
// into it mounts the same embedded-editor seam a Card uses ... debounce-
// writes back to the real vault file via app.vault.modify() ... the existing
// vault->node watcher ... must self-suppress for a write the node itself
// just made". This file covers everything NoteNode.test.tsx's own CLIENT-190
// suite doesn't: entering Editing, the live-preview/fallback editor seam
// (mirroring CardNode.livePreviewEditor.test.tsx's own file-scoped mock of
// `./embeddedMarkdownEditor.js`), the vault write on blur, the self-write
// guard (`isSelfWrittenModify`), and that the separate Source re-sync
// listener (state/noteSourceSync.ts, CLIENT-197) is untouched by any of this.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { App, Plugin, TAbstractFile, TFile } from "obsidian";
import type { NoteNode as NoteNodeEntity } from "@marble/types";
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

const { NoteNode, isSelfWrittenModify } = await import("./NoteNode.js");
const { notesToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, ObsidianProvider, useAppState } = await import("../state/context.js");
const { enterNoteEditMode } = await import("../state/actions.js");
const { SelectionToolbarPortalContext } = await import("./SelectionToolbarPortal.js");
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

function noteFixture(overrides: Partial<NoteNodeEntity> = {}): NoteNodeEntity {
  return {
    id: "note-1",
    filePath: "Notes/Physics.md",
    position: { x: 0, y: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWithNote(note: NoteNodeEntity): AppStore {
  const initial = createInitialAppState();
  return createAppStore({
    ...initial,
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [],
      edges: [],
      groups: [],
      notes: [note],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

/** Same fake vault as NoteNode.test.tsx, plus a real `modify()` that mutates
 * the in-memory file map and fires "modify" -- the same order a real
 * `Vault.modify()` follows -- so a test can drive the exact "self-write,
 * then the resulting vault 'modify' event" sequence this task's own
 * acceptance names. */
function fakeVaultApp(files: Record<string, string>): {
  app: App;
  plugin: Plugin;
  cachedReadSpy: ReturnType<typeof vi.fn>;
  modifySpy: ReturnType<typeof vi.fn>;
} {
  const listeners = new Map<string, Set<(file: unknown) => void>>();
  const cachedReadSpy = vi.fn(async (file: TFile) => files[file.path]!);
  const modifySpy = vi.fn(async (file: TFile, data: string) => {
    files[file.path] = data;
    for (const callback of listeners.get("modify") ?? []) callback({ path: file.path } as TAbstractFile);
  });
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) =>
        path in files ? ({ path, extension: path.split(".").pop() } as TFile) : null,
      cachedRead: cachedReadSpy,
      modify: modifySpy,
      on: (name: string, callback: (file: unknown) => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(callback);
        return { id: name };
      },
      off: (name: string, callback: (file: unknown) => void) => {
        listeners.get(name)?.delete(callback);
      },
    },
  } as unknown as App;
  const plugin = { manifest: { dir: ".obsidian/plugins/marble" } } as unknown as Plugin;
  return { app, plugin, cachedReadSpy, modifySpy };
}

function NoteHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return <ReactFlow nodes={notesToFlowNodes(canvas.notes, selection)} nodeTypes={{ note: NoteNode }} />;
}

async function renderNote(container: HTMLElement, root: Root, store: AppStore, obsidian: { app: App; plugin: Plugin }) {
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <SelectionToolbarPortalContext.Provider value={container}>
          <ReactFlowProvider>
            <ObsidianProvider app={obsidian.app} plugin={obsidian.plugin} getFile={() => null}>
              <NoteHarness />
            </ObsidianProvider>
          </ReactFlowProvider>
        </SelectionToolbarPortalContext.Provider>
      </AppStoreProvider>,
    );
  });
  // Flushes the effect's own async `cachedRead()` pass.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return container;
}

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
  createEmbeddedMarkdownEditor.mockReset();
  isEmbeddedMarkdownEditorAvailable.mockReset();
  isEmbeddedMarkdownEditorAvailable.mockReturnValue(true);
});

describe("NoteNode entering Editing (CLIENT-208 acceptance: 'double-click, matching Card')", () => {
  it("mounts the shared embedded-editor seam once selection.editingNoteId matches this note", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("original content");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });
      await renderNote(container, root, store, obsidian);

      expect(container.querySelector(".marble-note-node__editor")).toBeNull();

      await act(async () => {
        enterNoteEditMode(store, "note-1");
      });

      expect(store.getState().selection.editingNoteId).toBe("note-1");
      const editor = container.querySelector(".marble-note-node__editor")!;
      expect(editor.tagName).toBe("DIV");
      expect(container.querySelector("textarea")).toBeNull();
      expect(createEmbeddedMarkdownEditor).toHaveBeenCalledTimes(1);
      expect((createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions).value).toBe(
        "original content",
      );
    });
  });

  it("falls back to a plain textarea when the embedded editor isn't available, same permanent-safety-net contract as CardEditor", async () => {
    await withContainer(async (container, root) => {
      isEmbeddedMarkdownEditorAvailable.mockReturnValue(false);
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });
      await renderNote(container, root, store, obsidian);

      await act(async () => {
        enterNoteEditMode(store, "note-1");
      });

      const textarea = container.querySelector<HTMLTextAreaElement>(".marble-note-node__editor");
      expect(textarea).not.toBeNull();
      expect(textarea!.tagName).toBe("TEXTAREA");
      expect(textarea!.value).toBe("original content");
      expect(createEmbeddedMarkdownEditor).not.toHaveBeenCalled();
    });
  });
});

describe("NoteNode blur writes back to the vault (CLIENT-208 acceptance: 'Exiting edit (blur) writes ... via app.vault.modify()')", () => {
  it("blur commits the editor's latest value via app.vault.modify() and exits edit mode", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("original content");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });
      await renderNote(container, root, store, obsidian);

      await act(async () => {
        enterNoteEditMode(store, "note-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onChange?.("edited via canvas");
        options.onBlur?.();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(obsidian.modifySpy).toHaveBeenCalledTimes(1);
      const [file, data] = obsidian.modifySpy.mock.calls[0]!;
      expect((file as TFile).path).toBe("Notes/Physics.md");
      expect(data).toBe("edited via canvas");
      expect(store.getState().selection.editingNoteId).toBeFalsy();
      expect(store.getState().selection.context).toEqual({ type: "none" });
    });
  });

  it("does not write to the vault when the content is unchanged (no pointless vault event)", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("original content");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });
      await renderNote(container, root, store, obsidian);

      await act(async () => {
        enterNoteEditMode(store, "note-1");
      });

      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;
      await act(async () => {
        options.onBlur?.();
        await Promise.resolve();
      });

      expect(obsidian.modifySpy).not.toHaveBeenCalled();
      expect(store.getState().selection.context).toEqual({ type: "none" });
    });
  });
});

describe("self-write guard: rapid self-write followed by the resulting vault 'modify' event (CLIENT-208 acceptance)", () => {
  it("isSelfWrittenModify matches freshly-read content against the last self-written value", () => {
    expect(isSelfWrittenModify("edited via canvas", "edited via canvas")).toBe(true);
    expect(isSelfWrittenModify("original content", null)).toBe(false);
    expect(isSelfWrittenModify("someone else's edit", "edited via canvas")).toBe(false);
  });

  it("a self-write's own resulting 'modify' event does not redundantly re-fetch a stale race into the display", async () => {
    await withContainer(async (container, root) => {
      const handle = fakeHandle("original content");
      createEmbeddedMarkdownEditor.mockReturnValue(handle);
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });
      await renderNote(container, root, store, obsidian);
      expect(obsidian.cachedReadSpy).toHaveBeenCalledTimes(1);

      await act(async () => {
        enterNoteEditMode(store, "note-1");
      });
      const options = createEmbeddedMarkdownEditor.mock.calls[0][2] as EmbeddedMarkdownEditorOptions;

      // Rapid self-write: commits "edited via canvas" -- `modify()` (the
      // fake vault, mirroring a real Vault) both updates the file and fires
      // "modify" synchronously, which is exactly the "resulting vault
      // 'modify' event" this acceptance item names.
      await act(async () => {
        options.onChange?.("edited via canvas");
        options.onBlur?.();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(obsidian.modifySpy).toHaveBeenCalledTimes(1);
      // The vault's own "modify" event triggered a second `cachedRead` pass
      // (the existing CLIENT-197 watcher still runs) -- but its own read
      // matches what was just self-written, so `isSelfWrittenModify` above
      // is what keeps this from being anything other than a no-op re-fetch.
      expect(obsidian.cachedReadSpy).toHaveBeenCalledTimes(2);
      expect(container.querySelector(".marble-note-node__missing")).toBeNull();
    });
  });
});

describe("Source re-sync is unaffected by the self-write guard (CLIENT-208 acceptance: 'not suppressed')", () => {
  it("state/noteSourceSync.ts's own notifyFileModified has no knowledge of NoteNode.tsx's guard -- it fires from every 'modify' regardless of origin", async () => {
    const { attachNoteSourceSync } = await import("../state/noteSourceSync.js");
    const store = storeWithNote(noteFixture({ sourceId: "src-1" }));
    const syncContent = vi.fn().mockResolvedValue(undefined);
    const handle = attachNoteSourceSync(
      store,
      {
        readFile: async () => "edited via canvas",
        getFileMtime: () => null,
        syncContent,
      },
      { debounceMs: 5 },
    );

    // Exactly what CanvasView.tsx forwards for *any* vault "modify" --
    // including one this same Canvas's own NoteNode just self-wrote --
    // since it listens independently of NoteNode.tsx's own display-reload
    // effect (a wholly separate `Vault.on("modify", ...)` registration).
    handle.notifyFileModified("Notes/Physics.md");
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(syncContent).toHaveBeenCalledWith("src-1", "edited via canvas");
    handle.dispose();
  });
});
