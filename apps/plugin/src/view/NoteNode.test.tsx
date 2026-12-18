// CLIENT-190 acceptance: "A vault note can be placed on the canvas via the
// picker and renders its live content natively, one-sided, with no flip/
// review chrome" / "Missing-file placeholder, rename-follow, and
// edit-re-render behaviors covered by unit tests where mockable." Rename-
// follow itself lives in state/actions.ts's `renameNoteFilePath`
// (actions.test.ts) -- this file covers everything that's actually
// NoteNode.tsx's own job: content loading, the missing-file placeholder,
// edit-re-render (a vault "modify" event), and the Selected-state toolbar.
//
// `MarkdownRenderer.render()` itself can only ever run live in Obsidian
// (same constraint CLIENT-188/189 already documented) -- `ObsidianMarkdown`
// is mocked the same "echo markdown as plain text" way Canvas.test.tsx/
// CardNode.reviewSide.test.tsx already establish, so these assertions only
// ever check *which* raw content reaches the host, never how it renders.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { App, Plugin, TAbstractFile, TFile } from "obsidian";
import type { NoteNode as NoteNodeEntity } from "@marble/types";

vi.mock("./ObsidianMarkdown.js", () => ({
  ObsidianMarkdown: ({ markdown, className }: { markdown: string; className?: string }) => (
    <div className={className ?? "marble-obsidian-markdown"}>
      <p>{markdown}</p>
    </div>
  ),
}));

const { NoteNode } = await import("./NoteNode.js");
const { notesToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, ObsidianProvider, useAppState } = await import("../state/context.js");
const { selectNote } = await import("../state/actions.js");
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

/** Minimal fake Obsidian `App`: an in-memory vault keyed by path, plus a
 * real (not stubbed) `Events`-style `on`/`off` for "modify" so the
 * edit-re-render test can actually fire a listener the same way a live
 * `Vault` would. */
function fakeVaultApp(files: Record<string, string>): { app: App; plugin: Plugin } {
  const listeners = new Map<string, Set<(file: unknown) => void>>();
  const app = {
    vault: {
      getAbstractFileByPath: (path: string) =>
        path in files ? ({ path, extension: path.split(".").pop() } as TFile) : null,
      cachedRead: async (file: TFile) => files[file.path]!,
      on: (name: string, callback: (file: unknown) => void) => {
        if (!listeners.has(name)) listeners.set(name, new Set());
        listeners.get(name)!.add(callback);
        return { id: name };
      },
      off: (name: string, callback: (file: unknown) => void) => {
        listeners.get(name)?.delete(callback);
      },
      // Test-only helper (not part of the real Vault API) so a test can
      // simulate a live "modify" event without a real filesystem.
      __emit: (name: string, file: TAbstractFile) => {
        for (const callback of listeners.get(name) ?? []) callback(file);
      },
    },
  } as unknown as App & { vault: { __emit: (name: string, file: TAbstractFile) => void } };
  const plugin = { manifest: { dir: ".obsidian/plugins/marble" } } as unknown as Plugin;
  return { app, plugin };
}

function NoteHarness({ onAskAi }: { onAskAi?: () => void } = {}): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return (
    <ReactFlow nodes={notesToFlowNodes(canvas.notes, selection, false, onAskAi)} nodeTypes={{ note: NoteNode }} />
  );
}

async function renderNote(
  container: HTMLElement,
  root: Root,
  store: AppStore,
  obsidian?: { app: App; plugin: Plugin },
  onAskAi?: () => void,
) {
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <SelectionToolbarPortalContext.Provider value={container}>
          <ReactFlowProvider>
            {obsidian ? (
              <ObsidianProvider app={obsidian.app} plugin={obsidian.plugin} getFile={() => null}>
                <NoteHarness onAskAi={onAskAi} />
              </ObsidianProvider>
            ) : (
              <NoteHarness onAskAi={onAskAi} />
            )}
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

describe("NoteNode rendering (CLIENT-190)", () => {
  it("renders the referenced vault file's live content one-sided, through the ObsidianMarkdown host", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "# Physics notes" });

      await renderNote(container, root, store, obsidian);

      expect(container.querySelector(".marble-note-node__content")?.textContent).toContain("# Physics notes");
      expect(container.querySelector(".marble-note-node__missing")).toBeNull();
    });
  });

  it("has no flip button, no Front/Back side label, no review chrome (docs/data-model/NoteNode.md: one-sided)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });

      await renderNote(container, root, store, obsidian);

      expect(container.querySelector(".marble-card-node__flip-button")).toBeNull();
      expect(container.querySelector(".marble-card-node__side-label")).toBeNull();
    });
  });

  it("shows a distinct missing-note placeholder when the referenced file doesn't exist (docs/data-model/NoteNode.md, File lifecycle)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture({ filePath: "Notes/Gone.md" }));
      const obsidian = fakeVaultApp({});

      await renderNote(container, root, store, obsidian);

      const missing = container.querySelector(".marble-note-node__missing");
      expect(missing).not.toBeNull();
      expect(missing?.textContent).toContain("Notes/Gone.md");
    });
  });

  it("re-renders live content when the vault reports a 'modify' event for this note's own path (edit-re-render)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });

      await renderNote(container, root, store, obsidian);
      expect(container.querySelector(".marble-note-node__content")?.textContent).toContain("original content");

      (obsidian.app.vault as unknown as { __emit: (name: string, file: TAbstractFile) => void }).__emit(
        "modify",
        { path: "Notes/Physics.md" } as TAbstractFile,
      );
      (obsidian.app.vault as unknown as { cachedRead: (file: TFile) => Promise<string> }).cachedRead = async () =>
        "edited content";
      // Re-trigger with the updated content in place, then flush.
      (obsidian.app.vault as unknown as { __emit: (name: string, file: TAbstractFile) => void }).__emit(
        "modify",
        { path: "Notes/Physics.md" } as TAbstractFile,
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(container.querySelector(".marble-note-node__content")?.textContent).toContain("edited content");
    });
  });

  it("ignores a 'modify' event for a different file's path", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "original content" });

      await renderNote(container, root, store, obsidian);
      (obsidian.app.vault as unknown as { cachedRead: (file: TFile) => Promise<string> }).cachedRead = async () =>
        "should not appear";
      (obsidian.app.vault as unknown as { __emit: (name: string, file: TAbstractFile) => void }).__emit(
        "modify",
        { path: "Notes/Other.md" } as TAbstractFile,
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(container.querySelector(".marble-note-node__content")?.textContent).toContain("original content");
    });
  });

  it("renders without crashing outside an ObsidianProvider (no live Obsidian env)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      await renderNote(container, root, store);
      expect(container.querySelector(".marble-note-node")).not.toBeNull();
    });
  });
});

describe("NoteNode content div gates 'nowheel' on selected (CLIENT-213)", () => {
  it("carries no 'nowheel' class while unselected -- wheel gesture must pass through to Canvas pan", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);

      const content = container.querySelector(".marble-note-node__content");
      expect(content).not.toBeNull();
      expect(content?.classList.contains("nowheel")).toBe(false);
    });
  });

  it("gains 'nowheel' once selected", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);

      await act(async () => {
        selectNote(store, "note-1");
      });

      const content = container.querySelector(".marble-note-node__content");
      expect(content).not.toBeNull();
      expect(content?.classList.contains("nowheel")).toBe(true);
    });
  });
});

describe("NoteNode Selected-state toolbar (CLIENT-190)", () => {
  it("shows Change Color and Delete only once selected", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);

      expect(container.querySelector(".marble-note-node__toolbar")).toBeNull();

      await act(async () => {
        selectNote(store, "note-1");
      });

      expect(container.querySelector(".marble-note-node__toolbar")).not.toBeNull();
      expect(container.querySelector(".marble-note-node__toolbar-delete")).not.toBeNull();
    });
  });

  it("Delete calls deleteNote and removes the NoteNode from the Canvas", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);
      await act(async () => {
        selectNote(store, "note-1");
      });

      const deleteButton = container.querySelector<HTMLButtonElement>(".marble-note-node__toolbar-delete");
      await act(async () => {
        deleteButton?.click();
      });

      expect(store.getState().canvas?.notes).toEqual([]);
    });
  });
});

// CLIENT-225 (project-owner live-testing report 2026-09-07: a selected
// NoteNode's toolbar should match a Card's own, minus Review). Card's
// Enable/Disable Review and Default Side stay absent (both doc-settled
// Card-only concepts, docs/data-model/NoteNode.md) -- Ask AI is the one
// net-new action.
describe("NoteNode Selected-state toolbar gains Ask AI (CLIENT-225)", () => {
  it("renders the shared Ask AI button alongside the existing Change Color/Delete actions", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);

      await act(async () => {
        selectNote(store, "note-1");
      });

      const toolbar = container.querySelector(".marble-note-node__toolbar");
      expect(toolbar?.querySelector(".marble-selection-toolbar__ask-ai")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-note-node__toolbar-color-toggle")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-note-node__toolbar-delete")).not.toBeNull();
    });
  });

  it("still has no Enable/Disable Review or Default Side action (Card-only concepts, docs/data-model/NoteNode.md)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);

      await act(async () => {
        selectNote(store, "note-1");
      });

      const toolbar = container.querySelector(".marble-note-node__toolbar");
      expect(toolbar?.textContent).not.toContain("Review");
      expect(toolbar?.querySelector('[aria-label="Default side"]')).toBeNull();
    });
  });

  it("clicking Ask AI calls the onAskAi callback (same chat-panel-expand wiring Card/Group use)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      const onAskAi = vi.fn();
      await renderNote(container, root, store, obsidian, onAskAi);
      await act(async () => {
        selectNote(store, "note-1");
      });

      const askAiButton = container.querySelector<HTMLButtonElement>(".marble-selection-toolbar__ask-ai");
      await act(async () => {
        askAiButton?.click();
      });

      expect(onAskAi).toHaveBeenCalledOnce();
    });
  });

  // CLIENT-190's own guard (state/actions.ts's `addContextPillForSelection`)
  // still excludes "note" from `PillContext` -- Ask AI calls that exact same
  // function (no duplicated pinning logic), so it no-ops the pin for a note
  // selection today, same as it already does for no selection at all.
  // Extending Context Pills to Notes is a separate docs/client/Chat.md
  // decision, out of this task's scope.
  it("clicking Ask AI does not pin a context pill for the note (Notes stay outside the Local Context pipeline, CLIENT-190)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithNote(noteFixture());
      const obsidian = fakeVaultApp({ "Notes/Physics.md": "content" });
      await renderNote(container, root, store, obsidian);
      await act(async () => {
        selectNote(store, "note-1");
      });

      const askAiButton = container.querySelector<HTMLButtonElement>(".marble-selection-toolbar__ask-ai");
      await act(async () => {
        askAiButton?.click();
      });

      expect(store.getState().chat.pills).toHaveLength(0);
    });
  });
});
