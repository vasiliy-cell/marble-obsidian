import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { App, TFile } from "obsidian";
import type { Canvas } from "@marble/types";
import { createCanvasFile, loadCanvas, saveCanvas, saveCanvasSync } from "./reliefFile.js";

function canvasFixture(): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [
      {
        id: "card-1",
        title: "Newton's First Law",
        front: "State the law.",
        back: "An object stays at rest or in uniform motion unless acted on by a force.",
        tags: ["mechanics"],
        position: { x: 0, y: 0 },
        defaultSide: "front",
        reviewEnabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Minimal in-memory stand-in for Obsidian's Vault, backed by a Map "disk". */
function fakeApp() {
  const disk = new Map<string, string>();

  const app = {
    vault: {
      async read(file: TFile): Promise<string> {
        const data = disk.get(file.path);
        if (data === undefined) throw new Error(`no such file: ${file.path}`);
        return data;
      },
      async modify(file: TFile, data: string): Promise<void> {
        disk.set(file.path, data);
      },
      async create(path: string, data: string): Promise<TFile> {
        disk.set(path, data);
        return { path } as TFile;
      },
    },
  } as unknown as App;

  return { app, disk };
}

describe("createCanvasFile / loadCanvas / saveCanvas", () => {
  it("round-trips a canvas through the Vault API without data loss", async () => {
    const { app } = fakeApp();
    const canvas = canvasFixture();

    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    expect(await loadCanvas(app, file)).toEqual({ canvas, legacyLearning: [] });
  });

  it("persists edits made via saveCanvas", async () => {
    const { app, disk } = fakeApp();
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);

    const updated: Canvas = { ...canvas, title: "Physics (revised)" };
    await saveCanvas(app, file, updated);

    expect(await loadCanvas(app, file)).toEqual({ canvas: updated, legacyLearning: [] });
    const onDisk = JSON.parse(disk.get("Marble/Physics.relief")!);
    expect(onDisk.metadata.frontmatter.title).toBe("Physics (revised)");
  });

  it("writes JSON matching the .relief format: nodes/edges/metadata", async () => {
    const { app, disk } = fakeApp();
    await createCanvasFile(app, "Marble/Physics.relief", canvasFixture());

    const onDisk = JSON.parse(disk.get("Marble/Physics.relief")!);
    expect(Object.keys(onDisk).sort()).toEqual(["edges", "metadata", "nodes"]);
    expect(onDisk.nodes[0].type).toBe("card");
  });
});

describe("saveCanvasSync (CLIENT-237)", () => {
  let dir: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** A real `FileSystemAdapter`-shaped adapter (duck-typed, per this
   * module's own comment — `getFullPath` is all `saveCanvasSync` needs)
   * pointed at a real temp directory, so the write is a genuine synchronous
   * `fs.writeFileSync` round-trip, not a mock assertion. */
  function fakeSyncApp() {
    dir = mkdtempSync(join(tmpdir(), "marble-relief-sync-"));
    const fullPath = join(dir, "Physics.relief");
    const app = {
      vault: {
        adapter: { getFullPath: () => fullPath },
        async modify(): Promise<void> {
          throw new Error("vault.modify should not be called when a sync-capable adapter is present");
        },
      },
    } as unknown as App;
    return { app, fullPath };
  }

  it("writes the canvas synchronously — the file is readable immediately after the call returns, no await needed", () => {
    const { app, fullPath } = fakeSyncApp();
    const canvas = canvasFixture();

    saveCanvasSync(app, { path: "Physics.relief" } as TFile, canvas);

    const onDisk = JSON.parse(readFileSync(fullPath, "utf8"));
    expect(onDisk.metadata.frontmatter.title).toBe("Physics");
  });

  it("falls back to the async vault.modify when the adapter has no getFullPath (e.g. a future mobile build)", async () => {
    const canvas = canvasFixture();
    let modified: string | undefined;
    const app = {
      vault: {
        adapter: {},
        async modify(_file: TFile, data: string): Promise<void> {
          modified = data;
        },
      },
    } as unknown as App;

    saveCanvasSync(app, { path: "Physics.relief" } as TFile, canvas);
    await Promise.resolve(); // let the fire-and-forget vault.modify() microtask run

    expect(JSON.parse(modified!).metadata.frontmatter.title).toBe("Physics");
  });
});
