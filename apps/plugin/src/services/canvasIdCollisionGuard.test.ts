import { afterEach, describe, expect, it } from "vitest";
import type { App, TFile } from "obsidian";
import type { Canvas } from "@marble/types";
import { resolveCanvasIdCollision } from "./canvasIdCollisionGuard.js";
import { forgetCanvasPath, rememberCanvasId } from "./canvasIdRegistry.js";
import { loadCanvas, createCanvasFile } from "../storage/reliefFile.js";

function canvasFixture(id: string): Canvas {
  return {
    id,
    title: "Untitled",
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

/** Minimal in-memory stand-in for Obsidian's Vault, backed by a Map "disk" —
 * same pattern as storage/reliefFile.test.ts. */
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

  return { app };
}

describe("resolveCanvasIdCollision", () => {
  afterEach(() => {
    forgetCanvasPath("Original.relief");
    forgetCanvasPath("Duplicate.relief");
    forgetCanvasPath("OnlyOne.relief");
  });

  it("mints and persists a fresh id when another registered path already claims this file's id", async () => {
    const { app } = fakeApp();
    const sharedId = "shared-canvas-id";
    await createCanvasFile(app, "Original.relief", canvasFixture(sharedId));
    await createCanvasFile(app, "Duplicate.relief", canvasFixture(sharedId));
    rememberCanvasId("Original.relief", sharedId);

    const duplicateFile = { path: "Duplicate.relief" } as TFile;
    await resolveCanvasIdCollision(app, duplicateFile);

    const { canvas } = await loadCanvas(app, duplicateFile);
    expect(canvas.id).not.toBe(sharedId);
  });

  it("is a no-op when no other path claims this file's id", async () => {
    const { app } = fakeApp();
    const ownId = "only-one-id";
    await createCanvasFile(app, "OnlyOne.relief", canvasFixture(ownId));

    const file = { path: "OnlyOne.relief" } as TFile;
    await resolveCanvasIdCollision(app, file);

    const { canvas } = await loadCanvas(app, file);
    expect(canvas.id).toBe(ownId);
  });

  it("is a no-op when the registered path is this same file (re-opening it)", async () => {
    const { app } = fakeApp();
    const id = "reopened-id";
    await createCanvasFile(app, "Original.relief", canvasFixture(id));
    rememberCanvasId("Original.relief", id);

    const file = { path: "Original.relief" } as TFile;
    await resolveCanvasIdCollision(app, file);

    const { canvas } = await loadCanvas(app, file);
    expect(canvas.id).toBe(id);
  });
});
