# Agent Guide

Version: MVP v1

Marble's backend (`apps/server`) is a documented REST + SSE API (project-owner
decision 2026-08-22: the backend becomes usable by third parties, including
CLI coding agents calling it directly). This guide gets an external client —
human or agent — from nothing to a parsed tool-call stream, using only `curl`
against a running server (`backend/LocalHost.md` gets one running). It
duplicates no contract: endpoint shapes are `backend/API.md`, SSE event
shapes are `backend/Streaming.md`, tool-call payloads are `backend/
ToolCalls.md`. This guide is the walkthrough that ties them together.

Every example below was run against a real local server (real Gemini calls,
not mocked) to confirm it works as written.

## Before you start: the invariants you must uphold

Marble's client (the Obsidian plugin) is not the only possible caller of this
API anymore, but the API's contract still assumes a client that behaves like
it. An external agent driving this API directly must uphold the same rules
(`02-Architecture.md`, `backend/ToolCalls.md`):

- **The server never mutates anything on your behalf.** `/ai/*` endpoints
  return a list of *tool calls* over SSE — proposed operations — never a
  Canvas. Applying them (or not) is entirely your job. There is no
  server-side "Pending" state to accept/reject against; Pending is a
  client-side concept (`client/Canvas.md`) you must implement yourself if you
  want an accept/reject/regenerate workflow.
- **`tmp_`-prefixed ids are yours to resolve.** A `create_card`/`create_edge`/
  `create_group` tool call carries a `tmp_`-prefixed id, not a real one — the
  server never mints Canvas ids. Before you can treat that object as
  permanent, mint your own stable id for it and rewrite every later reference
  to that `tmp_` id (an edge's `from`/`to`, etc.) through your own `{tmp_id →
  real_id}` map. Tool calls arrive in order, so a `tmp_` id always appears
  before anything that references it.
- **The server never sets coordinates.** `create_card`'s optional `position`
  field, if present, is a hint at best — you own layout. Don't treat it as
  authoritative placement.
- **The server is stateless.** It never remembers your previous request. If
  you're building a multi-turn `/ai/chat` conversation, you resend the
  relevant history yourself on every call (see step 5).

If you just want raw answers to questions about a Source (no map-building),
skip straight to `/ai/explain` (step 6) and ignore the tool-call machinery
entirely — most calls emit none.

## Step 0 — have a server to talk to

`backend/LocalHost.md` covers getting `apps/server` running
(`http://127.0.0.1:8000` by default) with your own `GEMINI_API_KEY`. Nothing
below is specific to local-host — the same requests work against any deployed
instance, just change the base URL. All endpoints are versioned under
`/api/v1`.

```
BASE=http://127.0.0.1:8000/api/v1
```

## Step 1 — register (or log in)

```
curl -s -X POST $BASE/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email": "agent@example.com", "password": "correct horse battery staple"}'
```

```json
{"userId": "1", "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...."}
```

Already registered? Use `POST /auth/login` with the same body shape instead
— it returns `{ "token", "expires" }` (`expires` is a Unix timestamp).

Save the token; every other call below sends it as
`Authorization: Bearer <token>`.

```
TOKEN=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9....
```

## Step 2 — confirm the token works

```
curl -s $BASE/user -H "Authorization: Bearer $TOKEN"
```

```json
{"userId": "1", "email": "agent@example.com"}
```

## Step 3 — add a source

```
curl -s -X POST $BASE/sources/upload \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "canvasId": "canvas1",
    "type": "text",
    "content": "TCP (Transmission Control Protocol) is a connection-oriented protocol that guarantees reliable, ordered delivery of a stream of bytes between applications. It establishes a connection via a three-way handshake before data transfer begins."
  }'
```

```json
{"id": "1", "status": "ready"}
```

`type` is `"text"` or `"markdown"` here; `POST /sources/url` takes
`{ "url": "..." }` instead and ingests server-side.
Keep the returned `id` — you'll reference it as a source to attach in step 4,
and it's what `PUT /sources/:id/content` (step 7) re-syncs later.

## Step 4 — generate a map, and parse the stream

```
curl -s -N -X POST $BASE/ai/generate \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"canvas": {"cards": [], "edges": [], "groups": []}, "sources": ["1"]}'
```

`-N` disables curl's output buffering — required for SSE, since the
connection stays open until generation finishes (`backend/Streaming.md`).
`canvas` is always the **full current snapshot** you own (empty here — a
fresh map); `sources` is the list of source ids to attach as RAG context. The
response is `text/event-stream`, one `data: <json>\n\n` line per event:

```
data: {"type": "connected", "payload": {}}

data: {"type": "generation_started", "payload": {}}

data: {"type": "tool_call", "payload": {"id": "tmp_group_tcp", "type": "create_group", "payload": {"title": "Transmission Control Protocol (TCP)", "color": "#3B82F6", "id": "tmp_group_tcp"}}}

data: {"type": "progress", "payload": {"completed": 1, "total": 9}}

data: {"type": "tool_call", "payload": {"id": "tmp_card_tcp_overview", "type": "create_card", "payload": {"id": "tmp_card_tcp_overview", "title": "Transmission Control Protocol (TCP)", "front": "TCP (Transmission Control Protocol) is a connection-oriented transport-layer protocol that guarantees reliable, ordered delivery of a stream of bytes between communicating applications.", "back": "What type of protocol is TCP, and what primary delivery guarantees does it offer to network applications?", "position": {"x": 0, "y": 0}}}}

...

data: {"type": "tool_call", "payload": {"id": "tmp_edge_tcp_handshake", "type": "create_edge", "payload": {"id": "tmp_edge_tcp_handshake", "from": "tmp_card_tcp_overview", "to": "tmp_card_three_way_handshake", "type": "DEPENDS_ON", "label": "established via", "description": "TCP establishes its connection using a three-way handshake before transmitting data."}}}

data: {"type": "progress", "payload": {"completed": 9, "total": 9}}

data: {"type": "done", "payload": {"partial": false}}
```

Applying this stream (per the invariants above):

1. On each `tool_call` whose `payload.type` creates something
   (`create_card`/`create_edge`/`create_group`), mint a real id for its
   `tmp_`-prefixed `payload.payload.id` and record `{tmp_id → real_id}`.
2. Rewrite any `tmp_` reference in that same tool call's payload (e.g. an
   edge's `from`/`to`) through the map before applying it — real ids you
   already know pass through unchanged.
3. `update_card`/`update_group`'s `changes` may itself reference a `tmp_` id
   minted earlier in this same stream (see the `groupId` updates above) —
   resolve those too.
4. Stop and inspect `done.payload.partial` — `true` means some operations
   failed after retries; what did arrive is still complete and safe to keep
   (`backend/ToolCalls.md`, "Partial generation").

**Removed, project-owner decision 2026-09-08**: `POST /ai/improve` (editing an
existing map via a one-off instruction) is gone — to edit an existing map, send
an `/ai/chat` turn instead (`Step 5` below) with `"canvas"` in `contexts` and
the current Canvas attached; it emits the same `create`/`update`/`move`/
`delete` tool calls `/ai/generate` does.

## Step 5 — a chat turn

```
curl -s -N -X POST $BASE/ai/chat \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "canvasId": "canvas1",
    "message": "In one short sentence, what does TCP guarantee?",
    "contexts": ["source"],
    "canvas": {},
    "history": []
  }'
```

```
data: {"type": "connected", "payload": {}}

data: {"type": "generation_started", "payload": {}}

data: {"type": "text_delta", "payload": {"text": "TCP guarantees reliable, ordered delivery of a stream of bytes between applications."}}

data: {"type": "done", "payload": {"partial": false}}
```

`text_delta` events interleave with `tool_call` events in emission order —
there's no separate "final message" event; the full reply is the in-order
concatenation of a turn's `text_delta.payload.text` values
(`backend/Streaming.md`). The server is stateless: to continue this
conversation, resend a bounded window of prior turns yourself as `history`
(`[{ "role": "user" | "assistant", "content": "..." }]`) on the next call —
it isn't persisted for you.

`contexts` is yours to choose from `{source, canvas, learning, local}`
(`backend/AI.md`) — the server never infers which to attach. This example
asked only for `source`; add `"canvas"` to let the model see (and reference
ids from) your current map.

## Step 6 — one-off question, no conversation state

`POST /ai/explain` is `/ai/chat`'s shape with a `question` field instead of
`message`, and no `history` — "usually no tool calls," a single question with
no implied prior turn (`backend/API.md`).

## Step 7 — keep a source's content in sync

If the underlying content changes and you want to update it without losing
the id (and without re-running `/ai/generate` against a duplicate source):

```
curl -s -X PUT $BASE/sources/1/content \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"content": "..."}'
```

Same response shape as `/sources/upload`. Only `TEXT`/`MARKDOWN` sources
support this (`400` otherwise) — re-sync for `URL` sources isn't
implemented yet.

## Other endpoints

- `GET /sources` — list your sources: `[{ "id", "title", "type" }]`.
- `DELETE /sources/:id` — stop retrieving from a source. Does not touch
  anything you've already built from it.
- `GET /ai/system-prompt` — read-only; returns the app's current Base System
  Prompt per mode (`generate`/`chat`/`explain`). No request body,
  plain JSON (not SSE). Useful if you want to see exactly what instructions
  the model is already given before writing your own request.

## Errors and limits

Standard HTTP codes (`backend/API.md`, "Error codes"): `400` bad request,
`401` unauthorized, `404` not found, `413` content too large, `429` rate
limited **or** daily AI-request cap reached, `502` the embedding/LLM provider
call itself failed (transient — retry later), `500` server misconfigured
(e.g. no `GEMINI_API_KEY` on a local-host instance you don't control).

## OpenAPI

The server also serves a machine-readable OpenAPI schema at `/openapi.json`
(interactive docs at `/docs`) — useful for generating a typed client, but it
cannot express SSE event sequencing or the tool-call payload union; treat
this guide plus `backend/Streaming.md`/`backend/ToolCalls.md` as the
authoritative contract for those.

## Bring your own key / self-hosting

There is no company-hosted instance at MVP launch — you run the server
yourself. `backend/LocalHost.md` covers installation, environment variables,
and troubleshooting end to end.

## Out of scope (see `backend/API.md`'s "Future endpoints")

No MCP server and no shipped CLI tool exist for this API yet — an agent
speaks to it over plain HTTP/SSE as shown above. That shape (if any) is a
separate, non-MVP decision (`roadmap/` — BACKEND-020), not part of this
guide.
