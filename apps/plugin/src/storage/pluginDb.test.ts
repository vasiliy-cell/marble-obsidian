import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestUrl, type App, type Plugin } from "obsidian";
import { PluginDatabase } from "./pluginDb.js";

// sql.js needs real WASM bytes to initialize; read the bundled asset the
// same way the production build ships it (copied alongside main.js).
const wasmBytes = readFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"));
const wasmBuffer = wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength);
const WASM_SHA256 = createHash("sha256").update(new Uint8Array(wasmBuffer)).digest("hex");

/**
 * Minimal in-memory stand-in for Obsidian's Vault adapter (binary files),
 * backed by a Map "disk". Mirrors the fakeApp() pattern used by
 * reliefFile.test.ts / actions.test.ts, extended for the adapter's binary
 * read/write/exists API that plugin.db (and the bundled sql-wasm.wasm asset)
 * go through. `seedWasm: false` simulates a Community Plugins-browser
 * install, which never gets that sibling file (BACKEND-032).
 */
function fakeApp(pluginDir: string, options: { seedWasm?: boolean } = {}) {
  const disk = new Map<string, ArrayBuffer>();
  if (options.seedWasm ?? true) {
    disk.set(`${pluginDir}/sql-wasm.wasm`, wasmBuffer);
  }

  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
        async readBinary(path: string): Promise<ArrayBuffer> {
          const data = disk.get(path);
          if (!data) throw new Error(`no such file: ${path}`);
          return data;
        },
        async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
          disk.set(path, data);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir, version: "1.0.0" } } as unknown as Plugin;

  return { app, plugin, disk };
}

describe("PluginDatabase", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("survives a reload with no data loss (debounced flush fires, second load sees the data)", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    const db1 = await PluginDatabase.load(app, plugin);
    db1.run("CREATE TABLE cards (id TEXT PRIMARY KEY, front TEXT)");
    db1.run("INSERT INTO cards (id, front) VALUES (?, ?)", ["card-1", "What is TCP?"]);

    // Let the debounced flush run (production: a short delay; here, advance
    // the fake clock past it) rather than force-flushing directly.
    await vi.runAllTimersAsync();

    // Simulate an app restart: a fresh PluginDatabase loading from the same
    // underlying storage.
    const db2 = await PluginDatabase.load(app, plugin);
    const result = db2.exec("SELECT id, front FROM cards");

    expect(result).toEqual([{ columns: ["id", "front"], values: [["card-1", "What is TCP?"]] }]);
  });

  it("force-flushes pending writes on close(), without waiting for the debounce", async () => {
    const { app, plugin } = fakeApp(".obsidian/plugins/marble");

    const db1 = await PluginDatabase.load(app, plugin);
    db1.run("CREATE TABLE cards (id TEXT PRIMARY KEY)");
    db1.run("INSERT INTO cards (id) VALUES ('card-1')");

    // No timers advanced: the debounce has not fired. close() must still
    // persist the pending write (simulating plugin/app unload).
    await db1.close();

    const db2 = await PluginDatabase.load(app, plugin);
    expect(db2.exec("SELECT id FROM cards")).toEqual([{ columns: ["id"], values: [["card-1"]] }]);
  });

  it("stores plugin.db under the plugin's own manifest dir, not a hardcoded path", async () => {
    const a = fakeApp(".obsidian/plugins/marble");
    const b = fakeApp("some/other/plugin-install-dir");

    const dbA = await PluginDatabase.load(a.app, a.plugin);
    dbA.run("CREATE TABLE t (x INTEGER)");
    await dbA.close();

    const dbB = await PluginDatabase.load(b.app, b.plugin);
    dbB.run("CREATE TABLE t (x INTEGER)");
    await dbB.close();

    expect(a.disk.has(".obsidian/plugins/marble/plugin.db")).toBe(true);
    expect(b.disk.has("some/other/plugin-install-dir/plugin.db")).toBe(true);
    // Each database landed only under its own plugin dir.
    expect(a.disk.has("some/other/plugin-install-dir/plugin.db")).toBe(false);
    expect(b.disk.has(".obsidian/plugins/marble/plugin.db")).toBe(false);
  });

  it("throws instead of guessing a path when the manifest has no dir", async () => {
    const { app } = fakeApp(".obsidian/plugins/marble");
    const plugin = { manifest: {} } as unknown as Plugin;

    await expect(PluginDatabase.load(app, plugin)).rejects.toThrow(/storage directory/);
  });

  // BACKEND-032: an install via Obsidian's own Community Plugins browser
  // never gets the sibling sql-wasm.wasm a dev/manual install does -- the
  // plugin must fetch and verify it from its own GitHub Release instead of
  // failing outright.
  describe("sql-wasm.wasm first-run download (BACKEND-032)", () => {
    afterEach(() => {
      vi.mocked(requestUrl).mockReset();
    });

    // CLIENT-264: the downloader calls Obsidian's own `requestUrl` (no CORS
    // restrictions), not the browser `fetch()` global -- see
    // storage/sqlWasmDownloader.ts's own CLIENT-264 comment for why.
    it("downloads and verifies sql-wasm.wasm when it isn't already bundled", async () => {
      const { app, plugin, disk } = fakeApp(".obsidian/plugins/marble", { seedWasm: false });
      plugin.manifest = { ...plugin.manifest, sqlWasmSha256: WASM_SHA256 } as Plugin["manifest"];
      vi.mocked(requestUrl).mockResolvedValue({
        status: 200,
        headers: {},
        arrayBuffer: wasmBuffer,
        json: undefined,
        text: "",
      });

      const db = await PluginDatabase.load(app, plugin);
      db.run("CREATE TABLE t (x INTEGER)");

      expect(disk.has(".obsidian/plugins/marble/sql-wasm.wasm")).toBe(true);
    });

    it("refuses to proceed when the downloaded bytes fail checksum verification", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble", { seedWasm: false });
      plugin.manifest = { ...plugin.manifest, sqlWasmSha256: "0".repeat(64) } as Plugin["manifest"];
      vi.mocked(requestUrl).mockResolvedValue({
        status: 200,
        headers: {},
        arrayBuffer: wasmBuffer,
        json: undefined,
        text: "",
      });

      await expect(PluginDatabase.load(app, plugin)).rejects.toThrow(/sql-wasm\.wasm is missing/);
    });

    it("throws a clear error when the manifest carries no checksum at all (source checkout)", async () => {
      const { app, plugin } = fakeApp(".obsidian/plugins/marble", { seedWasm: false });

      await expect(PluginDatabase.load(app, plugin)).rejects.toThrow(/sql-wasm\.wasm is missing/);
    });
  });
});
