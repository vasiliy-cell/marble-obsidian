import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import { DEFAULT_SYSTEM_PROMPT_OVERRIDE, loadSystemPromptOverride, saveSystemPromptOverride } from "./systemPrompt.js";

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

  return { app, plugin, disk };
}

describe("system_prompt.md persistence", () => {
  // project-owner decision 2026-07-25: a fresh install is seeded with real,
  // immediately-editable starter text rather than an empty field a
  // placeholder only describes by example.
  it("seeds a fresh install with DEFAULT_SYSTEM_PROMPT_OVERRIDE when system_prompt.md doesn't exist yet", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await expect(loadSystemPromptOverride(app, plugin)).resolves.toBe(DEFAULT_SYSTEM_PROMPT_OVERRIDE);
  });

  it("lets the user clear the seeded default back to a genuinely empty override", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSystemPromptOverride(app, plugin, "");
    await expect(loadSystemPromptOverride(app, plugin)).resolves.toBe("");
  });

  it("round-trips a saved override", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSystemPromptOverride(app, plugin, "Prefer shorter cards. Use British English.");
    await expect(loadSystemPromptOverride(app, plugin)).resolves.toBe(
      "Prefer shorter cards. Use British English.",
    );
  });

  it("overwrites a prior override rather than merging it", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSystemPromptOverride(app, plugin, "First override.");
    await saveSystemPromptOverride(app, plugin, "Second override.");
    await expect(loadSystemPromptOverride(app, plugin)).resolves.toBe("Second override.");
  });

  it("stores system_prompt.md under the plugin's own manifest dir, not a hardcoded path", async () => {
    const a = fakeApp(".obsidian/plugins/marble");
    const b = fakeApp("some/other/plugin-install-dir");

    await saveSystemPromptOverride(a.app, a.plugin, "override-a");
    await saveSystemPromptOverride(b.app, b.plugin, "override-b");

    expect(a.disk.has(".obsidian/plugins/marble/system_prompt.md")).toBe(true);
    expect(b.disk.has("some/other/plugin-install-dir/system_prompt.md")).toBe(true);
    expect(a.disk.has("some/other/plugin-install-dir/system_prompt.md")).toBe(false);

    await expect(loadSystemPromptOverride(a.app, a.plugin)).resolves.toBe("override-a");
    await expect(loadSystemPromptOverride(b.app, b.plugin)).resolves.toBe("override-b");
  });

  it("throws instead of guessing a path when the manifest has no dir", async () => {
    const { app } = fakeApp(".obsidian/plugins/marble");
    const plugin = { manifest: {} } as unknown as Plugin;

    await expect(loadSystemPromptOverride(app, plugin)).rejects.toThrow(/storage directory/);
    await expect(saveSystemPromptOverride(app, plugin, "x")).rejects.toThrow(/storage directory/);
  });
});
