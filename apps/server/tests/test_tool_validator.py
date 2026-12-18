from marble_server.tool_calls import ToolCall
from marble_server.tool_validator import validate_stream


def _card(id_, **overrides):
    payload = {"id": id_, "title": "t", "front": "f", "back": "b"}
    payload.update(overrides)
    return ToolCall(id=id_, type="create_card", payload=payload)


def _edge(id_, from_, to_, **overrides):
    payload = {"id": id_, "from": from_, "to": to_, "type": "USES"}
    payload.update(overrides)
    return ToolCall(id=id_, type="create_edge", payload=payload)


def test_accepts_a_well_formed_stream_in_order():
    calls = [
        _card("tmp_1"),
        _card("tmp_2"),
        _edge("tmp_e1", "tmp_1", "tmp_2"),
    ]
    result = validate_stream(calls)
    assert result.accepted == calls
    assert result.rejected == []


def test_edge_referencing_an_unknown_id_is_rejected():
    calls = [_card("tmp_1"), _edge("tmp_e1", "tmp_1", "card_does_not_exist")]
    result = validate_stream(calls)
    assert result.accepted == [calls[0]]
    assert len(result.rejected) == 1
    assert result.rejected[0].tool_call is calls[1]
    assert "to" in result.rejected[0].reason


def test_edge_may_reference_a_real_snapshot_id():
    calls = [_edge("tmp_e1", "card_9f3a", "card_1b2c")]
    result = validate_stream(calls, snapshot_ids={"card_9f3a", "card_1b2c"})
    assert result.accepted == calls
    assert result.rejected == []


def test_edge_cannot_reference_a_tmp_id_created_later_in_the_stream():
    # order matters: the edge appears before the card it references
    calls = [_edge("tmp_e1", "tmp_1", "tmp_2"), _card("tmp_1"), _card("tmp_2")]
    result = validate_stream(calls)
    assert result.accepted == [calls[1], calls[2]]
    assert len(result.rejected) == 1
    assert result.rejected[0].tool_call is calls[0]


def test_duplicate_ids_are_rejected():
    calls = [_card("tmp_1"), _card("tmp_1", title="different title")]
    result = validate_stream(calls)
    assert result.accepted == [calls[0]]
    assert len(result.rejected) == 1
    assert "duplicate id" in result.rejected[0].reason


def test_create_cannot_reuse_a_real_snapshot_id():
    result = validate_stream([_card("card_9f3a")], snapshot_ids={"card_9f3a"})
    assert result.accepted == []
    assert "duplicate id" in result.rejected[0].reason


def test_missing_required_field_is_rejected():
    call = ToolCall(id="tmp_1", type="create_card", payload={"id": "tmp_1", "title": "t", "front": "f"})
    result = validate_stream([call])
    assert result.accepted == []
    assert "back" in result.rejected[0].reason


def test_invalid_enum_value_is_rejected():
    call = _edge("tmp_e1", "tmp_1", "tmp_2", type="NOT_A_REAL_TYPE")
    result = validate_stream([call], snapshot_ids={"tmp_1", "tmp_2"})
    assert result.accepted == []
    assert "type" in result.rejected[0].reason


def test_wrong_field_type_is_rejected():
    call = ToolCall(
        id="tmp_1",
        type="create_card",
        payload={"id": "tmp_1", "title": "t", "front": "f", "back": 12345},
    )
    result = validate_stream([call])
    assert result.accepted == []
    assert "back" in result.rejected[0].reason


def test_nested_position_missing_required_field_is_rejected():
    call = ToolCall(
        id="tmp_1",
        type="create_card",
        payload={"id": "tmp_1", "title": "t", "front": "f", "back": "b", "position": {"x": 1}},
    )
    result = validate_stream([call])
    assert result.accepted == []
    assert "position" in result.rejected[0].reason


def test_update_card_changes_group_id_must_resolve():
    call = ToolCall(
        id="card_9f3a",
        type="update_card",
        payload={"id": "card_9f3a", "changes": {"groupId": "group_missing"}},
    )
    result = validate_stream([call], snapshot_ids={"card_9f3a"})
    assert result.accepted == []
    assert "groupId" in result.rejected[0].reason


def test_update_card_changes_group_id_resolves_to_a_tmp_group_created_earlier():
    calls = [
        ToolCall(
            id="tmp_g1",
            type="create_group",
            payload={"id": "tmp_g1", "title": "Networking", "color": "blue"},
        ),
        ToolCall(
            id="card_9f3a",
            type="update_card",
            payload={"id": "card_9f3a", "changes": {"groupId": "tmp_g1"}},
        ),
    ]
    result = validate_stream(calls, snapshot_ids={"card_9f3a"})
    assert result.accepted == calls
    assert result.rejected == []


def test_update_delete_move_reject_unknown_target_id():
    for call in [
        ToolCall(id="ghost", type="update_card", payload={"id": "ghost", "changes": {"title": "x"}}),
        ToolCall(id="ghost", type="delete_card", payload={"id": "ghost"}),
        ToolCall(id="ghost", type="move_card", payload={"id": "ghost", "position": {"x": 0, "y": 0}}),
        ToolCall(id="ghost", type="update_edge", payload={"id": "ghost", "changes": {"label": "x"}}),
        ToolCall(id="ghost", type="delete_edge", payload={"id": "ghost"}),
        ToolCall(id="ghost", type="update_group", payload={"id": "ghost", "changes": {"title": "x"}}),
        ToolCall(id="ghost", type="delete_group", payload={"id": "ghost"}),
    ]:
        result = validate_stream([call])
        assert result.accepted == [], call.type
        assert len(result.rejected) == 1, call.type


def test_create_card_with_non_tmp_id_is_rejected():
    call = _card("card_not_tmp")
    result = validate_stream([call])
    assert result.accepted == []
    assert "tmp_" in result.rejected[0].reason


def test_create_edge_and_create_group_with_non_tmp_id_are_rejected():
    edge = _edge("edge_not_tmp", "card_9f3a", "card_1b2c")
    group = ToolCall(
        id="group_not_tmp",
        type="create_group",
        payload={"id": "group_not_tmp", "title": "Networking", "color": "blue"},
    )
    result = validate_stream([edge, group], snapshot_ids={"card_9f3a", "card_1b2c"})
    assert result.accepted == []
    assert len(result.rejected) == 2
    assert "tmp_" in result.rejected[0].reason
    assert "tmp_" in result.rejected[1].reason


def test_dangling_edge_regression_non_tmp_create_id_rejected_before_referencing_edge_streams():
    # Regression for AI-005: previously a create_card minting a non-tmp_ id
    # (neither a real snapshot id nor tmp_-prefixed) passed validation and
    # joined known_ids, so a later edge referencing it also passed -- but the
    # client's resolveId (pendingCanvas.ts) only maps tmp_-prefixed refs, so
    # the edge's `from` would dangle unresolved at apply time. Both calls
    # must now be rejected before either reaches the client.
    bad_create = _card("card_evil")
    dangling_edge = _edge("tmp_e1", "card_evil", "card_9f3a")
    result = validate_stream([bad_create, dangling_edge], snapshot_ids={"card_9f3a"})
    assert result.accepted == []
    assert len(result.rejected) == 2
    assert "tmp_" in result.rejected[0].reason
    assert result.rejected[0].tool_call is bad_create
    assert "from" in result.rejected[1].reason
    assert result.rejected[1].tool_call is dangling_edge


def test_update_card_changes_position_is_rejected():
    # AI-006: position is no longer LLM-updatable via update_card -- the
    # client owns layout and move_card is the only sanctioned position op.
    call = ToolCall(
        id="card_9f3a",
        type="update_card",
        payload={"id": "card_9f3a", "changes": {"position": {"x": 1, "y": 2}}},
    )
    result = validate_stream([call], snapshot_ids={"card_9f3a"})
    assert result.accepted == []
    assert "position" in result.rejected[0].reason


def test_update_card_changes_review_enabled_is_rejected():
    # AI-006: reviewEnabled is no longer LLM-updatable via update_card -- the
    # backend never sets it; new/updated cards inherit the user's Default
    # Review Mode client-side.
    call = ToolCall(
        id="card_9f3a",
        type="update_card",
        payload={"id": "card_9f3a", "changes": {"reviewEnabled": True}},
    )
    result = validate_stream([call], snapshot_ids={"card_9f3a"})
    assert result.accepted == []
    assert "reviewEnabled" in result.rejected[0].reason


def test_update_card_changes_position_and_review_enabled_rejected_alongside_valid_fields():
    # A forbidden field rejects the whole call even mixed with otherwise-
    # valid changes -- there is no field-level stripping, only whole-call
    # accept/reject (docs/backend/ToolCalls.md: "Invalid tool calls never
    # reach the client").
    call = ToolCall(
        id="card_9f3a",
        type="update_card",
        payload={
            "id": "card_9f3a",
            "changes": {"title": "New title", "position": {"x": 1, "y": 2}, "reviewEnabled": False},
        },
    )
    result = validate_stream([call], snapshot_ids={"card_9f3a"})
    assert result.accepted == []
    assert "position" in result.rejected[0].reason
    assert "reviewEnabled" in result.rejected[0].reason


def test_move_card_position_is_unaffected_by_update_card_forbidden_fields():
    # move_card remains the sanctioned position op (AI-006 acceptance:
    # "move_card behavior is unchanged") -- its payload has a top-level
    # `position`, not `changes.position`, so the update_card-only forbidden-
    # fields check never applies to it.
    call = ToolCall(
        id="card_9f3a",
        type="move_card",
        payload={"id": "card_9f3a", "position": {"x": 500, "y": 120}},
    )
    result = validate_stream([call], snapshot_ids={"card_9f3a"})
    assert result.accepted == [call]
    assert result.rejected == []


def test_invalid_tool_calls_never_reach_the_client_mixed_stream():
    good_card = _card("tmp_1")
    bad_edge = _edge("tmp_e1", "tmp_1", "unknown_id")
    good_edge = _edge("tmp_e2", "tmp_1", "card_9f3a")
    result = validate_stream([good_card, bad_edge, good_edge], snapshot_ids={"card_9f3a"})
    assert result.accepted == [good_card, good_edge]
    assert [r.tool_call for r in result.rejected] == [bad_edge]
