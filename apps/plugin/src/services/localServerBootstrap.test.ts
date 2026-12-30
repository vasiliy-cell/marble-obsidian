import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { App, Plugin } from "obsidian";

const spawnMock = vi.fn();
vi.mock("node:child_process", () => {
  const spawn = (...args: unknown[]) => spawnMock(...args);
  return { spawn, default: { spawn } };
});

const accessMock = vi.fn();
const readFileMock = vi.fn();
vi.mock("node:fs/promises", () => {
  const access = (...args: unknown[]) => accessMock(...args);
  const readFile = (...args: unknown[]) => readFileMock(...args);
  const constants = { F_OK: 0 };
  return { access, readFile, constants, default: { access, readFile, constants } };
});

// Imported after the mocks above so `bootstrapLocalServer` picks up the
// mocked `node:child_process`/`node:fs/promises`, not the real ones.
const { bootstrapLocalServer, ensureDependenciesUpToDate } = await import("./localServerBootstrap.js");
const { createDefaultSettings, loadSettings, saveSettings } = await import("../storage/settings.js");

const VAULT_BASE_PATH = "/Users/marble/ObsidianVault";
const PLUGIN_DIR = ".obsidian/plugins/marble";
const PLUGIN_DIR_ABS = path.join(VAULT_BASE_PATH, PLUGIN_DIR);
const SERVER_SOURCE_DIR = path.join(PLUGIN_DIR_ABS, "server");
const VENV_DIR = path.join(PLUGIN_DIR_ABS, "venv");
const DB_PATH = path.join(PLUGIN_DIR_ABS, "marble.db");
const REQUIREMENTS_PATH = path.join(SERVER_SOURCE_DIR, "requirements.txt");
const REQUIREMENTS_CONTENT = "fastapi==0.100.0\n";
const REQUIREMENTS_HASH = createHash("sha256").update(REQUIREMENTS_CONTENT).digest("hex");

/** Minimal in-memory stand-in for Obsidian's desktop `FileSystemAdapter`
 * (settingsService.test.ts/sourcesService.test.ts's own `fakeApp` pattern,
 * extended with `getBasePath()` since `localServerBootstrap.ts` needs a
 * real filesystem path, not just a vault-relative one). */
function fakeApp() {
  const disk = new Map<string, string>();
  const app = {
    vault: {
      adapter: {
        getBasePath: () => VAULT_BASE_PATH,
        async exists(filePath: string): Promise<boolean> {
          return disk.has(filePath);
        },
        async read(filePath: string): Promise<string> {
          const data = disk.get(filePath);
          if (data === undefined) throw new Error(`no such file: ${filePath}`);
          return data;
        },
        async write(filePath: string, data: string): Promise<void> {
          disk.set(filePath, data);
        },
      },
    },
  } as unknown as App;
  const plugin = { manifest: { dir: PLUGIN_DIR } } as unknown as Plugin;
  return { app, plugin };
}

class FakeChildProcess extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
}

/** Every path "exists" by default (a from-scratch bootstrap re-run against
 * an already-set-up install) unless a test overrides it. */
function stubMissingPaths(missing: string[]): void {
  accessMock.mockImplementation((target: string) => {
    if (missing.some((m) => target === m)) return Promise.reject(new Error("ENOENT"));
    return Promise.resolve(undefined);
  });
}

beforeEach(() => {
  spawnMock.mockReset();
  accessMock.mockReset();
  stubMissingPaths([]);
  // Default: reading requirements.txt returns a fixed, known body so tests
  // can assert against `REQUIREMENTS_HASH` without recomputing it inline.
  readFileMock.mockReset();
  readFileMock.mockResolvedValue(REQUIREMENTS_CONTENT);
  // Default: every spawned command succeeds (exit code 0) on the next tick.
  // A `--version` probe (findSuitablePythonBin, CLIENT-209 follow-up:
  // 2026-08-31 live testing found a stock macOS `python3` can be a years-old
  // 3.9 even with a newer interpreter also on PATH) additionally reports a
  // suitable version on stdout first -- the generic mock can't tell which
  // candidate binary it was "invoked" as, so the very first candidate tried
  // (`python3.13`, PYTHON_CANDIDATES' own order) is always the one that
  // resolves as suitable.
  spawnMock.mockImplementation((_command: string, args?: string[]) => {
    const child = new FakeChildProcess();
    if (Array.isArray(args) && args[0] === "--version") {
      queueMicrotask(() => {
        child.stdout.emit("data", Buffer.from("Python 3.11.5\n"));
        child.emit("close", 0);
      });
    } else {
      queueMicrotask(() => child.emit("close", 0));
    }
    return child;
  });
});

describe("bootstrapLocalServer (CLIENT-209)", () => {
  it("creates a venv, installs dependencies, and runs migrations, surfacing progress and recording success", async () => {
    stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]); // venv doesn't exist yet
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());
    const progress: string[] = [];

    const result = await bootstrapLocalServer(app, plugin, { onProgress: (message) => progress.push(message) });

    expect(result).toEqual({ ok: true, dbPath: DB_PATH });
    expect(spawnMock).toHaveBeenCalledTimes(5);
    expect(spawnMock).toHaveBeenNthCalledWith(1, "python3.13", ["--version"]);
    expect(spawnMock).toHaveBeenNthCalledWith(2, "python3.13", ["-m", "venv", VENV_DIR], expect.anything());
    expect(spawnMock).toHaveBeenNthCalledWith(
      3,
      path.join(VENV_DIR, "bin", "python3"),
      ["-m", "pip", "install", "-r", path.join(SERVER_SOURCE_DIR, "requirements.txt")],
      expect.anything(),
    );
    const [, migrateArgs, migrateOpts] = spawnMock.mock.calls[3];
    expect(migrateArgs).toEqual(["-m", "alembic", "upgrade", "head"]);
    expect(migrateOpts).toMatchObject({ cwd: SERVER_SOURCE_DIR, env: expect.objectContaining({ DATABASE_URL: `sqlite:///${DB_PATH}` }) });

    const [, prewarmArgs, prewarmOpts] = spawnMock.mock.calls[4];
    expect(prewarmArgs).toEqual([
      "-c",
      "from marble_server.embedding import build_local_embedding_client; build_local_embedding_client()",
    ]);
    expect(prewarmOpts).toMatchObject({
      cwd: SERVER_SOURCE_DIR,
      env: expect.objectContaining({
        PYTHONPATH: "src",
        MARBLE_LOCAL_EMBEDDING_CACHE_DIR: path.join(PLUGIN_DIR_ABS, "embedding-cache"),
      }),
    });

    expect(progress.some((m) => m.includes("creating a local Python environment"))).toBe(true);
    expect(progress.some((m) => m.includes("installing local server dependencies"))).toBe(true);
    expect(progress.some((m) => m.includes("setting up the local database"))).toBe(true);
    expect(progress.some((m) => m.includes("downloading the local embedding model"))).toBe(true);
    expect(progress[progress.length - 1]).toContain("ready");

    const settings = await loadSettings(app, plugin);
    expect(settings.localServerBootstrapped).toBe(true);
    // BACKEND-028: a from-scratch bootstrap already records the installed
    // requirements' hash, so the very next server start doesn't see a
    // (false) mismatch against an empty `requirementsHash`.
    expect(settings.requirementsHash).toBe(REQUIREMENTS_HASH);
  });

  it("skips venv creation when one already exists (safe to re-run)", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());

    const result = await bootstrapLocalServer(app, plugin);

    expect(result.ok).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(3); // pip install + alembic + embedding-model prewarm, no venv creation
    expect(spawnMock.mock.calls[0][0]).toBe(path.join(VENV_DIR, "bin", "python3"));
  });

  it("surfaces a readable error, without marking bootstrap successful, when no Python interpreter exists on PATH at all", async () => {
    stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]);
    spawnMock.mockImplementation(() => {
      const child = new FakeChildProcess();
      queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
      return child;
    });
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());
    const progress: string[] = [];

    const result = await bootstrapLocalServer(app, plugin, { onProgress: (message) => progress.push(message) });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("no Python interpreter found on PATH at all");
    expect(progress[progress.length - 1]).toContain("setup failed");
    const settings = await loadSettings(app, plugin);
    expect(settings.localServerBootstrapped).toBe(false);
  });

  it("surfaces a readable error listing what it found, when every Python on PATH is older than 3.10", async () => {
    stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]);
    spawnMock.mockImplementation((_command: string, args?: string[]) => {
      const child = new FakeChildProcess();
      if (Array.isArray(args) && args[0] === "--version") {
        queueMicrotask(() => {
          child.stdout.emit("data", Buffer.from("Python 3.9.6\n"));
          child.emit("close", 0);
        });
      } else {
        queueMicrotask(() => child.emit("close", 0));
      }
      return child;
    });
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());

    const result = await bootstrapLocalServer(app, plugin);

    expect(result.ok).toBe(false);
    expect(result.error).toContain("no Python 3.10+ interpreter found on PATH");
    expect(result.error).toContain("3.9");
  });

  it("skips slower/older candidates once a suitable Python is found, without probing the rest", async () => {
    stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]);
    const probedCommands: string[] = [];
    spawnMock.mockImplementation((command: string, args?: string[]) => {
      const child = new FakeChildProcess();
      if (Array.isArray(args) && args[0] === "--version") {
        probedCommands.push(command);
        if (command === "python3.13" || command === "python3.12") {
          queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
        } else {
          queueMicrotask(() => {
            child.stdout.emit("data", Buffer.from("Python 3.11.5\n"));
            child.emit("close", 0);
          });
        }
      } else {
        queueMicrotask(() => child.emit("close", 0));
      }
      return child;
    });
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());

    const result = await bootstrapLocalServer(app, plugin);

    expect(result.ok).toBe(true);
    expect(probedCommands).toEqual(["python3.13", "python3.12", "python3.11"]);
    expect(spawnMock.mock.calls[3][0]).toBe("python3.11"); // the venv-creation call
  });

  // Previously `findSuitablePythonBin` just `return "python"` on win32 with
  // zero version check at all -- a machine with no real Python on PATH (not
  // uncommon on a clean Windows install) or only the Microsoft Store's
  // placeholder `python.exe` stub got a confusing low-level spawn/exit-code
  // failure deep inside `pip install`/`venv` instead of this function's own
  // actionable error. These mirror the macOS/Linux cases above against the
  // `py -3.X` launcher Windows actually has on PATH.
  describe("on Windows (py launcher)", () => {
    const originalPlatform = process.platform;
    beforeEach(() => {
      Object.defineProperty(process, "platform", { value: "win32" });
    });
    afterEach(() => {
      Object.defineProperty(process, "platform", { value: originalPlatform });
    });

    it("picks the newest suitable Python via `py -3.X`, skipping older/missing versions", async () => {
      stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]);
      const probedArgs: string[][] = [];
      spawnMock.mockImplementation((command: string, args?: string[]) => {
        const child = new FakeChildProcess();
        if (Array.isArray(args) && args[args.length - 1] === "--version") {
          probedArgs.push(args);
          if (command === "py" && (args[0] === "-3.13" || args[0] === "-3.12")) {
            queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
          } else {
            queueMicrotask(() => {
              child.stdout.emit("data", Buffer.from("Python 3.11.5\n"));
              child.emit("close", 0);
            });
          }
        } else {
          queueMicrotask(() => child.emit("close", 0));
        }
        return child;
      });
      const { app, plugin } = fakeApp();
      await saveSettings(app, plugin, createDefaultSettings());

      const result = await bootstrapLocalServer(app, plugin);

      expect(result.ok).toBe(true);
      expect(probedArgs).toEqual([["-3.13", "--version"], ["-3.12", "--version"], ["-3.11", "--version"]]);
      // the venv-creation call: `py -3.11 -m venv <dir>`, prefix args ahead
      // of the real ones, not a bare `python`.
      expect(spawnMock.mock.calls[3]).toEqual(["py", ["-3.11", "-m", "venv", VENV_DIR], expect.anything()]);
    });

    it("surfaces a readable error, without marking bootstrap successful, when no Python is found via `py` or `python`", async () => {
      stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]);
      spawnMock.mockImplementation(() => {
        const child = new FakeChildProcess();
        queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
        return child;
      });
      const { app, plugin } = fakeApp();
      await saveSettings(app, plugin, createDefaultSettings());

      const result = await bootstrapLocalServer(app, plugin);

      expect(result.ok).toBe(false);
      expect(result.error).toContain("no Python interpreter found on PATH at all");
    });

    it("surfaces a readable error listing what it found, when `py`'s default is older than 3.10 (e.g. a Microsoft Store stub reporting 3.8)", async () => {
      stubMissingPaths([path.join(VENV_DIR, "pyvenv.cfg")]);
      spawnMock.mockImplementation((command: string, args?: string[]) => {
        const child = new FakeChildProcess();
        if (Array.isArray(args) && args[args.length - 1] === "--version") {
          queueMicrotask(() => {
            child.stdout.emit("data", Buffer.from("Python 3.8.0\n"));
            child.emit("close", 0);
          });
        } else {
          queueMicrotask(() => child.emit("close", 0));
        }
        return child;
      });
      const { app, plugin } = fakeApp();
      await saveSettings(app, plugin, createDefaultSettings());

      const result = await bootstrapLocalServer(app, plugin);

      expect(result.ok).toBe(false);
      expect(result.error).toContain("no Python 3.10+ interpreter found on PATH");
      expect(result.error).toContain("3.8");
    });
  });

  it("surfaces the command's stderr on a non-zero exit (e.g. a real pip install failure)", async () => {
    spawnMock.mockImplementationOnce(() => {
      const child = new FakeChildProcess();
      queueMicrotask(() => {
        child.stderr.emit("data", Buffer.from("ERROR: could not find a version that satisfies fastapi"));
        child.emit("close", 1);
      });
      return child;
    });
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());

    const result = await bootstrapLocalServer(app, plugin);

    expect(result.ok).toBe(false);
    expect(result.error).toContain("exited with code 1");
    expect(result.error).toContain("could not find a version that satisfies fastapi");
  });

  it("does not fail the whole bootstrap when the embedding-model prewarm step fails (BACKEND-029, best-effort)", async () => {
    let callIndex = 0;
    spawnMock.mockImplementation(() => {
      callIndex++;
      const child = new FakeChildProcess();
      if (callIndex === 3) {
        queueMicrotask(() => {
          child.stderr.emit("data", Buffer.from("ERROR: could not download model (offline)"));
          child.emit("close", 1);
        });
      } else {
        queueMicrotask(() => child.emit("close", 0));
      }
      return child;
    });
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());
    const progress: string[] = [];

    const result = await bootstrapLocalServer(app, plugin, { onProgress: (message) => progress.push(message) });

    expect(result).toEqual({ ok: true, dbPath: DB_PATH });
    expect(progress.some((m) => m.includes("local embedding model download failed"))).toBe(true);
    expect(progress[progress.length - 1]).toContain("local server is ready");
    const settings = await loadSettings(app, plugin);
    expect(settings.localServerBootstrapped).toBe(true);
  });

  it("fails fast, without spawning anything, when the bundled server source is missing", async () => {
    stubMissingPaths([path.join(SERVER_SOURCE_DIR, "requirements.txt")]);
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings());

    const result = await bootstrapLocalServer(app, plugin);

    expect(result.ok).toBe(false);
    expect(result.error).toContain("reinstall the Marble plugin");
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("throws a readable error when the vault adapter has no filesystem access (e.g. mobile)", async () => {
    const plugin = { manifest: { dir: PLUGIN_DIR } } as unknown as Plugin;
    const app = { vault: { adapter: {} } } as unknown as App;

    const result = await bootstrapLocalServer(app, plugin);

    expect(result.ok).toBe(false);
    expect(result.error).toContain("desktop app");
  });
});

describe("ensureDependenciesUpToDate (BACKEND-028)", () => {
  it("does no reinstall work when requirements.txt hasn't changed since the recorded hash", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: REQUIREMENTS_HASH });

    const result = await ensureDependenciesUpToDate(app, plugin);

    expect(result).toEqual({ ok: true, reinstalled: false });
    expect(spawnMock).not.toHaveBeenCalled();
    const settings = await loadSettings(app, plugin);
    expect(settings.requirementsHash).toBe(REQUIREMENTS_HASH);
  });

  it("reinstalls dependencies (without recreating the venv or re-running migrations) when requirements.txt changed", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: "stale-hash-from-before-openai-was-added" });
    const progress: string[] = [];

    const result = await ensureDependenciesUpToDate(app, plugin, { onProgress: (message) => progress.push(message) });

    expect(result).toEqual({ ok: true, reinstalled: true });
    expect(spawnMock).toHaveBeenCalledTimes(1); // pip install only -- no venv creation, no alembic
    expect(spawnMock).toHaveBeenCalledWith(
      path.join(VENV_DIR, "bin", "python3"),
      ["-m", "pip", "install", "-r", REQUIREMENTS_PATH],
      expect.anything(),
    );
    expect(progress.some((m) => m.includes("updating local server dependencies"))).toBe(true);
    const settings = await loadSettings(app, plugin);
    expect(settings.requirementsHash).toBe(REQUIREMENTS_HASH);
  });

  it("treats a never-recorded (empty) hash as a mismatch, so a pre-existing bootstrap self-heals on its next start", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true }); // requirementsHash defaults to ""

    const result = await ensureDependenciesUpToDate(app, plugin);

    expect(result).toEqual({ ok: true, reinstalled: true });
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const settings = await loadSettings(app, plugin);
    expect(settings.requirementsHash).toBe(REQUIREMENTS_HASH);
  });

  it("surfaces a readable Notice and does not update the recorded hash when the reinstall fails", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: "stale-hash" });
    spawnMock.mockImplementationOnce(() => {
      const child = new FakeChildProcess();
      queueMicrotask(() => {
        child.stderr.emit("data", Buffer.from("ERROR: could not find a version that satisfies openai"));
        child.emit("close", 1);
      });
      return child;
    });
    const progress: string[] = [];

    const result = await ensureDependenciesUpToDate(app, plugin, { onProgress: (message) => progress.push(message) });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("could not find a version that satisfies openai");
    expect(progress[progress.length - 1]).toContain("failed to update local server dependencies");
    const settings = await loadSettings(app, plugin);
    expect(settings.requirementsHash).toBe("stale-hash");
  });
});
