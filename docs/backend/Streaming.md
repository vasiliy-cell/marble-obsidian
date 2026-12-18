# Streaming

Version: MVP v1

Canonical definition of the streaming protocol. Every AI generation endpoint (`backend/API.md`) streams progress over **Server-Sent Events (SSE)**. The connection stays open until generation finishes. The stream is **append-only**: events are emitted in order and never retracted.

## Why streaming

Long AI operations must never leave the user staring at a spinner. As each validated tool call is produced, it is streamed and applied to the Pending Canvas immediately, so the user watches the map evolve live (`client/Canvas.md`).

## Event sequence

A typical generation (`/ai/generate`):

```
connected → generation_started → tool_call → tool_call → progress → tool_call → done
```

A typical chat turn (`/ai/chat`, `/ai/explain`) — text and tool calls interleave in
whatever order the model produces them, since chat is one call with tools attached
and no separate text-vs-tools mode (`backend/AI.md`, "Chat: interleaved text and
tool calls"):

```
connected → generation_started → (text_delta | tool_call | warning | error)* → done
```

`progress` is generation-endpoints-only — it reports completion against a known
total from a pre-validated batch, which a live chat turn doesn't have.

## Event format

Every event has a `type` and a `payload`:

```json
{ "type": "...", "payload": { } }
```

## Event types

**connected** — stream opened.
```json
{ "type": "connected" }
```

**generation_started** — the model has begun producing operations.
```json
{ "type": "generation_started" }
```

**tool_call** — one validated, atomic operation. The client applies it to the Pending Canvas immediately. Payload shape is defined in `backend/ToolCalls.md`.
```json
{ "type": "tool_call", "payload": { "tool": "create_card", "arguments": { } } }
```

**text_delta** — chat-only. One incremental fragment of assistant text, in emission order. Emitted only by `/ai/chat` and `/ai/explain`; `/ai/generate` never emits it. There is no separate "final assembled message" event — the full reply is defined as the in-order concatenation of a turn's `text_delta` payloads; the client (`client/Chat.md`) accumulates and persists that concatenation itself.
```json
{ "type": "text_delta", "payload": { "text": "..." } }
```

**progress** — optional progress signal.
```json
{ "type": "progress", "payload": { "completed": 12, "total": 20 } }
```

**warning** — non-fatal (e.g. an operation is being retried). The client surfaces it; generation continues.
```json
{ "type": "warning", "payload": { "message": "Retrying operation..." } }
```

**error** — a specific operation failed after retries. Generation may continue or stop.
```json
{ "type": "error", "payload": { "message": "Card #11 failed." } }
```

**done** — terminal event. `partial` reflects whether every requested operation succeeded.
```json
{ "type": "done", "payload": { "partial": false } }
```

## Partial completion

When retries are exhausted, generation stops but keeps what it produced, then emits `done(partial: true)` (`backend/ToolCalls.md`):

```
20 cards requested → 17 generated → 18th fails → retries fail → done(partial: true)
```

The client still offers Accept / Reject / Regenerate on the partial Pending Canvas, and clearly marks it as partial (`client/Chat.md`).
