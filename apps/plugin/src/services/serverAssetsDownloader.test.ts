import { createHash } from "node:crypto";
import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { zipSync } from "fflate";

const mkdirMock = vi.fn();
const writeFileMock = vi.fn();
vi.mock("node:fs/promises", () => {
  const mkdir = (...args: unknown[]) => mkdirMock(...args);
  const writeFile = (...args: unknown[]) => writeFileMock(...args);
  return { mkdir, writeFile, default: { mkdir, writeFile } };
});

// Imported after the mock above so `downloadServerAssets` picks up the
// mocked `node:fs/promises`, not the real one (localServerBootstrap.test.ts's
// own ordering convention).
const { downloadServerAssets } = await import("./serverAssetsDownloader.js");

const SERVER_SOURCE_DIR = "/Users/marble/ObsidianVault/.obsidian/plugins/marble/server";
const VERSION = "1.0.0";

function zipOf(entries: Record<string, string>): Uint8Array {
  const encoded: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(entries)) {
    encoded[name] = new TextEncoder().encode(content);
  }
  return zipSync(encoded);
}

function hashOf(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function mockFetchOnce(status: number, body?: Uint8Array): void {
  (globalThis as { fetch: typeof fetch }).fetch = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    arrayBuffer: async () => (body ?? new Uint8Array()).buffer,
  });
}

beforeEach(() => {
  mkdirMock.mockReset().mockResolvedValue(undefined);
  writeFileMock.mockReset().mockResolvedValue(undefined);
});

describe("downloadServerAssets", () => {
  it("refuses to download when the manifest carries no expected checksum", async () => {
    const fetchSpy = vi.fn();
    (globalThis as { fetch: typeof fetch }).fetch = fetchSpy;

    const result = await downloadServerAssets({ version: VERSION }, SERVER_SOURCE_DIR);

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no recorded server-assets checksum/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("surfaces a readable error when the download request fails", async () => {
    mockFetchOnce(404);

    const result = await downloadServerAssets(
      { version: VERSION, serverAssetsSha256: "deadbeef" },
      SERVER_SOURCE_DIR,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/download failed \(404/);
    expect(writeFileMock).not.toHaveBeenCalled();
  });

  it("refuses to extract when the downloaded archive fails checksum verification", async () => {
    const zip = zipOf({ "requirements.txt": "fastapi==0.100.0\n" });
    mockFetchOnce(200, zip);

    const result = await downloadServerAssets(
      { version: VERSION, serverAssetsSha256: "0".repeat(64) },
      SERVER_SOURCE_DIR,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/checksum verification/);
    expect(writeFileMock).not.toHaveBeenCalled();
  });

  it("extracts every file entry once the checksum matches, skipping directory entries", async () => {
    const zip = zipOf({
      "requirements.txt": "fastapi==0.100.0\n",
      "src/marble_server/__init__.py": "",
      "src/marble_server/app.py": "# app\n",
    });
    mockFetchOnce(200, zip);

    const result = await downloadServerAssets(
      { version: VERSION, serverAssetsSha256: hashOf(zip) },
      SERVER_SOURCE_DIR,
    );

    expect(result.ok).toBe(true);
    const writtenPaths = writeFileMock.mock.calls.map((call) => call[0] as string);
    expect(writtenPaths).toContain(path.join(SERVER_SOURCE_DIR, "requirements.txt"));
    expect(writtenPaths).toContain(path.join(SERVER_SOURCE_DIR, "src/marble_server/app.py"));
    expect(writtenPaths).toContain(path.join(SERVER_SOURCE_DIR, "src/marble_server/__init__.py"));
  });

  it("fetches the Release asset URL derived from the manifest's own version", async () => {
    const zip = zipOf({ "requirements.txt": "fastapi==0.100.0\n" });
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      statusText: "OK",
      arrayBuffer: async () => zip.buffer,
    });
    (globalThis as { fetch: typeof fetch }).fetch = fetchSpy;

    await downloadServerAssets({ version: "2.3.4", serverAssetsSha256: hashOf(zip) }, SERVER_SOURCE_DIR);

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://github.com/vasiliy-cell/marble-obsidian/releases/download/2.3.4/server-assets.zip",
    );
  });

  it("refuses to write an entry whose path resolves outside the target directory", async () => {
    const malicious: Record<string, Uint8Array> = {
      "../../evil.txt": new TextEncoder().encode("pwned"),
    };
    const zip = zipSync(malicious);
    mockFetchOnce(200, zip);

    const result = await downloadServerAssets(
      { version: VERSION, serverAssetsSha256: hashOf(zip) },
      SERVER_SOURCE_DIR,
    );

    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/outside the target directory/);
    expect(writeFileMock).not.toHaveBeenCalled();
  });
});
