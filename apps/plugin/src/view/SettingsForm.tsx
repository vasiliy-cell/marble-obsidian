// Settings tab UI (CLIENT-024, docs/storage/Storage.md's settings.json
// schema: "API endpoint," "preferred model/provider," "Default Review
// Mode," "reviewGraceDays," "the canvas full-snapshot threshold override,"
// "UI preferences"). Pure presentation + local form state: the actual
// settings.json read/write is injected by the caller (view/SettingsTab.tsx)
// so this component never touches
// storage/settings.ts directly (docs/client/Client.md: "everything goes
// through services").
import { useState } from "react";

export interface SettingsFormValues {
  apiBaseUrl: string;
  provider: string;
  model: string | null;
  defaultReviewMode: boolean;
  reviewGraceDays: number;
  canvasFullSnapshotThresholdOverride: number | null;
  reduceMotion: boolean;
  removeChatSessionOnCanvasDelete: boolean;
  /** Whether double-clicking empty Canvas creates a new card (docs/client/
   * Canvas.md, "Manual creation and deletion"; CLIENT-094). Off doesn't
   * remove the capability -- right-click -> Create Card is unaffected. */
  doubleClickCreatesCard: boolean;
  /** "Auto-start local server on launch" (CLIENT-210, docs/backend/
   * LocalHost.md "Automatic (default)" step 2). Turning it off is how the
   * "Advanced: manual setup" path tells the plugin not to spawn its own
   * instance alongside a hand-run one; "Marble: Start/Stop local server"
   * stay available either way. */
  autoStartLocalServerOnLaunch: boolean;
  /** The user's own Gemini API key (CLIENT-215, docs/backend/LocalHost.md
   * "Automatic (default)" step 4). Required for source embedding/chat to
   * work against the plugin-managed local server -- embeddings are
   * Gemini-only regardless of the chosen chat provider (docs/backend/
   * RAG.md). Empty string means unset. */
  geminiApiKey: string;
  /** Explicit override for the `claude` CLI binary's absolute path
   * (CLIENT-216, docs/backend/AI.md). Empty string means "auto-detect" --
   * the common case; only needed when auto-detection comes up empty. */
  claudeCliPath: string;
  /** Same as `claudeCliPath`, for the `codex` CLI binary (CLIENT-216). */
  codexCliPath: string;
  /** The user's custom prompt override, persisted to `system_prompt.md` --
   * a separate file from the rest of these fields (`settings.json`), per
   * docs/storage/Storage.md's storage split. It rides in this same form/
   * values object because the Settings tab is the field's one canonical
   * editing surface either way; the caller (view/SettingsTab.tsx) is
   * responsible for routing it to services/systemPromptService.ts instead
   * of services/settingsService.ts on commit. */
  systemPromptOverride: string;
}

/** The read-only Base System Prompt fetch's state (CLIENT-155, GET /ai/
 * system-prompt via services/systemPromptService.ts's `fetchBaseSystemPrompt`).
 * A tri-state rather than `string | null` so the Settings tab can show a
 * distinct loading/error state (acceptance: "doesn't block editing the
 * override") instead of an ambiguous empty string. */
export type BaseSystemPromptState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "loaded"; prompt: string };

export interface ProviderOption {
  name: string;
  label: string;
  configured: boolean;
  /** Populated only for CLI-agent providers (BACKEND-023/CLIENT-206) --
   * `install_hint`/`login_command` explain why a disabled CLI entry isn't
   * usable, and their mere presence (non-null) is also how this form tells
   * a CLI provider apart from an API-key one to show the "no API key
   * needed" helper text once selected. */
  install_hint?: string | null;
  login_command?: string | null;
}

/** The provider dropdown's data (CLIENT-200, GET /providers via
 * services/providersService.ts's `fetchProviderOptions`). `"loaded"` covers
 * both a live server response and the static offline fallback -- the caller
 * (view/SettingsTab.tsx) already resolved which one this is before handing
 * it down, so this component only ever needs an options list to render
 * (acceptance: "Settings must still render offline"). */
export type ProviderListState = { status: "loading" } | { status: "loaded"; providers: ProviderOption[] };

export interface SettingsFormProps {
  values: SettingsFormValues;
  onChange: (next: SettingsFormValues) => void;
  /** The app's own current Base System Prompt (chat mode), fetched by the
   * caller (view/SettingsTab.tsx) from GET /ai/system-prompt -- display-only,
   * never edited or saved by this component. */
  baseSystemPrompt: BaseSystemPromptState;
  /** The provider dropdown's options (CLIENT-200). */
  providers: ProviderListState;
  /** Set when `values.provider` (as loaded from settings.json) named a
   * provider the current `providers` list doesn't offer -- the caller
   * (view/SettingsTab.tsx) already degraded the effective preference to the
   * server default; this is just the visible explanation of why (acceptance:
   * "a visible note, not an error"). `null` the rest of the time. */
  providerNote: string | null;
  /** Absolute path to the local server's log file (CLIENT-210,
   * docs/backend/LocalHost.md: "Logs are written to a file under the plugin
   * data directory for troubleshooting"), display-only -- resolved by the
   * caller (view/SettingsTab.tsx) since it needs the App/Plugin instance
   * this pure-presentation component doesn't have. `null` on a platform
   * with no filesystem access (e.g. mobile). */
  localServerLogPath: string | null;
}

/** Parses a `<input type="number">`'s string value into `number | null`
 * (empty input -> null, meaning "defer to the server/scheduler default" for
 * both `canvasFullSnapshotThresholdOverride` and `reviewGraceDays`). */
function parseOptionalNumber(raw: string): number | null {
  if (raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

export function SettingsForm({
  values,
  onChange,
  baseSystemPrompt,
  providers,
  providerNote,
  localServerLogPath,
}: SettingsFormProps): React.JSX.Element {
  const [form, setForm] = useState<SettingsFormValues>(values);

  function commit(next: SettingsFormValues): void {
    setForm(next);
    onChange(next);
  }

  // A CLI-agent provider (BACKEND-023) is the only kind that carries a
  // non-null install_hint -- its presence (not a name allowlist here) is
  // what distinguishes it from an API-key provider like gemini/claude.
  const selectedCliProvider =
    providers.status === "loaded"
      ? providers.providers.find((p) => p.name === form.provider && p.install_hint)
      : undefined;

  return (
    <div className="marble-settings-form">
      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">Connection</h3>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">API endpoint</span>
          <input
            className="marble-settings-row__control"
            type="text"
            value={form.apiBaseUrl}
            onChange={(e) => setForm({ ...form, apiBaseUrl: e.target.value })}
            onBlur={() => commit(form)}
          />
        </label>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Provider</span>
          <select
            className="marble-settings-row__control dropdown"
            value={form.provider}
            onChange={(e) => commit({ ...form, provider: e.target.value })}
          >
            <option value="">Server default</option>
            {providers.status === "loaded" &&
              providers.providers.map((p) => (
                <option key={p.name} value={p.name} disabled={!p.configured}>
                  {p.configured
                    ? p.label
                    : p.install_hint
                      ? `${p.label} — ${p.install_hint}, then run \`${p.login_command}\``
                      : `${p.label} — not found on server host`}
                </option>
              ))}
          </select>
        </label>
        {providerNote && (
          <p className="marble-settings-row__note" role="note">
            {providerNote}
          </p>
        )}
        {selectedCliProvider && (
          <p className="marble-settings-row__note" role="note">
            Uses your already-installed, already-logged-in {selectedCliProvider.label} CLI on this machine — no API
            key needed.
          </p>
        )}
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Model</span>
          <input
            className="marble-settings-row__control"
            type="text"
            placeholder="Provider default"
            value={form.model ?? ""}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
            onBlur={() => commit({ ...form, model: form.model?.trim() ? form.model : null })}
          />
        </label>
      </section>

      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">Review</h3>
        <label className="marble-settings-row marble-settings-row--checkbox">
          <input
            type="checkbox"
            checked={form.defaultReviewMode}
            onChange={(e) => commit({ ...form, defaultReviewMode: e.target.checked })}
          />
          <span className="marble-settings-row__label">
            Default Review Mode (AI-generated cards start review-enabled)
          </span>
        </label>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Review grace period (days)</span>
          <input
            className="marble-settings-row__control"
            type="number"
            min={0}
            value={form.reviewGraceDays}
            onChange={(e) => setForm({ ...form, reviewGraceDays: Number(e.target.value) })}
            onBlur={() => commit(form)}
          />
        </label>
      </section>

      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">Canvas</h3>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Canvas full-snapshot threshold override</span>
          <input
            className="marble-settings-row__control"
            type="number"
            min={0}
            placeholder="Server default"
            value={form.canvasFullSnapshotThresholdOverride ?? ""}
            onChange={(e) => setForm({ ...form, canvasFullSnapshotThresholdOverride: parseOptionalNumber(e.target.value) })}
            onBlur={() => commit(form)}
          />
        </label>
        <label className="marble-settings-row marble-settings-row--checkbox">
          <input
            type="checkbox"
            checked={form.doubleClickCreatesCard}
            onChange={(e) => commit({ ...form, doubleClickCreatesCard: e.target.checked })}
          />
          <span className="marble-settings-row__label">
            Double-click empty canvas creates a new card (right-click → Create Card always stays available)
          </span>
        </label>
      </section>

      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">Local Server</h3>
        <label className="marble-settings-row marble-settings-row--checkbox">
          <input
            type="checkbox"
            checked={form.autoStartLocalServerOnLaunch}
            onChange={(e) => commit({ ...form, autoStartLocalServerOnLaunch: e.target.checked })}
          />
          <span className="marble-settings-row__label">Auto-start local server on launch</span>
        </label>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Gemini API key</span>
          <input
            className="marble-settings-row__control"
            type="password"
            placeholder="Required for source embedding and chat"
            value={form.geminiApiKey}
            onChange={(e) => setForm({ ...form, geminiApiKey: e.target.value })}
            onBlur={() => commit(form)}
          />
        </label>
        <p className="marble-settings-row__note" role="note">
          Embeddings always use Gemini, regardless of your chosen chat provider above. Get a key from Google&apos;s
          Gemini API developer console.
        </p>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Claude CLI path (optional)</span>
          <input
            className="marble-settings-row__control"
            type="text"
            placeholder="Auto-detected"
            value={form.claudeCliPath}
            onChange={(e) => setForm({ ...form, claudeCliPath: e.target.value })}
            onBlur={() => commit(form)}
          />
        </label>
        <label className="marble-settings-row">
          <span className="marble-settings-row__label">Codex CLI path (optional)</span>
          <input
            className="marble-settings-row__control"
            type="text"
            placeholder="Auto-detected"
            value={form.codexCliPath}
            onChange={(e) => setForm({ ...form, codexCliPath: e.target.value })}
            onBlur={() => commit(form)}
          />
        </label>
        <p className="marble-settings-row__note" role="note">
          Only needed if the Claude CLI / Codex CLI provider fails to find your installed CLI automatically -- paste
          its absolute path (e.g. from running <code>which claude</code> in a terminal) here to override detection.
        </p>
        <p className="marble-settings-row__note" role="note">
          {localServerLogPath
            ? `Logs: ${localServerLogPath}`
            : "Log file path unavailable on this platform."}
        </p>
        <p className="marble-settings-row__note" role="note">
          Use "Marble: Start local server" / "Marble: Stop local server" (command palette) for manual control -- e.g.
          to free the port for a server you're running yourself.
        </p>
      </section>

      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">Chat</h3>
        <label className="marble-settings-row marble-settings-row--checkbox">
          <input
            type="checkbox"
            checked={form.removeChatSessionOnCanvasDelete}
            onChange={(e) => commit({ ...form, removeChatSessionOnCanvasDelete: e.target.checked })}
          />
          <span className="marble-settings-row__label">Remove chat session when its canvas is deleted</span>
        </label>
      </section>

      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">Appearance</h3>
        <label className="marble-settings-row marble-settings-row--checkbox">
          <input
            type="checkbox"
            checked={form.reduceMotion}
            onChange={(e) => commit({ ...form, reduceMotion: e.target.checked })}
          />
          <span className="marble-settings-row__label">Reduce motion</span>
        </label>
      </section>

      <section className="marble-settings-section">
        <h3 className="marble-settings-section__heading">System Prompt</h3>
        <div className="marble-settings-row marble-settings-row--stacked">
          <span className="marble-settings-row__label">Base System Prompt (read-only)</span>
          {baseSystemPrompt.status === "loading" && (
            <p className="marble-settings-base-prompt__status">Loading…</p>
          )}
          {baseSystemPrompt.status === "error" && (
            <p className="marble-settings-base-prompt__status" role="alert">
              {baseSystemPrompt.message}
            </p>
          )}
          {baseSystemPrompt.status === "loaded" && (
            <pre className="marble-settings-form__base-system-prompt" aria-readonly="true">
              {baseSystemPrompt.prompt}
            </pre>
          )}
        </div>
        <label className="marble-settings-row marble-settings-row--stacked">
          <span className="marble-settings-row__label">
            Added to the base prompt for every generation and chat turn
          </span>
          <textarea
            className="marble-settings-form__system-prompt"
            value={form.systemPromptOverride}
            onChange={(e) => setForm({ ...form, systemPromptOverride: e.target.value })}
            onBlur={() => commit(form)}
          />
        </label>
      </section>
    </div>
  );
}
