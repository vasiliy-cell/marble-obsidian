import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import type { CardLearningState } from "@marble/types";
import { PluginDatabase } from "./pluginDb.js";
import {
  deleteCardLearning,
  ensureCardLearningTable,
  importCardLearningIfAbsent,
  loadAllCardLearning,
  loadDisabledCardLearning,
  purgeExpiredDisabledCardLearning,
  setCardLearningDisabledAt,
  upsertCardLearning,
} from "./cardLearning.js";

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

function learningFixture(overrides: Partial<CardLearningState> = {}): CardLearningState {
  return {
    stability: 2,
    difficulty: 3,
    dueDate: "2026-01-05T00:00:00.000Z",
    lastReview: "2026-01-01T00:00:00.000Z",
    repetitions: 1,
    lapses: 0,
    ...overrides,
  };
}

describe("cardLearning", () => {
  it("loads an empty map for a Canvas with no rows", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);

    expect(loadAllCardLearning(db, "canvas-1")).toEqual(new Map());
  });

  it("scopes rows by canvas_id", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);

    upsertCardLearning(db, "card-a", "canvas-1", learningFixture());
    upsertCardLearning(db, "card-b", "canvas-2", learningFixture());

    expect([...loadAllCardLearning(db, "canvas-1").keys()]).toEqual(["card-a"]);
    expect([...loadAllCardLearning(db, "canvas-2").keys()]).toEqual(["card-b"]);
  });

  it("importCardLearningIfAbsent never overwrites an existing row", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);
    upsertCardLearning(db, "card-1", "canvas-1", learningFixture({ repetitions: 10 }));

    importCardLearningIfAbsent(db, "card-1", "canvas-1", learningFixture({ repetitions: 0 }));

    expect(loadAllCardLearning(db, "canvas-1").get("card-1")?.repetitions).toBe(10);
  });

  it("upsertCardLearning updates fields on conflict without touching disabled_at", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);
    upsertCardLearning(db, "card-1", "canvas-1", learningFixture());
    setCardLearningDisabledAt(db, "card-1", "2026-01-02T00:00:00.000Z");

    upsertCardLearning(db, "card-1", "canvas-1", learningFixture({ repetitions: 5 }));

    expect(loadAllCardLearning(db, "canvas-1").get("card-1")?.repetitions).toBe(5);
    expect(loadDisabledCardLearning(db, "canvas-1").get("card-1")).toBe("2026-01-02T00:00:00.000Z");
  });

  it("setCardLearningDisabledAt tombstones and un-tombstones a row", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);
    upsertCardLearning(db, "card-1", "canvas-1", learningFixture());

    setCardLearningDisabledAt(db, "card-1", "2026-01-02T00:00:00.000Z");
    expect(loadDisabledCardLearning(db, "canvas-1").get("card-1")).toBe("2026-01-02T00:00:00.000Z");

    setCardLearningDisabledAt(db, "card-1", null);
    expect(loadDisabledCardLearning(db, "canvas-1").has("card-1")).toBe(false);
    // The scheduling state itself is untouched by tombstoning/un-tombstoning.
    expect(loadAllCardLearning(db, "canvas-1").get("card-1")).toEqual(learningFixture());
  });

  it("deleteCardLearning removes the row outright", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);
    upsertCardLearning(db, "card-1", "canvas-1", learningFixture());

    deleteCardLearning(db, "card-1");

    expect(loadAllCardLearning(db, "canvas-1").has("card-1")).toBe(false);
  });

  it("purgeExpiredDisabledCardLearning only deletes rows disabled before the cutoff", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);
    upsertCardLearning(db, "card-old", "canvas-1", learningFixture());
    setCardLearningDisabledAt(db, "card-old", "2026-01-01T00:00:00.000Z");
    upsertCardLearning(db, "card-recent", "canvas-1", learningFixture());
    setCardLearningDisabledAt(db, "card-recent", "2026-01-09T00:00:00.000Z");
    upsertCardLearning(db, "card-active", "canvas-1", learningFixture());

    purgeExpiredDisabledCardLearning(db, "canvas-1", "2026-01-08T00:00:00.000Z");

    const remaining = loadAllCardLearning(db, "canvas-1");
    expect(remaining.has("card-old")).toBe(false);
    expect(remaining.has("card-recent")).toBe(true);
    expect(remaining.has("card-active")).toBe(true);
  });

  it("purgeExpiredDisabledCardLearning does not touch another Canvas's rows", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureCardLearningTable(db);
    upsertCardLearning(db, "card-1", "canvas-2", learningFixture());
    setCardLearningDisabledAt(db, "card-1", "2020-01-01T00:00:00.000Z");

    purgeExpiredDisabledCardLearning(db, "canvas-1", "2026-01-01T00:00:00.000Z");

    expect(loadAllCardLearning(db, "canvas-2").has("card-1")).toBe(true);
  });

  it("ensureCardLearningTable is idempotent and backfills canvas_id/disabled_at on a pre-REVIEW-009 table", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    // Simulate a plugin.db written by REVIEW-008, before this migration.
    db.run(`
      CREATE TABLE card_learning (
        card_id TEXT PRIMARY KEY,
        stability REAL NOT NULL,
        difficulty REAL NOT NULL,
        due_date TEXT NOT NULL,
        last_review TEXT NOT NULL,
        repetitions INTEGER NOT NULL,
        lapses INTEGER NOT NULL
      )
    `);
    db.run(`INSERT INTO card_learning (card_id, stability, difficulty, due_date, last_review, repetitions, lapses)
            VALUES ('card-legacy', 1, 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0, 0)`);

    expect(() => ensureCardLearningTable(db)).not.toThrow();
    expect(() => ensureCardLearningTable(db)).not.toThrow();

    // The pre-migration row has no canvas_id yet — still hydrates for any
    // Canvas (card ids are globally unique) rather than being stranded.
    expect(loadAllCardLearning(db, "canvas-1").has("card-legacy")).toBe(true);
    // And it self-heals to a real canvas_id the next time it's written.
    upsertCardLearning(db, "card-legacy", "canvas-1", learningFixture());
    const result = db.exec("SELECT canvas_id FROM card_learning WHERE card_id = 'card-legacy'");
    expect(result[0].values).toEqual([["canvas-1"]]);
  });
});
