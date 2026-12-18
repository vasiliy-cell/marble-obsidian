import { describe, expect, it } from "vitest";
import type { App, Plugin } from "obsidian";
import { createDefaultSettings, loadSettings, saveSettings } from "./settings.js";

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

describe("settings.json persistence", () => {
  it("returns defaults when settings.json doesn't exist yet", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await expect(loadSettings(app, plugin)).resolves.toEqual(createDefaultSettings());
  });

  // CLIENT-205 (docs/client/Client.md, "Login / logout": local-host is the
  // only shipped mode, so the client-side auth token concept is gone) --
  // a settings.json written by an older plugin version may still carry a
  // stale `authToken` key on disk; loading it must not throw or otherwise
  // choke on the now-unknown field, just ignore it.
  it("drops a stale authToken key from an older settings.json harmlessly", async () => {
    const { app, plugin, disk } = fakeApp(".obsidian/plugins/marble");
    disk.set(
      ".obsidian/plugins/marble/settings.json",
      JSON.stringify({ ...createDefaultSettings(), authToken: "stale-token" }),
    );

    await expect(loadSettings(app, plugin)).resolves.toMatchObject(createDefaultSettings());
  });

  it("defaults defaultReviewMode to true (docs/client/Review.md, CLIENT-152)", () => {
    expect(createDefaultSettings().defaultReviewMode).toBe(true);
  });

  it("round-trips a saved Default Review Mode", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, { ...createDefaultSettings(), defaultReviewMode: true });
    await expect(loadSettings(app, plugin)).resolves.toEqual({ ...createDefaultSettings(), defaultReviewMode: true });
  });

  it("round-trips a saved Default Review Mode explicitly off, unaffected by the new default (CLIENT-152)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, { ...createDefaultSettings(), defaultReviewMode: false });
    await expect(loadSettings(app, plugin)).resolves.toEqual({ ...createDefaultSettings(), defaultReviewMode: false });
  });

  it("round-trips a saved reviewGraceDays (REVIEW-009)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, { ...createDefaultSettings(), reviewGraceDays: 5 });
    await expect(loadSettings(app, plugin)).resolves.toEqual({ ...createDefaultSettings(), reviewGraceDays: 5 });
  });

  it("defaults reviewGraceDays to 2 (docs/data-model/Learning.md)", () => {
    expect(createDefaultSettings().reviewGraceDays).toBe(2);
  });

  it("defaults apiBaseUrl, provider, model, threshold override and reduceMotion (CLIENT-024)", () => {
    expect(createDefaultSettings()).toMatchObject({
      apiBaseUrl: "http://127.0.0.1:8000",
      provider: "", // no preference -- omitted from every /ai/* request, server default applies (CLIENT-200)
      model: null,
      canvasFullSnapshotThresholdOverride: null,
      reduceMotion: false,
    });
  });

  it("round-trips a saved API endpoint, provider/model, threshold override and reduceMotion (CLIENT-024)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, {
      ...createDefaultSettings(),
      apiBaseUrl: "https://marble.example.com",
      provider: "claude",
      model: "claude-sonnet-5",
      canvasFullSnapshotThresholdOverride: 25,
      reduceMotion: true,
    });

    await expect(loadSettings(app, plugin)).resolves.toEqual({
      ...createDefaultSettings(),
      apiBaseUrl: "https://marble.example.com",
      provider: "claude",
      model: "claude-sonnet-5",
      canvasFullSnapshotThresholdOverride: 25,
      reduceMotion: true,
    });
  });

  it("defaults removeChatSessionOnCanvasDelete to false (CHAT-012)", () => {
    expect(createDefaultSettings().removeChatSessionOnCanvasDelete).toBe(false);
  });

  it("round-trips a saved removeChatSessionOnCanvasDelete (CHAT-012)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, { ...createDefaultSettings(), removeChatSessionOnCanvasDelete: true });

    await expect(loadSettings(app, plugin)).resolves.toEqual({
      ...createDefaultSettings(),
      removeChatSessionOnCanvasDelete: true,
    });
  });

  it("defaults geminiApiKey to an empty string (CLIENT-215)", () => {
    expect(createDefaultSettings().geminiApiKey).toBe("");
  });

  it("round-trips a saved geminiApiKey (CLIENT-215)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, { ...createDefaultSettings(), geminiApiKey: "test-gemini-key" });

    await expect(loadSettings(app, plugin)).resolves.toEqual({
      ...createDefaultSettings(),
      geminiApiKey: "test-gemini-key",
    });
  });

  it("defaults claudeCliPath/codexCliPath to empty strings (CLIENT-216)", () => {
    expect(createDefaultSettings()).toMatchObject({ claudeCliPath: "", codexCliPath: "" });
  });

  it("round-trips saved claudeCliPath/codexCliPath overrides (CLIENT-216)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await saveSettings(app, plugin, {
      ...createDefaultSettings(),
      claudeCliPath: "/opt/homebrew/bin/claude",
      codexCliPath: "/opt/homebrew/bin/codex",
    });

    await expect(loadSettings(app, plugin)).resolves.toEqual({
      ...createDefaultSettings(),
      claudeCliPath: "/opt/homebrew/bin/claude",
      codexCliPath: "/opt/homebrew/bin/codex",
    });
  });

  it("stores settings.json under the plugin's own manifest dir, not a hardcoded path", async () => {
    const a = fakeApp(".obsidian/plugins/marble");
    const b = fakeApp("some/other/plugin-install-dir");

    await saveSettings(a.app, a.plugin, { ...createDefaultSettings(), apiBaseUrl: "https://a.example.com" });
    await saveSettings(b.app, b.plugin, { ...createDefaultSettings(), apiBaseUrl: "https://b.example.com" });

    expect(a.disk.has(".obsidian/plugins/marble/settings.json")).toBe(true);
    expect(b.disk.has("some/other/plugin-install-dir/settings.json")).toBe(true);
    expect(a.disk.has("some/other/plugin-install-dir/settings.json")).toBe(false);

    await expect(loadSettings(a.app, a.plugin)).resolves.toEqual({ ...createDefaultSettings(), apiBaseUrl: "https://a.example.com" });
    await expect(loadSettings(b.app, b.plugin)).resolves.toEqual({ ...createDefaultSettings(), apiBaseUrl: "https://b.example.com" });
  });

  it("throws instead of guessing a path when the manifest has no dir", async () => {
    const { app } = fakeApp(".obsidian/plugins/marble");
    const plugin = { manifest: {} } as unknown as Plugin;

    await expect(loadSettings(app, plugin)).rejects.toThrow(/storage directory/);
    await expect(saveSettings(app, plugin, createDefaultSettings())).rejects.toThrow(/storage directory/);
  });
});
