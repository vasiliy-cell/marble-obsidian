import type { SourceType } from "@marble/types";
import { consumeSseStream, type StreamEventHandlers } from "./sse.js";

// Minimal API client base URL config (docs/backend/API.md,
// docs/storage/Storage.md). Real settings-backed configuration (the
// "API endpoint" field in settings.json) lands with plugin settings
// persistence in a later task — this is a hardcoded local-dev default.
export const API_BASE_URL = "http://127.0.0.1:8000";

// All non-health endpoints are versioned under /api/v1 (docs/backend/API.md).
const API_V1_PREFIX = "/api/v1";

/** BACKEND-026: matches `ai_router.py`'s `RETRIEVAL_DEGRADED_HEADER` (the
 * server also lists it in `app.py`'s CORS `expose_headers`, without which
 * this would silently read as absent on a real cross-origin response even
 * though the header is actually on the wire). */
const RETRIEVAL_DEGRADED_HEADER = "X-Marble-Retrieval-Degraded";

/** CLIENT-215 acceptance: without a Gemini API key set, the existing clean
 * 502/500 failure ("failed to embed source content", ai_router.py's "AI
 * provider is not configured") must stay a clean failure, but the error must
 * now be "specific enough to point the user at the new Settings field" --
 * neither server message mentions Settings on its own. Matched by substring
 * against `detail`, not by HTTP status, since a 500/502 has other causes too
 * that shouldn't get a misleading Gemini-key hint. */
function isMissingGeminiKeyDetail(detail: string): boolean {
  return (
    detail.includes("AI provider is not configured") ||
    detail.includes("failed to embed source content") ||
    detail.includes("GEMINI_API_KEY")
  );
}

/** Builds a non-ok response's error message: the server's own `detail` text
 * (with a Settings hint appended when it points at a missing Gemini key)
 * when the response body parses as JSON with one, else `fallback` (the
 * previous `<METHOD> <path> returned <status>` wording every call site
 * already had). Never throws itself -- a malformed/non-JSON error body must
 * never mask the real non-ok status with a JSON-parsing error instead. */
async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  let detail: string | null = null;
  try {
    const body = (await res.clone().json()) as { detail?: unknown };
    if (typeof body.detail === "string") detail = body.detail;
  } catch {
    // Non-JSON or empty body -- fall back to the generic status message.
  }
  if (!detail) return fallback;
  return isMissingGeminiKeyDetail(detail)
    ? `${detail} -- add a Gemini API key in Settings → Marble to fix this.`
    : detail;
}

export interface HealthResponse {
  status: string;
  /** Reliability audit 2026-09-08: lets a caller confirm whatever answered
   * `/health` is actually a Marble server (e.g. localServerManager.ts uses
   * this to detect and reap a stale orphan from a prior session before
   * spawning a fresh one) rather than trusting any 200 response alone.
   * Absent on an older server that predates this field. */
  name?: string;
}

export async function checkHealth(baseUrl: string = API_BASE_URL): Promise<HealthResponse> {
  const res = await fetch(`${baseUrl}/health`);
  if (!res.ok) {
    throw new Error(`GET /health returned ${res.status}`);
  }
  return (await res.json()) as HealthResponse;
}

/**
 * Kept for callers still catching it (`isAuthFailure`, state/actions.ts) —
 * only ever thrown by a genuine server-side 401 response now, never by
 * `authorizedFetch` itself. Project-owner decision 2026-08-23: local-host
 * (the only shipped mode, no company-hosted server, docs/backend/
 * Billing.md "Deployment model") requires no login/registration at all — a
 * request with no stored token is sent unauthenticated and the server's
 * `get_current_user` auto-provisions a single local user for it
 * (MARBLE_REQUIRE_AUTH unset/false, apps/server/src/marble_server/auth.py).
 * A future company-hosted paid tier (additive, same codebase) would run
 * with `MARBLE_REQUIRE_AUTH=true`, at which point a missing token again
 * comes back as a real 401 and `isAuthFailure`'s existing status-code check
 * already handles that path unchanged.
 */
export class MissingAuthTokenError extends Error {
  constructor() {
    super("No auth token is set; log in before calling authenticated endpoints.");
    this.name = "MissingAuthTokenError";
  }
}

/** fetch() wrapper that attaches `Authorization: Bearer <token>` to every
 * request that has one. A missing token is no longer treated as a
 * client-side failure (see `MissingAuthTokenError`'s own comment) — the
 * request is simply sent without the header, and local-host's default
 * unauthenticated mode accepts it. */
export async function authorizedFetch(
  url: string,
  token: string | null,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return fetch(url, { ...init, headers });
}

export interface SourceListItem {
  id: string;
  title: string;
  type: SourceType;
}

/** GET /sources (docs/backend/API.md, "Source API"; CHAT-005's Knowledge
 * Panel lists every persistent source the current user owns — not scoped to
 * a canvas, matching Chat.md's "these stay active across all conversations"). */
export async function listSources(canvasId: string, token: string | null, baseUrl: string = API_BASE_URL): Promise<SourceListItem[]> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/sources?canvas_id=${encodeURIComponent(canvasId)}`, token);
  if (!res.ok) {
    throw new Error(`GET /sources returned ${res.status}`);
  }
  return (await res.json()) as SourceListItem[];
}

/** DELETE /sources/:id (docs/backend/API.md, "Source API"; Chat.md:
 * "Removed — deletes it (drops chunks + embeddings server-side; never
 * touches the Canvas)"). */
export async function deleteSource(id: string, token: string | null, baseUrl: string = API_BASE_URL): Promise<void> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/sources/${id}`, token, { method: "DELETE" });
  if (!res.ok) {
    throw new Error(`DELETE /sources/${id} returned ${res.status}`);
  }
}

export interface UploadSourceResponse {
  id: string;
  status: string;
}

/** POST /sources/upload (docs/backend/API.md, "Source API": text or
 * markdown). `type` is sent lowercase per API.md's example; the backend
 * normalizes case. */
export async function uploadTextSource(
  canvasId: string,
  type: "text" | "markdown",
  content: string,
  token: string | null,
  baseUrl: string = API_BASE_URL,
): Promise<UploadSourceResponse> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/sources/upload`, token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ canvasId, type, content }),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `POST /sources/upload returned ${res.status}`));
  }
  return (await res.json()) as UploadSourceResponse;
}

/** PUT /sources/:id/content (docs/backend/API.md, "Source API": "replaces a
 * text/markdown source's content in place, preserving its id: re-chunks and
 * re-embeds"). Exists for live-synced `NoteNode` sources (docs/data-model/
 * NoteNode.md, "Content stays in sync") — CLIENT-197's debounced re-sync
 * calls this instead of `uploadTextSource`, which would mint a new source id
 * and break the NoteNode's own `sourceId` link. */
export async function updateSourceContent(
  id: string,
  content: string,
  token: string | null,
  baseUrl: string = API_BASE_URL,
): Promise<UploadSourceResponse> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/sources/${id}/content`, token, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `PUT /sources/${id}/content returned ${res.status}`));
  }
  return (await res.json()) as UploadSourceResponse;
}

/** POST /sources/url (docs/backend/API.md, "Source API"): "Backend:
 * download → extract article → chunk → embed". */
export async function uploadUrlSource(
  url: string,
  canvasId: string,
  token: string | null,
  baseUrl: string = API_BASE_URL,
): Promise<UploadSourceResponse> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/sources/url`, token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, canvasId }),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, `POST /sources/url returned ${res.status}`));
  }
  return (await res.json()) as UploadSourceResponse;
}

export interface SystemPromptResponse {
  generate: string;
  chat: string;
  explain: string;
}

export interface ProviderInfo {
  name: string;
  label: string;
  configured: boolean;
  /** Populated only for CLI-agent providers (`claude-cli`/`codex-cli`,
   * BACKEND-023) so a disabled entry can show *why* instead of a bare
   * disabled state; `null`/absent for API-key providers (`gemini`/`claude`). */
  install_hint?: string | null;
  login_command?: string | null;
  /** This provider's selectable model names (BACKEND-027, docs/backend/
   * API.md "Provider selection"; CLIENT-217's Composer Model selector reads
   * this directly instead of a hardcoded list). Empty for a CLI-agent
   * provider -- the CLI itself picks its own model, Marble has no say.
   * Optional/absent (not just `[]`) for the static offline fallback list
   * (`services/providersService.ts`'s `FALLBACK_PROVIDERS`), which has no
   * way to know a live deployment's real model names.
   *
   * BACKEND-033 live-testing fix: this was `string[]` (a bare model-name
   * list) even though the real `GET /providers` response has always sent
   * `[{name, label}]` objects (`docs/backend/API.md`'s own documented
   * example shape) -- this type simply never matched reality. Never caught
   * before because every consumer's unit tests mocked `models` as plain
   * strings (matching this wrong type, not the real backend), and the one
   * live provider with a genuinely non-empty `models` array before BACKEND-
   * 033 (claude-cli) always reported `[]`, so Composer.tsx's `.map()` over
   * it never actually executed its callback -- nothing to crash on. The
   * instant claude-cli started reporting real entries, rendering one
   * directly as JSX children threw "Objects are not valid as a React child"
   * (React error #31), caught by Composer's own ErrorBoundary ("Chat failed
   * and was isolated from the rest of the app") -- confirmed live via
   * chrome-devtools against a real Obsidian window. */
  models?: { name: string; label: string }[];
  /** The model `/ai/*` requests fall back to when the Composer sends no
   * explicit `model` (BACKEND-027). `null` for a CLI-agent provider. */
  default_model?: string | null;
  /** Non-null only for a provider/model with a reasoning-effort concept
   * (e.g. Claude's extended thinking) -- CLIENT-217's Effort selector
   * renders only when this is non-null, using these level names verbatim. */
  effort_levels?: string[] | null;
}

export interface ProvidersResponse {
  default: string;
  providers: ProviderInfo[];
}

/** GET /providers (docs/backend/API.md, "Provider selection"): lives outside
 * the `/ai` prefix -- it's provider *discovery*, not a generation call -- so
 * the client's Settings tab can populate its provider dropdown from what this
 * deployment can actually serve instead of a hardcoded list (CLIENT-200).
 * `configured` is computed live server-side on every call, never cached. */
export async function fetchProviders(token: string | null, baseUrl: string = API_BASE_URL): Promise<ProvidersResponse> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/providers`, token);
  if (!res.ok) {
    throw new Error(`GET /providers returned ${res.status}`);
  }
  return (await res.json()) as ProvidersResponse;
}

/** GET /ai/system-prompt (docs/backend/API.md, "AI API"; CLIENT-154's
 * server endpoint). Read-only, no request body, not an SSE stream -- the
 * app's own current Base System Prompt for all three modes, so the client's
 * Settings tab can show it alongside the user's own editable override
 * (docs/storage/Storage.md's system_prompt.md, project-owner decision
 * 2026-07-24; CLIENT-155). */
export async function getBaseSystemPrompts(
  token: string | null,
  baseUrl: string = API_BASE_URL,
): Promise<SystemPromptResponse> {
  const res = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/ai/system-prompt`, token);
  if (!res.ok) {
    throw new Error(`GET /ai/system-prompt returned ${res.status}`);
  }
  return (await res.json()) as SystemPromptResponse;
}

/**
 * POSTs `body` to one of the `/ai/*` endpoints (docs/backend/API.md, "AI
 * API") and dispatches the resulting SSE stream to `handlers`
 * (docs/backend/Streaming.md). `path` is the endpoint path under
 * `/api/v1/ai`, e.g. `"generate"`, `"chat"`, `"explain"`.
 *
 * `provider` (CLIENT-200) is merged onto `body` as the wire `provider` field
 * (docs/backend/API.md, "Provider selection") when it's a non-empty string;
 * omitted/empty/`null`/`undefined` sends `body` untouched, so an unset
 * preference falls back to the server's own default exactly as before this
 * field existed. Merged here, in the one place every `/ai/*` request already
 * passes through, rather than in each call site's own `body` literal.
 * `model`/`effort` (BACKEND-027, CLIENT-217's Composer selectors) are merged
 * the same way, each independently -- a provider switch with no matching
 * model/effort override still sends whatever `body` already had.
 *
 * `signal` (CLIENT-217, docs/client/Chat.md "Interrupting a response") aborts
 * the request client-side: passed straight through to `fetch` (covers an
 * abort that lands before a response is even received) and to
 * `consumeSseStream` (covers one mid-stream, after the body starts arriving).
 * Either timing routes to `handlers.onAborted` instead of `onStreamError` --
 * an interrupted turn is not a failure.
 *
 * Never throws: a missing/expired token, a non-2xx response, and any
 * stream-level failure are all routed to `handlers.onStreamError` instead,
 * so a broken request can never crash the caller (CLIENT-017 acceptance:
 * "Stream errors don't crash the UI").
 */
export async function streamAiRequest(
  path: string,
  token: string | null,
  body: unknown,
  handlers: StreamEventHandlers,
  baseUrl: string = API_BASE_URL,
  provider?: string | null,
  model?: string | null,
  effort?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  let requestBody = body as Record<string, unknown>;
  if (provider) requestBody = { ...requestBody, provider };
  if (model) requestBody = { ...requestBody, model };
  if (effort) requestBody = { ...requestBody, effort };
  let response: Response;
  try {
    response = await authorizedFetch(`${baseUrl}${API_V1_PREFIX}/ai/${path}`, token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) {
      handlers.onAborted?.();
      return;
    }
    handlers.onStreamError?.(error);
    return;
  }
  if (!response.ok) {
    handlers.onStreamError?.(new Error(await readErrorMessage(response, `POST /ai/${path} returned ${response.status}`)));
    return;
  }
  if (response.headers.get(RETRIEVAL_DEGRADED_HEADER)) {
    await handlers.onRetrievalDegraded?.();
  }
  await consumeSseStream(response, handlers, signal);
}
