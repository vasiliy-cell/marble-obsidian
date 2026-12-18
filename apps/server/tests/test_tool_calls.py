import pytest

from marble_server.tool_calls import (
    _UPDATABLE_CARD_FIELDS,
    _UPDATABLE_EDGE_FIELDS,
    _UPDATABLE_GROUP_FIELDS,
    CANONICAL_TOOL_SCHEMAS,
    TOOL_CALL_TYPES,
    ToolCall,
    looks_like_narrated_tool_call,
)


def test_canonical_tool_schemas_cover_every_tool_call_type():
    names = {schema["name"] for schema in CANONICAL_TOOL_SCHEMAS}
    assert names == set(TOOL_CALL_TYPES)


def test_tool_call_accepts_a_known_type():
    payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    call = ToolCall(id="tmp_1", type="create_card", payload=payload)
    assert call.type == "create_card"


def test_tool_call_rejects_an_unknown_type():
    with pytest.raises(ValueError):
        ToolCall(id="tmp_1", type="delete_everything", payload={"id": "tmp_1"})


def test_tool_call_rejects_id_payload_mismatch():
    with pytest.raises(ValueError):
        ToolCall(id="tmp_1", type="delete_card", payload={"id": "tmp_2"})


# These three lock down the hand-mirrored field sets against their canonical
# TS source (packages/protocol/src/tool-calls.ts) so a future edit to either
# side that isn't mirrored on the other fails loudly here, instead of
# silently diverging (found by the architect review after CYCLE 25: Python's
# _UPDATABLE_CARD_FIELDS was missing `reviewEnabled`, present in TS's
# `UpdatableCardFields = Omit<Card, "id" | "learning" | "createdAt" |
# "updatedAt">`). If you change packages/protocol/src/tool-calls.ts, update
# both the dict in tool_calls.py AND the expected set below.


def test_updatable_card_fields_matches_typescript_source():
    # UpdatableCardFields = Omit<Card, "id" | "learning" | "createdAt" |
    # "updatedAt" | "position" | "reviewEnabled"> (AI-006: position and
    # reviewEnabled dropped from the LLM-updatable set — see
    # tool_validator._FORBIDDEN_UPDATE_CARD_CHANGES_FIELDS).
    assert set(_UPDATABLE_CARD_FIELDS.keys()) == {
        "title",
        "front",
        "back",
        "groupId",
        "tags",
        "color",
        "defaultSide",
    }


def test_updatable_edge_fields_matches_typescript_source():
    # UpdatableEdgeFields = Pick<Edge, "type" | "label" | "weight" | "description">
    assert set(_UPDATABLE_EDGE_FIELDS.keys()) == {"type", "label", "weight", "description"}


def test_updatable_group_fields_matches_typescript_source():
    # UpdatableGroupFields = Pick<Group, "title" | "size" | "color">
    assert set(_UPDATABLE_GROUP_FIELDS.keys()) == {"title", "size", "color"}


def test_create_card_front_and_back_have_descriptions():
    # AI-008: front/back had zero schema-level guidance for the LLM, unlike
    # e.g. `id`'s "tmp_-prefixed placeholder id..." description.
    create_card = next(s for s in CANONICAL_TOOL_SCHEMAS if s["name"] == "create_card")
    front = create_card["parameters"]["properties"]["front"]
    back = create_card["parameters"]["properties"]["back"]
    assert front.get("description")
    assert back.get("description")


def test_create_card_and_updatable_card_fields_front_back_descriptions_match():
    # Both schema occurrences (create_card's own properties, and
    # _UPDATABLE_CARD_FIELDS reused by update_card's `changes`) must carry
    # the identical description — no drift between them.
    create_card = next(s for s in CANONICAL_TOOL_SCHEMAS if s["name"] == "create_card")
    create_props = create_card["parameters"]["properties"]
    assert create_props["front"]["description"] == _UPDATABLE_CARD_FIELDS["front"]["description"]
    assert create_props["back"]["description"] == _UPDATABLE_CARD_FIELDS["back"]["description"]


def test_create_card_title_has_a_description_and_tells_the_model_not_to_repeat_front():
    # CLIENT-253 (live-testing report 2026-09-11): a chat-created card came
    # back with `title` identical to `front` -- the UI correctly rendered
    # both as the two distinct fields they are, which read as the same text
    # printed twice. `title` had zero schema-level guidance, unlike front/
    # back above, so a model with nothing distinct to put there defaulted to
    # repeating `front`. The description must actually say not to do that,
    # not just exist.
    create_card = next(s for s in CANONICAL_TOOL_SCHEMAS if s["name"] == "create_card")
    title = create_card["parameters"]["properties"]["title"]
    assert title.get("description")
    assert "not a second content field" in title["description"] or "not repeat" in title["description"].lower()


def test_create_card_and_updatable_card_fields_title_descriptions_match():
    create_card = next(s for s in CANONICAL_TOOL_SCHEMAS if s["name"] == "create_card")
    create_props = create_card["parameters"]["properties"]
    assert create_props["title"]["description"] == _UPDATABLE_CARD_FIELDS["title"]["description"]


# CHAT-013 (docs/backend/AI.md, "Chat" section; third recurrence of
# CLIENT-251/CLIENT-252's own symptom, 2026-12-11 live-testing report):
# the model describing a tool call as plain prose instead of actually
# calling it.
class TestLooksLikeNarratedToolCall:
    def test_matches_the_exact_live_repro_shape(self):
        # Verbatim shape of the project owner's own 2026-12-11 screenshot.
        text = (
            'create_card Front: "Big-O notation describes the upper bound '
            'of an algorithm\'s running time..." Back: "What does Big-O '
            'notation represent?"'
        )
        assert looks_like_narrated_tool_call(text) is True

    def test_matches_an_xml_style_tag_shape(self):
        # CLIENT-252's own reported shape (claude-cli).
        text = '<create_card>front: "x" back: "y"</create_card>'
        assert looks_like_narrated_tool_call(text) is True

    def test_does_not_flag_ordinary_prose_that_merely_mentions_a_tool_name(self):
        text = (
            "I can create a card for you if you'd like -- just let me know "
            "what concept you want on the front and back."
        )
        assert looks_like_narrated_tool_call(text) is False

    def test_does_not_flag_plain_conversational_text_with_no_tool_mention(self):
        text = "Big-O notation describes the upper bound of an algorithm's running time."
        assert looks_like_narrated_tool_call(text) is False

    def test_empty_text_is_never_flagged(self):
        assert looks_like_narrated_tool_call("") is False

    def test_matches_a_different_tool_by_its_own_argument_names(self):
        text = 'move_card id: "card-1" position: {"x": 10, "y": 20}'
        assert looks_like_narrated_tool_call(text) is True


class TestLooksLikeNarratedToolCallRepeatedFieldSignal:
    # Live-testing report 2026-12-11 (second repro attempt, same session):
    # claude-cli dodged the tool-name-based signals entirely by never
    # writing "create_card" at all, while still narrating several cards'
    # worth of Front/Back text in a row.
    def test_matches_repeated_front_back_labels_with_no_tool_name_present(self):
        text = (
            "**tmp_card_1**\n"
            "- Front: Photosynthesis converts light energy into chemical energy.\n"
            "- Back: What does photosynthesis convert light energy into?\n\n"
            "**tmp_card_2**\n"
            "- Front: The overall equation is 6CO2 + 6H2O -> C6H12O6 + 6O2.\n"
            "- Back: Write the overall equation for photosynthesis.\n"
        )
        assert looks_like_narrated_tool_call(text) is True

    def test_does_not_flag_a_single_mention_of_front_or_back(self):
        text = "The front of the card could mention the main idea, and the back could ask about it."
        assert looks_like_narrated_tool_call(text) is False

    def test_does_not_flag_repeated_generic_field_names_like_id_or_color(self):
        # "id"/"color"/"type" are excluded from the repeated-field signal
        # specifically because they're too generic -- this text repeats
        # "id:" twice but isn't narrating anything.
        text = "The first item's id: 1, and the second item's id: 2, are both valid."
        assert looks_like_narrated_tool_call(text) is False


class TestLooksLikeNarratedToolCallJsonShape:
    # Live-testing report 2026-12-11 (third repro attempt, same session):
    # claude-cli dodged both prior signals by writing a JSON-shaped fake
    # function call instead of either a bare tool name or repeated bare
    # field labels.
    def test_matches_a_json_shaped_fake_function_call(self):
        text = (
            'Creating the cards now.\n\n'
            '{"name": "create_card", "arguments": {"id": "tmp_card_1", '
            '"front": "x", "back": "y"}}\n\n'
            "Done!"
        )
        assert looks_like_narrated_tool_call(text) is True

    def test_matches_a_single_quoted_json_shaped_fake_function_call(self):
        text = "{'name': 'create_card', 'arguments': {'id': 'tmp_1', 'front': 'x', 'back': 'y'}}"
        assert looks_like_narrated_tool_call(text) is True

    def test_does_not_flag_json_mentioning_an_unrelated_name_value(self):
        text = '{"name": "some_other_thing", "value": 42}'
        assert looks_like_narrated_tool_call(text) is False

    def test_signal_2_tolerates_a_quoted_json_key_between_tool_name_and_argument(self):
        # Same as signal 2's own test above, but with the tool name and its
        # argument both written as quoted JSON keys/strings rather than
        # bare Markdown labels.
        text = 'create_card arguments: {"id": "tmp_1"}'
        assert looks_like_narrated_tool_call(text) is True
