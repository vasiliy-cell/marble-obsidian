import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import type { Canvas, Card } from "@marble/types";
import { PluginDatabase } from "../storage/pluginDb.js";
import { createAppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { attachPendingPersistence, persistPendingState } from "../state/pendingPersistence.js";
import { createPendingPersistence, loadPersistedPending } from "./pendingPersistenceService.js";

const wasmBytes = readFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"));

function fakeApp(pluginDir: string) {
  const disk = new Map<string, ArrayBuffer>();
  disk.set(
    `${pluginDir}/sql-wasm.wasm`,
    wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
  );

  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
        async readBinary(path: string): Promise<ArrayBuffer> {
          const data = disk.get(path);
          if (!data) throw new Error(`no such file: ${path}`);
          return data;
        },
        async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
          disk.set(path, data);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;
  return { app, plugin };
}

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

describe("createPendingPersistence / loadPersistedPending", () => {
  it("persists an active Pending Canvas and survives a restart (acceptance: crash recovery)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    attachPendingPersistence(store, canvas.id, createPendingPersistence(db));

    const card: Card = {
      id: "card-1",
      title: "Newton's First Law",
      front: "What is inertia?",
      back: "An object in motion stays in motion.",
      tags: [],
      position: { x: 0, y: 0 },
      defaultSide: "front",
      reviewEnabled: false,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const pendingCanvas: Canvas = { ...canvas, cards: [card] };
    persistPendingState(store, {
      active: true,
      canvas: pendingCanvas,
      refMap: { tmp_1: "card-1" },
      layoutOriginX: 0,
      nextTempCardIndex: 1,
      defaultReviewMode: true,
      partial: false,
      sourceRequest: { path: "generate", token: "tok-1", body: {} },
    });

    await db.flush();
    const reopened = await PluginDatabase.load(app, plugin);
    const restored = loadPersistedPending(reopened, canvas.id);

    expect(restored?.active).toBe(true);
    expect(restored?.canvas).toEqual(pendingCanvas);
    expect(restored?.defaultReviewMode).toBe(true);
    // The request that produced this Pending belonged to the crashed session
    // and is never persisted (CLIENT-036) — Regenerate can't reissue it.
    expect(restored?.sourceRequest).toBeNull();
  });

  it("clears the persisted row once Pending goes back to inactive", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    attachPendingPersistence(store, canvas.id, createPendingPersistence(db));

    persistPendingState(store, {
      active: true,
      canvas,
      refMap: {},
      layoutOriginX: 0,
      nextTempCardIndex: 0,
      defaultReviewMode: false,
      partial: false,
      sourceRequest: null,
    });
    expect(loadPersistedPending(db, canvas.id)).not.toBeNull();

    persistPendingState(store, {
      active: false,
      canvas: null,
      refMap: {},
      layoutOriginX: 0,
      nextTempCardIndex: 0,
      defaultReviewMode: false,
      partial: false,
      sourceRequest: null,
    });

    expect(loadPersistedPending(db, canvas.id)).toBeNull();
  });

  it("loadPersistedPending returns null when nothing was ever attached/saved", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);

    expect(loadPersistedPending(db, "canvas-1")).toBeNull();
  });
});
