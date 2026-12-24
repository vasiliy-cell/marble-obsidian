import { describe, expect, it, vi } from "vitest";
import type { App, TFile, TFolder, WorkspaceLeaf } from "obsidian";
import { createNewCanvas, findAvailableCanvasPath } from "./createCanvas.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/** Minimal in-memory stand-in for the slice of Obsidian's App this module
 * touches: Vault file creation/lookup (storage/reliefFile.ts) and the
 * Workspace leaf activation (activateCanvasView.ts). */
function fakeApp() {
  const disk = new Map<string, string>();
  const leaves: WorkspaceLeaf[] = [];
  const revealed: WorkspaceLeaf[] = [];

  const leaf = {
    view: { getViewType: () => VIEW_TYPE_CANVAS },
    setViewState: vi.fn(async () => {
      leaves.push(leaf);
    }),
  } as unknown as WorkspaceLeaf;

  const app = {
    vault: {
      getAbstractFileByPath: (path: string) => (disk.has(path) ? ({ path } as TFile) : null),
      async create(path: string, data: string): Promise<TFile> {
        disk.set(path, data);
        return { path } as TFile;
      },
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
      },
    },
    workspace: {
      getLeavesOfType: () => leaves,
      getRightLeaf: () => leaf,
      getLeaf: () => leaf,
      revealLeaf: vi.fn(async (l: WorkspaceLeaf) => {
        revealed.push(l);
      }),
    },
  } as unknown as App;

  return { app, disk, leaf, revealed };
}

describe("findAvailableCanvasPath", () => {
  it("picks 'Untitled.relief' at the vault root when nothing collides", async () => {
    const { app } = fakeApp();

    await expect(findAvailableCanvasPath(app, "")).resolves.toBe("Untitled.relief");
  });

  it("scopes the path to the given folder", async () => {
    const { app } = fakeApp();

    await expect(findAvailableCanvasPath(app, "Physics")).resolves.toBe("Physics/Untitled.relief");
  });

  it("appends an incrementing suffix until it finds a free name", async () => {
    const { app } = fakeApp();
    await app.vault.create("Untitled.relief", "{}");
    await app.vault.create("Untitled 1.relief", "{}");

    await expect(findAvailableCanvasPath(app, "")).resolves.toBe("Untitled 2.relief");
  });

  it("treats a path the in-memory index misses, but the real adapter confirms exists, as taken (live-testing incident 2026-12-24)", async () => {
    // Simulates a stale vault index: the real file is on disk (the adapter,
    // a direct filesystem check, sees it) but `getAbstractFileByPath` (the
    // cached in-memory index) doesn't know about it yet.
    const app = {
      vault: {
        getAbstractFileByPath: () => null,
        adapter: { async exists(path: string): Promise<boolean> { return path === "Untitled.relief"; } },
      },
    } as unknown as App;

    await expect(findAvailableCanvasPath(app, "")).resolves.toBe("Untitled 1.relief");
  });
});

describe("createNewCanvas", () => {
  it("creates an empty .relief file at the vault root and opens it in the canvas view", async () => {
    const { app, disk, leaf, revealed } = fakeApp();

    await createNewCanvas(app);

    const raw = disk.get("Untitled.relief");
    expect(raw).toBeDefined();
    const relief = JSON.parse(raw!);
    expect(relief.nodes).toEqual([]);
    expect(relief.edges).toEqual([]);
    expect(relief.metadata.frontmatter.title).toBe("Untitled");
    expect(leaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_CANVAS,
      active: true,
      state: { file: "Untitled.relief" },
    });
    expect(revealed).toEqual([leaf]);
  });

  it("creates the file inside the given folder", async () => {
    const { app, disk, leaf } = fakeApp();
    const folder = { path: "Physics" } as TFolder;

    await createNewCanvas(app, folder);

    expect(disk.has("Physics/Untitled.relief")).toBe(true);
    expect(leaf.setViewState).toHaveBeenCalledWith({
      type: VIEW_TYPE_CANVAS,
      active: true,
      state: { file: "Physics/Untitled.relief" },
    });
  });

  it("treats the vault root folder ('/') the same as no folder", async () => {
    const { app, disk } = fakeApp();
    const root = { path: "/" } as TFolder;

    await createNewCanvas(app, root);

    expect(disk.has("Untitled.relief")).toBe(true);
  });
});
