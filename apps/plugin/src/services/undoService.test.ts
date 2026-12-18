import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import type { Canvas, Card } from "@marble/types";
import { PluginDatabase } from "../storage/pluginDb.js";
import { createAppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { attachUndoPersistence, recordCanvasTransaction, undoLastTransaction } from "../state/undo.js";
import { createUndoPersistence, loadUndoHistory } from "./undoService.js";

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

function cardFixture(): Card {
  return {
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
}

describe("createUndoPersistence / loadUndoHistory", () => {
  it("persists a recorded transaction to SQLite and survives a restart (acceptance: history persists in SQLite)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    attachUndoPersistence(store, createUndoPersistence(db, canvas.id));

    const withCard = { ...canvas, cards: [cardFixture()] };
    store.setState({ canvas: withCard });
    recordCanvasTransaction(store, "createCard", canvas, withCard);

    const history = loadUndoHistory(db, canvas.id);
    expect(history).toHaveLength(1);
    expect(history[0].op).toBe("createCard");

    // Reopen against the same underlying storage, simulating a plugin
    // restart — the transaction must still be there.
    await db.flush();
    const reopened = await PluginDatabase.load(app, plugin);
    expect(loadUndoHistory(reopened, canvas.id)).toEqual(history);
  });

  it("marks a transaction undone in SQLite when undo() runs", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    attachUndoPersistence(store, createUndoPersistence(db, canvas.id));

    const withCard = { ...canvas, cards: [cardFixture()] };
    store.setState({ canvas: withCard });
    recordCanvasTransaction(store, "createCard", canvas, withCard);

    undoLastTransaction(store);

    const result = db.exec("SELECT undone FROM transactions WHERE canvas_id = ?", [canvas.id]);
    expect(result[0].values).toEqual([[1]]);
  });
});
