import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import * as path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { App, Plugin } from "obsidian";

const spawnMock = vi.fn();
vi.mock("node:child_process", () => {
  const spawn = (...args: unknown[]) => spawnMock(...args);
  return { spawn, default: { spawn } };
});

const appendFileMock = vi.fn();
const readFileMock = vi.fn();
const writeFileMock = vi.fn();
const unlinkMock = vi.fn();
vi.mock("node:fs/promises", () => {
  const appendFile = (...args: unknown[]) => appendFileMock(...args);
  const readFile = (...args: unknown[]) => readFileMock(...args);
  const writeFile = (...args: unknown[]) => writeFileMock(...args);
  const unlink = (...args: unknown[]) => unlinkMock(...args);
  return { appendFile, readFile, writeFile, unlink, default: { appendFile, readFile, writeFile, unlink } };
});

/** `takenPorts` mimics real ports already bound by something else --
 * `isPortFree`'s `net.createServer().listen()` fails with EADDRINUSE on
 * those, succeeds on everything else, same as a real OS socket bind would. */
let takenPorts = new Set<number>();
class FakeNetServer extends EventEmitter {
  listen(port: number): void {
    queueMicrotask(() => {
      if (takenPorts.has(port)) this.emit("error", Object.assign(new Error("EADDRINUSE"), { code: "EADDRINUSE" }));
      else this.emit("listening");
    });
  }
  close(callback?: () => void): void {
    callback?.();
  }
}
vi.mock("node:net", () => {
  const createServer = () => new FakeNetServer();
  return { createServer, default: { createServer } };
});

const resolveCliBinaryPathMock = vi.fn();
vi.mock("./cliPathResolver.js", () => ({
  resolveCliBinaryPath: (...args: unknown[]) => resolveCliBinaryPathMock(...args),
}));

// Imported after the mocks above so `localServerManager` picks up the
// mocked `node:child_process`/`node:fs/promises`/`node:net`/`cliPathResolver`,
// not the real ones (same pattern as localServerBootstrap.test.ts).
const { startLocalServer, stopLocalServer, resolveLocalServerLogPath } = await import("./localServerManager.js");
const { createDefaultSettings, loadSettings, saveSettings } = await import("../storage/settings.js");

const VAULT_BASE_PATH = "/Users/marble/ObsidianVault";
const PLUGIN_DIR = ".obsidian/plugins/marble";
const PLUGIN_DIR_ABS = path.join(VAULT_BASE_PATH, PLUGIN_DIR);
const SERVER_SOURCE_DIR = path.join(PLUGIN_DIR_ABS, "server");
const VENV_PYTHON = path.join(PLUGIN_DIR_ABS, "venv", "bin", "python3");
const DB_PATH = path.join(PLUGIN_DIR_ABS, "marble.db");
const LOG_PATH = path.join(PLUGIN_DIR_ABS, "local-server.log");
const PID_FILE_PATH = path.join(PLUGIN_DIR_ABS, "local-server.pid.json");
const REQUIREMENTS_PATH = path.join(SERVER_SOURCE_DIR, "requirements.txt");
// BACKEND-028: `startLocalServer` now runs `ensureDependenciesUpToDate`
// (localServerBootstrap.ts) before spawning uvicorn, which reads
// requirements.txt via the same mocked `readFile` used for pid-file reads
// below -- routed by path so pre-existing pid-file behavior is untouched.
const REQUIREMENTS_CONTENT = "fastapi==0.100.0\n";
const REQUIREMENTS_HASH = createHash("sha256").update(REQUIREMENTS_CONTENT).digest("hex");

/** Same minimal in-memory `FileSystemAdapter` stand-in as
 * localServerBootstrap.test.ts's own `fakeApp`. */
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
  exitCode: number | null = null;
  killed = false;
  kill(signal?: string): boolean {
    this.killed = true;
    queueMicrotask(() => this.emit("exit", null, signal ?? "SIGTERM"));
    return true;
  }
}

async function bootstrappedApp() {
  const { app, plugin } = fakeApp();
  await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: REQUIREMENTS_HASH });
  return { app, plugin };
}

beforeEach(() => {
  // Restores any `vi.spyOn(process, "kill")` (reconciliation/SIGKILL-
  // escalation tests) from a previous test to its real implementation --
  // these spy on a real global object rather than a `vi.fn()` this file
  // owns and resets itself, so a leftover mock implementation could
  // otherwise leak into an unrelated later test.
  vi.restoreAllMocks();
  spawnMock.mockReset();
  appendFileMock.mockReset();
  appendFileMock.mockResolvedValue(undefined);
  // Default: no pid file recorded from a "previous session" -- the common
  // case (a fresh install, or a clean prior `stopLocalServer`).
  // `reconcileStaleServer` treats a rejected `readFile` (ENOENT and any
  // other failure alike) as "nothing to reconcile" and returns immediately
  // without ever calling `fetch`, so this alone keeps every pre-existing
  // test in this file unaffected by its addition. `ensureDependenciesUpToDate`
  // reads requirements.txt through this same mock (BACKEND-028) -- routed to
  // `REQUIREMENTS_CONTENT` by path so it doesn't fall into the pid-file
  // ENOENT default.
  readFileMock.mockReset();
  readFileMock.mockImplementation((target: string) => {
    if (target === REQUIREMENTS_PATH) return Promise.resolve(REQUIREMENTS_CONTENT);
    return Promise.reject(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
  });
  writeFileMock.mockReset();
  writeFileMock.mockResolvedValue(undefined);
  unlinkMock.mockReset();
  unlinkMock.mockResolvedValue(undefined);
  resolveCliBinaryPathMock.mockReset();
  resolveCliBinaryPathMock.mockResolvedValue(null);
  takenPorts = new Set();
  // Default: spawn returns a healthy-looking child that never exits on its
  // own -- individual tests override this via spawnMock.mockImplementationOnce.
  spawnMock.mockImplementation(() => new FakeChildProcess());
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "ok", name: "marble" }), { status: 200 })));
});

describe("startLocalServer (CLIENT-210)", () => {
  it("spawns uvicorn on the default port and returns a handle once healthy", async () => {
    const { app, plugin } = await bootstrappedApp();

    const progress: string[] = [];
    const result = await startLocalServer(app, plugin, { onProgress: (m) => progress.push(m) });

    expect(result.ok).toBe(true);
    expect(result.handle?.port).toBe(8000);
    expect(result.handle?.apiBaseUrl).toBe("http://127.0.0.1:8000");
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock).toHaveBeenCalledWith(
      VENV_PYTHON,
      ["-m", "uvicorn", "marble_server.app:app", "--host", "127.0.0.1", "--port", "8000"],
      expect.objectContaining({
        cwd: SERVER_SOURCE_DIR,
        env: expect.objectContaining({ DATABASE_URL: `sqlite:///${DB_PATH}`, PYTHONPATH: "src" }),
      }),
    );
    expect(progress.some((m) => m.includes("starting the local server"))).toBe(true);
    expect(progress[progress.length - 1]).toContain("ready");

    // apiBaseUrl already matched the default port -- no settings write needed.
    const settings = await loadSettings(app, plugin);
    expect(settings.apiBaseUrl).toBe("http://127.0.0.1:8000");
  });

  it("does not re-run pip install when requirements.txt is unchanged since the recorded hash (BACKEND-028: no redundant reinstall work)", async () => {
    const { app, plugin } = await bootstrappedApp(); // requirementsHash already matches REQUIREMENTS_CONTENT

    const result = await startLocalServer(app, plugin);

    expect(result.ok).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(1); // uvicorn only
    expect(spawnMock).not.toHaveBeenCalledWith(expect.anything(), expect.arrayContaining(["install"]), expect.anything());
  });

  it("re-installs dependencies before spawning uvicorn when requirements.txt changed since the recorded hash, without a full re-bootstrap (BACKEND-028)", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: "stale-hash-from-before-openai-was-added" });
    spawnMock.mockImplementation((_command: string, args?: string[]) => {
      const child = new FakeChildProcess();
      if (Array.isArray(args) && args.includes("install")) {
        queueMicrotask(() => child.emit("close", 0));
      }
      return child;
    });
    const progress: string[] = [];

    const result = await startLocalServer(app, plugin, { onProgress: (m) => progress.push(m) });

    expect(result.ok).toBe(true);
    expect(spawnMock).toHaveBeenCalledTimes(2); // pip install, then uvicorn -- no venv creation, no alembic
    expect(spawnMock).toHaveBeenNthCalledWith(1, VENV_PYTHON, ["-m", "pip", "install", "-r", REQUIREMENTS_PATH], expect.anything());
    expect(spawnMock).toHaveBeenNthCalledWith(
      2,
      VENV_PYTHON,
      ["-m", "uvicorn", "marble_server.app:app", "--host", "127.0.0.1", "--port", "8000"],
      expect.anything(),
    );
    expect(progress.some((m) => m.includes("updating local server dependencies"))).toBe(true);
    const settings = await loadSettings(app, plugin);
    expect(settings.requirementsHash).toBe(REQUIREMENTS_HASH);
  });

  it("fails without spawning uvicorn, surfacing a readable Notice, when the dependency reinstall itself fails (BACKEND-028)", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: "stale-hash" });
    spawnMock.mockImplementation((_command: string, args?: string[]) => {
      const child = new FakeChildProcess();
      if (Array.isArray(args) && args.includes("install")) {
        queueMicrotask(() => {
          child.stderr.emit("data", Buffer.from("ERROR: no matching distribution found for openai"));
          child.emit("close", 1);
        });
      }
      return child;
    });
    const progress: string[] = [];

    const result = await startLocalServer(app, plugin, { onProgress: (m) => progress.push(m) });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("no matching distribution found for openai");
    expect(progress[progress.length - 1]).toContain("failed to update local server dependencies");
    expect(spawnMock).toHaveBeenCalledTimes(1); // pip install only -- uvicorn never spawned
  });

  it("includes GEMINI_API_KEY in the spawned env when the setting is populated (CLIENT-215)", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, { ...createDefaultSettings(), localServerBootstrapped: true, requirementsHash: REQUIREMENTS_HASH, geminiApiKey: "test-gemini-key" });

    await startLocalServer(app, plugin);

    expect(spawnMock).toHaveBeenCalledWith(
      VENV_PYTHON,
      expect.anything(),
      expect.objectContaining({ env: expect.objectContaining({ GEMINI_API_KEY: "test-gemini-key" }) }),
    );
  });

  it("omits GEMINI_API_KEY from the spawned env when the setting is unset (CLIENT-215)", async () => {
    const { app, plugin } = await bootstrappedApp(); // geminiApiKey defaults to ""

    await startLocalServer(app, plugin);

    const env = spawnMock.mock.calls[0]?.[2]?.env as Record<string, string | undefined>;
    expect("GEMINI_API_KEY" in env).toBe(false);
  });

  it("passes auto-detected claude/codex CLI paths into the spawned env (CLIENT-216)", async () => {
    resolveCliBinaryPathMock.mockImplementation(async (binaryName: string) =>
      binaryName === "claude" ? "/opt/homebrew/bin/claude" : "/opt/homebrew/bin/codex",
    );
    const { app, plugin } = await bootstrappedApp();

    await startLocalServer(app, plugin);

    expect(resolveCliBinaryPathMock).toHaveBeenCalledWith("claude");
    expect(resolveCliBinaryPathMock).toHaveBeenCalledWith("codex");
    expect(spawnMock).toHaveBeenCalledWith(
      VENV_PYTHON,
      expect.anything(),
      expect.objectContaining({
        env: expect.objectContaining({
          MARBLE_CLAUDE_CLI_PATH: "/opt/homebrew/bin/claude",
          MARBLE_CODEX_CLI_PATH: "/opt/homebrew/bin/codex",
        }),
      }),
    );
  });

  it("omits MARBLE_CLAUDE_CLI_PATH/MARBLE_CODEX_CLI_PATH when auto-detection finds nothing (CLIENT-216)", async () => {
    resolveCliBinaryPathMock.mockResolvedValue(null);
    const { app, plugin } = await bootstrappedApp();

    await startLocalServer(app, plugin);

    const env = spawnMock.mock.calls[0]?.[2]?.env as Record<string, string | undefined>;
    expect("MARBLE_CLAUDE_CLI_PATH" in env).toBe(false);
    expect("MARBLE_CODEX_CLI_PATH" in env).toBe(false);
  });

  it("prefers an explicit Settings override over auto-detection for claude/codex CLI paths (CLIENT-216)", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, {
      ...createDefaultSettings(),
      localServerBootstrapped: true,
      requirementsHash: REQUIREMENTS_HASH,
      claudeCliPath: "/custom/path/claude",
      codexCliPath: "/custom/path/codex",
    });

    await startLocalServer(app, plugin);

    // The override always wins -- auto-detection is never even consulted.
    expect(resolveCliBinaryPathMock).not.toHaveBeenCalled();
    expect(spawnMock).toHaveBeenCalledWith(
      VENV_PYTHON,
      expect.anything(),
      expect.objectContaining({
        env: expect.objectContaining({
          MARBLE_CLAUDE_CLI_PATH: "/custom/path/claude",
          MARBLE_CODEX_CLI_PATH: "/custom/path/codex",
        }),
      }),
    );
  });

  it("captures spawned stdout/stderr into the log file under the plugin directory", async () => {
    const { app, plugin } = await bootstrappedApp();
    let child: FakeChildProcess | undefined;
    spawnMock.mockImplementationOnce(() => {
      child = new FakeChildProcess();
      return child;
    });

    const startPromise = startLocalServer(app, plugin);
    // Let the port-availability check's microtasks (node:net mock) resolve
    // and `spawn` actually get called before emitting on its child process.
    await new Promise((resolve) => setTimeout(resolve, 0));
    child?.stdout.emit("data", Buffer.from("INFO: Uvicorn running\n"));
    child?.stderr.emit("data", Buffer.from("WARNING: something\n"));
    await startPromise;

    expect(appendFileMock).toHaveBeenCalledWith(LOG_PATH, "INFO: Uvicorn running\n");
    expect(appendFileMock).toHaveBeenCalledWith(LOG_PATH, "WARNING: something\n");
  });

  it("falls back to the next free port when 8000 is taken, and updates apiBaseUrl to match", async () => {
    takenPorts = new Set([8000]);
    const { app, plugin } = await bootstrappedApp();

    const result = await startLocalServer(app, plugin);

    expect(result.ok).toBe(true);
    expect(result.handle?.port).toBe(8001);
    expect(result.handle?.apiBaseUrl).toBe("http://127.0.0.1:8001");
    expect(spawnMock).toHaveBeenCalledWith(VENV_PYTHON, expect.arrayContaining(["--port", "8001"]), expect.anything());

    const settings = await loadSettings(app, plugin);
    expect(settings.apiBaseUrl).toBe("http://127.0.0.1:8001");
  });

  it("fails fast, without spawning anything, when bootstrap has never succeeded", async () => {
    const { app, plugin } = fakeApp();
    await saveSettings(app, plugin, createDefaultSettings()); // localServerBootstrapped: false

    const result = await startLocalServer(app, plugin);

    expect(result.ok).toBe(false);
    expect(result.error).toContain("Marble: Set up local server");
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("surfaces a readable error when the health check never succeeds within the timeout", async () => {
    const { app, plugin } = await bootstrappedApp();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const progress: string[] = [];
    const result = await startLocalServer(app, plugin, {
      onProgress: (m) => progress.push(m),
      healthCheckTimeoutMs: 50,
      healthCheckIntervalMs: 10,
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("did not become healthy");
    expect(progress[progress.length - 1]).toContain("failed to start");
  });

  it("kills the child it just spawned when the health check times out (reliability audit gap 1b)", async () => {
    let child: FakeChildProcess | undefined;
    spawnMock.mockImplementationOnce(() => {
      child = new FakeChildProcess();
      return child;
    });
    const { app, plugin } = await bootstrappedApp();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const result = await startLocalServer(app, plugin, { healthCheckTimeoutMs: 50, healthCheckIntervalMs: 10 });

    expect(result.ok).toBe(false);
    // `FakeChildProcess.kill()` sets this flag itself -- proof the `catch`
    // block actually called it on the orphaned child before returning.
    expect(child?.killed).toBe(true);
  });

  it("writes a pid file recording the new process's pid and port once healthy", async () => {
    let child: FakeChildProcess | undefined;
    spawnMock.mockImplementationOnce(() => {
      child = new FakeChildProcess();
      Object.assign(child, { pid: 4242 });
      return child;
    });
    const { app, plugin } = await bootstrappedApp();

    const result = await startLocalServer(app, plugin);

    expect(result.ok).toBe(true);
    expect(writeFileMock).toHaveBeenCalledWith(PID_FILE_PATH, JSON.stringify({ pid: 4242, port: 8000 }));
  });

  it("reaps a stale orphan recorded in the pid file from a previous session before spawning a fresh one", async () => {
    readFileMock.mockImplementation((target: string) =>
      target === REQUIREMENTS_PATH ? Promise.resolve(REQUIREMENTS_CONTENT) : Promise.resolve(JSON.stringify({ pid: 9999, port: 8005 })),
    );
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); // "already gone" as soon as SIGTERM lands
    });
    // A fresh `Response` per call, not a single shared instance -- this
    // test's own reconciliation health check (port 8005) and the new spawn's
    // own post-spawn health check (port 8000) each consume a body via
    // `.json()`, and a `Response`'s body can only be read once.
    const fetchMock = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ status: "ok", name: "marble" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { app, plugin } = await bootstrappedApp();

    const result = await startLocalServer(app, plugin);

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("http://127.0.0.1:8005/health");
    expect(killSpy).toHaveBeenCalledWith(9999, "SIGTERM");
    expect(unlinkMock).toHaveBeenCalledWith(PID_FILE_PATH);
    // The stale server's own port (8005) is irrelevant to *this* session's
    // fresh spawn, which always starts probing again from DEFAULT_PORT.
    expect(result.handle?.port).toBe(8000);
  });

  it("does not touch a recorded pid whose port no longer answers as a marble server", async () => {
    readFileMock.mockImplementation((target: string) =>
      target === REQUIREMENTS_PATH ? Promise.resolve(REQUIREMENTS_CONTENT) : Promise.resolve(JSON.stringify({ pid: 9999, port: 8005 })),
    );
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => true);
    // Something else now answers on 8005, or nothing does -- either way, no
    // `name: "marble"` in the response means this pid must not be touched.
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("8005")) return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
        return new Response(JSON.stringify({ status: "ok", name: "marble" }), { status: 200 });
      }),
    );
    const { app, plugin } = await bootstrappedApp();

    await startLocalServer(app, plugin);

    expect(killSpy).not.toHaveBeenCalledWith(9999, expect.anything());
    // The now-meaningless record is still cleared either way.
    expect(unlinkMock).toHaveBeenCalledWith(PID_FILE_PATH);
  });

  it("surfaces a readable error promptly when the process exits before becoming healthy", async () => {
    let child: FakeChildProcess | undefined;
    spawnMock.mockImplementationOnce(() => {
      child = new FakeChildProcess();
      queueMicrotask(() => child?.emit("exit", 1, null));
      return child;
    });
    const { app, plugin } = await bootstrappedApp();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    const result = await startLocalServer(app, plugin, { healthCheckTimeoutMs: 60_000, healthCheckIntervalMs: 10 });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("exited before becoming healthy");
  });

  it("surfaces a readable error when the venv python binary is missing", async () => {
    spawnMock.mockImplementationOnce(() => {
      const child = new FakeChildProcess();
      queueMicrotask(() => child.emit("error", Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" })));
      return child;
    });
    const { app, plugin } = await bootstrappedApp();

    const result = await startLocalServer(app, plugin);

    expect(result.ok).toBe(false);
    expect(result.error).toContain("was not found");
  });
});

describe("stopLocalServer (CLIENT-210)", () => {
  it("sends SIGTERM and resolves once the process has exited", async () => {
    const child = new FakeChildProcess();
    const killSpy = vi.spyOn(child, "kill");

    await stopLocalServer({ childProcess: child as unknown as never, port: 8000, apiBaseUrl: "http://127.0.0.1:8000", logPath: LOG_PATH, pidFilePath: PID_FILE_PATH });

    expect(killSpy).toHaveBeenCalledWith("SIGTERM");
  });

  it("is a no-op when no handle is running", async () => {
    await expect(stopLocalServer(undefined)).resolves.toBeUndefined();
  });

  it("escalates to SIGKILL if the process hasn't exited within the grace window (reliability audit gap 1d)", async () => {
    // A stubborn child that ignores SIGTERM (e.g. an open SSE stream
    // delaying graceful shutdown) but does exit on SIGKILL -- unlike
    // `FakeChildProcess.kill()`, which exits unconditionally on any signal.
    class StubbornChildProcess extends FakeChildProcess {
      kill(signal?: string): boolean {
        this.killed = true;
        if (signal === "SIGKILL") queueMicrotask(() => this.emit("exit", null, signal));
        return true;
      }
    }
    const child = new StubbornChildProcess();
    const killSpy = vi.spyOn(child, "kill");

    await stopLocalServer(
      { childProcess: child as unknown as never, port: 8000, apiBaseUrl: "http://127.0.0.1:8000", logPath: LOG_PATH, pidFilePath: PID_FILE_PATH },
      { killTimeoutMs: 10 },
    );

    expect(killSpy).toHaveBeenNthCalledWith(1, "SIGTERM");
    expect(killSpy).toHaveBeenNthCalledWith(2, "SIGKILL");
    expect(unlinkMock).toHaveBeenCalledWith(PID_FILE_PATH);
  });

  it("deletes the pid file once the process exits from a plain SIGTERM (no escalation needed)", async () => {
    const child = new FakeChildProcess();

    await stopLocalServer({
      childProcess: child as unknown as never,
      port: 8000,
      apiBaseUrl: "http://127.0.0.1:8000",
      logPath: LOG_PATH,
      pidFilePath: PID_FILE_PATH,
    });

    expect(unlinkMock).toHaveBeenCalledWith(PID_FILE_PATH);
  });

  it("is a no-op when the process has already exited", async () => {
    const child = new FakeChildProcess();
    child.exitCode = 0;
    const killSpy = vi.spyOn(child, "kill");

    await stopLocalServer({ childProcess: child as unknown as never, port: 8000, apiBaseUrl: "http://127.0.0.1:8000", logPath: LOG_PATH, pidFilePath: PID_FILE_PATH });

    expect(killSpy).not.toHaveBeenCalled();
  });
});

describe("resolveLocalServerLogPath (CLIENT-210)", () => {
  it("returns the log path under the plugin directory", async () => {
    const { app, plugin } = fakeApp();
    expect(resolveLocalServerLogPath(app, plugin)).toBe(LOG_PATH);
  });

  it("returns null on a platform with no filesystem access (e.g. mobile)", () => {
    const plugin = { manifest: { dir: PLUGIN_DIR } } as unknown as Plugin;
    const app = { vault: { adapter: {} } } as unknown as App;

    expect(resolveLocalServerLogPath(app, plugin)).toBeNull();
  });
});
