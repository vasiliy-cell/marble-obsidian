# Tool Calls

Version: MVP v1

Canonical definition of the tool-calling protocol. The LLM never edits the Canvas directly — it communicates exclusively through tool calls. Every map modification is one or more atomic operations. This protocol makes AI behavior deterministic, debuggable, and safe.

```
User request → LLM → Tool Calls → Validation → Streaming → Pending Canvas → Accept / Reject → Real Canvas
```

## Design principles

- **AI never returns a whole Canvas.** Returning the entire Canvas would cause race conditions, accidental overwrites, poor streaming, and impossible conflict resolution. AI emits individual operations instead.
- **Atomic.** One tool call = one action. Never bundle create_card + create_edge into one call.
- **Ordered.** Execution order matters (an edge depends on both its cards already existing). Order is preserved.
- **Deterministic / replayable.** "Replayable" means: applying the **same saved list of tool calls** to the same starting Canvas always produces the same Pending Canvas. It does **not** mean the LLM is deterministic — re-running generation (Regenerate) may produce a different list. Determinism is a property of *applying* tool calls, never of *generating* them.
- **Human-readable.** Tool calls stay understandable during debugging.
- **Safe.** No tool call may modify user data outside the Pending workflow.

## Supported tools (MVP)

```
create_card   update_card   delete_card   move_card
create_edge   update_edge   delete_edge
create_group  update_group  delete_group
```

Ten tools. `merge_cards` was intentionally removed — merging two two-sided cards raises unresolved questions (which side wins, where edges of the eaten card go, whose learning state survives) and adds no value to the core loop. It is not deferred; it is dropped.

## Common structure

```ts
ToolCall {
  id: string
  type: string
  payload: object   // shape depends on type
}
```

Entity fields referenced below are canonical in `data-model/`.

## ID scheme (load-bearing — read before implementing generation)

Two kinds of IDs flow through a generation:

- **Real IDs** — stable UUIDs owned by objects already on the Canvas. They appear in the snapshot sent to the LLM (`backend/AI.md`). The LLM references them **verbatim** and they never change (editing a card does not change its ID; only deleting removes it).
- **Temporary IDs** — placeholders the LLM assigns to objects it creates **within this generation**, prefixed `tmp_` (e.g. `tmp_1`, `tmp_2`). They exist only so that later tool calls in the same ordered stream can reference not-yet-created objects.

**Who mints real IDs:** the **client**, at apply time (the client owns the Canvas — the stateless backend never mints Canvas IDs). When applying tool calls to the Pending Canvas, the client:

1. mints a fresh UUID for every `tmp_` object,
2. keeps a ref map `{ tmp_id → real_uuid }`,
3. rewrites every reference (`from`, `to`, `id`) through the map — real IDs pass through unchanged, `tmp_` IDs resolve to their new UUID.

Because tool calls are **ordered**, a card's `tmp_` ID always appears before the edge that uses it. This scheme is provider-agnostic: a `tmp_` ID is just a string any LLM can emit, so it survives the move to multiple providers unchanged.

## Tool-call mechanism (native function-calling)

The LLM emits tool calls via each provider's **native function/tool-calling API**, not free-text JSON. Vendor differences (Gemini / Anthropic / OpenAI schema and response formats) are isolated in a per-provider **adapter** inside the LLM Provider abstraction (`backend/AI.md`). The adapter (a) translates the canonical tool schema from `packages/protocol` into the vendor's tool format, and (b) parses the vendor's tool-call output back into the canonical `ToolCall`. Everything above the adapter sees only canonical `ToolCall`s. If a future provider lacks reliable native tool-calling, its adapter may fall back to strict-JSON parsing — the canonical interface stays identical. The CLI-agent providers (`backend/AI.md`) are exactly this fallback case in practice: their adapter has the model write a strict-JSON operations file via a native file-write tool rather than using a vendor function-calling API at all (BACKEND-031).

## Card tools

**create_card** — creates one card. Uses a `tmp_` ID (the client mints the real UUID on apply, see ID scheme). `position` is **optional** — for AI-generated cards the client computes layout with elkjs and ignores/deprioritizes any position the model gives (`client/Canvas.md`, auto-layout). **Fixed, project-owner decision 2026-09-11** (live-testing report: a chat-created card's `title` came back identical to its own `front`, which the UI correctly renders as two separate fields — reading as the same text printed twice): `title` is a short label, not a second content field (`client/Canvas.md`, "Visual design") — the schema's own `description` for it now says so explicitly and tells the model to leave it empty rather than repeat front/back, since it previously carried zero guidance at all (unlike `front`/`back`, AI-008).
```json
{ "type": "create_card", "payload": {
  "id": "tmp_1", "title": "TCP",
  "front": "What is TCP?", "back": "Transmission Control Protocol"
}}
```

**update_card** — only changed fields are included; `id` is an existing real ID from the snapshot.
```json
{ "type": "update_card", "payload": { "id": "card_9f3a...", "changes": { "back": "Updated text" } } }
```

**delete_card** — removes one card. The client then removes connected edges and updates groups (`client/Canvas.md`).
```json
{ "type": "delete_card", "payload": { "id": "card_9f3a..." } }
```

**move_card** — rarely emitted by AI (layout is the client's job); mostly used to persist manual moves.
```json
{ "type": "move_card", "payload": { "id": "card_9f3a...", "position": { "x": 500, "y": 120 } } }
```

## Edge tools

**create_edge** — `from`/`to` may reference real snapshot IDs or `tmp_` IDs created earlier in this stream. Both referenced cards must exist by the time the edge is applied (hence ordering matters).
```json
{ "type": "create_edge", "payload": {
  "id": "tmp_e1", "from": "tmp_1", "to": "card_9f3a...", "type": "USES", "label": "uses"
}}
```

**update_edge** — change label, type, description, or weight. **delete_edge** — remove one relationship by id.


## Group tools

**create_group** — cards are usually attached afterwards.
```json
{ "type": "create_group", "payload": { "id": "tmp_g1", "title": "Networking", "color": "blue" } }
```

**update_group** — change title, size, or color. **delete_group** — removes the group only; its cards remain.

## Validation

Every tool call is validated **before** it is streamed to the client. Checks: valid JSON, schema, required fields, valid enum values, duplicate IDs, and reference validity — a referenced ID must resolve either to a real snapshot ID or to a `tmp_` ID created earlier in this same ordered stream (see ID scheme). Invalid tool calls never reach the client.

## Retry strategy

If validation fails, only the failed operation is regenerated — the whole generation is never restarted. Retries are capped.

```
Tool call → validation failed → retry (≤ max) → validation → success
```

## Partial generation

If retries are exhausted, generation stops but keeps everything already produced:

```
… → operation fails → stop → emit error event → done(partial: true)
```

The client still offers Accept / Reject / Regenerate on the partial Pending Canvas. Completed operations are never discarded automatically.

## Streaming & Pending

Each valid tool call is streamed and applied to the Pending Canvas immediately, so the user watches the map evolve live. The Pending clone/apply and the Accept/Reject/Regenerate semantics are defined in `client/Canvas.md`; the wire events are defined in `backend/Streaming.md`.

## Future tools

Additional operations may be added in later versions without breaking the protocol. See `roadmap/`.
