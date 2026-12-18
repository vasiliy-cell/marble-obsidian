// Provider discovery for the Settings tab's provider dropdown (CLIENT-200,
// docs/backend/API.md's "Provider selection": `GET /providers`). Thin
// pass-through over api/client.ts's `fetchProviders`, plus the pure
// resolution logic view/SettingsTab.tsx needs to reconcile a stored
// preference against what the server actually offers -- kept here (not
// inline in the view) so it's unit-testable without React or a fake vault.
import { fetchProviders, type ProviderInfo } from "../api/client.js";

export type { ProviderInfo };

/** Rendered when `GET /providers` can't be reached (docs/client/Client.md
 * Principle 2, "Settings must still render offline") -- a name a user is
 * likely to already have configured server-side, so an existing preference
 * made while online still round-trips through the dropdown while offline
 * rather than silently reverting. Includes the CLI-agent providers
 * (CLIENT-206) alongside the API-key ones: an owner with `claude`/`codex`
 * already installed and logged in must still find them in the dropdown when
 * the server happens to be unreachable (server not running, wrong
 * `apiBaseUrl`), not just once it's up. */
// `models: []`/`default_model: null`/`effort_levels: null` on every entry
// (CLIENT-217): this static list can't know a live deployment's real model
// names, so the Composer's Model/Effort selectors just stay hidden for all
// four while offline -- the same degrade-gracefully behavior a CLI-agent
// provider's own empty `models` already gets from a live response.
export const FALLBACK_PROVIDERS: ProviderInfo[] = [
  { name: "gemini", label: "Gemini", configured: true, models: [], default_model: null, effort_levels: null },
  { name: "claude", label: "Claude", configured: true, models: [], default_model: null, effort_levels: null },
  {
    name: "claude-cli",
    label: "CLI agent (claude)",
    configured: true,
    install_hint: "Install Claude Code",
    login_command: "claude login",
    models: [],
    default_model: null,
    effort_levels: null,
  },
  {
    name: "codex-cli",
    label: "CLI agent (codex)",
    configured: true,
    install_hint: "Install the Codex CLI",
    login_command: "codex login",
    models: [],
    default_model: null,
    effort_levels: null,
  },
];

export interface ProvidersResult {
  providers: ProviderInfo[];
  default: string;
  /** Whether `providers` came from a live `GET /providers` response (`true`)
   * vs. the static offline fallback above (`false`) -- callers use this to
   * decide whether a stored provider absent from `providers` is a genuine
   * staleness signal or just "the server couldn't be reached to check"
   * (`resolveStoredProvider` below). */
  live: boolean;
}

/** Fetches the current deployment's provider list, falling back to the
 * static list above (never throwing) when the server is unreachable. */
export async function fetchProviderOptions(token: string | null, baseUrl: string): Promise<ProvidersResult> {
  try {
    const res = await fetchProviders(token, baseUrl);
    return { providers: res.providers, default: res.default, live: true };
  } catch {
    return { providers: FALLBACK_PROVIDERS, default: "gemini", live: false };
  }
}

export interface ResolvedProvider {
  /** What should actually be sent as the request body's `provider` field
   * (`null` -- omit the field, server default applies). */
  provider: string | null;
  /** Set only when a non-empty stored preference was dropped because a
   * *live* `GET /providers` response confirmed the server no longer offers
   * it -- the Settings tab surfaces this as a visible note (acceptance:
   * "degrades to the server default with a visible note, not an error"). */
  staleNote: string | null;
}

/**
 * Reconciles the user's stored provider preference (`storage/settings.ts`'s
 * `provider`, empty string meaning "no preference") against the latest known
 * provider list. A preference absent from a *live* list degrades to the
 * server default rather than being sent as-is -- docs/backend/API.md's own
 * "Provider selection" section says an unknown/unconfigured name "fails
 * closed" with a 500, which is exactly the raw error this task's acceptance
 * says the client must avoid surfacing. A preference that can't be checked
 * (`result.live` false -- the fallback list, server unreachable) is trusted
 * and passed through unchanged: not being able to reach the server is not
 * evidence the provider itself is gone, and Settings must still work offline.
 */
export function resolveStoredProvider(stored: string, result: Pick<ProvidersResult, "providers" | "live">): ResolvedProvider {
  if (!stored) return { provider: null, staleNote: null };
  if (!result.live) return { provider: stored, staleNote: null };
  if (result.providers.some((p) => p.name === stored)) return { provider: stored, staleNote: null };
  return {
    provider: null,
    staleNote: `"${stored}" is no longer available on this server -- using the server default instead.`,
  };
}
