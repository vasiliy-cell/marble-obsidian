import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import type { Canvas, Card } from "@marble/types";
import { PluginDatabase } from "../storage/pluginDb.js";
import { createAppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { attachReviewHistoryPersistence } from "../state/reviewHistory.js";
import { gradeCurrentReviewCard, startReviewSession } from "../state/actions.js";
import { hydrateCardLearning } from "../state/learning.js";
import { Rating } from "./reviewEngine.js";
import { createReviewHistoryPersistence, loadReviewHistory } from "./reviewHistoryService.js";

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

function dueCard(id: string): Card {
  return {
    id,
    title: id,
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Registers due, review-enabled cards' `CardLearningState` into state/
 * learning.ts (docs/data-model/Card.md: never on the Card itself) — the
 * hydration `loadCanvasIntoStore` would normally do from SQLite. */
function hydrateDueDates(store: ReturnType<typeof createAppStore>, entries: [string, string][]): void {
  hydrateCardLearning(
    store,
    new Map(
      entries.map(([id, dueDate]) => [
        id,
        { stability: 0, difficulty: 0, dueDate, lastReview: dueDate, repetitions: 0, lapses: 0 },
      ]),
    ),
  );
}

function canvasFixture(cards: Card[]): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards,
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("createReviewHistoryPersistence / loadReviewHistory", () => {
  it("persists a completed session to SQLite and survives a restart (acceptance: history persists locally)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const now = new Date("2026-01-10T00:00:00.000Z");
    const canvas = canvasFixture([dueCard("card-1")]);
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    attachReviewHistoryPersistence(store, createReviewHistoryPersistence(db));

    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);

    const history = loadReviewHistory(db, canvas.id);
    expect(history).toHaveLength(1);
    expect(history[0].completedCount).toBe(1);
    expect(history[0].gradeCounts[Rating.Good]).toBe(1);

    // Reopen against the same underlying storage, simulating a plugin
    // restart — the session must still be there.
    await db.flush();
    const reopened = await PluginDatabase.load(app, plugin);
    expect(loadReviewHistory(reopened, canvas.id)).toEqual(history);
  });

  it("does not persist anything mid-session, only once the queue is exhausted", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const now = new Date("2026-01-10T00:00:00.000Z");
    const canvas = canvasFixture([
      dueCard("card-1"),
      dueCard("card-2"),
    ]);
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["card-1", "2026-01-01T00:00:00.000Z"],
      ["card-2", "2026-01-02T00:00:00.000Z"],
    ]);
    attachReviewHistoryPersistence(store, createReviewHistoryPersistence(db));

    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(loadReviewHistory(db, canvas.id)).toEqual([]);

    gradeCurrentReviewCard(store, Rating.Again, now);

    const history = loadReviewHistory(db, canvas.id);
    expect(history).toHaveLength(1);
    expect(history[0].completedCount).toBe(2);
    expect(history[0].gradeCounts).toEqual({
      [Rating.Again]: 1,
      [Rating.Hard]: 0,
      [Rating.Good]: 1,
      [Rating.Easy]: 0,
    });
  });

  it("session summaries still work with no persistence sink attached (error isolation)", () => {
    const now = new Date("2026-01-10T00:00:00.000Z");
    const canvas = canvasFixture([dueCard("card-1")]);
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);

    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(store.getState().review.summary?.completedCount).toBe(1);
  });
});
