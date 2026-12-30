// LocalServerManager bootstrap half (CLIENT-209, docs/backend/LocalHost.md
// "Automatic (default)"): creates a venv under the plugin's data directory,
// installs apps/server's dependencies into it, and runs `alembic upgrade
// head` against a plugin-owned SQLite database -- the self-contained
// replacement for the manual `bash scripts/setup-local-server.sh` path.
// Process lifecycle (spawning/stopping uvicorn itself) is CLIENT-210, not
// this module.
//
// Only `import type` from "obsidian" (never a value) so this file stays
// resolvable under vitest ("obsidian" ships types only, see view/notice.ts)
// -- `node:child_process`/`node:fs`/`node:path` are real Node builtins and
// need no such isolation, so they're imported directly and mocked in tests
// (this task's own acceptance: "mocked child_process").
import type { App, Plugin } from "obsidian";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as path from "node:path";
import { fetchSettings, updateSettings } from "./settingsService.js";
import { pathExists, resolveLocalServerPaths } from "./localServerPaths.js";
import { downloadServerAssets } from "./serverAssetsDownloader.js";

export interface LocalServerBootstrapOptions {
  /** Called with a short human-readable status after each step starts, so a
   * caller can surface it via `Notice` (CLAUDE.md/CLIENT-202 precedent:
   * never a silent multi-second hang). */
  onProgress?: (message: string) => void;
}

export interface LocalServerBootstrapResult {
  ok: boolean;
  /** Set when `ok` is `false` -- a readable message, never a raw stack
   * trace, safe to show directly in a `Notice`. */
  error?: string;
  /** Absolute path to the SQLite file the migrations just ran against. */
  dbPath: string;
}

/** Runs one command to completion, rejecting with a message that's safe to
 * show verbatim in a `Notice` -- a missing executable (`ENOENT`) gets a
 * plain-English explanation instead of a raw Node error code, and a
 * non-zero exit carries the process's own stderr so e.g. a real pip/alembic
 * failure is diagnosable instead of just "exited with code 1". */
function runCommand(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        reject(new Error(`"${command}" was not found -- is it installed and on your PATH?`));
      } else {
        reject(error);
      }
    });
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        const detail = stderr.trim();
        reject(new Error(`"${command} ${args.join(" ")}" exited with code ${code}${detail ? `:\n${detail}` : ""}`));
      }
    });
  });
}

/** A candidate interpreter invocation -- `command` is what gets spawned,
 * `versionArgs` are extra args that must precede whatever the caller
 * appends afterward (e.g. `-m venv ...`). Plain binary names (macOS/Linux)
 * have no prefix; Windows's `py` launcher needs `-3.11` etc. ahead of the
 * real arguments to pick a specific interpreter. */
interface PythonCandidate {
  command: string;
  versionArgs: string[];
}

/** Candidates to probe, newest first. `python3` alone resolves to whatever
 * a machine's PATH puts first, which on many real Macs (confirmed live,
 * 2026-08-31: a stock macOS install's `/usr/bin/python3`) is a years-old
 * Python 3.9 even when a newer interpreter is also installed (e.g. via
 * Homebrew) further down PATH. `apps/server`'s own source uses PEP 604
 * `X | None` union syntax without `from __future__ import annotations`
 * (url_parsing.py, among others) -- a real syntax/runtime requirement of
 * Python 3.10+, not just the "3.11+" docs/backend/LocalHost.md states as a
 * recommended floor.
 *
 * Windows candidates use the `py` launcher (installed on PATH by the
 * official python.org installer by default, unlike a bare `python3.11.exe`
 * naming scheme which doesn't exist on Windows) with an explicit version
 * flag first, newest first, then bare `py`/`python` as a last resort --
 * mirrors the Mac/Linux "probe several, pick the newest that's new enough"
 * strategy instead of the previous blind `return "python"` with zero
 * version check, which gave a confusing low-level spawn/ENOENT failure deep
 * in `pip install` instead of this function's actionable error whenever a
 * machine had no Python at all (not uncommon on a clean Windows install) or
 * only the Microsoft Store's placeholder `python.exe` stub.
 *
 * A function (not a module-level constant) so it reads `process.platform`
 * fresh on every call -- lets tests flip platforms between cases without
 * needing a module reset. */
function pythonCandidates(): PythonCandidate[] {
  return process.platform === "win32"
    ? [
        { command: "py", versionArgs: ["-3.13"] },
        { command: "py", versionArgs: ["-3.12"] },
        { command: "py", versionArgs: ["-3.11"] },
        { command: "py", versionArgs: ["-3.10"] },
        { command: "py", versionArgs: [] },
        { command: "python", versionArgs: [] },
      ]
    : [
        { command: "python3.13", versionArgs: [] },
        { command: "python3.12", versionArgs: [] },
        { command: "python3.11", versionArgs: [] },
        { command: "python3.10", versionArgs: [] },
        { command: "python3", versionArgs: [] },
      ];
}
const MINIMUM_PYTHON_MINOR = 10;

/** Runs `candidate --version` (with `versionArgs` spliced in ahead of it,
 * for the Windows `py -3.11 --version` shape) and returns its parsed
 * `[major, minor]`, or `null` if the binary doesn't exist on PATH, the
 * requested version isn't installed under `py`, or its output doesn't
 * parse -- all three are simply "not a candidate," never a thrown error (a
 * missing `python3.12`/`py -3.12` on a machine that only has `python3`/
 * `py -3.11` is the normal case, not a failure). */
function probePythonVersion(candidate: PythonCandidate): Promise<[number, number] | null> {
  return new Promise((resolve) => {
    const child = spawn(candidate.command, [...candidate.versionArgs, "--version"]);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      if (code !== 0) return resolve(null);
      const match = /Python (\d+)\.(\d+)/.exec(output);
      if (!match) return resolve(null);
      resolve([Number(match[1]), Number(match[2])]);
    });
  });
}

/** Picks the newest available Python 3.10+ interpreter on PATH -- see
 * `pythonCandidates`'s own comment for why a single bare binary name isn't
 * reliable on either platform. Returns the command plus any version-
 * selecting prefix args the caller must splice in ahead of its own args
 * (empty on macOS/Linux; `["-3.11"]` etc. for Windows's `py` launcher).
 * Throws a specific, actionable error (surfaced verbatim in a Notice) if
 * every candidate is either missing or too old, rather than letting a
 * stale/absent Python silently create a venv that only fails much later,
 * deep inside `pip install`/`alembic upgrade head`/a runtime import error
 * that reads like an unrelated dependency problem. */
async function findSuitablePythonBin(): Promise<PythonCandidate> {
  const tooOld: Array<{ candidate: PythonCandidate; version: [number, number] }> = [];
  for (const candidate of pythonCandidates()) {
    const version = await probePythonVersion(candidate);
    if (!version) continue;
    if (version[0] === 3 && version[1] >= MINIMUM_PYTHON_MINOR) return candidate;
    tooOld.push({ candidate, version });
  }
  const describe = ({ command, versionArgs }: PythonCandidate): string => [command, ...versionArgs].join(" ");
  const seenVersions = tooOld.map(({ candidate, version }) => `${describe(candidate)} (${version[0]}.${version[1]})`).join(", ");
  throw new Error(
    tooOld.length > 0
      ? `no Python 3.${MINIMUM_PYTHON_MINOR}+ interpreter found on PATH -- found only ${seenVersions}. Install a newer Python (e.g. via python.org or Homebrew) and make sure it's on PATH.`
      : "no Python interpreter found on PATH at all -- install Python 3.11+ and make sure it's on PATH.",
  );
}

/** SHA-256 hex digest of the bundled `requirements.txt`'s current contents
 * (BACKEND-028) -- the drift signal `ensureDependenciesUpToDate` compares
 * against `settings.requirementsHash` to decide whether a `pip install`
 * re-run is needed, and that `bootstrapLocalServer` records after every
 * successful install so a from-scratch bootstrap starts already in sync. */
async function computeRequirementsHash(serverSourceDir: string): Promise<string> {
  const contents = await readFile(path.join(serverSourceDir, "requirements.txt"), "utf8");
  return createHash("sha256").update(contents).digest("hex");
}

/**
 * Bootstraps (or re-bootstraps -- safe to re-run, matching setup-local-
 * server.sh's own guarantee) the plugin-managed local backend: creates a
 * venv under the plugin's data directory if one doesn't already exist,
 * (re-)installs the bundled `apps/server` requirements into it (a no-op
 * step if nothing changed), then runs `alembic upgrade head` against
 * `sqlite:///<plugin-data-dir>/marble.db` (BACKEND-024 makes this path
 * fully supported). `apps/server`'s `requirements.txt`/`alembic.ini`/
 * `migrations/`/`src/` ship as a sibling `server/` folder next to `main.js`
 * (esbuild.config.mjs, the same build-time asset-copy convention as
 * `sql-wasm.wasm`/`styles.css`) -- migrations/env.py's own
 * `sys.path.insert(0, "../src")` needs the real `marble_server` package on
 * disk, not just the requirements list. An install via Obsidian's own
 * Community Plugins browser never gets that sibling folder (it only
 * downloads main.js/manifest.json/styles.css) -- `serverAssetsDownloader.ts`
 * is the one-time fallback that fetches it from this version's GitHub
 * Release instead, verified by checksum before anything is extracted.
 */
export async function bootstrapLocalServer(
  app: App,
  plugin: Plugin,
  options: LocalServerBootstrapOptions = {},
): Promise<LocalServerBootstrapResult> {
  const notify = options.onProgress ?? ((): void => {});
  // Resolved inside the `try` (not before it) since `absolutePluginDir` can
  // itself throw (e.g. no desktop filesystem adapter) -- that failure must
  // surface through the same readable-error return path as every other
  // step, not as an uncaught rejection.
  let dbPath = "";
  try {
    const {
      serverSourceDir,
      venvDir,
      venvPython,
      dbPath: resolvedDbPath,
      embeddingCacheDir,
    } = resolveLocalServerPaths(app, plugin);
    dbPath = resolvedDbPath;

    if (!(await pathExists(path.join(serverSourceDir, "requirements.txt")))) {
      // Normal for a Community Plugins-browser install (BACKEND-032): that
      // installer only places main.js/manifest.json/styles.css, never the
      // sibling `server/` folder a dev/manual install gets from
      // esbuild.config.mjs's own copy step. Fetch it from this version's
      // GitHub Release before giving up.
      notify("Marble: bundled server assets not found locally -- downloading them now...");
      const download = await downloadServerAssets(plugin.manifest, serverSourceDir, { onProgress: notify });
      if (!download.ok || !(await pathExists(path.join(serverSourceDir, "requirements.txt")))) {
        throw new Error(
          `Bundled server source is missing (expected ${serverSourceDir}) and the first-run download did not recover it${download.error ? `: ${download.error}` : ""} -- reinstall the Marble plugin.`,
        );
      }
    }

    if (!(await pathExists(path.join(venvDir, "pyvenv.cfg")))) {
      notify("Marble: looking for a suitable Python interpreter...");
      const pythonBin = await findSuitablePythonBin();
      notify("Marble: creating a local Python environment...");
      await runCommand(pythonBin.command, [...pythonBin.versionArgs, "-m", "venv", venvDir]);
    }

    notify("Marble: installing local server dependencies (this can take a minute)...");
    await runCommand(venvPython, ["-m", "pip", "install", "-r", path.join(serverSourceDir, "requirements.txt")]);
    const requirementsHash = await computeRequirementsHash(serverSourceDir);

    notify("Marble: setting up the local database...");
    await runCommand(venvPython, ["-m", "alembic", "upgrade", "head"], {
      cwd: serverSourceDir,
      env: { ...process.env, DATABASE_URL: `sqlite:///${dbPath}` },
    });

    // BACKEND-029: pre-warm the zero-key local embedding model (fastembed)
    // right here, during setup -- not lazily on the first real AI request --
    // so its one-time ~220MB download gets the same up-front, visible
    // Notice as every other bootstrap step instead of silently stalling a
    // user's first source upload/chat with no explanation. Downloaded
    // unconditionally, the same "install everything, simplicity over
    // conditional footprint" precedent this bootstrap already applies to
    // every vendor SDK in requirements.txt regardless of which provider a
    // given install ends up using -- so the zero-key fallback is always
    // ready even for a vendor-key user who later removes their key.
    // Best-effort: a failure here (offline on first-ever setup, unsupported
    // platform) must not fail the whole bootstrap -- Canvas/FSRS still need
    // to work, and the model can still be retried lazily on first real use
    // (`embedding.py`'s own `EmbeddingError` handling degrades to
    // BACKEND-026's lexical fallback rather than failing closed).
    try {
      notify("Marble: downloading the local embedding model (one-time, can take a minute)...");
      await runCommand(
        venvPython,
        ["-c", "from marble_server.embedding import build_local_embedding_client; build_local_embedding_client()"],
        {
          cwd: serverSourceDir,
          env: { ...process.env, PYTHONPATH: "src", MARBLE_LOCAL_EMBEDDING_CACHE_DIR: embeddingCacheDir },
        },
      );
      notify("Marble: local embedding model ready.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      notify(`Marble: local embedding model download failed -- semantic search will use a basic fallback until this succeeds (${message}).`);
    }

    await updateSettings(app, plugin, { localServerBootstrapped: true, requirementsHash });
    notify("Marble: local server is ready.");
    return { ok: true, dbPath };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify(`Marble: local server setup failed -- ${message}`);
    return { ok: false, error: message, dbPath };
  }
}

export interface EnsureDependenciesUpToDateResult {
  ok: boolean;
  /** `true` only when a mismatch was actually found and `pip install` ran --
   * lets a caller (or a test) distinguish "already up to date" from "just
   * reinstalled" without inspecting Notice text. */
  reinstalled: boolean;
  /** Set when `ok` is `false` -- a readable message, safe to show verbatim
   * in a `Notice` (same contract as `LocalServerBootstrapResult.error`). */
  error?: string;
}

/**
 * The venv-drift half of BACKEND-028: compares the bundled
 * `requirements.txt`'s current hash against `settings.requirementsHash`
 * (last set by a successful `bootstrapLocalServer` or by this function
 * itself) and, on a mismatch, re-runs `pip install` alone -- no venv
 * recreation, no `alembic upgrade head` -- so a plugin update that changes a
 * Python dependency (e.g. BACKEND-025 adding `openai`) gets picked up on the
 * next local-server start without a full re-bootstrap. Called from
 * `localServerManager.ts`'s `startLocalServer`, which already gates on
 * `settings.localServerBootstrapped` being `true` -- this function assumes a
 * venv already exists and does not check for one itself.
 */
export async function ensureDependenciesUpToDate(
  app: App,
  plugin: Plugin,
  options: LocalServerBootstrapOptions = {},
): Promise<EnsureDependenciesUpToDateResult> {
  const notify = options.onProgress ?? ((): void => {});
  try {
    const { serverSourceDir, venvPython } = resolveLocalServerPaths(app, plugin);
    const settings = await fetchSettings(app, plugin);
    const currentHash = await computeRequirementsHash(serverSourceDir);
    if (currentHash === settings.requirementsHash) {
      return { ok: true, reinstalled: false };
    }
    notify("Marble: updating local server dependencies (this can take a minute)...");
    await runCommand(venvPython, ["-m", "pip", "install", "-r", path.join(serverSourceDir, "requirements.txt")]);
    await updateSettings(app, plugin, { requirementsHash: currentHash });
    notify("Marble: local server dependencies are up to date.");
    return { ok: true, reinstalled: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify(`Marble: failed to update local server dependencies -- ${message}`);
    return { ok: false, reinstalled: false, error: message };
  }
}
