import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import { PluginDatabase } from "./pluginDb.js";
import { ensureReviewEventsTable, insertReviewEvent, loadReviewEventsForCard } from "./reviewEvents.js";
import { Rating } from "../services/reviewEngine.js";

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

describe("reviewEvents", () => {
  it("loads an empty history for a card with no recorded events", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewEventsTable(db);

    expect(loadReviewEventsForCard(db, "card-1")).toEqual([]);
  });

  it("appends events in order, scoped by card id", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewEventsTable(db);

    insertReviewEvent(db, "card-1", Rating.Good, "2026-01-01T00:00:00.000Z");
    insertReviewEvent(db, "card-2", Rating.Again, "2026-01-01T00:01:00.000Z");
    insertReviewEvent(db, "card-1", Rating.Easy, "2026-01-01T00:02:00.000Z");

    expect(loadReviewEventsForCard(db, "card-1")).toEqual([
      { grade: Rating.Good, timestamp: "2026-01-01T00:00:00.000Z" },
      { grade: Rating.Easy, timestamp: "2026-01-01T00:02:00.000Z" },
    ]);
    expect(loadReviewEventsForCard(db, "card-2")).toEqual([
      { grade: Rating.Again, timestamp: "2026-01-01T00:01:00.000Z" },
    ]);
  });

  // docs/storage/Storage.md, "Review log": "capped to a fixed number of
  // most-recent entries per card (pruned on write, no separate cleanup job)."
  it("prunes a card's history down to the most-recent cap on every write (acceptance: bounded, not unbounded growth)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewEventsTable(db);

    for (let i = 0; i < 60; i++) {
      insertReviewEvent(db, "card-1", Rating.Good, `2026-01-01T00:${String(i).padStart(2, "0")}:00.000Z`);
    }

    const events = loadReviewEventsForCard(db, "card-1");
    expect(events).toHaveLength(50);
    // The oldest 10 were pruned; the most recent 50 survive, oldest-first.
    expect(events[0].timestamp).toBe("2026-01-01T00:10:00.000Z");
    expect(events[events.length - 1].timestamp).toBe("2026-01-01T00:59:00.000Z");
  });

  it("pruning one card's history never touches another card's rows", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureReviewEventsTable(db);

    for (let i = 0; i < 55; i++) insertReviewEvent(db, "card-1", Rating.Good, `t-${i}`);
    insertReviewEvent(db, "card-2", Rating.Again, "t-only");

    expect(loadReviewEventsForCard(db, "card-2")).toEqual([{ grade: Rating.Again, timestamp: "t-only" }]);
  });

  it("ensureReviewEventsTable is idempotent — safe to call on every plugin load", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);

    ensureReviewEventsTable(db);
    insertReviewEvent(db, "card-1", Rating.Good, "2026-01-01T00:00:00.000Z");
    expect(() => ensureReviewEventsTable(db)).not.toThrow();
    expect(loadReviewEventsForCard(db, "card-1")).toHaveLength(1);
  });
});
