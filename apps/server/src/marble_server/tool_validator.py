"""Tool Validator (`docs/backend/ToolCalls.md`, "Validation"): the step
between generation and streaming —

    Tool Calls -> Validation -> Streaming

Every tool call is checked, in order, before it may reach the client:

  - schema — required fields present, declared types match, enum values
    valid (reuses `tool_calls.CANONICAL_TOOL_SCHEMAS`, the same schema
    handed to the provider's native function-calling API)
  - tmp_ id scheme — a create_* call must mint an id prefixed `tmp_`
    (`docs/backend/ToolCalls.md`, "ID scheme"); the client's resolveId only
    maps tmp_-prefixed refs, so a non-tmp_ minted id would pass this
    validator yet dangle unresolved on apply
  - duplicate ids — a create_* call must not mint an id that's already a
    real snapshot id or was created earlier in this stream
  - reference validity — every id a call targets or points at (`id` for
    update/delete/move, `from`/`to` for create_edge, `changes.groupId` for
    update_card) must resolve to a real snapshot id or a `tmp_` id created
    earlier in this same ordered stream (`docs/backend/ToolCalls.md`,
    "ID scheme")

`ToolCall.__post_init__` (`tool_calls.py`, AI-001) already guarantees a known
`type` and `id == payload["id"]` at construction time — this module covers
everything AI-001 deliberately left for AI-002.

Validation never raises on a bad individual tool call; it drops it into
`rejected` and keeps going, so one bad operation cannot blank out an entire
generation. Deciding whether to retry a rejected operation is AI-003 (capped
retry + partial completion), not this module.
"""
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Optional

from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall

_SCHEMAS_BY_NAME: dict[str, dict] = {schema["name"]: schema for schema in CANONICAL_TOOL_SCHEMAS}

_CREATE_TYPES = {"create_card", "create_edge", "create_group"}

# Payload fields, per tool type, that reference an id created/existing
# elsewhere on the canvas rather than the id this call itself mints.
_REFERENCE_FIELDS: dict[str, tuple[str, ...]] = {
    "update_card": ("id",),
    "delete_card": ("id",),
    "move_card": ("id",),
    "create_edge": ("from", "to"),
    "update_edge": ("id",),
    "delete_edge": ("id",),
    "update_group": ("id",),
    "delete_group": ("id",),
}

_JSON_TYPES: dict[str, type] = {
    "string": str,
    "boolean": bool,
    "object": dict,
    "array": list,
}

# Known Card fields the LLM is nonetheless forbidden from setting via
# `update_card.changes` (AI-006, `docs/backend/AI.md`): the client owns
# layout (`position`; `move_card` is the sanctioned position op) and the
# backend never sets `reviewEnabled`. Unlike a genuinely unknown/future
# field (silently ignored by `_validate_schema` below), these are
# recognized Card fields removed from `tool_calls._UPDATABLE_CARD_FIELDS`
# on purpose, so a stray LLM-emitted value must be rejected outright rather
# than pass through ignored.
_FORBIDDEN_UPDATE_CARD_CHANGES_FIELDS = frozenset({"position", "reviewEnabled"})


@dataclass(frozen=True)
class RejectedToolCall:
    """A tool call that failed validation and was dropped before streaming."""

    tool_call: ToolCall
    reason: str


@dataclass(frozen=True)
class ValidatedStream:
    """The result of validating one ordered stream of tool calls.
    `accepted` preserves the original order and is exactly what may reach
    the client; `rejected` exists for logging/retry (AI-003), never for the
    client (`docs/backend/ToolCalls.md`: "Invalid tool calls never reach the
    client")."""

    accepted: list[ToolCall]
    rejected: list[RejectedToolCall]


def _validate_value_type(value: Any, schema: dict) -> bool:
    expected = schema.get("type")
    if expected == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return False
    elif expected is not None:
        py_type = _JSON_TYPES.get(expected)
        if py_type is not None and not isinstance(value, py_type):
            return False
    if "enum" in schema and value not in schema["enum"]:
        return False
    return True


def _validate_schema(payload: Any, parameters: dict) -> Optional[str]:
    """Check `payload` against one tool's canonical JSON-Schema `parameters`.
    Recurses into nested objects/arrays (e.g. `position`, `changes`) so a
    malformed nested field is caught the same way a top-level one is.
    Returns a human-readable reason on failure, or None if valid."""
    if not isinstance(payload, dict):
        return "payload is not an object"

    properties = parameters.get("properties", {})
    for name in parameters.get("required", []):
        if name not in payload:
            return f"missing required field {name!r}"

    for name, value in payload.items():
        prop_schema = properties.get(name)
        if prop_schema is None:
            continue  # unknown extra fields are ignored, not rejected
        if not _validate_value_type(value, prop_schema):
            return f"field {name!r} does not match schema"
        if prop_schema.get("type") == "object" and "properties" in prop_schema:
            nested_error = _validate_schema(value, prop_schema)
            if nested_error is not None:
                return f"field {name!r}: {nested_error}"
        if prop_schema.get("type") == "array" and isinstance(value, list) and "items" in prop_schema:
            item_schema = prop_schema["items"]
            for index, item in enumerate(value):
                if not _validate_value_type(item, item_schema):
                    return f"field {name!r}[{index}] does not match schema"

    return None


def _reference_error(call: ToolCall, known_ids: set[str]) -> Optional[str]:
    for field in _REFERENCE_FIELDS.get(call.type, ()):
        ref_id = call.payload.get(field)
        if ref_id is not None and ref_id not in known_ids:
            return f"{field} references unknown id: {ref_id!r}"
    if call.type == "update_card":
        group_id = call.payload.get("changes", {}).get("groupId")
        if group_id is not None and group_id not in known_ids:
            return f"changes.groupId references unknown id: {group_id!r}"
    return None


def validate_stream(
    tool_calls: Iterable[ToolCall],
    *,
    snapshot_ids: Iterable[str] = (),
) -> ValidatedStream:
    """Validate one ordered stream of tool calls before any of it is
    streamed to the client. `snapshot_ids` are the real ids already on the
    Canvas (`docs/backend/ToolCalls.md`, "ID scheme"); ids minted by valid
    `create_*` calls are added to the known set as validation walks the
    stream, so later calls may reference them but earlier calls may not — a
    call that itself fails validation never joins the known-id set, so
    anything referencing it is correctly rejected too."""
    known_ids = set(snapshot_ids)
    accepted: list[ToolCall] = []
    rejected: list[RejectedToolCall] = []

    for call in tool_calls:
        schema = _SCHEMAS_BY_NAME.get(call.type)
        if schema is None:
            # Unreachable via a real ToolCall (its __post_init__ already
            # rejects unknown types) — kept for defense in depth.
            rejected.append(RejectedToolCall(call, f"unknown tool call type: {call.type!r}"))
            continue

        schema_error = _validate_schema(call.payload, schema["parameters"])
        if schema_error is not None:
            rejected.append(RejectedToolCall(call, schema_error))
            continue

        if call.type == "update_card":
            forbidden = _FORBIDDEN_UPDATE_CARD_CHANGES_FIELDS & call.payload.get("changes", {}).keys()
            if forbidden:
                rejected.append(
                    RejectedToolCall(call, f"changes contains forbidden field(s): {sorted(forbidden)}")
                )
                continue

        if call.type in _CREATE_TYPES and call.id in known_ids:
            rejected.append(RejectedToolCall(call, f"duplicate id: {call.id!r}"))
            continue

        if call.type in _CREATE_TYPES and not call.id.startswith("tmp_"):
            rejected.append(RejectedToolCall(call, f"create id must start with 'tmp_': {call.id!r}"))
            continue

        reference_error = _reference_error(call, known_ids)
        if reference_error is not None:
            rejected.append(RejectedToolCall(call, reference_error))
            continue

        accepted.append(call)
        if call.type in _CREATE_TYPES:
            known_ids.add(call.id)

    return ValidatedStream(accepted=accepted, rejected=rejected)
