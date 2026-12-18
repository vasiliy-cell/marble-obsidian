import { describe, expect, it, vi } from "vitest";
import type { App, TFile, WorkspaceLeaf } from "obsidian";
import { activateCanvasView } from "./activateCanvasView.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/** Minimal in-memory stand-in for Obsidian's Workspace/leaf API. */
function fakeApp() {
  const leaves: WorkspaceLeaf[] = [];
  const revealed: WorkspaceLeaf[] = [];

  function makeLeaf(): WorkspaceLeaf {
    const leaf = {
      view: { getViewType: () => VIEW_TYPE_CANVAS },
      setViewState: vi.fn(async () => {
        leaves.push(leaf);
      }),
    } as unknown as WorkspaceLeaf;
    return leaf;
  }

  const newLeaf = makeLeaf();

  const app = {
    workspace: {
      getLeavesOfType: vi.fn((viewType: string) => (viewType === VIEW_TYPE_CANVAS ? leaves : [])),
      getLeaf: vi.fn(() => newLeaf),
      revealLeaf: vi.fn(async (leaf: WorkspaceLeaf) => {
        revealed.push(leaf);
      }),
    },
  } as unknown as App;

  return { app, leaves, revealed, newLeaf };
}

describe("activateCanvasView", () => {
  it("opens a new canvas leaf as a main-area tab when none is open", async () => {
    const { app, newLeaf, revealed } = fakeApp();

    await activateCanvasView(app);

    expect(app.workspace.getLeaf).toHaveBeenCalledWith(true);
    expect(newLeaf.setViewState).toHaveBeenCalledWith({ type: VIEW_TYPE_CANVAS, active: true });
    expect(revealed).toEqual([newLeaf]);
  });

  it("reveals an existing canvas leaf instead of opening a second one", async () => {
    const { app, leaves, revealed, newLeaf } = fakeApp();
    // Simulate a canvas leaf already open.
    const existingLeaf = { view: { getViewType: () => VIEW_TYPE_CANVAS } } as unknown as WorkspaceLeaf;
    leaves.push(existingLeaf);

    await activateCanvasView(app);

    expect(newLeaf.setViewState).not.toHaveBeenCalled();
    expect(revealed).toEqual([existingLeaf]);
  });

  it("opens a given file in a new canvas leaf's view state (CLIENT-029)", async () => {
    const { app, newLeaf, revealed } = fakeApp();
    const file = { path: "Untitled.relief" } as TFile;

    await activateCanvasView(app, file);

    expect(app.workspace.getLeaf).toHaveBeenCalledWith(true);
    expect(newLeaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_CANVAS,
      active: true,
      state: { file: "Untitled.relief" },
    });
    expect(revealed).toEqual([newLeaf]);
  });

  it("opens a given file in the existing canvas leaf, replacing its content", async () => {
    const { app, revealed } = fakeApp();
    const existingLeaf = {
      view: { getViewType: () => VIEW_TYPE_CANVAS },
      setViewState: vi.fn(async () => {}),
    } as unknown as WorkspaceLeaf;
    (app.workspace.getLeavesOfType as ReturnType<typeof vi.fn>).mockReturnValue([existingLeaf]);
    const file = { path: "Untitled 1.relief" } as TFile;

    await activateCanvasView(app, file);

    expect(existingLeaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_CANVAS,
      active: true,
      state: { file: "Untitled 1.relief" },
    });
    expect(revealed).toEqual([existingLeaf]);
  });
});
