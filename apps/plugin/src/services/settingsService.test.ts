import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import { createDefaultSettings, saveSettings } from "../storage/settings.js";
import { fetchSettings, updateSettings } from "./settingsService.js";

/** Minimal in-memory stand-in for Obsidian's Vault text adapter API. */
function fakeApp(pluginDir: string) {
  const disk = new Map<string, string>();

  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
        async read(path: string): Promise<string> {
          const data = disk.get(path);
          if (data === undefined) throw new Error(`no such file: ${path}`);
          return data;
        },
        async write(path: string, data: string): Promise<void> {
          disk.set(path, data);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;

  return { app, plugin };
}

describe("settingsService", () => {
  it("fetchSettings returns the defaults when settings.json doesn't exist yet", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await expect(fetchSettings(app, plugin)).resolves.toEqual(createDefaultSettings());
  });

  it("updateSettings persists a partial patch on top of the latest settings.json on disk", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), reviewGraceDays: 5 });

    await updateSettings(app, plugin, { apiBaseUrl: "https://marble.example.com", provider: "claude" });

    await expect(fetchSettings(app, plugin)).resolves.toEqual({
      ...createDefaultSettings(),
      reviewGraceDays: 5,
      apiBaseUrl: "https://marble.example.com",
      provider: "claude",
    });
  });

  it("updateSettings never clobbers a concurrent write to a field it didn't touch", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());

    // Simulates another sanctioned caller (e.g. sourcesService.ts persisting
    // disabledSourceIds) writing while the Settings tab (already holding an
    // older in-memory snapshot) saves an unrelated field.
    await saveSettings(app, plugin, { ...createDefaultSettings(), disabledSourceIds: ["src-1"] });
    await updateSettings(app, plugin, { reduceMotion: true });

    await expect(fetchSettings(app, plugin)).resolves.toEqual({
      ...createDefaultSettings(),
      disabledSourceIds: ["src-1"],
      reduceMotion: true,
    });
  });
});
