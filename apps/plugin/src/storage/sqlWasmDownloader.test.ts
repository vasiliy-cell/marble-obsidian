import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requestUrl } from "obsidian";
import { downloadSqlWasm } from "./sqlWasmDownloader.js";

const VERSION = "1.0.0";
const DESTINATION_PATH = ".obsidian/plugins/marble/sql-wasm.wasm";

function hashOf(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

// CLIENT-264 (live-testing report 2026-12-31: a fresh Community Plugins
// install failed to load entirely, DevTools console: "Access to fetch at
// '...github.com...' has been blocked by CORS policy"): `downloadSqlWasm`
// calls Obsidian's own `requestUrl` (no CORS restrictions), not the
// browser `fetch()` global -- this module had no test coverage at all
// before this task, which is exactly how a real-browser-only failure mode
// like CORS slipped through every prior release.
function mockRequestUrlOnce(status: number, body?: Uint8Array): void {
  vi.mocked(requestUrl).mockResolvedValue({
    status,
    headers: {},
    arrayBuffer: (body ?? new Uint8Array()).buffer as ArrayBuffer,
    json: undefined,
    text: "",
  });
}

function fakeApp(): { app: { vault: { adapter: { writeBinary: ReturnType<typeof vi.fn> } } }; writeBinaryMock: ReturnType<typeof vi.fn> } {
  const writeBinaryMock = vi.fn().mockResolvedValue(undefined);
  return {
    app: { vault: { adapter: { writeBinary: writeBinaryMock } } },
    writeBinaryMock,
  };
}

beforeEach(() => {
  vi.mocked(requestUrl).mockReset();
});

describe("downloadSqlWasm", () => {
  it("refuses to download when the manifest carries no expected checksum", async () => {
    const { app, writeBinaryMock } = fakeApp();

    const result = await downloadSqlWasm(app as never, { version: VERSION }, DESTINATION_PATH);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no recorded sql-wasm checksum/);
    expect(requestUrl).not.toHaveBeenCalled();
    expect(writeBinaryMock).not.toHaveBeenCalled();
  });

  it("surfaces a readable error when the download request fails", async () => {
    const { app, writeBinaryMock } = fakeApp();
    mockRequestUrlOnce(404);

    const result = await downloadSqlWasm(app as never, { version: VERSION, sqlWasmSha256: "deadbeef" }, DESTINATION_PATH);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/download failed \(404/);
    expect(writeBinaryMock).not.toHaveBeenCalled();
  });

  it("refuses to save when the downloaded bytes fail checksum verification", async () => {
    const { app, writeBinaryMock } = fakeApp();
    const bytes = new TextEncoder().encode("not the real wasm bytes");
    mockRequestUrlOnce(200, bytes);

    const result = await downloadSqlWasm(app as never, { version: VERSION, sqlWasmSha256: "0".repeat(64) }, DESTINATION_PATH);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/checksum verification/);
    expect(writeBinaryMock).not.toHaveBeenCalled();
  });

  it("writes the verified bytes to the given destination path via the Vault adapter once the checksum matches", async () => {
    const { app, writeBinaryMock } = fakeApp();
    const bytes = new TextEncoder().encode("totally real wasm bytes");
    mockRequestUrlOnce(200, bytes);

    const result = await downloadSqlWasm(app as never, { version: VERSION, sqlWasmSha256: hashOf(bytes) }, DESTINATION_PATH);

    expect(result.ok).toBe(true);
    expect(writeBinaryMock).toHaveBeenCalledTimes(1);
    const [path, written] = writeBinaryMock.mock.calls[0] as [string, ArrayBuffer];
    expect(path).toBe(DESTINATION_PATH);
    expect(Array.from(new Uint8Array(written))).toEqual(Array.from(bytes));
  });

  it("requests the Release asset URL derived from the manifest's own version, without CORS-restricted fetch()", async () => {
    const { app } = fakeApp();
    const bytes = new TextEncoder().encode("wasm");
    mockRequestUrlOnce(200, bytes);

    await downloadSqlWasm(app as never, { version: "2.3.4", sqlWasmSha256: hashOf(bytes) }, DESTINATION_PATH);

    expect(requestUrl).toHaveBeenCalledWith({
      url: "https://github.com/vasiliy-cell/marble-obsidian/releases/download/2.3.4/sql-wasm.wasm",
      throw: false,
    });
  });
});
