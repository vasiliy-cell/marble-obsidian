"""Canonical tool-call schema — the Python mirror of `packages/protocol/src/
tool-calls.ts` (`docs/backend/AI.md`, "LLM provider abstraction").

The LLM provider abstraction (`marble_server.llm_provider`) must emit/parse
this exact shape regardless of vendor, so nothing above a provider's adapter
ever sees vendor-specific response structures. Field names and required/
optional-ness mirror `packages/types` (`Card`, `Edge`, `Group`) and
`packages/protocol/src/tool-calls.ts`'s payload interfaces exactly — this
module does not invent new fields.
"""
import re
from dataclasses import dataclass

TOOL_CALL_TYPES: tuple[str, ...] = (
    "create_card",
    "update_card",
    "delete_card",
    "move_card",
    "create_edge",
    "update_edge",
    "delete_edge",
    "create_group",
    "update_group",
    "delete_group",
)


@dataclass(frozen=True)
class ToolCall:
    """One validated, atomic operation (`packages/protocol/src/tool-calls.ts`).

    `id` is the target/created entity id — a real UUID or a `tmp_` placeholder
    minted by the LLM (`docs/backend/AI.md`'s ID scheme) — and always equals
    `payload["id"]`; it is duplicated at this level because that is the wire
    shape `ToolCallEvent` streams to the client (`packages/protocol/src/
    streaming.ts`).
    """

    id: str
    type: str
    payload: dict

    def __post_init__(self) -> None:
        if self.type not in TOOL_CALL_TYPES:
            raise ValueError(f"unknown tool call type: {self.type!r}")
        if self.payload.get("id") != self.id:
            raise ValueError("ToolCall.id must equal payload['id']")


_POSITION_SCHEMA = {
    "type": "object",
    "properties": {"x": {"type": "number"}, "y": {"type": "number"}},
    "required": ["x", "y"],
}

_EDGE_TYPE_SCHEMA = {
    "type": "string",
    "enum": ["RELATED_TO", "USES", "DEPENDS_ON", "CAUSES", "PART_OF", "OPPOSITE_OF"],
}

# Live-testing report 2026-09-11: a chat-created card's `title` came back
# identical to its own `front` -- the UI (correctly) rendered both as the
# two genuinely separate fields they are, which reads as the same text
# printed twice on one card. Root cause: `title` had no `description` at
# all in either schema occurrence below, unlike every other field, so a
# model with nothing distinct to put there defaulted to repeating `front`.
# `docs/client/Canvas.md`, "Visual design", is the only canonical source on
# what `title` is actually for: "a title is a short label, not a second
# content field" -- this description states that plainly rather than
# leaving the model to guess. Shared by both schema occurrences below
# (create_card's own properties and _UPDATABLE_CARD_FIELDS, reused by
# update_card's `changes`) so the two descriptions can never drift apart,
# the same pattern front/back's own descriptions already use.
_CARD_TITLE_DESCRIPTION = (
    "A short label, not a second content field -- do not repeat front's or "
    "back's own content here. Leave it as an empty string unless a "
    "genuinely distinct short label (a few words, not a sentence) adds "
    "real value beyond what front/back already say."
)

# Canonical front/back semantics (`docs/data-model/Card.md`), shared by both
# schema occurrences below (create_card's own properties and
# _UPDATABLE_CARD_FIELDS, reused by update_card's `changes`) so the two
# descriptions can never drift apart.
_CARD_FRONT_DESCRIPTION = (
    "One semantic projection of the concept, as a full Markdown document. "
    "Neither front nor back is inherently primary — what each side means "
    "depends on the current interaction mode, not on the data itself "
    "(e.g. Study: entry point vs explanation/expansion; Review: prompt vs "
    "revealed reference)."
)
_CARD_BACK_DESCRIPTION = (
    "The other semantic projection of the same concept, as a full Markdown "
    "document — see `front`. Neither side is inherently primary; meaning "
    "depends on interaction mode, not on the data itself."
)

# Every Card field the LLM may change via update_card, minus id/learning/
# timestamps, `position`, and `reviewEnabled` (`UpdatableCardFields`,
# `packages/protocol/src/tool-calls.ts`: `Omit<Card, "id" | "learning" |
# "createdAt" | "updatedAt" | "position" | "reviewEnabled">`). `position` and
# `reviewEnabled` are deliberately excluded (AI-006, `docs/backend/AI.md`):
# the client owns layout and never lets the LLM set coordinates (`move_card`
# is the only sanctioned position op, and that's for persisting manual
# moves, not AI-authored layout), and the backend never sets
# `reviewEnabled` (new/updated cards inherit the user's Default Review Mode
# client-side). Sending either in `update_card.changes` is rejected outright
# by `tool_validator.validate_stream`, not silently ignored — see
# `_FORBIDDEN_UPDATE_CARD_CHANGES_FIELDS` there. This dict is a hand-mirrored
# copy of the TS type — there is no codegen linking them (open question,
# tracked in progress.txt: how apps/server should consume packages/types/
# packages/protocol). If you change one, change the other, and update the
# key set asserted in test_tool_calls.py's
# test_updatable_card_fields_matches_typescript_source.
_UPDATABLE_CARD_FIELDS = {
    "title": {"type": "string", "description": _CARD_TITLE_DESCRIPTION},
    "front": {"type": "string", "description": _CARD_FRONT_DESCRIPTION},
    "back": {"type": "string", "description": _CARD_BACK_DESCRIPTION},
    "groupId": {"type": "string"},
    "tags": {"type": "array", "items": {"type": "string"}},
    "color": {"type": "string"},
    "defaultSide": {"type": "string", "enum": ["front", "back"]},
}

# `UpdatableEdgeFields` (`packages/protocol/src/tool-calls.ts`:
# `Pick<Edge, "type" | "label" | "weight" | "description">`). Hand-mirrored
# — see the note above `_UPDATABLE_CARD_FIELDS`.
_UPDATABLE_EDGE_FIELDS = {
    "type": _EDGE_TYPE_SCHEMA,
    "label": {"type": "string"},
    "weight": {"type": "number"},
    "description": {"type": "string"},
}

# `UpdatableGroupFields` (`packages/protocol/src/tool-calls.ts`:
# `Pick<Group, "title" | "size" | "color">`). Hand-mirrored — see the note
# above `_UPDATABLE_CARD_FIELDS`.
_UPDATABLE_GROUP_FIELDS = {
    "title": {"type": "string"},
    "size": {
        "type": "object",
        "properties": {"width": {"type": "number"}, "height": {"type": "number"}},
        "required": ["width", "height"],
    },
    "color": {"type": "string"},
}


def _changes_schema(fields: dict) -> dict:
    return {"type": "object", "properties": fields, "required": []}


# One JSON-Schema function declaration per tool, name-matched to
# `TOOL_CALL_TYPES`. Providers' tool-calling adapters translate these into
# their vendor's native function/tool format (`docs/backend/AI.md`).
CANONICAL_TOOL_SCHEMAS: list[dict] = [
    {
        "name": "create_card",
        "description": "Create a new card on the canvas.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "tmp_-prefixed placeholder id for this new card"},
                "title": {"type": "string", "description": _CARD_TITLE_DESCRIPTION},
                "front": {"type": "string", "description": _CARD_FRONT_DESCRIPTION},
                "back": {"type": "string", "description": _CARD_BACK_DESCRIPTION},
                "position": _POSITION_SCHEMA,
            },
            "required": ["id", "title", "front", "back"],
        },
    },
    {
        "name": "update_card",
        "description": "Update fields on an existing card.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "changes": _changes_schema(_UPDATABLE_CARD_FIELDS),
            },
            "required": ["id", "changes"],
        },
    },
    {
        "name": "delete_card",
        "description": "Delete an existing card.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    },
    {
        "name": "move_card",
        "description": "Move an existing card to a new position.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string"}, "position": _POSITION_SCHEMA},
            "required": ["id", "position"],
        },
    },
    {
        "name": "create_edge",
        "description": "Create a new relationship edge between two cards.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "tmp_-prefixed placeholder id for this new edge"},
                "from": {"type": "string"},
                "to": {"type": "string"},
                "type": _EDGE_TYPE_SCHEMA,
                "label": {"type": "string"},
                "weight": {"type": "number"},
                "description": {"type": "string"},
            },
            "required": ["id", "from", "to", "type"],
        },
    },
    {
        "name": "update_edge",
        "description": "Update fields on an existing edge.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "changes": _changes_schema(_UPDATABLE_EDGE_FIELDS),
            },
            "required": ["id", "changes"],
        },
    },
    {
        "name": "delete_edge",
        "description": "Delete an existing edge.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    },
    {
        "name": "create_group",
        "description": "Create a new group.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string", "description": "tmp_-prefixed placeholder id for this new group"},
                "title": {"type": "string"},
                "color": {"type": "string"},
            },
            "required": ["id", "title", "color"],
        },
    },
    {
        "name": "update_group",
        "description": "Update fields on an existing group.",
        "parameters": {
            "type": "object",
            "properties": {
                "id": {"type": "string"},
                "changes": _changes_schema(_UPDATABLE_GROUP_FIELDS),
            },
            "required": ["id", "changes"],
        },
    },
    {
        "name": "delete_group",
        "description": "Delete an existing group.",
        "parameters": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
    },
]

# Recurrence window: CLIENT-251/CLIENT-252/CHAT-013 (docs/backend/AI.md,
# "Chat" section) -- the model describing a tool call as plain prose
# (`create_card Front: "..." Back: "..."`, `<create_card>...</create_card>`)
# instead of actually calling it. Live-testing report 2026-12-11 is the
# third occurrence of this exact symptom after two earlier fixes (a
# system-prompt instruction, then an MCP server startup-race fix for the
# CLI-based providers specifically) -- AI.md's own CLIENT-251 paragraph
# already predicted this: "If this recurs, the next step is likely
# detecting tool-call-shaped text server-side and retrying the turn with
# tool use forced, not another prompt tweak." This is that detector.
#
# Not a parser -- a *real* tool call never reaches this function as text at
# all (each provider's own adapter parses it into a structured `ToolCall`
# well before `generation.chat` ever sees raw text); anything that *looks*
# like call syntax inside the text stream is therefore already anomalous,
# since every chat system prompt explicitly forbids writing tool-call-
# shaped syntax into a visible answer. Four signals, each sufficient alone
# -- claude-cli dodged a different one of these on each of three separate
# repro attempts in the same live-testing session (2026-12-11), which is
# exactly why there are four and not one:
#   0. A JSON-shaped fake function call -- `{"name": "create_card",
#      "arguments": {...}}` -- the third repro's own shape, checked by the
#      "name" key's *value* rather than a label next to the tool name.
#   1. An XML-style opening tag (`<create_card`) -- CLIENT-252's own
#      reported shape.
#   2. The tool's own name followed, within a short window, by one of its
#      own declared argument names labeled with a colon (`Front:`,
#      `"id":`, ...) -- distinctive enough that prose mentioning a tool by
#      name in passing is very unlikely to also happen to list its exact
#      argument names right after, colon-terminated.
#   3. One of a *distinctive* argument name (`_NARRATION_REPEATED_FIELDS`
#      below -- deliberately not every declared property; generic names
#      like a bare "id"/"type"/"color" are too likely to appear twice in
#      ordinary prose unrelated to any tool), labeled with a colon,
#      repeated 2+ times anywhere in the text -- the second repro's own
#      shape: claude-cli dodged signal 2 by never writing the tool name at
#      all while still listing several cards out in prose (`**tmp_card_1**
#      Front: ... Back: ... **tmp_card_2** Front: ... Back: ...`).
# Signals 2 and 3 both tolerate a field name written as a bare word
# (`Front:`) or a quoted JSON key (`"front":`) -- `_labeled_with_colon_
# pattern` below -- added alongside signal 0 once the quoted-JSON shape
# showed both of them have to handle a quote character sitting between the
# name and its colon, not just optional whitespace.
#      A normal answer has no reason to label a field like "Front:" twice;
#      repeating it is itself the tell, independent of whether the tool
#      name ever appears.
# A heuristic, not a guarantee either way (same honest framing CLIENT-251's
# own fix used) -- false negatives (a narration shape this doesn't happen to
# match) just mean the old behavior; false positives (prose that
# legitimately matches) just trigger one extra, forced-tool-use retry.
_NARRATION_ARG_WINDOW_CHARS = 80
_NARRATION_REPEATED_FIELD_THRESHOLD = 2
_NARRATION_REPEATED_FIELDS = {"front", "back", "groupId", "defaultSide"}


# A property/field name is "labeled" whether it's bare Markdown/prose
# (`Front: ...`) or a quoted JSON key (`"front": ...`) -- tolerate one
# optional quote character (`"` or `'`) between the name and its colon,
# with optional whitespace on either side, rather than assuming the bare-
# word shape every signal above was originally written against.
def _labeled_with_colon_pattern(word: str) -> str:
    return rf"\b{re.escape(word)}\b\s*[\"']?\s*:"


def looks_like_narrated_tool_call(text: str, tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS) -> bool:
    """True if `text` (a chat turn's own assistant text, concatenated across
    every `TextDelta`) looks like it's narrating a tool call instead of
    actually making one -- see the module-level comment above this function
    for the detection rationale."""
    # Signal 0 (added live, 2026-12-11, second repro in the same session):
    # a JSON-shaped fake function call -- `{"name": "create_card", ...}` --
    # evaded every signal below since they were all written assuming a
    # bare tool name/field, not one quoted as a JSON string value. Checked
    # first and independently of the per-tool loop since it doesn't need
    # one: the "name" key's own *value* is the tool name, not a label next
    # to it.
    for schema in tool_schemas:
        if re.search(rf'["\']name["\']\s*:\s*["\']{re.escape(schema["name"])}["\']', text):
            return True
    for schema in tool_schemas:
        name = schema["name"]
        if re.search(rf"<{re.escape(name)}\b", text):
            return True
        prop_names = schema.get("parameters", {}).get("properties", {}).keys()
        if not prop_names:
            continue
        for match in re.finditer(rf"\b{re.escape(name)}\b", text):
            window = text[match.end() : match.end() + _NARRATION_ARG_WINDOW_CHARS]
            for prop in prop_names:
                if re.search(_labeled_with_colon_pattern(prop), window, re.IGNORECASE):
                    return True
        for prop in prop_names:
            if prop not in _NARRATION_REPEATED_FIELDS:
                continue
            occurrences = len(re.findall(_labeled_with_colon_pattern(prop), text, re.IGNORECASE))
            if occurrences >= _NARRATION_REPEATED_FIELD_THRESHOLD:
                return True
    return False
