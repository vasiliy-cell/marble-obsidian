import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, Plugin } from "obsidian";
import type { Card } from "@marble/types";
import type { Transaction } from "../state/undo.js";
import { PluginDatabase } from "./pluginDb.js";
import { ensureUndoLogTable, insertTransaction, loadTransactionsForCanvas, setTransactionUndone } from "./undoLog.js";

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

function transactionFixture(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: "tx-1",
    op: "createCard",
    timestamp: "2026-01-01T00:00:00.000Z",
    changes: [{ kind: "card", id: "card-1", prev: null, next: cardFixture() }],
    ...overrides,
  };
}

describe("undoLog", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads an empty history for a Canvas with no recorded transactions", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureUndoLogTable(db);

    expect(loadTransactionsForCanvas(db, "canvas-1")).toEqual([]);
  });

  it("persists a transaction to SQLite and reloads it after a restart (acceptance: history persists in SQLite)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db1 = await PluginDatabase.load(app, plugin);
    ensureUndoLogTable(db1);

    const transaction = transactionFixture();
    insertTransaction(db1, "canvas-1", transaction);
    await vi.runAllTimersAsync();

    // Simulate an app restart: a fresh PluginDatabase loading from the same
    // underlying storage (mirrors pluginDb.test.ts's reload test).
    const db2 = await PluginDatabase.load(app, plugin);
    expect(loadTransactionsForCanvas(db2, "canvas-1")).toEqual([transaction]);
  });

  it("scopes transactions by Canvas id", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureUndoLogTable(db);

    insertTransaction(db, "canvas-1", transactionFixture({ id: "tx-1" }));
    insertTransaction(db, "canvas-2", transactionFixture({ id: "tx-2" }));

    expect(loadTransactionsForCanvas(db, "canvas-1").map((t) => t.id)).toEqual(["tx-1"]);
    expect(loadTransactionsForCanvas(db, "canvas-2").map((t) => t.id)).toEqual(["tx-2"]);
  });

  it("loads transactions in the order they were recorded", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureUndoLogTable(db);

    insertTransaction(db, "canvas-1", transactionFixture({ id: "tx-1", timestamp: "2026-01-01T00:00:00.000Z" }));
    insertTransaction(db, "canvas-1", transactionFixture({ id: "tx-2", timestamp: "2026-01-01T00:01:00.000Z" }));
    insertTransaction(db, "canvas-1", transactionFixture({ id: "tx-3", timestamp: "2026-01-01T00:02:00.000Z" }));

    expect(loadTransactionsForCanvas(db, "canvas-1").map((t) => t.id)).toEqual(["tx-1", "tx-2", "tx-3"]);
  });

  it("setTransactionUndone flips the undone flag without dropping the row", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureUndoLogTable(db);
    insertTransaction(db, "canvas-1", transactionFixture());

    setTransactionUndone(db, "tx-1", true);
    let result = db.exec("SELECT undone FROM transactions WHERE id = 'tx-1'");
    expect(result[0].values).toEqual([[1]]);
    expect(loadTransactionsForCanvas(db, "canvas-1")).toHaveLength(1);

    setTransactionUndone(db, "tx-1", false);
    result = db.exec("SELECT undone FROM transactions WHERE id = 'tx-1'");
    expect(result[0].values).toEqual([[0]]);
  });

  // INFRA-016 (docs/data-model/Edge.md: fromCardId/toCardId renamed to
  // fromId/toId). A transaction row written by a pre-INFRA-016 plugin build
  // still has `Edge.fromCardId`/`toCardId` on its `prev`/`next` snapshots --
  // this must still load rather than crash undo/redo on that old row.
  it("normalizes legacy fromCardId/toCardId keys on an edge-kind change loaded from a pre-INFRA-016 row", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    ensureUndoLogTable(db);

    const legacyChanges = [
      {
        kind: "edge",
        id: "edge-1",
        prev: null,
        next: { id: "edge-1", fromCardId: "card-1", toCardId: "card-2", type: "RELATED_TO", createdAt: "2026-01-01T00:00:00.000Z" },
      },
    ];
    db.run("INSERT INTO transactions (id, canvas_id, op, timestamp, changes, undone) VALUES (?, ?, ?, ?, ?, 0)", [
      "tx-legacy",
      "canvas-1",
      "createEdge",
      "2026-01-01T00:00:00.000Z",
      JSON.stringify(legacyChanges),
    ]);

    const loaded = loadTransactionsForCanvas(db, "canvas-1");
    expect(loaded).toHaveLength(1);
    const [change] = loaded[0].changes;
    expect(change.next).toMatchObject({ fromId: "card-1", toId: "card-2" });
  });

  it("ensureUndoLogTable is idempotent — safe to call on every plugin load", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);

    ensureUndoLogTable(db);
    insertTransaction(db, "canvas-1", transactionFixture());
    expect(() => ensureUndoLogTable(db)).not.toThrow();
    expect(loadTransactionsForCanvas(db, "canvas-1")).toHaveLength(1);
  });
});
