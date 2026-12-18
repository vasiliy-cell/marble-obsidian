// Resolves the claude/codex CLI binary's absolute path so services/
// localServerManager.ts can pass it to the spawned uvicorn as
// MARBLE_CLAUDE_CLI_PATH/MARBLE_CODEX_CLI_PATH (CLIENT-216, docs/backend/
// AI.md: "_claude_cli_configured/_codex_cli_configured ... locate the binary
// via shutil.which, which searches the server process's own PATH -- a
// GUI-launched server ... may not inherit the same PATH a manual `which
// claude` would see"). This is the plugin-side half of that fix: find the
// binary despite Obsidian's own possibly-bare GUI PATH, so the override env
// var actually gets set instead of relying on the user to discover and paste
// in a path themselves.
import { access, constants as fsConstants } from "node:fs/promises";
import { execFile } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

/** Explicit callback-to-Promise wrapper rather than `util.promisify(execFile)`
 * -- Node's real `execFile` resolves a promisified call to `{ stdout,
 * stderr }` only via its own `util.promisify.custom` symbol, which a plain
 * mocked module (as used in this file's own tests) doesn't carry; generic
 * `promisify` would then silently collapse a 2-value callback to just its
 * first argument instead. Wrapping by hand keeps this file's behavior
 * identical whether `execFile` is the real one or a test double. */
function execFileAsync(command: string, args: string[]): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    execFile(command, args, (error, stdout) => {
      if (error) reject(error);
      else resolve({ stdout: stdout.toString() });
    });
  });
}

/** Directories a CLI installed via Homebrew, npm, or a user-local install
 * commonly lands in, none of which are guaranteed to be on a GUI app's own
 * default PATH (docs/backend/AI.md's own examples: "/opt/homebrew/bin or
 * ~/.local/bin"). Checked before shelling out, since a direct file check is
 * far cheaper than spawning a login shell. */
function commonInstallDirs(): string[] {
  const home = os.homedir();
  return ["/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".local", "bin"), path.join(home, ".npm-global", "bin")];
}

async function isExecutableFile(candidate: string): Promise<boolean> {
  try {
    await access(candidate, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Asks the user's own login shell for its resolved PATH, which -- unlike
 * Obsidian's own bare GUI-launch PATH -- typically includes whatever a
 * .zshrc/.bash_profile adds (nvm, Homebrew, a custom install dir). Never
 * throws; resolves to `null` on any failure ($SHELL unset and no /bin/zsh
 * fallback works, binary not found, the shell itself missing). */
async function resolveViaLoginShell(binaryName: string): Promise<string | null> {
  const shell = process.env.SHELL || "/bin/zsh";
  try {
    const { stdout } = await execFileAsync(shell, ["-lc", `command -v ${binaryName}`]);
    const resolved = stdout.trim().split("\n")[0]?.trim();
    return resolved || null;
  } catch {
    return null;
  }
}

/**
 * Resolves an absolute path to `binaryName` ("claude" | "codex") without
 * relying solely on whatever bare PATH Obsidian's own process inherited
 * (this task's own live-testing repro; docs/backend/AI.md). Checks common
 * install locations first (fast, no subprocess), then falls back to a
 * login-shell PATH lookup. Returns `null` if nothing is found -- callers
 * fall back to the server's own by-name lookup (`_claude_cli_configured`/
 * `_codex_cli_configured`), unchanged.
 */
export async function resolveCliBinaryPath(binaryName: "claude" | "codex"): Promise<string | null> {
  for (const dir of commonInstallDirs()) {
    const candidate = path.join(dir, binaryName);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return resolveViaLoginShell(binaryName);
}
