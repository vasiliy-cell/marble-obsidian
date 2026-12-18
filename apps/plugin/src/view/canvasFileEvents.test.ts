import { describe, expect, it } from "vitest";
import type { App, Plugin, TFile, TFolder } from "obsidian";
import { handleVaultDelete, handleVaultRename } from "./canvasFileEvents.js";
import { rememberCanvasId } from "../services/canvasIdRegistry.js";
import { saveSettings, createDefaultSettings } from "../storage/settings.js";
import { saveChatSession } from "../storage/chatSession.js";

/** Minimal in-memory stand-in for Obsidian's Vault adapter API — mirrors
 * storage/chatSession.test.ts's `fakeApp`. */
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

  return { app, plugin, disk };
}

const reliefFile = (path: string): TFile => ({ path, extension: "relief" }) as TFile;
const folder = (path: string): TFolder => ({ path }) as TFolder;

describe("handleVaultDelete (CHAT-012)", () => {
  it("deletes the canvas's Chat Session when the setting is on", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), removeChatSessionOnCanvasDelete: true });
    await saveChatSession(app, plugin, "canvas-1", {
      messages: [{ id: "m1", role: "user", content: "hi", createdAt: "2026-01-01T00:00:00.000Z" }],
      model: null,
      effort: null,
    });
    rememberCanvasId("Physics.relief", "canvas-1");

    await handleVaultDelete(app, plugin, reliefFile("Physics.relief"));

    await expect(app.vault.adapter.exists(".obsidian/plugins/marble/chats/canvas-1.chat.json")).resolves.toBe(false);
  });

  it("leaves the Chat Session orphaned when the setting is off (default)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveChatSession(app, plugin, "canvas-2", {
      messages: [{ id: "m1", role: "user", content: "hi", createdAt: "2026-01-01T00:00:00.000Z" }],
      model: null,
      effort: null,
    });
    rememberCanvasId("Chemistry.relief", "canvas-2");

    await handleVaultDelete(app, plugin, reliefFile("Chemistry.relief"));

    await expect(app.vault.adapter.exists(".obsidian/plugins/marble/chats/canvas-2.chat.json")).resolves.toBe(true);
  });

  it("is a no-op for a .relief file never opened this session (no registry entry)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), removeChatSessionOnCanvasDelete: true });
    await saveChatSession(app, plugin, "canvas-3", {
      messages: [{ id: "m1", role: "user", content: "hi", createdAt: "2026-01-01T00:00:00.000Z" }],
      model: null,
      effort: null,
    });

    await expect(handleVaultDelete(app, plugin, reliefFile("Never/Opened.relief"))).resolves.not.toThrow();
    await expect(app.vault.adapter.exists(".obsidian/plugins/marble/chats/canvas-3.chat.json")).resolves.toBe(true);
  });

  it("ignores non-.relief files (e.g. a deleted folder)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), removeChatSessionOnCanvasDelete: true });

    await expect(handleVaultDelete(app, plugin, folder("Marble"))).resolves.not.toThrow();
  });
});

describe("handleVaultRename (CHAT-012)", () => {
  it("keeps the registry entry reachable under the new path", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), removeChatSessionOnCanvasDelete: true });
    await saveChatSession(app, plugin, "canvas-4", {
      messages: [{ id: "m1", role: "user", content: "hi", createdAt: "2026-01-01T00:00:00.000Z" }],
      model: null,
      effort: null,
    });
    rememberCanvasId("Old Name.relief", "canvas-4");

    handleVaultRename(reliefFile("New Name.relief"), "Old Name.relief");
    await handleVaultDelete(app, plugin, reliefFile("New Name.relief"));

    await expect(app.vault.adapter.exists(".obsidian/plugins/marble/chats/canvas-4.chat.json")).resolves.toBe(false);
  });

  it("ignores a renamed folder", () => {
    expect(() => handleVaultRename(folder("Marble"), "OldMarble")).not.toThrow();
  });
});
