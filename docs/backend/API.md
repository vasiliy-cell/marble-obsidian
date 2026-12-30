# API

Version: MVP v1

The backend exposes a small, well-defined HTTP API with two jobs: (1) upload and manage data, (2) execute AI requests. The backend never sends Canvas files — the client always owns the current Canvas and sends a snapshot when needed; the backend returns tool calls (`backend/ToolCalls.md`). Streaming event shapes are defined separately in `backend/Streaming.md`.

## Principles

- **Stateless** — every request carries all required information; no dependence on prior requests (Principle 4).
- **Predictable** — one responsibility per endpoint; no endpoint does multiple unrelated things.
- **Streaming-first** — long AI operations stream progress; users never watch a 30-second spinner.
- **Client owns Canvas** — the backend never stores the current Canvas.

## Authentication

Bearer tokens — but only when `MARBLE_REQUIRE_AUTH=true` (`backend/Billing.md` "Deployment model"). Local-host's default (`MARBLE_REQUIRE_AUTH` unset/false) requires no `Authorization` header at all: every protected endpoint runs as a single auto-provisioned local user. `/auth/register`/`/auth/login` still work either way, but nothing requires calling them in local-host's default mode.

## Endpoint overview

```
POST   /auth/register
POST   /auth/login
GET    /user

POST   /sources/upload        # text / markdown
PUT    /sources/:id/content    # re-sync text / markdown content in place
POST   /sources/url
GET    /sources
DELETE /sources/:id

POST   /ai/chat
POST   /ai/generate
POST   /ai/explain
GET    /ai/system-prompt
GET    /providers
```

`GET /billing` and `POST /billing/webhook` are **not implemented** — `backend/Billing.md`'s usage-gate design always described them as endpoints that "may exist as stubs returning static data, but carry no real logic in MVP," and no stub was ever added. Listing them here as if live was drift (found by API-009); do not build a client against them until they exist.

All endpoints are versioned under `/api/v1/...`; breaking changes introduce `/api/v2/...` without breaking older plugin versions.

## Auth API

**POST /auth/register**
```json
// req
{ "email": "user@email.com", "password": "..." }
// res
{ "userId": "...", "token": "..." }
```

**POST /auth/login**
```json
// req
{ "email": "...", "password": "..." }
// res
{ "token": "...", "expires": 123456789 }
```

## Source API

**POST /sources/upload** — text or markdown.
```json
{ "canvasId": "...", "type": "text", "content": "..." }
```

**PUT /sources/:id/content** — replaces a text/markdown source's content in place, preserving its id: re-chunks and re-embeds, then atomically swaps the old chunks/embeddings for the new set (old rows are only removed once the new set is fully written, so a concurrent retrieval never sees a torn mix). Same auth + size rules as `/sources/upload`. Exists for live-synced `NoteNode` sources, whose vault note can change after the Source was first registered (`data-model/NoteNode.md`, "Content stays in sync") — re-uploading as a new Source would break the NoteNode→Source link.
```json
{ "content": "..." }
```

**POST /sources/url**
```json
{ "url": "https://...", "canvasId": "..." }
```
Backend: download → extract article → chunk → embed (`backend/RAG.md`).

**GET /sources?canvas_id=...** → `[{ "id": "...", "title": "...", "type": "url" }]` — **revised, project-owner decision 2026-12-24** (live-testing report: a source added from one Canvas appeared in every other Canvas's own Knowledge Panel): every source belongs to exactly one Canvas, the one it was added from (`canvasId` recorded in its `metadata` at creation, both endpoints above), and this list is filtered to that Canvas alone. `canvas_id` omitted returns `[]`, not every source for the user — there is no vault-wide listing anymore.

**DELETE /sources/:id** — removes the source from future retrieval (drops chunks + embeddings). Does **not** modify the Canvas; existing cards remain untouched (`data-model/Source.md`).

## AI API

All generation endpoints respond with an **SSE stream** (`backend/Streaming.md`). The client sends the Canvas snapshot and chooses which contexts to attach; the backend never guesses.

**POST /ai/chat** — general conversation; usually does not modify the Canvas, but may emit tool calls if requested. The backend is stateless, so the client resends a bounded window of recent turns as `history` on every call (`client/Chat.md` — sliding window, not the full Chat Session).
```json
{ "canvasId": "...", "message": "Explain TCP", "contexts": ["source", "canvas"], "history": [{ "role": "user", "content": "..." }, { "role": "assistant", "content": "..." }] }
```

**POST /ai/generate** — generate an initial map (Source + Canvas context).
```json
{ "canvas": { }, "sources": ["source1", "source2"] }
```

**POST /ai/explain** — answer questions; usually no tool calls.

**GET /ai/system-prompt** — read-only; returns the app's own current Base System Prompt(s) (`backend/AI.md`, "Prompt architecture" — `BASE_SYSTEM_PROMPT`/`CHAT_BASE_SYSTEM_PROMPT`/`EXPLAIN_BASE_SYSTEM_PROMPT`, labeled by mode) so the client's Settings tab can display it read-only alongside the user's own editable override (`storage/Storage.md`, "system_prompt.md"; project-owner decision 2026-07-24). No request body; not an SSE stream, a plain JSON response. Never accepts writes — the Base prompt stays app-owned, never user-editable, matching `backend/AI.md`'s existing "Users never edit this directly."

**Removed, project-owner decision 2026-09-08**: `POST /ai/improve` ("modify an existing map" via a one-off instruction) is gone — the same result is reachable by asking Chat to make the change instead (`client/Chat.md`), which already supports Canvas-modifying tool calls on any turn. Modifying an existing map no longer has a dedicated endpoint/UI entry point of its own.

### Context transmission

The client picks which contexts to send from `{ Canvas, Source, Learning, Local }` (`backend/AI.md`). The backend never infers them.

### Provider selection

Every `/ai/generate`/`/ai/chat`/`/ai/explain` request body accepts an optional `provider` field naming one of `backend/AI.md`'s provider-table entries (e.g. `"gemini"`, `"claude"`, `"cli-agent"`), plus optional `model`/`effort` fields (below). Omitted or `null` provider falls back to the `MARBLE_LLM_PROVIDER` env var, then Gemini. An unknown or unconfigured name — and a CLI provider requested while `MARBLE_REQUIRE_AUTH=true` — fails closed with the same clean `500` an unconfigured default provider already returns, never a crash or a hang.

**GET /providers** — read-only, outside the `/ai` prefix (it is provider *discovery*, not a generation call). Lists what this deployment can actually serve, so the client's Settings/Chat UI can populate its provider **and model** dropdowns instead of guessing or hardcoding a name (project-owner decision 2026-09-07 — a chat UI that only ever offers "gemini-flash-latest"/"claude-sonnet-5" because those happen to be `llm_provider.py`'s current constructor defaults breaks the moment a vendor ships a new model name):
```json
{
  "default": "gemini",
  "providers": [
    { "name": "gemini", "label": "Gemini", "configured": true,
      "models": [{ "name": "gemini-flash-latest", "label": "Gemini Flash" }, { "name": "gemini-pro-latest", "label": "Gemini Pro" }],
      "default_model": "gemini-flash-latest", "effort_levels": null },
    { "name": "claude", "label": "Claude", "configured": false,
      "models": [{ "name": "claude-sonnet-5", "label": "Claude Sonnet 5" }, { "name": "claude-opus-5", "label": "Claude Opus 5" }],
      "default_model": "claude-sonnet-5", "effort_levels": ["low", "medium", "high"] },
    { "name": "cli-agent", "label": "CLI agent (claude)", "configured": false,
      "models": [{ "name": "haiku", "label": "Haiku" }, { "name": "sonnet", "label": "Sonnet" }, { "name": "opus", "label": "Opus" }, { "name": "fable", "label": "Fable" }],
      "default_model": "sonnet", "effort_levels": ["low", "medium", "high", "xhigh", "max"] },
    { "name": "codex-cli", "label": "CLI agent (codex)", "configured": false,
      "models": [], "default_model": null, "effort_levels": ["minimal", "low", "medium", "high"] }
  ]
}
```
`configured` is computed live (API key present in env / CLI binary on PATH) on every call — never cached, since the backend is stateless. CLI providers are omitted entirely when `MARBLE_REQUIRE_AUTH=true` (`backend/Billing.md`'s local-host/hosted-tier split — a hosted tier must not execute subprocesses for arbitrary authenticated users). `models` is a per-provider static list owned by that provider's own `ProviderSpec` (`backend/AI.md`, "LLM provider abstraction") — never introspected from a vendor API at request time. `effort_levels` is `null` for a provider/model with no reasoning-effort concept, or a list of accepted values for one that has it (e.g. Claude's extended thinking, a future reasoning-model provider); the client only ever renders an effort selector when this is non-null, never a hardcoded set of levels. Every `/ai/*` request body accepts optional `model`/`effort` fields alongside `provider` (below); omitted `model` falls back to that provider's own `default_model`, and an `effort` value outside the resolved provider's `effort_levels` is a `400`, not a silent clamp.

**CLI-agent providers get real `models`/`effort_levels` too (BACKEND-033)**, not always `[]`/`null` — `claude-cli`/`cli-agent` advertises `--model`'s own documented alias names (`sonnet`/`opus`/`haiku`/`fable`, not a raw versioned model id — an alias is the CLI's own stable abstraction over "whichever model currently sits at that tier," so this list doesn't need updating every time the underlying model changes) and `--effort`'s own documented enum (`low`/`medium`/`high`/`xhigh`/`max`, confirmed against `claude --help`). `codex-cli` advertises `effort_levels` (OpenAI's standard `reasoning_effort` vocabulary — `codex exec --help` doesn't enumerate its own `-c model_reasoning_effort=` accepted values the way claude's `--effort` does, so this is the best available source, not CLI-confirmed) but keeps `models: []` — codex's `--model` takes a raw, frequently-changing model id with no equivalent stable alias system, and guessing a hardcoded one risks silently breaking a real invocation.

## Error codes

Standard HTTP: `200` success · `400` invalid request · `401` unauthorized · `403` forbidden · `404` not found · `429` rate limited · `500` internal error.

## Timeouts

Normal requests: 10–30s. Streaming requests stay open until generation finishes.

## Rate limiting

Per-user, enforced by Billing (`backend/Backend.md`). Future dimensions: requests/hour, tokens/day, subscription tier.

## Future endpoints (out of MVP)

```
POST /ai/quiz   POST /ai/exam    POST /ai/check
POST /ai/heatmap POST /ai/translate POST /ai/image POST /ai/pdf
```
See `roadmap/`.
