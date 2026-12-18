import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, TFile } from "obsidian";
import type { Canvas } from "@marble/types";
import { createAppStore } from "./appStore.js";
import { createInitialAppState } from "./types.js";
import { attachCanvasAutosave } from "./autosave.js";
import { saveCanvasFromStore } from "./actions.js";
import { createCanvasFile, loadCanvas } from "../storage/reliefFile.js";
import { registerUnloadFlush } from "../view/unloadFlush.js";

const DEFAULT_DEBOUNCE_MS = 2_000;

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

/** Minimal in-memory stand-in for Obsidian's Vault, backed by a Map "disk". */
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

  return { app, disk };
}

describe("attachCanvasAutosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces multiple rapid canvas changes into a single save call", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    attachCanvasAutosave(store, save);

    store.setState({ canvas: { ...canvas, title: "A" } });
    store.setState({ canvas: { ...canvas, title: "B" } });
    store.setState({ canvas: { ...canvas, title: "C" } });

    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "C" }));
  });

  it("CLIENT-237: a viewport-only change (pan/zoom, no canvas edit) still saves, merging the live viewport into the persisted Canvas", async () => {
    // Pre-fix behavior, corrected: `setViewport` (state/actions.ts) only
    // ever touches the top-level `viewport` slice, never `canvas.viewport`
    // -- panning/zooming alone used to never mark the canvas dirty at all,
    // so the *saved* viewport stayed frozen at whatever it was on load,
    // for the entire life of every session ("my camera is just below these
    // cards" after any reload, live-testing report).
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    attachCanvasAutosave(store, save);

    store.setState({ viewport: { zoom: 2, pan: { x: 10, y: 10 } } });
    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ viewport: { zoom: 2, pan: { x: 10, y: 10 } } }),
    );
  });

  it("a canvas edit alone (no separate viewport change) still saves the canvas's own existing viewport unchanged", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    attachCanvasAutosave(store, save);

    store.setState({ canvas: { ...canvas, title: "Revised" } });
    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ viewport: canvas.viewport }));
  });

  it("is a no-op when no canvas is loaded", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    attachCanvasAutosave(store, save);

    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).not.toHaveBeenCalled();
  });

  it("flush() saves immediately, bypassing the debounce", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachCanvasAutosave(store, save, { debounceMs: 60_000 });

    store.setState({ canvas: { ...canvas, title: "Revised" } });
    await handle.flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "Revised" }));
  });

  it("flush() is a no-op when nothing changed since the last save", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachCanvasAutosave(store, save);

    await handle.flush();

    expect(save).not.toHaveBeenCalled();
  });

  it("flushSync() saves immediately and synchronously via saveSync, bypassing the debounce", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    const saveSync = vi.fn();
    const handle = attachCanvasAutosave(store, save, { debounceMs: 60_000, saveSync });

    store.setState({ canvas: { ...canvas, title: "Resized" } });
    handle.flushSync();

    // The whole point: this already happened, synchronously, with no await.
    expect(saveSync).toHaveBeenCalledTimes(1);
    expect(saveSync).toHaveBeenCalledWith(expect.objectContaining({ title: "Resized" }));
    expect(save).not.toHaveBeenCalled();
  });

  it("flushSync() is a no-op when nothing changed since the last save", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const saveSync = vi.fn();
    const handle = attachCanvasAutosave(store, vi.fn().mockResolvedValue(undefined), { saveSync });

    handle.flushSync();

    expect(saveSync).not.toHaveBeenCalled();
  });

  it("flushSync() is a no-op (not a fallback to the async save) when no saveSync was provided", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachCanvasAutosave(store, save);

    store.setState({ canvas: { ...canvas, title: "Resized" } });
    handle.flushSync();

    expect(save).not.toHaveBeenCalled();
  });

  it("flushSync() reports a throwing saveSync via onError instead of crashing, leaving the canvas dirty", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const onError = vi.fn();
    const saveSync = vi.fn(() => {
      throw new Error("disk full");
    });
    const handle = attachCanvasAutosave(store, vi.fn().mockResolvedValue(undefined), { saveSync, onError });

    store.setState({ canvas: { ...canvas, title: "Resized" } });
    expect(() => handle.flushSync()).not.toThrow();

    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: "disk full" }));
  });

  it("CLIENT-237: flushSync() also merges a pending viewport-only change (no canvas edit) into the saved snapshot", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const saveSync = vi.fn();
    const handle = attachCanvasAutosave(store, vi.fn().mockResolvedValue(undefined), { saveSync });

    store.setState({ viewport: { zoom: 2, pan: { x: 10, y: 10 } } });
    handle.flushSync();

    expect(saveSync).toHaveBeenCalledWith(
      expect.objectContaining({ viewport: { zoom: 2, pan: { x: 10, y: 10 } } }),
    );
  });

  it("the safety-net interval saves even while continuous activity keeps resetting the debounce", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    attachCanvasAutosave(store, save, { debounceMs: 5_000, intervalMs: 20_000 });

    // A change every 4s (never letting the 5s debounce settle) for 24s —
    // without the interval safety net, save() would never be called.
    for (let i = 0; i < 6; i++) {
      store.setState({ canvas: { ...canvas, title: `edit-${i}` } });
      await vi.advanceTimersByTimeAsync(4_000);
    }

    expect(save).toHaveBeenCalled();
  });

  it("dispose() stops watching the store — no further saves fire", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachCanvasAutosave(store, save);

    handle.dispose();
    store.setState({ canvas: { ...canvas, title: "Revised" } });
    await vi.runAllTimersAsync();

    expect(save).not.toHaveBeenCalled();
  });

  it("a failed save doesn't throw and retries on the next trigger (error isolation)", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const onError = vi.fn();
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const handle = attachCanvasAutosave(store, save, { onError });

    store.setState({ canvas: { ...canvas, title: "Revised" } });
    await handle.flush();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);

    // The failed save left the canvas dirty; the next tick retries it.
    await vi.advanceTimersByTimeAsync(30_000);

    expect(save).toHaveBeenCalledTimes(2);
  });

  it("survives a reload without a manual save (acceptance)", async () => {
    const canvas = canvasFixture();
    const { app } = fakeApp();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);

    const store = createAppStore({ ...createInitialAppState(), canvas });
    attachCanvasAutosave(store, () => saveCanvasFromStore(store, app, file), {
      debounceMs: 2_000,
    });

    // A manual edit, with no explicit save call anywhere in this test.
    store.setState({ canvas: { ...canvas, title: "Physics (revised)" } });
    await vi.advanceTimersByTimeAsync(2_000);

    // Simulate reopening the plugin: a fresh store loading straight from the Vault.
    const reloaded = await loadCanvas(app, file);
    expect(reloaded.canvas.title).toBe("Physics (revised)");
  });

  it("CLIENT-219: a beforeunload firing inside the debounce window still saves the latest state", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachCanvasAutosave(store, save, { debounceMs: DEFAULT_DEBOUNCE_MS });
    registerUnloadFlush(window, document, () => void handle.flush());

    store.setState({ canvas: { ...canvas, title: "Resized" } });
    // A reload lands well before the 2s debounce would have fired on its own.
    await vi.advanceTimersByTimeAsync(500);
    window.dispatchEvent(new Event("beforeunload"));
    await vi.advanceTimersByTimeAsync(0);

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ title: "Resized" }));
  });

  it("CLIENT-237: flushSync() lets a beforeunload handler save without ever awaiting — the write is already done by the time dispatchEvent returns", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const saveSync = vi.fn();
    const handle = attachCanvasAutosave(store, vi.fn().mockResolvedValue(undefined), {
      debounceMs: DEFAULT_DEBOUNCE_MS,
      saveSync,
    });
    registerUnloadFlush(window, document, () => handle.flushSync());

    store.setState({ canvas: { ...canvas, title: "Resized" } });
    // No `vi.advanceTimersByTimeAsync` / `await` anywhere below — a real
    // `beforeunload` handler can tear the renderer down the instant this
    // listener returns, so the save must already be complete by then, not
    // merely scheduled.
    window.dispatchEvent(new Event("beforeunload"));

    expect(saveSync).toHaveBeenCalledWith(expect.objectContaining({ title: "Resized" }));
  });
});
