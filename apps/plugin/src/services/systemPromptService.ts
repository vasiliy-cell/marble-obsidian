// Thin pass-through over storage/systemPrompt.ts (docs/client/Client.md:
// "Never calls SQLite or the backend directly; everything goes through
// services") -- the sanctioned way to read/write the user's system_prompt.md
// override, mirroring services/settingsService.ts for settings.json. Also
// the sanctioned way to fetch the app's own read-only Base System Prompt
// from the backend (CLIENT-155).
import type { App, Plugin } from "obsidian";
import { getBaseSystemPrompts } from "../api/client.js";
import { loadSettings } from "../storage/settings.js";
import { loadSystemPromptOverride, saveSystemPromptOverride } from "../storage/systemPrompt.js";

/** The request-body field name every `/ai/*` request carries the user's
 * override under (`ai_router.py`'s `GenerateRequest`/`ChatRequest`/
 * `ExplainRequest`, each `systemPromptOverride: str = ""`), so any future
 * caller building a request body (docs/client/Chat.md's message composer,
 * still unbuilt) attaches it under the exact key the backend reads. */
export const SYSTEM_PROMPT_OVERRIDE_FIELD = "systemPromptOverride";

export async function fetchSystemPromptOverride(app: App, plugin: Plugin): Promise<string> {
  return loadSystemPromptOverride(app, plugin);
}

export async function updateSystemPromptOverride(app: App, plugin: Plugin, override: string): Promise<void> {
  await saveSystemPromptOverride(app, plugin, override);
}

/** Fetch the app's current Base System Prompt for everyday chat use
 * (CLIENT-155, docs/storage/Storage.md's system_prompt.md: "shows the app's
 * own current Base System Prompt directly above the override field,
 * read-only"). Of the three mode-labeled prompts GET /ai/system-prompt
 * returns, `chat` is shown as the primary read-only block -- the task's own
 * scope says the other two "don't need separate UI in this task". Rejects
 * (a plain `Error` on a non-2xx response) rather than swallowing failures, so
 * the caller (view/SettingsTab.tsx) can render its own loading/error state
 * without that failure blocking the editable override elsewhere on the same
 * form. */
export async function fetchBaseSystemPrompt(app: App, plugin: Plugin): Promise<string> {
  const { apiBaseUrl } = await loadSettings(app, plugin);
  const prompts = await getBaseSystemPrompts(null, apiBaseUrl);
  return prompts.chat;
}
