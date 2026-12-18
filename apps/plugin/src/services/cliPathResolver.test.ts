import { beforeEach, describe, expect, it, vi } from "vitest";

const accessMock = vi.fn();
vi.mock("node:fs/promises", () => {
  const access = (...args: unknown[]) => accessMock(...args);
  return { access, constants: { X_OK: 1 }, default: { access, constants: { X_OK: 1 } } };
});

const execFileMock = vi.fn();
vi.mock("node:child_process", () => {
  const execFile = (...args: unknown[]) => execFileMock(...args);
  return { execFile, default: { execFile } };
});

vi.mock("node:os", () => {
  const homedir = () => "/Users/marble";
  return { homedir, default: { homedir } };
});

// Imported after the mocks above so the module picks up the mocked
// node:fs/promises / node:child_process / node:os, not the real ones (same
// pattern as localServerManager.test.ts).
const { resolveCliBinaryPath } = await import("./cliPathResolver.js");

/** `execFileMock` uses Node's callback-style `execFile` signature
 * (`promisify` wraps it) -- the last arg is always the `(err, stdout,
 * stderr) => void` callback. */
function mockExecFileResult(stdout: string): void {
  execFileMock.mockImplementation((...args: unknown[]) => {
    const callback = args[args.length - 1] as (err: Error | null, stdout: string, stderr: string) => void;
    callback(null, stdout, "");
  });
}

function mockExecFileError(): void {
  execFileMock.mockImplementation((...args: unknown[]) => {
    const callback = args[args.length - 1] as (err: Error | null, stdout: string, stderr: string) => void;
    callback(new Error("command not found"), "", "");
  });
}

beforeEach(() => {
  accessMock.mockReset();
  execFileMock.mockReset();
  accessMock.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
  mockExecFileError();
});

describe("resolveCliBinaryPath (CLIENT-216)", () => {
  it("returns the first common install dir that has an executable match", async () => {
    accessMock.mockImplementation(async (candidate: string) => {
      if (candidate === "/opt/homebrew/bin/claude") return undefined;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    const result = await resolveCliBinaryPath("claude");

    expect(result).toBe("/opt/homebrew/bin/claude");
    // Found via a direct file check -- no need to shell out.
    expect(execFileMock).not.toHaveBeenCalled();
  });

  it("checks ~/.local/bin under the resolved home directory", async () => {
    accessMock.mockImplementation(async (candidate: string) => {
      if (candidate === "/Users/marble/.local/bin/codex") return undefined;
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    expect(await resolveCliBinaryPath("codex")).toBe("/Users/marble/.local/bin/codex");
  });

  it("falls back to a login-shell PATH lookup when no common install dir matches", async () => {
    mockExecFileResult("/Users/marble/.claude/local/claude\n");

    const result = await resolveCliBinaryPath("claude");

    expect(result).toBe("/Users/marble/.claude/local/claude");
    expect(execFileMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.arrayContaining(["-lc", "command -v claude"]),
      expect.anything(),
    );
  });

  it("resolves to null when neither common dirs nor the login shell find the binary", async () => {
    mockExecFileError();

    expect(await resolveCliBinaryPath("codex")).toBeNull();
  });

  it("resolves to null (not throwing) when the login shell lookup itself errors", async () => {
    execFileMock.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (err: Error | null, stdout: string, stderr: string) => void;
      callback(new Error("spawn ENOENT"), "", "");
    });

    await expect(resolveCliBinaryPath("claude")).resolves.toBeNull();
  });
});
