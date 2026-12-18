// system_prompt.md persistence (docs/storage/Storage.md, "system_prompt.md":
// "The user's custom prompt only. The default base prompt is bundled with
// the app; the final prompt is Base + User Overrides (backend/AI.md). The
// prompt belongs to the user; the server never permanently modifies it.").
// Plain text, not JSON -- mirrors storage/settings.ts's use of Obsidian's
// official plugin storage APIs (never a hardcoded path), but has no schema
// to merge on load/save since it's a single opaque string.
import type { App, Plugin } from "obsidian";

const SYSTEM_PROMPT_FILENAME = "system_prompt.md";

/** Seeds a fresh install's override field with real, immediately-editable
 * text instead of an empty box a placeholder only described by example
 * (docs/storage/Storage.md, "system_prompt.md", project-owner decision
 * 2026-07-25: live testing found the placeholder-as-example pattern read as
 * if the field already held real, active instructions when it didn't — an
 * empty field with a gray "e.g." hint is too easy to mistake for content
 * that's actually influencing generation). The user is free to edit or
 * clear it like any other override; this only supplies the starting text a
 * brand-new `system_prompt.md` doesn't have yet. */
export const DEFAULT_SYSTEM_PROMPT_OVERRIDE =
  "Cards are used for spaced repetition: write Front as a detailed explanation of the concept, and Back as a short question that tests recall of it.";

function requireManifestDir(plugin: Plugin): string {
  const dir = plugin.manifest.dir;
  if (!dir) {
    throw new Error("Plugin manifest has no storage directory (plugin not installed in a vault).");
  }
  return dir;
}

function systemPromptPath(dir: string): string {
  return `${dir}/${SYSTEM_PROMPT_FILENAME}`.replace(/\/+/g, "/");
}

/** Loads the user's system prompt override, seeding fresh installs with
 * `DEFAULT_SYSTEM_PROMPT_OVERRIDE` when system_prompt.md doesn't exist yet
 * (project-owner decision 2026-07-25) rather than an empty string — the
 * user can still clear it to opt back out to "Base System Prompt alone"
 * (docs/backend/AI.md: "Final prompt = Base + User Overrides"). */
export async function loadSystemPromptOverride(app: App, plugin: Plugin): Promise<string> {
  const path = systemPromptPath(requireManifestDir(plugin));
  if (!(await app.vault.adapter.exists(path))) {
    return DEFAULT_SYSTEM_PROMPT_OVERRIDE;
  }
  return app.vault.adapter.read(path);
}

/** Persists the user's system prompt override verbatim. */
export async function saveSystemPromptOverride(app: App, plugin: Plugin, override: string): Promise<void> {
  const path = systemPromptPath(requireManifestDir(plugin));
  await app.vault.adapter.write(path, override);
}
