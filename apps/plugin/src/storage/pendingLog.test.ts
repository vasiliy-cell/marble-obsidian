import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import type { Canvas } from "@marble/types";
import { PluginDatabase } from "./pluginDb.js";
import { clearPendingState, ensurePendingTable, loadPendingState, savePendingState, type PersistedPending } from "./pendingLog.js";

// sql.js needs real WASM bytes to initialize (mirrors pluginDb.test.ts).
const wasmBytes = readFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"));

/** Minimal in-memory stand-in for Obsidian's Vault adapter, mirroring
 * undoLog.test.ts's fakeApp(). */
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
    cards: [
      {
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

function pendingFixture(overrides: Partial<PersistedPending> = {}): PersistedPending {
  return {
    canvas: canvasFixture(),
    refMap: { tmp_1: "card-1" },
    layoutOriginX: 280,
    nextTempCardIndex: 1,
    defaultReviewMode: true,
    partial: false,
    ...overrides,
  };
}

describe("pendingLog", () => {
  it("loads undefined for a Canvas with nothing persisted", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensurePendingTable(db);

    expect(loadPendingState(db, "canvas-1")).toBeUndefined();
  });

  it("persists a Pending Canvas to SQLite and reloads it after a restart (acceptance: crash recovery)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db1 = await PluginDatabase.load(app, plugin);
    ensurePendingTable(db1);

    const pending = pendingFixture();
    savePendingState(db1, "canvas-1", pending);
    await db1.flush();

    // Simulate an app restart: a fresh PluginDatabase loading from the same
    // underlying storage (mirrors undoLog.test.ts's restart test).
    const db2 = await PluginDatabase.load(app, plugin);
    expect(loadPendingState(db2, "canvas-1")).toEqual(pending);
  });

  it("upserts — a later save for the same Canvas replaces the earlier row instead of appending", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensurePendingTable(db);

    savePendingState(db, "canvas-1", pendingFixture({ nextTempCardIndex: 1 }));
    savePendingState(db, "canvas-1", pendingFixture({ nextTempCardIndex: 2, partial: true }));

    expect(loadPendingState(db, "canvas-1")).toEqual(pendingFixture({ nextTempCardIndex: 2, partial: true }));
    const rows = db.exec("SELECT COUNT(*) FROM pending_canvas WHERE canvas_id = 'canvas-1'");
    expect(rows[0].values).toEqual([[1]]);
  });

  it("scopes rows by Canvas id", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensurePendingTable(db);

    savePendingState(db, "canvas-1", pendingFixture({ layoutOriginX: 100 }));
    savePendingState(db, "canvas-2", pendingFixture({ layoutOriginX: 200 }));

    expect(loadPendingState(db, "canvas-1")?.layoutOriginX).toBe(100);
    expect(loadPendingState(db, "canvas-2")?.layoutOriginX).toBe(200);
  });

  it("clearPendingState deletes the row (Accept/Reject/Regenerate all clear Pending)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensurePendingTable(db);
    savePendingState(db, "canvas-1", pendingFixture());

    clearPendingState(db, "canvas-1");

    expect(loadPendingState(db, "canvas-1")).toBeUndefined();
  });

  // INFRA-016 (docs/data-model/Edge.md: fromCardId/toCardId renamed to
  // fromId/toId; Canvas gained `notes`). A row written by a pre-INFRA-016
  // plugin build has Edge.fromCardId/toCardId and no `notes` key at all --
  // this must still load rather than crash crash-recovery on that old row.
  it("normalizes a legacy Pending Canvas row (fromCardId/toCardId edges, no notes key)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensurePendingTable(db);

    const legacyCanvas = {
      ...canvasFixture(),
      edges: [{ id: "edge-1", fromCardId: "card-1", toCardId: "card-2", type: "RELATED_TO", createdAt: "2026-01-01T00:00:00.000Z" }],
    };
    delete (legacyCanvas as { notes?: unknown }).notes;
    db.run(
      `INSERT INTO pending_canvas (canvas_id, canvas, ref_map, layout_origin_x, next_temp_card_index, default_review_mode, partial)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["canvas-1", JSON.stringify(legacyCanvas), JSON.stringify({}), 0, 0, 1, 0],
    );

    const loaded = loadPendingState(db, "canvas-1");
    expect(loaded?.canvas.notes).toEqual([]);
    expect(loaded?.canvas.edges[0]).toMatchObject({ fromId: "card-1", toId: "card-2" });
  });

  it("ensurePendingTable is idempotent — safe to call on every plugin load", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);

    ensurePendingTable(db);
    savePendingState(db, "canvas-1", pendingFixture());
    expect(() => ensurePendingTable(db)).not.toThrow();
    expect(loadPendingState(db, "canvas-1")).toEqual(pendingFixture());
  });
});
