import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Canvas } from "@marble/types";
import { createAppStore } from "./appStore.js";
import { createInitialAppState } from "./types.js";
import { attachNoteSourceSync, type NoteSourceSyncDeps } from "./noteSourceSync.js";

const DEFAULT_DEBOUNCE_MS = 12_000;

function canvasFixture(): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [],
    edges: [],
    groups: [],
    notes: [
      {
        id: "note-1",
        filePath: "Notes/Thermo.md",
        sourceId: "src-1",
        position: { x: 0, y: 0 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Minimal in-memory stand-in for a vault + backend, driven entirely by the
 * fake timers this suite installs. */
function fakeDeps(overrides: Partial<NoteSourceSyncDeps> = {}) {
  const disk = new Map<string, { content: string; mtime: number }>();
  const synced = new Map<string, string>();

  const deps: NoteSourceSyncDeps = {
    readFile: async (filePath) => {
      const entry = disk.get(filePath);
      if (!entry) throw new Error(`no such file: ${filePath}`);
      return entry.content;
    },
    getFileMtime: (filePath) => disk.get(filePath)?.mtime ?? null,
    syncContent: async (sourceId, content) => {
      synced.set(sourceId, content);
    },
    ...overrides,
  };

  return { deps, disk, synced };
}

describe("attachNoteSourceSync", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("notifyFileModified (debounce)", () => {
    it("debounces multiple rapid modify notifications into a single sync call", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v3", mtime: 100 });
      const syncContent = vi.spyOn(deps, "syncContent");
      const handle = attachNoteSourceSync(store, deps);
      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(2_000);
      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(2_000);
      handle.notifyFileModified("Notes/Thermo.md");

      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

      expect(syncContent).toHaveBeenCalledTimes(1);
      expect(synced.get("src-1")).toBe("v3");
    });

    it("does not sync before the debounce window elapses", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: 100 });
      const handle = attachNoteSourceSync(store, deps);

      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS - 1);

      expect(synced.has("src-1")).toBe(false);
    });

    it("is a no-op for a modified path that doesn't back any NoteNode", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Unrelated.md", { content: "x", mtime: 100 });
      const handle = attachNoteSourceSync(store, deps);

      handle.notifyFileModified("Notes/Unrelated.md");
      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

      expect(synced.size).toBe(0);
    });

    it("is a no-op for a NoteNode with no registered sourceId yet", async () => {
      const canvas = canvasFixture();
      canvas.notes[0].sourceId = undefined;
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "x", mtime: 100 });
      const handle = attachNoteSourceSync(store, deps);

      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

      expect(synced.size).toBe(0);
    });

    it("debounces independently per Source, keyed off filePath -> sourceId", async () => {
      const canvas = canvasFixture();
      canvas.notes.push({
        id: "note-2",
        filePath: "Notes/Kinetics.md",
        sourceId: "src-2",
        position: { x: 100, y: 0 },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "a", mtime: 100 });
      disk.set("Notes/Kinetics.md", { content: "b", mtime: 100 });
      const handle = attachNoteSourceSync(store, deps);

      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(6_000);
      handle.notifyFileModified("Notes/Kinetics.md");
      await vi.advanceTimersByTimeAsync(6_000);

      // Thermo's own window elapsed; Kinetics' hasn't yet.
      expect(synced.get("src-1")).toBe("a");
      expect(synced.has("src-2")).toBe(false);

      await vi.advanceTimersByTimeAsync(6_000);
      expect(synced.get("src-2")).toBe("b");
    });

    it("a sync failure (offline) fails silently and retries on the next modify", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: 100 });
      const onError = vi.fn();
      const syncContent = vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockImplementation(async (sourceId: string, content: string) => {
          synced.set(sourceId, content);
        });
      const handle = attachNoteSourceSync(store, { ...deps, syncContent }, { onError });

      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

      expect(onError).toHaveBeenCalledTimes(1);
      expect(synced.has("src-1")).toBe(false);

      disk.set("Notes/Thermo.md", { content: "v2", mtime: 200 });
      handle.notifyFileModified("Notes/Thermo.md");
      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

      expect(synced.get("src-1")).toBe("v2");
    });

    it("dispose() cancels pending debounce timers -- no sync fires afterward", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: 100 });
      const handle = attachNoteSourceSync(store, deps);

      handle.notifyFileModified("Notes/Thermo.md");
      handle.dispose();
      await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

      expect(synced.size).toBe(0);
    });
  });

  describe("catchUp", () => {
    it("syncs once when the file's mtime is newer than the last-synced time (never synced yet)", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "current", mtime: 500 });
      const handle = attachNoteSourceSync(store, deps);

      await handle.catchUp();

      expect(synced.get("src-1")).toBe("current");
    });

    it("does not re-sync when nothing changed since the last successful sync", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: 500 });
      const syncContent = vi.fn(deps.syncContent);
      const handle = attachNoteSourceSync(store, { ...deps, syncContent });

      await handle.catchUp();
      expect(syncContent).toHaveBeenCalledTimes(1);
      expect(synced.get("src-1")).toBe("v1");

      // File untouched -- a second catch-up (e.g. reopening the same Canvas)
      // must not re-sync.
      await handle.catchUp();
      expect(syncContent).toHaveBeenCalledTimes(1);
    });

    it("syncs again on catch-up once the file is modified after the last sync", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: Date.now() });
      const handle = attachNoteSourceSync(store, deps);

      await handle.catchUp();
      expect(synced.get("src-1")).toBe("v1");

      // Advance the clock so the file's new mtime (also read via `Date.now()`,
      // same as the "last synced" time a successful sync just recorded) is
      // unambiguously later, the same way a real file's mtime always is.
      await vi.advanceTimersByTimeAsync(5_000);
      disk.set("Notes/Thermo.md", { content: "v2", mtime: Date.now() });
      await handle.catchUp();

      expect(synced.get("src-1")).toBe("v2");
    });

    it("skips a NoteNode whose file is missing (deleted note)", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, synced } = fakeDeps(); // file never added to disk
      const handle = attachNoteSourceSync(store, deps);

      await handle.catchUp();

      expect(synced.size).toBe(0);
    });

    it("skips a NoteNode with no registered sourceId", async () => {
      const canvas = canvasFixture();
      canvas.notes[0].sourceId = undefined;
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: 500 });
      const handle = attachNoteSourceSync(store, deps);

      await handle.catchUp();

      expect(synced.size).toBe(0);
    });

    it("a catch-up sync failure fails silently and is retried on the next catch-up", async () => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { deps, disk, synced } = fakeDeps();
      disk.set("Notes/Thermo.md", { content: "v1", mtime: 500 });
      const onError = vi.fn();
      const syncContent = vi
        .fn()
        .mockRejectedValueOnce(new Error("offline"))
        .mockImplementation(async (sourceId: string, content: string) => {
          synced.set(sourceId, content);
        });
      const handle = attachNoteSourceSync(store, { ...deps, syncContent }, { onError });

      await handle.catchUp();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(synced.has("src-1")).toBe(false);

      await handle.catchUp();
      expect(synced.get("src-1")).toBe("v1");
    });

    it("is a no-op when no canvas is loaded", async () => {
      const store = createAppStore();
      const { deps, synced } = fakeDeps();
      const handle = attachNoteSourceSync(store, deps);

      await handle.catchUp();

      expect(synced.size).toBe(0);
    });
  });
});
