import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import type { ReviewSessionRecord } from "../state/reviewHistory.js";
import { PluginDatabase } from "./pluginDb.js";
import { ensureReviewLogTable, insertReviewSession, loadReviewSessionsForCanvas } from "./reviewLog.js";

// sql.js needs real WASM bytes to initialize (mirrors pluginDb.test.ts).
const wasmBytes = readFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"));

/** Minimal in-memory stand-in for Obsidian's Vault adapter, mirroring
 * pluginDb.test.ts's fakeApp(). */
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

function sessionFixture(overrides: Partial<ReviewSessionRecord> = {}): ReviewSessionRecord {
  return {
    id: "session-1",
    completedAt: "2026-01-10T00:00:00.000Z",
    completedCount: 3,
    gradeCounts: { 1: 0, 2: 1, 3: 1, 4: 1 },
    nextReviewDate: "2026-01-15T00:00:00.000Z",
    ...overrides,
  };
}

describe("reviewLog", () => {
  it("loads an empty history for a Canvas with no recorded sessions", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewLogTable(db);

    expect(loadReviewSessionsForCanvas(db, "canvas-1")).toEqual([]);
  });

  it("persists a session to SQLite and reloads it after a restart (acceptance: history persists locally)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db1 = await PluginDatabase.load(app, plugin);
    ensureReviewLogTable(db1);

    const session = sessionFixture();
    insertReviewSession(db1, "canvas-1", session);
    await db1.flush();

    // Simulate an app restart: a fresh PluginDatabase loading from the same
    // underlying storage (mirrors pluginDb.test.ts's reload test).
    const db2 = await PluginDatabase.load(app, plugin);
    expect(loadReviewSessionsForCanvas(db2, "canvas-1")).toEqual([session]);
  });

  it("scopes sessions by Canvas id", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewLogTable(db);

    insertReviewSession(db, "canvas-1", sessionFixture({ id: "session-1" }));
    insertReviewSession(db, "canvas-2", sessionFixture({ id: "session-2" }));

    expect(loadReviewSessionsForCanvas(db, "canvas-1").map((s) => s.id)).toEqual(["session-1"]);
    expect(loadReviewSessionsForCanvas(db, "canvas-2").map((s) => s.id)).toEqual(["session-2"]);
  });

  it("loads sessions in the order they were recorded", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewLogTable(db);

    insertReviewSession(db, "canvas-1", sessionFixture({ id: "session-1", completedAt: "2026-01-10T00:00:00.000Z" }));
    insertReviewSession(db, "canvas-1", sessionFixture({ id: "session-2", completedAt: "2026-01-11T00:00:00.000Z" }));
    insertReviewSession(db, "canvas-1", sessionFixture({ id: "session-3", completedAt: "2026-01-12T00:00:00.000Z" }));

    expect(loadReviewSessionsForCanvas(db, "canvas-1").map((s) => s.id)).toEqual([
      "session-1",
      "session-2",
      "session-3",
    ]);
  });

  it("round-trips a null nextReviewDate (no review-enabled cards left)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewLogTable(db);

    insertReviewSession(db, "canvas-1", sessionFixture({ nextReviewDate: null }));

    expect(loadReviewSessionsForCanvas(db, "canvas-1")[0].nextReviewDate).toBeNull();
  });

  it("round-trips gradeCounts as an object, not a string", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewLogTable(db);

    insertReviewSession(db, "canvas-1", sessionFixture({ gradeCounts: { 1: 2, 2: 0, 3: 5, 4: 1 } }));

    expect(loadReviewSessionsForCanvas(db, "canvas-1")[0].gradeCounts).toEqual({ 1: 2, 2: 0, 3: 5, 4: 1 });
  });

  it("ensureReviewLogTable is idempotent — safe to call on every plugin load", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);

    ensureReviewLogTable(db);
    insertReviewSession(db, "canvas-1", sessionFixture());
    expect(() => ensureReviewLogTable(db)).not.toThrow();
    expect(loadReviewSessionsForCanvas(db, "canvas-1")).toHaveLength(1);
  });
});
