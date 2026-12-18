import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppStore } from "./appStore.js";
import type { ChatMessage } from "./types.js";
import { attachChatSessionAutosave } from "./chatAutosave.js";
import { appendChatMessage, saveChatSessionFromStore } from "./actions.js";
import { loadChatSession } from "../storage/chatSession.js";
import { registerUnloadFlush } from "../view/unloadFlush.js";
import type { App, Plugin } from "obsidian";

const DEFAULT_DEBOUNCE_MS = 1_000;

function chatMessageFixture(content: string): ChatMessage {
  return { id: crypto.randomUUID(), role: "user", content, createdAt: "2026-01-01T00:00:00.000Z" };
}

/** Minimal in-memory stand-in for Obsidian's Vault adapter (storage/chatSession.test.ts's fakeApp). */
function fakeApp(pluginDir: string) {
  const disk = new Map<string, string>();
  const dirs = new Set<string>();

  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path) || dirs.has(path);
        },
        async read(path: string): Promise<string> {
          const data = disk.get(path);
          if (data === undefined) throw new Error(`no such file: ${path}`);
          return data;
        },
        async write(path: string, data: string): Promise<void> {
          disk.set(path, data);
        },
        async mkdir(path: string): Promise<void> {
          dirs.add(path);
        },
        async remove(path: string): Promise<void> {
          disk.delete(path);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;
  return { app, plugin };
}

describe("attachChatSessionAutosave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces multiple rapid message appends into a single save call", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    attachChatSessionAutosave(store, save);

    appendChatMessage(store, chatMessageFixture("one"));
    appendChatMessage(store, chatMessageFixture("two"));
    appendChatMessage(store, chatMessageFixture("three"));

    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ messages: expect.arrayContaining([expect.objectContaining({ content: "three" })]) }),
    );
    expect(save.mock.calls[0][0].messages).toHaveLength(3);
  });

  it("does not save when an unrelated state slice changes (chat.messages reference unchanged)", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    attachChatSessionAutosave(store, save);

    store.setState({ viewport: { zoom: 2, pan: { x: 10, y: 10 } } });
    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).not.toHaveBeenCalled();
  });

  it("flush() saves immediately, bypassing the debounce", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachChatSessionAutosave(store, save, { debounceMs: 60_000 });

    appendChatMessage(store, chatMessageFixture("hello"));
    await handle.flush();

    expect(save).toHaveBeenCalledTimes(1);
  });

  it("flush() is a no-op when nothing changed since the last save", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachChatSessionAutosave(store, save);

    await handle.flush();

    expect(save).not.toHaveBeenCalled();
  });

  it("dispose() stops watching the store — no further saves fire", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachChatSessionAutosave(store, save);

    handle.dispose();
    appendChatMessage(store, chatMessageFixture("hello"));
    await vi.runAllTimersAsync();

    expect(save).not.toHaveBeenCalled();
  });

  it("a failed save doesn't throw and retries on the next trigger (error isolation)", async () => {
    const store = createAppStore();
    const onError = vi.fn();
    const save = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const handle = attachChatSessionAutosave(store, save, { onError });

    appendChatMessage(store, chatMessageFixture("hello"));
    await handle.flush();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(1);

    appendChatMessage(store, chatMessageFixture("retry-trigger"));
    await vi.advanceTimersByTimeAsync(DEFAULT_DEBOUNCE_MS);

    expect(save).toHaveBeenCalledTimes(2);
  });

  it("survives a reload without a manual save, isolated per canvas id (acceptance)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const store = createAppStore();

    attachChatSessionAutosave(store, () => saveChatSessionFromStore(store, app, plugin, "canvas-a"), {
      debounceMs: 1_000,
    });

    appendChatMessage(store, chatMessageFixture("Explain TCP."));
    await vi.advanceTimersByTimeAsync(1_000);

    // Simulate reopening the plugin on the same canvas: a fresh load from the Vault.
    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(
      expect.objectContaining({ messages: expect.arrayContaining([expect.objectContaining({ content: "Explain TCP." })]) }),
    );
    // A different canvas's conversation is untouched.
    await expect(loadChatSession(app, plugin, "canvas-b")).resolves.toEqual({ messages: [], model: null, effort: null });
  });

  it("CLIENT-219: a beforeunload firing inside the debounce window still saves the latest message", async () => {
    const store = createAppStore();
    const save = vi.fn().mockResolvedValue(undefined);
    const handle = attachChatSessionAutosave(store, save, { debounceMs: DEFAULT_DEBOUNCE_MS });
    registerUnloadFlush(window, document, () => void handle.flush());

    appendChatMessage(store, chatMessageFixture("hello"));
    // A reload lands well before the 1s debounce would have fired on its own.
    await vi.advanceTimersByTimeAsync(200);
    window.dispatchEvent(new Event("beforeunload"));
    await vi.advanceTimersByTimeAsync(0);

    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ messages: expect.arrayContaining([expect.objectContaining({ content: "hello" })]) }),
    );
  });
});
