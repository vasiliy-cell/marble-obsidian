import { describe, expect, it, vi } from "vitest";
import type { App, Plugin } from "obsidian";
import { createDefaultSettings, saveSettings } from "../storage/settings.js";
import { DEFAULT_SYSTEM_PROMPT_OVERRIDE, saveSystemPromptOverride } from "../storage/systemPrompt.js";
import { fetchBaseSystemPrompt, fetchSystemPromptOverride, updateSystemPromptOverride } from "./systemPromptService.js";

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

describe("systemPromptService", () => {
  // project-owner decision 2026-07-25: a fresh install is seeded with real
  // starter text, not an empty override.
  it("fetchSystemPromptOverride returns the seeded default when system_prompt.md doesn't exist yet", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await expect(fetchSystemPromptOverride(app, plugin)).resolves.toBe(DEFAULT_SYSTEM_PROMPT_OVERRIDE);
  });

  it("updateSystemPromptOverride persists a new override that a later fetch reads back", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await updateSystemPromptOverride(app, plugin, "Prefer fewer, denser cards.");

    await expect(fetchSystemPromptOverride(app, plugin)).resolves.toBe("Prefer fewer, denser cards.");
  });

  it("updateSystemPromptOverride replaces whatever was saved before it", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSystemPromptOverride(app, plugin, "Old override.");

    await updateSystemPromptOverride(app, plugin, "New override.");

    await expect(fetchSystemPromptOverride(app, plugin)).resolves.toBe("New override.");
  });

  it("fetchBaseSystemPrompt returns the chat-mode Base System Prompt from GET /ai/system-prompt against the settings.json-configured apiBaseUrl (CLIENT-155)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), apiBaseUrl: "https://marble.example.com" });
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        generate: "generate prompt",
        chat: "chat prompt",
        explain: "explain prompt",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchBaseSystemPrompt(app, plugin)).resolves.toBe("chat prompt");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://marble.example.com/api/v1/ai/system-prompt");

    vi.unstubAllGlobals();
  });

  it("fetchBaseSystemPrompt sends the request unauthenticated (docs/client/Client.md, 'Login / logout': local-host requires no login)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        generate: "generate prompt",
        chat: "chat prompt",
        explain: "explain prompt",
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchBaseSystemPrompt(app, plugin)).resolves.toBe("chat prompt");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("Authorization")).toBe(false);

    vi.unstubAllGlobals();
  });

  it("fetchBaseSystemPrompt rejects when the backend returns a non-2xx response", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(fetchBaseSystemPrompt(app, plugin)).rejects.toThrow("500");

    vi.unstubAllGlobals();
  });
});
