"""SSE emitter (`docs/backend/Streaming.md`) with capped per-operation retry
(`docs/backend/ToolCalls.md`, "Retry strategy" / "Partial generation",
AI-003): the step after Validation —

    Tool Calls -> Validation -> Retry -> Streaming

Turns one ordered stream of tool calls into the canonical, in-order SSE event
sequence:

    connected -> generation_started -> (tool_call -> progress | warning* -> error)* -> done

Event shapes are the Python mirror of `packages/protocol/src/streaming.ts`
(INFRA-008) — a `dict` with `type` and `payload`, never redefined ad hoc.
`ToolCallEvent.payload` there is typed as the full `ToolCall` (`id`, `type`,
`payload`), not the looser `{tool, arguments}` shorthand in Streaming.md's
prose example, so that's the shape emitted here.

The stream is append-only: this module only ever yields forward, it never
retracts or rewrites a previously yielded event. `done` is always the last
event, even for an empty tool-call list, so a caller iterating the generator
to exhaustion always terminates.

Retry (AI-003): each call is validated in isolation, in order
(`_validate_one`, which delegates to `tool_validator.validate_stream` rather
than duplicating its checks). When a call fails and a `provider` is supplied,
only that call is regenerated (`docs/backend/ToolCalls.md`: "only the failed
operation is regenerated — the whole generation is never restarted"), up to
`max_retries` times, each attempt announced by a `warning` event. A call that
still fails once retries are exhausted becomes an `error` event and the
result is `partial` — matching Streaming.md's "Partial completion" — but
already-accepted calls are kept and later calls in the stream are still
attempted (`docs/backend/ToolCalls.md`: "Completed operations are never
discarded automatically"). Passing no `provider` (the pre-AI-003 default)
means zero retries: a rejection goes straight to an `error` event.

`stream_reply` (AI-004) is the chat sibling of `stream_generation`: it turns
`LLMProvider.generate_reply`'s ordered `ReplyItem` stream into the chat event
sequence from `docs/backend/Streaming.md` —

    connected -> generation_started -> (text_delta | tool_call | error)* -> done

A `TextDelta` always becomes a `text_delta` event. A `ToolCall` is validated
against the running known-id set exactly like `stream_generation` (reusing
`_validate_one`) and becomes a `tool_call` event, or an `error` event on
failure. There is deliberately no retry here (`docs/backend/AI.md`,
"Chat: interleaved text and tool calls") — a dropped bad call plus an
`error` event is acceptable for MVP chat, unlike AI-003's capped retry for
`generate`/`improve`. There is no `progress` event either
(`docs/backend/Streaming.md`: "`progress` is generation-endpoints-only").
"""
from collections.abc import Iterable, Iterator
from typing import Optional

from marble_server.llm_provider import LLMProvider, ReplyItem, TextDelta
from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall
from marble_server.tool_validator import RejectedToolCall, validate_stream

MAX_RETRIES_DEFAULT = 2

# Mirrors tool_validator._CREATE_TYPES: the tool types that mint a new id,
# which must join `known_ids` once accepted so later calls in the stream can
# reference it. Kept as a local literal rather than importing a private name
# across modules.
_CREATE_TYPES = {"create_card", "create_edge", "create_group"}

_SCHEMAS_BY_NAME: dict[str, dict] = {schema["name"]: schema for schema in CANONICAL_TOOL_SCHEMAS}


def connected_event() -> dict:
    return {"type": "connected", "payload": {}}


def generation_started_event() -> dict:
    return {"type": "generation_started", "payload": {}}


def tool_call_event(call: ToolCall) -> dict:
    return {
        "type": "tool_call",
        "payload": {"id": call.id, "type": call.type, "payload": call.payload},
    }


def progress_event(completed: int, total: int) -> dict:
    return {"type": "progress", "payload": {"completed": completed, "total": total}}


def warning_event(message: str) -> dict:
    return {"type": "warning", "payload": {"message": message}}


def text_delta_event(text: str) -> dict:
    return {"type": "text_delta", "payload": {"text": text}}


def error_event(message: str) -> dict:
    return {"type": "error", "payload": {"message": message}}


def done_event(*, partial: bool) -> dict:
    return {"type": "done", "payload": {"partial": partial}}


# Human-readable phrasing for each tool type, used only to make the
# chat-visible error message read as a sentence instead of a raw type/id/
# reason dump (AI-007: the validator's `reason` stays verbatim -- it is the
# accurate, debuggable part -- this only wraps it in plain language).
_ACTION_DESCRIPTIONS: dict[str, str] = {
    "create_card": "create a card",
    "update_card": "update a card",
    "delete_card": "delete a card",
    "move_card": "move a card",
    "create_edge": "create a connection",
    "update_edge": "update a connection",
    "delete_edge": "delete a connection",
    "create_group": "create a group",
    "update_group": "update a group",
    "delete_group": "delete a group",
}


def _error_message(rejected: RejectedToolCall) -> str:
    call = rejected.tool_call
    action = _ACTION_DESCRIPTIONS.get(call.type, call.type)
    return f"Couldn't {action} ({call.id}): {rejected.reason}"


def _validate_one(call: ToolCall, known_ids: set[str]) -> Optional[RejectedToolCall]:
    """Validate one call in isolation against the ids known so far, by
    running `tool_validator.validate_stream` over a single-item stream —
    reuses its schema/duplicate-id/reference checks instead of duplicating
    them. Returns None if `call` is valid."""
    result = validate_stream([call], snapshot_ids=known_ids)
    return None if result.accepted else result.rejected[0]


def _regenerate(provider: LLMProvider, rejected: RejectedToolCall) -> Optional[ToolCall]:
    """Ask `provider` for one corrected replacement of the failed call,
    scoped to just that operation and its validation error — never the
    whole generation (`docs/backend/ToolCalls.md`, "Retry strategy"). The
    tool schema list is narrowed to the failed call's own type so the
    provider's native function-calling is steered toward one corrected
    call. Returns None if the provider produced nothing usable, which
    counts as one more failed attempt rather than a crash."""
    call = rejected.tool_call
    schema = _SCHEMAS_BY_NAME.get(call.type)
    system_prompt = (
        f"The following {call.type} tool call failed validation. Emit exactly "
        f"one corrected {call.type} call that fixes the problem below — do not "
        "emit any other operation."
    )
    user_prompt = f"Failed call payload: {call.payload}\nValidation error: {rejected.reason}"
    candidates = provider.generate_tool_calls(
        system_prompt=system_prompt,
        user_prompt=user_prompt,
        tool_schemas=[schema] if schema is not None else CANONICAL_TOOL_SCHEMAS,
    )
    return candidates[0] if candidates else None


def stream_generation(
    tool_calls: Iterable[ToolCall],
    *,
    snapshot_ids: Iterable[str] = (),
    provider: Optional[LLMProvider] = None,
    max_retries: int = MAX_RETRIES_DEFAULT,
) -> Iterator[dict]:
    """Validate `tool_calls` and yield the SSE event sequence for them, in
    order. Every accepted call becomes a `tool_call` event followed by a
    `progress` event. A call that fails validation is retried up to
    `max_retries` times when `provider` is given (AI-003) — each attempt
    yields a `warning` event — and becomes an `error` event only once
    retries are exhausted (or immediately, if no `provider` was supplied).
    `done` is always yielded last, with `partial=True` iff any call was
    ultimately rejected (`docs/backend/Streaming.md`, "Partial completion")."""
    yield connected_event()
    yield generation_started_event()

    calls = list(tool_calls)
    known_ids = set(snapshot_ids)
    total = len(calls)
    completed = 0
    any_rejected = False

    for call in calls:
        candidate = call
        attempts = 0
        rejection = _validate_one(candidate, known_ids)

        while rejection is not None and provider is not None and attempts < max_retries:
            attempts += 1
            yield warning_event(
                f"Retrying {call.type} {call.id} (attempt {attempts}/{max_retries}): {rejection.reason}"
            )
            regenerated = _regenerate(provider, rejection)
            if regenerated is not None:
                candidate = regenerated
            rejection = _validate_one(candidate, known_ids)

        if rejection is None:
            yield tool_call_event(candidate)
            completed += 1
            yield progress_event(completed, total)
            if candidate.type in _CREATE_TYPES:
                known_ids.add(candidate.id)
        else:
            any_rejected = True
            yield error_event(_error_message(rejection))

    yield done_event(partial=any_rejected)


def stream_reply(
    items: Iterable[ReplyItem],
    *,
    known_ids: Iterable[str] = (),
) -> Iterator[dict]:
    """Validate and yield the SSE event sequence for one chat turn's ordered
    `ReplyItem`s (`LLMProvider.generate_reply`, AI-004), in emission order.
    A `TextDelta` becomes a `text_delta` event unconditionally. A `ToolCall`
    is validated against `known_ids` (extended with each accepted call's id,
    exactly like `stream_generation`) and becomes a `tool_call` event, or an
    `error` event if invalid — with no retry (`docs/backend/AI.md`, "Chat:
    interleaved text and tool calls"). `done` is always yielded last, with
    `partial=True` iff any tool call was rejected."""
    yield connected_event()
    yield generation_started_event()

    ids = set(known_ids)
    any_rejected = False

    for item in items:
        if isinstance(item, TextDelta):
            yield text_delta_event(item.text)
            continue

        rejection = _validate_one(item, ids)
        if rejection is None:
            yield tool_call_event(item)
            if item.type in _CREATE_TYPES:
                ids.add(item.id)
        else:
            any_rejected = True
            yield error_event(_error_message(rejection))

    yield done_event(partial=any_rejected)
