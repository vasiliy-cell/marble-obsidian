import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import { deleteChatSession, loadChatSession, saveChatSession } from "./chatSession.js";
import type { ChatMessage } from "../state/types.js";

/** Minimal in-memory stand-in for Obsidian's Vault adapter API — mirrors
 * storage/settings.test.ts's `fakeApp`, plus `mkdir`/`remove` since chat
 * sessions live one directory deeper (`<dir>/chats/`). */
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

  return { app, plugin, disk, dirs };
}

const userMessage = (content: string): ChatMessage => ({
  id: "msg-1",
  role: "user",
  content,
  createdAt: "2026-07-17T00:00:00.000Z",
});

/** Wraps `messages` in a session with no model/effort selection -- most
 * tests below only care about conversation history round-tripping. */
const session = (messages: ChatMessage[]): { messages: ChatMessage[]; model: string | null; effort: string | null } => ({
  messages,
  model: null,
  effort: null,
});

describe("Chat Session (JSON) persistence", () => {
  it("returns an empty conversation when no session has been saved yet", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(session([]));
  });

  it("round-trips saved messages", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const messages = [userMessage("Explain TCP.")];

    await saveChatSession(app, plugin, "canvas-a", session(messages));
    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(session(messages));
  });

  // CLIENT-217 (docs/client/Chat.md, "Model & effort selection"): the
  // Composer's selected model/effort persist in the same Chat Session file
  // as conversation history.
  it("round-trips the selected model/effort alongside messages", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const data = { messages: [userMessage("Explain TCP.")], model: "claude-sonnet-5", effort: "high" };

    await saveChatSession(app, plugin, "canvas-a", data);
    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(data);
  });

  // A file saved before CLIENT-217 is a bare `ChatMessage[]`, not the
  // `{ messages, model, effort }` shape -- must still load cleanly.
  it("loads a pre-CLIENT-217 file (a bare message array) as a session with no model/effort selection", async () => {
    const { app, plugin, disk } = fakeApp(".obsidian/plugins/marble");
    const messages = [userMessage("Legacy session.")];
    disk.set(".obsidian/plugins/marble/chats/canvas-a.chat.json", JSON.stringify(messages));

    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(session(messages));
  });

  it("stores each canvas's session as its own JSON file, isolated from every other canvas's conversation", async () => {
    const { app, plugin, disk } = fakeApp(".obsidian/plugins/marble");

    await saveChatSession(app, plugin, "canvas-a", session([userMessage("About canvas A.")]));
    await saveChatSession(app, plugin, "canvas-b", session([userMessage("About canvas B.")]));

    expect(disk.has(".obsidian/plugins/marble/chats/canvas-a.chat.json")).toBe(true);
    expect(disk.has(".obsidian/plugins/marble/chats/canvas-b.chat.json")).toBe(true);

    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(session([userMessage("About canvas A.")]));
    await expect(loadChatSession(app, plugin, "canvas-b")).resolves.toEqual(session([userMessage("About canvas B.")]));
  });

  it("saving one canvas's session never touches another canvas's file", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveChatSession(app, plugin, "canvas-a", session([userMessage("Original A message.")]));
    await saveChatSession(app, plugin, "canvas-b", session([userMessage("B message.")]));
    await saveChatSession(app, plugin, "canvas-b", session([userMessage("B message."), userMessage("Second B message.")]));

    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(session([userMessage("Original A message.")]));
  });

  it("creates the chats/ folder on first write", async () => {
    const { app, plugin, dirs } = fakeApp(".obsidian/plugins/marble");
    await saveChatSession(app, plugin, "canvas-a", session([]));
    expect(dirs.has(".obsidian/plugins/marble/chats")).toBe(true);
  });

  it("deletes a canvas's session file without touching any other file", async () => {
    const { app, plugin, disk } = fakeApp(".obsidian/plugins/marble");
    await saveChatSession(app, plugin, "canvas-a", session([userMessage("A message.")]));
    await saveChatSession(app, plugin, "canvas-b", session([userMessage("B message.")]));

    await deleteChatSession(app, plugin, "canvas-a");

    expect(disk.has(".obsidian/plugins/marble/chats/canvas-a.chat.json")).toBe(false);
    expect(disk.has(".obsidian/plugins/marble/chats/canvas-b.chat.json")).toBe(true);
    await expect(loadChatSession(app, plugin, "canvas-a")).resolves.toEqual(session([]));
  });

  it("deleting a session that never existed is a no-op, not an error", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await expect(deleteChatSession(app, plugin, "canvas-never-existed")).resolves.not.toThrow();
  });

  it("stores chat sessions under the plugin's own manifest dir, not a hardcoded path", async () => {
    const a = fakeApp(".obsidian/plugins/marble");
    const b = fakeApp("some/other/plugin-install-dir");

    await saveChatSession(a.app, a.plugin, "canvas-a", session([userMessage("A")]));
    await saveChatSession(b.app, b.plugin, "canvas-a", session([userMessage("B")]));

    expect(a.disk.has(".obsidian/plugins/marble/chats/canvas-a.chat.json")).toBe(true);
    expect(b.disk.has("some/other/plugin-install-dir/chats/canvas-a.chat.json")).toBe(true);
    expect(a.disk.has("some/other/plugin-install-dir/chats/canvas-a.chat.json")).toBe(false);
  });

  it("throws instead of guessing a path when the manifest has no dir", async () => {
    const { app } = fakeApp(".obsidian/plugins/marble");
    const plugin = { manifest: {} } as unknown as Plugin;

    await expect(loadChatSession(app, plugin, "canvas-a")).rejects.toThrow(/storage directory/);
    await expect(saveChatSession(app, plugin, "canvas-a", session([]))).rejects.toThrow(/storage directory/);
    await expect(deleteChatSession(app, plugin, "canvas-a")).rejects.toThrow(/storage directory/);
  });
});
