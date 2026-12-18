// settings.json persistence via Obsidian's official plugin storage APIs
// (docs/storage/Storage.md, "Local Plugin Storage": "must use the official
// plugin storage APIs, never hardcoded paths"). settings.json's full schema
// (preferred model/provider, canvas snapshot threshold, UI preferences,
// etc.) belongs to whichever task owns each preference — CLIENT-018 adds
// `defaultReviewMode` since its Pending
// Canvas apply logic reads it at generation time (docs/client/Review.md,
// "Default Review Mode"). REVIEW-009 adds `reviewGraceDays` (docs/data-model/
// Learning.md, "Disabling and re-enabling review"). CLIENT-024 adds the rest
// of Storage.md's settings.json list (API endpoint, preferred model/
// provider, canvas full-snapshot threshold override, animation/UI
// preferences) plus the Settings tab (view/SettingsTab.tsx) that lets the
// user actually change any of it.
import type { App, Plugin } from "obsidian";
import { API_BASE_URL } from "../api/client.js";

const SETTINGS_FILENAME = "settings.json";

export interface PluginSettings {
  /** Initial `reviewEnabled` for AI-generated Cards (docs/client/Review.md,
   * "Default Review Mode"). Defaults on (project-owner decision 2026-07-24:
   * found more convenient in practice than opting each freshly generated
   * card in one by one); manually created cards always start with review
   * off regardless of this setting. */
  defaultReviewMode: boolean;
  /** How long a disabled card's `CardLearningState` is kept before being
   * purged (docs/data-model/Learning.md, "Disabling and re-enabling
   * review"). MVP default is 2 days. */
  reviewGraceDays: number;
  /** Ids of Knowledge Panel sources the user has disabled (docs/client/
   * Chat.md, "Knowledge Panel": "disabling takes the source out of AI
   * context but keeps it in the panel"). Client-local — no backend PATCH
   * endpoint exists for source status (docs/backend/API.md's Source API),
   * so this is the only record of it (CHAT-005). Stored as an exclusion
   * list rather than a per-id enabled map so a newly-added source needs no
   * entry here to default to enabled. */
  disabledSourceIds: string[];
  /** Global Knowledge toggle — the LLM's own pretrained knowledge, on by
   * default (docs/client/Chat.md, "Knowledge Panel": "When on, the AI may
   * use it in addition to the sources"; CHAT-005). */
  globalKnowledgeEnabled: boolean;
  /** Backend base URL (docs/storage/Storage.md, settings.json: "API
   * endpoint"). Every api/client.ts call takes this as an explicit `baseUrl`
   * parameter rather than reading settings itself (docs/client/Client.md:
   * services own storage access, not the API layer) — services/sourcesService.ts
   * loads it here and passes it through, so changing it in the Settings tab
   * actually redirects requests. */
  apiBaseUrl: string;
  /** Preferred LLM provider (docs/storage/Storage.md: "preferred model/
   * provider"). Sent as the `provider` field on every `/ai/*` request
   * (docs/backend/API.md, "Provider selection"; CLIENT-200's `api/client.ts`
   * `streamAiRequest`) when non-empty. Empty string means "no preference" —
   * the field is omitted and the server's own `MARBLE_LLM_PROVIDER`/default
   * applies, matching `GET /providers`' own `default` (CLIENT-200's Settings
   * tab offers a "Server default" option that stores this as ""). */
  provider: string;
  /** Preferred model name within `provider`, or `null` to use that
   * provider's own default (e.g. `llm_provider.py`'s `GeminiProvider`
   * constructor default). Still stored, not yet wired to a request — unlike
   * `provider` (wired by CLIENT-200), no request body field exists for it
   * yet. */
  model: string | null;
  /** Override for the backend's Canvas full-snapshot threshold
   * (docs/storage/Storage.md: "canvas full-snapshot threshold override";
   * `apps/server/src/marble_server/context_builder.py`'s
   * `full_snapshot_max_cards`, currently a server-side default with no
   * request-body field to override it from the client). `null` means defer
   * to the server's own default. Same "stored, not yet wired" status as
   * `model` above. */
  canvasFullSnapshotThresholdOverride: number | null;
  /** UI/animation preference (docs/storage/Storage.md, settings.json:
   * "animation settings" / "UI preferences"). Intended to skip view/
   * camera.ts's focus tween when on; no view yet reads it, same "stored, not
   * yet wired" status as `model`/`canvasFullSnapshotThresholdOverride`
   * above. */
  reduceMotion: boolean;
  /** When enabled, deleting a Canvas's `.relief` file from the Vault also
   * deletes its Chat Session (docs/client/Chat.md, "Chat Session": "Deleting
   * a Canvas may optionally remove its Chat Session (user setting, in the
   * Settings tab, applied via a vault file-deletion hook)"; CHAT-012).
   * Defaults off, matching Storage.md's status quo ("the .chat.json is left
   * orphaned as today") when the user hasn't opted in. */
  removeChatSessionOnCanvasDelete: boolean;
  /** Whether double-clicking empty Canvas creates a new card at that
   * position (docs/client/Canvas.md, "Manual creation and deletion";
   * docs/client/Client.md, "Settings"; CLIENT-094). Turning this off doesn't
   * remove the capability -- right-click -> Create Card stays available
   * either way; view/Canvas.tsx reads this fresh from settings.json at each
   * double-click (same "read fresh at the moment of the action" pattern as
   * `removeChatSessionOnCanvasDelete`'s vault-delete hook) rather than
   * caching it, so a change in the Settings tab takes effect on an
   * already-open Canvas without requiring a reload. Defaults on, matching
   * the pre-existing behavior from before this setting existed. */
  doubleClickCreatesCard: boolean;
  /** Set once `services/localServerBootstrap.ts`'s `bootstrapLocalServer`
   * has completed successfully (CLIENT-209, docs/backend/LocalHost.md
   * "Automatic (default)") -- the signal CLIENT-210's auto-start-on-load
   * logic depends on ("once CLIENT-209's bootstrap has succeeded at least
   * once"). Never set back to `false` by this plugin; re-running bootstrap
   * is safe/idempotent (setup-local-server.sh's own guarantee) rather than
   * something a failed re-run should undo. */
  localServerBootstrapped: boolean;
  /** SHA-256 hex digest of the bundled `server/requirements.txt` contents as
   * of the last time `services/localServerBootstrap.ts` successfully
   * installed dependencies into the venv (BACKEND-028: a plugin update that
   * changes `requirements.txt` after `localServerBootstrapped` is already
   * `true` was previously never picked up -- the venv silently kept its
   * stale dependency set, e.g. BACKEND-025 adding `openai` crash-looped an
   * already-bootstrapped install with `ModuleNotFoundError`). Compared
   * against the bundled file's current hash on every server start
   * (`services/localServerManager.ts`'s `ensureDependenciesUpToDate`); a
   * mismatch triggers a `pip install` without redoing venv creation or
   * migrations. Empty string means "unknown" (a settings.json predating this
   * field, or bootstrap never having completed) -- treated as a mismatch so
   * an existing install self-heals into a recorded hash on its very next
   * start rather than needing a special case. */
  requirementsHash: string;
  /** "Auto-start local server on launch" (CLIENT-210, docs/backend/
   * LocalHost.md "Automatic (default)" step 2). Default on, matching the
   * doc's "An 'Auto-start local server on launch' Settings toggle (default
   * on) controls this" -- gated in practice by `localServerBootstrapped`
   * (nothing to start until bootstrap has succeeded once), not by this
   * field's own default. Turning it off is how the "Advanced: manual setup"
   * path (LocalHost.md) tells the plugin not to spawn its own instance
   * alongside a hand-run one. */
  autoStartLocalServerOnLaunch: boolean;
  /** The user's own Gemini API key (CLIENT-215, docs/backend/LocalHost.md
   * "Automatic (default)" step 4: "the Settings tab prompts for it the same
   * way any other provider key is entered"). Embeddings are Gemini-only
   * regardless of the chosen chat provider (docs/backend/RAG.md), so this is
   * required for source ingestion/chat to work at all against the
   * plugin-managed local server -- `services/localServerManager.ts`'s
   * `startLocalServer` passes it into the spawned uvicorn's environment as
   * `GEMINI_API_KEY`. Empty string means unset (never `null`, so a stale
   * `settings.json` predating this field round-trips through
   * `{ ...createDefaultSettings(), ...JSON.parse(raw) }` the same way every
   * other field here does). Same local-only handling the old `authToken`
   * field had: written to `settings.json` in the plugin's own data
   * directory, never committed, never logged. */
  geminiApiKey: string;
  /** Explicit override for the `claude` CLI binary's absolute path
   * (CLIENT-216, docs/backend/AI.md: "`MARBLE_CLAUDE_CLI_PATH` ...
   * override[s] the bare-name `PATH` lookup"). Empty string means "let
   * `services/localServerManager.ts` auto-detect it" -- the common case;
   * this field exists for when auto-detection comes up empty. Same
   * local-only handling as `geminiApiKey`: written to `settings.json` in the
   * plugin's own data directory, never committed, never logged. */
  claudeCliPath: string;
  /** Same as `claudeCliPath`, for the `codex` CLI binary
   * (`MARBLE_CODEX_CLI_PATH`, CLIENT-216). */
  codexCliPath: string;
}

export function createDefaultSettings(): PluginSettings {
  return {
    defaultReviewMode: true,
    reviewGraceDays: 2,
    disabledSourceIds: [],
    globalKnowledgeEnabled: true,
    apiBaseUrl: API_BASE_URL,
    provider: "",
    model: null,
    canvasFullSnapshotThresholdOverride: null,
    reduceMotion: false,
    removeChatSessionOnCanvasDelete: false,
    doubleClickCreatesCard: true,
    localServerBootstrapped: false,
    requirementsHash: "",
    autoStartLocalServerOnLaunch: true,
    geminiApiKey: "",
    claudeCliPath: "",
    codexCliPath: "",
  };
}

function requireManifestDir(plugin: Plugin): string {
  const dir = plugin.manifest.dir;
  if (!dir) {
    throw new Error("Plugin manifest has no storage directory (plugin not installed in a vault).");
  }
  return dir;
}

function settingsPath(dir: string): string {
  return `${dir}/${SETTINGS_FILENAME}`.replace(/\/+/g, "/");
}

/** Load settings.json, falling back to defaults if it doesn't exist yet. */
export async function loadSettings(app: App, plugin: Plugin): Promise<PluginSettings> {
  const path = settingsPath(requireManifestDir(plugin));
  if (!(await app.vault.adapter.exists(path))) {
    return createDefaultSettings();
  }
  const raw = await app.vault.adapter.read(path);
  return { ...createDefaultSettings(), ...(JSON.parse(raw) as Partial<PluginSettings>) };
}

/** Persist settings.json under the plugin's own manifest dir. */
export async function saveSettings(app: App, plugin: Plugin, settings: PluginSettings): Promise<void> {
  const path = settingsPath(requireManifestDir(plugin));
  await app.vault.adapter.write(path, JSON.stringify(settings, null, 2));
}
