import { describe, expect, it, vi } from "vitest";
import type { App, Plugin } from "obsidian";
import { createDefaultSettings, saveSettings } from "../storage/settings.js";
import { loadSourcePrefs, saveSourcePrefs } from "../storage/sourcePrefs.js";
import {
  addKnowledgeSource,
  fetchKnowledgeSources,
  removeKnowledgeSource,
  setGlobalKnowledgeEnabledInPrefs,
  setSourceEnabledInPrefs,
  syncNoteSourceContent,
} from "./sourcesService.js";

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
        async mkdir(): Promise<void> {},
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;

  return { app, plugin };
}

const SOURCE_LIST = [
  { id: "src-1", title: "TCP/IP Notes", type: "TEXT" },
  { id: "src-2", title: "https://example.com/networking", type: "URL" },
];

describe("sourcesService", () => {
  it("fetchKnowledgeSources defaults every source to enabled and Global Knowledge on", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST }));

    const snapshot = await fetchKnowledgeSources(app, plugin, "canvas-1");

    expect(snapshot.globalKnowledgeEnabled).toBe(true);
    expect(snapshot.sources).toEqual([
      { id: "src-1", title: "TCP/IP Notes", type: "TEXT", enabled: true },
      { id: "src-2", title: "https://example.com/networking", type: "URL", enabled: true },
    ]);

    vi.unstubAllGlobals();
  });

  it("fetchKnowledgeSources marks a per-Canvas-disabled source as disabled, without affecting other Canvases", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings() });
    await saveSourcePrefs(app, plugin, "canvas-1", { disabledSourceIds: ["src-2"], globalKnowledgeEnabled: false });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST }));

    const snapshot = await fetchKnowledgeSources(app, plugin, "canvas-1");
    const otherCanvasSnapshot = await fetchKnowledgeSources(app, plugin, "canvas-2");

    expect(snapshot.globalKnowledgeEnabled).toBe(false);
    expect(snapshot.sources.find((s) => s.id === "src-1")?.enabled).toBe(true);
    expect(snapshot.sources.find((s) => s.id === "src-2")?.enabled).toBe(false);
    // A different Canvas that never disabled anything stays fully enabled —
    // project-owner decision 2026-12-24, live-testing report: this used to
    // be a single vault-wide list, so disabling a source on one Canvas
    // disabled it everywhere, including a brand-new Canvas.
    expect(otherCanvasSnapshot.globalKnowledgeEnabled).toBe(true);
    expect(otherCanvasSnapshot.sources.every((s) => s.enabled)).toBe(true);

    vi.unstubAllGlobals();
  });

  it("fetchKnowledgeSources with no open Canvas falls back to all-enabled", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST }));

    const snapshot = await fetchKnowledgeSources(app, plugin, null);

    expect(snapshot.globalKnowledgeEnabled).toBe(true);
    expect(snapshot.sources.every((s) => s.enabled)).toBe(true);

    vi.unstubAllGlobals();
  });

  it("fetchKnowledgeSources sends GET /sources unauthenticated (docs/client/Client.md, 'Login / logout': local-host requires no login)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings() });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);

    await fetchKnowledgeSources(app, plugin, "canvas-1");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/sources");
    expect(new Headers(init.headers).get("Authorization")).toBeNull();

    vi.unstubAllGlobals();
  });

  it("fetchKnowledgeSources sends GET /sources against the settings.json-configured apiBaseUrl (CLIENT-024)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings(), apiBaseUrl: "https://marble.example.com" });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [] });
    vi.stubGlobal("fetch", fetchMock);

    await fetchKnowledgeSources(app, plugin, "canvas-1");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://marble.example.com/api/v1/sources?canvas_id=canvas-1");

    vi.unstubAllGlobals();
  });

  it("removeKnowledgeSource calls DELETE /sources/:id", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings() });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
    vi.stubGlobal("fetch", fetchMock);

    await removeKnowledgeSource(app, plugin, "src-2");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/sources/src-2");
    expect(init.method).toBe("DELETE");

    vi.unstubAllGlobals();
  });

  it("removeKnowledgeSource propagates a failed delete without touching settings", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, { ...createDefaultSettings() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 404 }));

    await expect(removeKnowledgeSource(app, plugin, "src-1")).rejects.toThrow("404");

    vi.unstubAllGlobals();
  });

  it("setSourceEnabledInPrefs(false) adds the id to this Canvas's disabledSourceIds, without duplicating", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await setSourceEnabledInPrefs(app, plugin, "canvas-1", "src-1", false);
    await setSourceEnabledInPrefs(app, plugin, "canvas-1", "src-1", false);

    await expect(loadSourcePrefs(app, plugin, "canvas-1")).resolves.toMatchObject({ disabledSourceIds: ["src-1"] });
  });

  it("setSourceEnabledInPrefs(true) removes the id from this Canvas's disabledSourceIds", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");
    await saveSourcePrefs(app, plugin, "canvas-1", { disabledSourceIds: ["src-1", "src-2"], globalKnowledgeEnabled: true });

    await setSourceEnabledInPrefs(app, plugin, "canvas-1", "src-1", true);

    await expect(loadSourcePrefs(app, plugin, "canvas-1")).resolves.toMatchObject({ disabledSourceIds: ["src-2"] });
  });

  it("setSourceEnabledInPrefs never touches a different Canvas's own prefs", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await setSourceEnabledInPrefs(app, plugin, "canvas-1", "src-1", false);

    await expect(loadSourcePrefs(app, plugin, "canvas-2")).resolves.toMatchObject({ disabledSourceIds: [] });
  });

  it("setGlobalKnowledgeEnabledInPrefs persists the toggle for this Canvas only", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    await setGlobalKnowledgeEnabledInPrefs(app, plugin, "canvas-1", false);

    await expect(loadSourcePrefs(app, plugin, "canvas-1")).resolves.toMatchObject({ globalKnowledgeEnabled: false });
    await expect(loadSourcePrefs(app, plugin, "canvas-2")).resolves.toMatchObject({ globalKnowledgeEnabled: true });
  });

  describe("addKnowledgeSource (CHAT-007)", () => {
    it("uploads a markdown source to POST /sources/upload with the given canvasId", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) });
      vi.stubGlobal("fetch", fetchMock);

      await addKnowledgeSource(app, plugin, { kind: "markdown", content: "# Notes" }, "canvas-1");

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain("/sources/upload");
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body as string)).toEqual({ canvasId: "canvas-1", type: "markdown", content: "# Notes" });
      expect(new Headers(init.headers).get("Authorization")).toBeNull();

      vi.unstubAllGlobals();
    });

    it("uploads a text source to POST /sources/upload", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) });
      vi.stubGlobal("fetch", fetchMock);

      await addKnowledgeSource(app, plugin, { kind: "text", content: "plain text" }, "canvas-1");

      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({ canvasId: "canvas-1", type: "text", content: "plain text" });

      vi.unstubAllGlobals();
    });

    it("rejects a text/markdown source when no Canvas is open, without calling fetch", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await expect(addKnowledgeSource(app, plugin, { kind: "text", content: "x" }, null)).rejects.toThrow(
        "no open Canvas",
      );
      expect(fetchMock).not.toHaveBeenCalled();

      vi.unstubAllGlobals();
    });

    it("uploads a URL source to POST /sources/url with the open Canvas's own id (revised 2026-12-24: URL sources are Canvas-scoped too)", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) });
      vi.stubGlobal("fetch", fetchMock);

      await addKnowledgeSource(app, plugin, { kind: "url", url: "https://example.com/article" }, "canvas-1");

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain("/sources/url");
      expect(JSON.parse(init.body as string)).toEqual({ url: "https://example.com/article", canvasId: "canvas-1" });

      vi.unstubAllGlobals();
    });

    it("rejects a URL source when no Canvas is open, without calling fetch (revised 2026-12-24)", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      const fetchMock = vi.fn();
      vi.stubGlobal("fetch", fetchMock);

      await expect(
        addKnowledgeSource(app, plugin, { kind: "url", url: "https://example.com/article" }, null),
      ).rejects.toThrow("no open Canvas");
      expect(fetchMock).not.toHaveBeenCalled();

      vi.unstubAllGlobals();
    });

    it("sends the upload against the settings.json-configured apiBaseUrl (CLIENT-024)", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings(), apiBaseUrl: "https://marble.example.com" });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) });
      vi.stubGlobal("fetch", fetchMock);

      await addKnowledgeSource(app, plugin, { kind: "url", url: "https://example.com/article" }, "canvas-1");

      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://marble.example.com/api/v1/sources/url");

      vi.unstubAllGlobals();
    });
  });

  describe("syncNoteSourceContent (CLIENT-197)", () => {
    it("PUTs the given content to /sources/:id/content unauthenticated (local-host requires no login)", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "src-1", status: "processing" }) });
      vi.stubGlobal("fetch", fetchMock);

      await syncNoteSourceContent(app, plugin, "src-1", "# Updated notes");

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toContain("/sources/src-1/content");
      expect(init.method).toBe("PUT");
      expect(JSON.parse(init.body as string)).toEqual({ content: "# Updated notes" });
      expect(new Headers(init.headers).get("Authorization")).toBeNull();

      vi.unstubAllGlobals();
    });

    it("sends the re-sync against the settings.json-configured apiBaseUrl (CLIENT-024)", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings(), apiBaseUrl: "https://marble.example.com" });
      const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: "src-1", status: "processing" }) });
      vi.stubGlobal("fetch", fetchMock);

      await syncNoteSourceContent(app, plugin, "src-1", "content");

      const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("https://marble.example.com/api/v1/sources/src-1/content");

      vi.unstubAllGlobals();
    });

    it("propagates a failed re-sync (e.g. offline) so the caller can retry", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble");
      await saveSettings(app, plugin, { ...createDefaultSettings() });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network error")));

      await expect(syncNoteSourceContent(app, plugin, "src-1", "content")).rejects.toThrow("network error");

      vi.unstubAllGlobals();
    });
  });
});
