// LocalServerManager process-lifecycle half (CLIENT-210, docs/backend/
// LocalHost.md "Automatic (default)" step 2): spawns `uvicorn` against the
// venv/DB that services/localServerBootstrap.ts (CLIENT-209) already set up,
// health-checks it, and stops it cleanly. Bootstrap itself (venv creation,
// pip install, `alembic upgrade head`) is CLIENT-209, not this module --
// `startLocalServer` fails fast if bootstrap has never succeeded rather than
// running it inline.
//
// Only `import type` from "obsidian" (never a value), same isolation
// localServerBootstrap.ts uses so this file stays resolvable under vitest.
import type { App, Plugin } from "obsidian";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFile, readFile, unlink, writeFile } from "node:fs/promises";
import * as net from "node:net";
import { checkHealth } from "../api/client.js";
import { fetchSettings, updateSettings } from "./settingsService.js";
import { resolveLocalServerPaths } from "./localServerPaths.js";
import { resolveCliBinaryPath } from "./cliPathResolver.js";
import { ensureDependenciesUpToDate } from "./localServerBootstrap.js";

const DEFAULT_PORT = 8000;
/** How many ports past `DEFAULT_PORT` to probe before giving up (acceptance:
 * "falls back to the next free port if 8000 is taken"). */
const MAX_PORT_ATTEMPTS = 20;
const HEALTH_CHECK_TIMEOUT_MS = 15_000;
const HEALTH_CHECK_INTERVAL_MS = 300;
/** How long to wait for a SIGTERM'd process to actually exit before
 * escalating to SIGKILL -- both `stopLocalServer`'s own clean-stop path and
 * `reconcileStaleServer`'s cross-session orphan reap (reliability audit
 * 2026-09-08) use this same grace window. */
const KILL_GRACE_MS = 3_000;
const KILL_POLL_INTERVAL_MS = 100;

export interface LocalServerHandle {
  readonly childProcess: ChildProcess;
  readonly port: number;
  readonly apiBaseUrl: string;
  readonly logPath: string;
  readonly pidFilePath: string;
}

export interface StartLocalServerOptions {
  /** Same `Notice`-surfacing contract as localServerBootstrap.ts's
   * `onProgress` -- never a silent multi-second hang (CLAUDE.md/CLIENT-202). */
  onProgress?: (message: string) => void;
  /** Overrides for the health-check poll (default `HEALTH_CHECK_TIMEOUT_MS`/
   * `HEALTH_CHECK_INTERVAL_MS` below) -- exists so tests can exercise the
   * "never becomes healthy" path in milliseconds instead of real seconds,
   * without needing fake timers. */
  healthCheckTimeoutMs?: number;
  healthCheckIntervalMs?: number;
}

export interface StartLocalServerResult {
  ok: boolean;
  /** Set when `ok` is `false` -- readable, safe to show in a `Notice`. */
  error?: string;
  handle?: LocalServerHandle;
}

/** Display-only helper for the Settings tab ("Logs are written to a file
 * under the plugin data directory for troubleshooting", docs/backend/
 * LocalHost.md): resolves the log path without needing a running server.
 * `null` on a platform with no filesystem access (e.g. mobile) instead of
 * throwing -- the Settings tab must still render there. */
export function resolveLocalServerLogPath(app: App, plugin: Plugin): string | null {
  try {
    return resolveLocalServerPaths(app, plugin).logPath;
  } catch {
    return null;
  }
}

function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => tester.close(() => resolve(true)));
    tester.listen(port, "127.0.0.1");
  });
}

/** Probes `startPort`, then `startPort + 1`, ... until a free one is found. */
async function findAvailablePort(startPort: number): Promise<number> {
  for (let attempt = 0; attempt < MAX_PORT_ATTEMPTS; attempt++) {
    const port = startPort + attempt;
    if (await isPortFree(port)) return port;
  }
  throw new Error(`No free port found between ${startPort} and ${startPort + MAX_PORT_ATTEMPTS - 1}.`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Polls GET /health at `apiBaseUrl` until it responds or `timeoutMs`
 * elapses, failing early (instead of waiting out the full timeout) if the
 * child process exits first -- a crash-on-startup should surface promptly,
 * not as a generic "did not become healthy" message. */
async function waitForHealthy(child: ChildProcess, apiBaseUrl: string, timeoutMs: number, intervalMs: number): Promise<void> {
  let earlyExit: string | null = null;
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    earlyExit = `local server process exited before becoming healthy (code ${code ?? "null"}, signal ${signal ?? "null"}) -- see the local server log for details`;
  };
  child.once("exit", onExit);
  try {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (earlyExit) throw new Error(earlyExit);
      try {
        await checkHealth(apiBaseUrl);
        return;
      } catch {
        // Not up yet -- keep polling until the timeout.
      }
      await delay(intervalMs);
    }
    if (earlyExit) throw new Error(earlyExit);
    throw new Error(`local server did not become healthy within ${timeoutMs}ms (GET ${apiBaseUrl}/health never succeeded)`);
  } finally {
    child.off("exit", onExit);
  }
}

/** Appends one chunk to the log file, best-effort -- a logging failure must
 * never take down the server process it's trying to log. */
function appendLog(logPath: string, chunk: string): void {
  void appendFile(logPath, chunk).catch(() => {});
}

interface PidFileContents {
  pid: number;
  port: number;
}

/** `null` covers both "no pid file yet" (first-ever spawn) and "unparseable"
 * (a partial write, or a format from a future plugin version) -- both mean
 * the same thing to a caller: nothing recorded to reconcile against. */
async function readPidFile(pidFilePath: string): Promise<PidFileContents | null> {
  try {
    const parsed = JSON.parse(await readFile(pidFilePath, "utf8")) as Partial<PidFileContents>;
    if (typeof parsed.pid === "number" && typeof parsed.port === "number") {
      return { pid: parsed.pid, port: parsed.port };
    }
    return null;
  } catch {
    return null;
  }
}

/** Best-effort -- a write failure here must not fail the spawn it's
 * recording (the server itself is already up by the time this is called). */
async function writePidFile(pidFilePath: string, contents: PidFileContents): Promise<void> {
  try {
    await writeFile(pidFilePath, JSON.stringify(contents));
  } catch {
    // Nothing to reap next time if this failed -- acceptable degradation.
  }
}

/** Best-effort -- already-gone is the common, expected case (a fresh
 * install, or `reconcileStaleServer` having just cleaned it up itself). */
async function deletePidFile(pidFilePath: string): Promise<void> {
  try {
    await unlink(pidFilePath);
  } catch {
    // Already gone -- fine.
  }
}

function isPidAlive(pid: number): boolean {
  try {
    // Signal `0` sends nothing -- Node's own documented way to test whether
    // a pid exists (and this process has permission to signal it) without
    // actually affecting it.
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Sends `signal` to a raw OS pid recorded from a *previous* plugin session
 * (its `ChildProcess` object, if it ever existed in this process at all,
 * is long gone) -- missing process (ESRCH) is the common "already exited"
 * case, not an error worth surfacing. */
function killPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone, or never existed -- nothing to do.
  }
}

/** Sends SIGTERM to `pid`, waits up to `KILL_GRACE_MS` polling for it to
 * actually exit, then escalates to SIGKILL if it's still alive -- shared by
 * `reconcileStaleServer` (a raw pid from a previous session) and
 * `stopLocalServer` (this session's own tracked `ChildProcess`, via its own
 * `pid`) so both give a graceful-shutdown window the same way. */
async function killPidWithEscalation(pid: number): Promise<void> {
  killPid(pid, "SIGTERM");
  const deadline = Date.now() + KILL_GRACE_MS;
  while (Date.now() < deadline && isPidAlive(pid)) {
    await delay(KILL_POLL_INTERVAL_MS);
  }
  if (isPidAlive(pid)) killPid(pid, "SIGKILL");
}

/** Reliability audit 2026-09-08 (live evidence: 20 orphaned `uvicorn`
 * processes accumulated across one week of dev sessions, ports 8000-8019):
 * an Obsidian crash or force-quit skips `onunload`'s `stopLocalServer` call
 * entirely, leaving that session's spawned server running forever with
 * nothing left in *this* process to reference or stop it. Worse than mere
 * port clutter: `ensureLocalServerRunning`'s own health check treats
 * anything answering `apiBaseUrl` as "the server is fine," so a stale orphan
 * still running last week's code can silently keep serving requests after a
 * real fix ships, making the fix look like it "didn't take."
 *
 * Called once at the top of `startLocalServer`, before probing for a free
 * port -- health-checks whatever `{pid, port}` the pid file recorded (not
 * just the pid alone) and requires the response's `name === "marble"` (the
 * same field this same audit added to `/health`) before touching anything,
 * so a port that's since been reused by an unrelated process is never
 * killed. The pid file is removed unconditionally afterward: either the
 * recorded server just got reaped, or nothing answered that port at all
 * (already gone some other way) -- both leave nothing worth keeping. */
async function reconcileStaleServer(pidFilePath: string): Promise<void> {
  const recorded = await readPidFile(pidFilePath);
  if (recorded) {
    try {
      const health = await checkHealth(`http://127.0.0.1:${recorded.port}`);
      if (health.name === "marble") {
        await killPidWithEscalation(recorded.pid);
      }
    } catch {
      // Nothing answering that port -- already gone, nothing to reap.
    }
  }
  await deletePidFile(pidFilePath);
}

/**
 * Spawns `uvicorn` against the venv/DB `bootstrapLocalServer` (CLIENT-209)
 * already set up, on `127.0.0.1:8000` or the next free port, health-checks
 * it, and (on success) points `apiBaseUrl` at wherever it actually ended up
 * listening. Fails fast -- without spawning anything -- if bootstrap has
 * never succeeded (`settings.localServerBootstrapped`).
 */
export async function startLocalServer(
  app: App,
  plugin: Plugin,
  options: StartLocalServerOptions = {},
): Promise<StartLocalServerResult> {
  const notify = options.onProgress ?? ((): void => {});
  // Hoisted so the `catch` below can clean up a child this same call already
  // spawned (reliability audit 2026-09-08, gap 1b: a failed health check or
  // spawn-error previously left the child running, unreferenced, forever --
  // every one of those was a silent contributor to the same orphan
  // accumulation `reconcileStaleServer` exists to reap cross-session).
  let childProcess: ChildProcess | undefined;
  try {
    const settings = await fetchSettings(app, plugin);
    if (!settings.localServerBootstrapped) {
      throw new Error('the local server has not been set up yet -- run "Marble: Set up local server" first.');
    }

    const { serverSourceDir, venvPython, dbPath, embeddingCacheDir, logPath, pidFilePath } = resolveLocalServerPaths(app, plugin);

    // BACKEND-028: a plugin update that changed the bundled
    // requirements.txt since this install's last successful bootstrap gets
    // picked up here -- a `pip install` re-run, not a full re-bootstrap --
    // before uvicorn is spawned against a venv that might otherwise be
    // missing a dependency it now imports (e.g. BACKEND-025's `openai`,
    // which crash-looped an already-bootstrapped install). Returns (rather
    // than throwing into the generic catch below) so its own Notice is the
    // only one shown, instead of being wrapped in a second "failed to start
    // the local server --" prefix.
    const depsResult = await ensureDependenciesUpToDate(app, plugin, { onProgress: notify });
    if (!depsResult.ok) {
      return { ok: false, error: depsResult.error };
    }

    await reconcileStaleServer(pidFilePath);

    notify("Marble: starting the local server...");
    const port = await findAvailablePort(DEFAULT_PORT);
    const apiBaseUrl = `http://127.0.0.1:${port}`;

    // Embeddings are Gemini-only regardless of the chosen chat provider
    // (docs/backend/RAG.md) -- embedding.py/llm_provider.py both read
    // GEMINI_API_KEY from os.environ, so it must reach the spawned uvicorn's
    // env whenever the user has set it (CLIENT-215). Omitted entirely (not
    // sent as an empty string) when unset, so the server's own "unset" check
    // behaves exactly as it did before this field existed.
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATABASE_URL: `sqlite:///${dbPath}`,
      PYTHONPATH: "src",
      // BACKEND-029: `embedding.py`'s zero-key local model downloads its
      // weights here once and loads from here on every start after --
      // always set (not conditioned on which/whether a vendor key is also
      // configured) so the cache stays populated even if a vendor key is
      // later removed and retrieval falls back to it.
      MARBLE_LOCAL_EMBEDDING_CACHE_DIR: embeddingCacheDir,
    };
    if (settings.geminiApiKey) {
      env.GEMINI_API_KEY = settings.geminiApiKey;
    }

    // claude/codex CLI binary paths (CLIENT-216, docs/backend/AI.md:
    // "_claude_cli_configured/_codex_cli_configured ... locate the binary via
    // shutil.which, which searches the server process's own PATH -- a
    // GUI-launched server ... may not inherit the same PATH a manual `which
    // claude` would see"). An explicit Settings override always wins;
    // otherwise auto-detect, since Obsidian's own GUI-launch PATH commonly
    // lacks a Homebrew/nvm-installed binary. Omitted entirely (not sent as
    // an empty string) when neither yields a path, so the server's own
    // by-name `PATH` lookup applies unchanged.
    const claudeCliPath = settings.claudeCliPath || (await resolveCliBinaryPath("claude"));
    if (claudeCliPath) {
      env.MARBLE_CLAUDE_CLI_PATH = claudeCliPath;
    }
    const codexCliPath = settings.codexCliPath || (await resolveCliBinaryPath("codex"));
    if (codexCliPath) {
      env.MARBLE_CODEX_CLI_PATH = codexCliPath;
    }

    // A `const` alias of the just-spawned process -- TypeScript can narrow
    // this to non-`undefined` for the rest of the `try` block, unlike the
    // outer hoisted `let childProcess` (assigned just below), which the
    // `catch` block below also needs to reference and so can't itself be a
    // `const` scoped only to this block.
    const spawnedProcess = spawn(venvPython, ["-m", "uvicorn", "marble_server.app:app", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: serverSourceDir,
      env,
    });
    childProcess = spawnedProcess;
    spawnedProcess.stdout?.on("data", (chunk: Buffer) => appendLog(logPath, chunk.toString()));
    spawnedProcess.stderr?.on("data", (chunk: Buffer) => appendLog(logPath, chunk.toString()));
    // A spawn-level failure (e.g. the venv python binary is missing) shows up
    // as an "error" event, not a "close" -- surfaced the same readable way a
    // failed health check is, never an uncaught rejection or silent hang.
    const spawnError = new Promise<never>((_, reject) => {
      spawnedProcess.once("error", (error: NodeJS.ErrnoException) => {
        reject(new Error(error.code === "ENOENT" ? `"${venvPython}" was not found -- try running "Marble: Set up local server" again.` : error.message));
      });
    });

    const timeoutMs = options.healthCheckTimeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
    const intervalMs = options.healthCheckIntervalMs ?? HEALTH_CHECK_INTERVAL_MS;
    await Promise.race([waitForHealthy(spawnedProcess, apiBaseUrl, timeoutMs, intervalMs), spawnError]);

    if (apiBaseUrl !== settings.apiBaseUrl) {
      await updateSettings(app, plugin, { apiBaseUrl });
    }
    // Recorded *after* the health check passes -- a pid file pointing at a
    // process that never actually became a real Marble server would make
    // `reconcileStaleServer`'s next-session health check correctly find
    // nothing (or something unrelated) at that port anyway, but there's no
    // reason to write it before it's true.
    if (spawnedProcess.pid !== undefined) {
      await writePidFile(pidFilePath, { pid: spawnedProcess.pid, port });
    }

    notify(`Marble: local server is ready at ${apiBaseUrl}.`);
    return { ok: true, handle: { childProcess: spawnedProcess, port, apiBaseUrl, logPath, pidFilePath } };
  } catch (error) {
    // Gap 1b (reliability audit 2026-09-08): a health-check timeout or
    // spawn-error must not leave this call's own child running, unreferenced
    // -- kill it the same way `stopLocalServer` would, rather than trusting
    // the *next* `startLocalServer` call's `reconcileStaleServer` to notice
    // (which it can't anyway, since this failed attempt never got far enough
    // to write a pid file for it).
    if (childProcess && childProcess.exitCode === null && !childProcess.killed) {
      childProcess.kill("SIGTERM");
    }
    const message = error instanceof Error ? error.message : String(error);
    notify(`Marble: failed to start the local server -- ${message}`);
    return { ok: false, error: message };
  }
}

export interface StopLocalServerOptions {
  /** Overrides `KILL_GRACE_MS` -- exists so tests can exercise the SIGKILL-
   * escalation path in milliseconds instead of real seconds. */
  killTimeoutMs?: number;
}

/** Stops a running local server cleanly (SIGTERM, matching plugin-unload's
 * "no orphaned process" acceptance), escalating to SIGKILL if it hasn't
 * exited within `killTimeoutMs` (reliability audit 2026-09-08, gap 1d: a
 * uvicorn process with an open SSE stream can delay graceful shutdown past
 * any reasonable wait, and the prior version of this function awaited exit
 * indefinitely -- since `onunload`'s own call site is fire-and-forget, a
 * hang here was invisible, just another silent contributor to orphan
 * accumulation). A no-op if `handle` is undefined or the process has already
 * exited. Resolves once the process has actually exited (or immediately, if
 * it was never running) so a caller awaiting this during `onunload` never
 * leaves a race between "unload returned" and "process actually gone". */
export function stopLocalServer(handle: LocalServerHandle | undefined, options: StopLocalServerOptions = {}): Promise<void> {
  if (!handle) return Promise.resolve();
  if (handle.childProcess.exitCode !== null || handle.childProcess.killed) {
    return deletePidFile(handle.pidFilePath);
  }
  const killTimeoutMs = options.killTimeoutMs ?? KILL_GRACE_MS;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      void deletePidFile(handle.pidFilePath).then(resolve);
    };
    handle.childProcess.once("exit", finish);
    handle.childProcess.kill("SIGTERM");
    setTimeout(() => {
      // `settled` (only ever set by the "exit" listener above) is the sole
      // signal that matters here -- `childProcess.killed` is *not*: Node
      // sets it true as soon as `.kill()` is called at all, regardless of
      // whether the process actually exited, so checking it here (a prior
      // version of this function did) always reads `true` by this point
      // and skips escalation, indefinitely, since a SIGTERM `.kill()` call
      // three lines up already ran.
      if (!settled) handle.childProcess.kill("SIGKILL");
    }, killTimeoutMs);
  });
}
