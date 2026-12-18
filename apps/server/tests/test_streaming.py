from marble_server.llm_provider import LLMProvider, TextDelta
from marble_server.streaming import stream_generation, stream_reply
from marble_server.tool_calls import ToolCall


def _card(id_, **overrides):
    payload = {"id": id_, "title": "t", "front": "f", "back": "b"}
    payload.update(overrides)
    return ToolCall(id=id_, type="create_card", payload=payload)


def _edge(id_, from_, to_, **overrides):
    payload = {"id": id_, "from": from_, "to": to_, "type": "USES"}
    payload.update(overrides)
    return ToolCall(id=id_, type="create_edge", payload=payload)


class _FakeProvider(LLMProvider):
    """Records every regeneration prompt and returns a scripted response
    per call, so tests can assert exactly which (and how many) retry
    prompts were issued (mirrors test_generation.py's `_FakeProvider`)."""

    name = "fake"

    def __init__(self, responses):
        # `responses`: list of "what to return" for each successive call to
        # generate_tool_calls, consumed in order. Each entry is itself a
        # list[ToolCall] (possibly empty).
        self._responses = list(responses)
        self.calls: list[dict] = []

    def generate_tool_calls(self, *, system_prompt, user_prompt, tool_schemas=None):
        self.calls.append({"system_prompt": system_prompt, "user_prompt": user_prompt})
        if not self._responses:
            return []
        return self._responses.pop(0)

    def generate_reply(self, *, system_prompt, user_prompt, tool_schemas=None, force_tool_use=False):
        raise NotImplementedError("unused by stream_generation's tests -- AI-004's chat path")


def test_events_emit_in_order_for_a_well_formed_stream():
    calls = [_card("tmp_1"), _card("tmp_2"), _edge("tmp_e1", "tmp_1", "tmp_2")]
    events = list(stream_generation(calls))

    types = [event["type"] for event in events]
    assert types == [
        "connected",
        "generation_started",
        "tool_call",
        "progress",
        "tool_call",
        "progress",
        "tool_call",
        "progress",
        "done",
    ]


def test_tool_call_events_carry_the_full_tool_call_shape_in_original_order():
    calls = [_card("tmp_1"), _card("tmp_2")]
    events = list(stream_generation(calls))

    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert [e["payload"]["id"] for e in tool_call_events] == ["tmp_1", "tmp_2"]
    assert tool_call_events[0]["payload"] == {
        "id": "tmp_1",
        "type": "create_card",
        "payload": calls[0].payload,
    }


def test_progress_reports_completed_out_of_total_requested():
    calls = [_card("tmp_1"), _card("tmp_2")]
    events = list(stream_generation(calls))

    progress_events = [e["payload"] for e in events if e["type"] == "progress"]
    assert progress_events == [
        {"completed": 1, "total": 2},
        {"completed": 2, "total": 2},
    ]


def test_done_always_terminates_the_stream():
    calls = [_card("tmp_1")]
    events = list(stream_generation(calls))
    assert events[-1]["type"] == "done"


def test_done_terminates_an_empty_stream_too():
    events = list(stream_generation([]))
    assert [e["type"] for e in events] == ["connected", "generation_started", "done"]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_done_partial_is_false_when_everything_is_accepted():
    calls = [_card("tmp_1"), _card("tmp_2")]
    events = list(stream_generation(calls))
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_rejected_calls_become_error_events_and_done_is_partial():
    calls = [_card("tmp_1"), _edge("tmp_e1", "tmp_1", "card_does_not_exist")]
    events = list(stream_generation(calls))

    types = [event["type"] for event in events]
    assert types == [
        "connected",
        "generation_started",
        "tool_call",
        "progress",
        "error",
        "done",
    ]
    assert events[-1] == {"type": "done", "payload": {"partial": True}}
    error_event = events[types.index("error")]
    assert "tmp_e1" in error_event["payload"]["message"]


def test_a_bad_call_never_reaches_the_client_as_a_tool_call_event():
    calls = [_edge("tmp_e1", "tmp_1", "tmp_2"), _card("tmp_1"), _card("tmp_2")]
    events = list(stream_generation(calls))

    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert "tmp_e1" not in tool_call_ids
    assert tool_call_ids == ["tmp_1", "tmp_2"]

    error_events = [e for e in events if e["type"] == "error"]
    assert len(error_events) == 1
    assert events[-1] == {"type": "done", "payload": {"partial": True}}


def test_non_tmp_create_group_id_regression_prior_ops_stay_partial_pending_with_intelligible_error():
    # Regression for AI-007's reported live failure: the LLM emitted
    # `create_group` with a bare descriptive id ("group_derivative") instead
    # of a tmp_-prefixed one. tool_validator.py correctly rejects it, but the
    # bug report read as a dead end -- this proves the operation completed
    # before the bad call (the card) survives in the stream as an accepted
    # `tool_call` event, the stream still ends in `error` + `done(partial:
    # True)` per docs/backend/ToolCalls.md's "Partial generation", and the
    # error message is a readable sentence rather than the raw validator
    # string dumped verbatim.
    good_card = _card("tmp_1")
    bad_group = ToolCall(
        id="group_derivative",
        type="create_group",
        payload={"id": "group_derivative", "title": "Derivatives", "color": "blue"},
    )
    events = list(stream_generation([good_card, bad_group]))

    types = [event["type"] for event in events]
    assert types == ["connected", "generation_started", "tool_call", "progress", "error", "done"]
    assert events[-1] == {"type": "done", "payload": {"partial": True}}

    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1"]

    error_message = events[types.index("error")]["payload"]["message"]
    assert "group_derivative" in error_message
    assert "tmp_" in error_message
    # readable, not the raw validator dump verbatim -- wraps the tool type in
    # plain language instead of leading with the literal "create_group".
    assert not error_message.startswith("create_group")
    assert error_message.startswith("Couldn't")


def test_edge_may_reference_a_real_snapshot_id_and_stream_cleanly():
    calls = [_edge("tmp_e1", "card_9f3a", "card_1b2c")]
    events = list(stream_generation(calls, snapshot_ids={"card_9f3a", "card_1b2c"}))

    assert [e["type"] for e in events] == [
        "connected",
        "generation_started",
        "tool_call",
        "progress",
        "done",
    ]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_every_event_has_type_and_payload():
    calls = [_card("tmp_1"), _edge("tmp_e1", "tmp_1", "card_does_not_exist")]
    events = list(stream_generation(calls))
    for event in events:
        assert set(event.keys()) == {"type", "payload"}
        assert isinstance(event["payload"], dict)


# --- Capped retry + partial completion (AI-003) --------------------------


def test_a_regenerated_call_that_passes_validation_is_accepted():
    bad_edge = _edge("tmp_e1", "tmp_1", "card_does_not_exist")
    fixed_edge = _edge("tmp_e1", "tmp_1", "tmp_2")
    provider = _FakeProvider([[fixed_edge]])
    calls = [_card("tmp_1"), _card("tmp_2"), bad_edge]

    events = list(stream_generation(calls, provider=provider))

    types = [e["type"] for e in events]
    assert "warning" in types
    assert "error" not in types
    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1", "tmp_2", "tmp_e1"]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}
    # exactly one regeneration call was made -- only the failed op
    assert len(provider.calls) == 1


def test_only_the_failed_op_is_retried_not_the_whole_generation():
    good_card = _card("tmp_1")
    bad_edge = _edge("tmp_e1", "tmp_1", "card_does_not_exist")
    fixed_edge = _edge("tmp_e1", "tmp_1", "tmp_1")
    provider = _FakeProvider([[fixed_edge]])
    calls = [good_card, bad_edge]

    events = list(stream_generation(calls, provider=provider))

    # the already-valid card never went through the provider at all --
    # only the rejected edge triggered a regeneration prompt.
    assert len(provider.calls) == 1
    assert provider.calls[0]["system_prompt"].count("create_edge") >= 1
    assert "tmp_e1" in provider.calls[0]["user_prompt"]
    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1", "tmp_e1"]


def test_exhausting_retries_yields_done_partial_true_with_prior_ops_intact():
    good_card = _card("tmp_1")
    always_bad_edge = _edge("tmp_e1", "tmp_1", "card_does_not_exist")
    # the provider keeps returning an equally-invalid edge every attempt
    provider = _FakeProvider([[always_bad_edge], [always_bad_edge]])
    calls = [good_card, always_bad_edge]

    events = list(stream_generation(calls, provider=provider, max_retries=2))

    types = [e["type"] for e in events]
    assert types.count("warning") == 2
    assert "error" in types
    assert events[-1] == {"type": "done", "payload": {"partial": True}}
    # the prior, already-valid op is kept in the emitted stream
    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1"]
    # exactly max_retries regeneration attempts were made, then it stopped
    assert len(provider.calls) == 2


def test_no_provider_means_zero_retries_and_immediate_error():
    calls = [_card("tmp_1"), _edge("tmp_e1", "tmp_1", "card_does_not_exist")]
    events = list(stream_generation(calls))
    assert "warning" not in [e["type"] for e in events]
    assert events[-1] == {"type": "done", "payload": {"partial": True}}


def test_retry_regeneration_never_reaches_the_client_until_it_is_valid():
    """A regenerated candidate is re-validated exactly like the original --
    an intermediate still-bad attempt must not leak through as a tool_call
    event, only the final valid one does."""
    bad_edge = _edge("tmp_e1", "tmp_1", "card_does_not_exist")
    still_bad_edge = _edge("tmp_e1", "tmp_1", "still_missing")
    fixed_edge = _edge("tmp_e1", "tmp_1", "tmp_1")
    provider = _FakeProvider([[still_bad_edge], [fixed_edge]])
    calls = [_card("tmp_1"), bad_edge]

    events = list(stream_generation(calls, provider=provider, max_retries=2))

    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1", "tmp_e1"]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}
    assert len(provider.calls) == 2


# --- stream_reply (AI-004): chat's interleaved text/tool-call stream -----


def test_stream_reply_text_only_turn_emits_only_text_delta_before_done():
    items = [TextDelta(text="Hello "), TextDelta(text="world!")]
    events = list(stream_reply(items))

    assert [e["type"] for e in events] == [
        "connected",
        "generation_started",
        "text_delta",
        "text_delta",
        "done",
    ]
    text_events = [e["payload"] for e in events if e["type"] == "text_delta"]
    assert text_events == [{"text": "Hello "}, {"text": "world!"}]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_stream_reply_interleaves_text_and_tool_call_events_in_order():
    items = [
        TextDelta(text="Sure, adding a card."),
        _card("tmp_1"),
        TextDelta(text=" Done!"),
    ]
    events = list(stream_reply(items))

    assert [e["type"] for e in events] == [
        "connected",
        "generation_started",
        "text_delta",
        "tool_call",
        "text_delta",
        "done",
    ]
    assert events[2]["payload"] == {"text": "Sure, adding a card."}
    assert events[3]["payload"] == {"id": "tmp_1", "type": "create_card", "payload": items[1].payload}
    assert events[4]["payload"] == {"text": " Done!"}
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_stream_reply_invalid_tool_call_becomes_error_event_with_no_retry():
    items = [TextDelta(text="Connecting them."), _edge("tmp_e1", "tmp_1", "does_not_exist")]
    events = list(stream_reply(items))

    types = [e["type"] for e in events]
    assert types == ["connected", "generation_started", "text_delta", "error", "done"]
    assert "warning" not in types
    assert events[-1] == {"type": "done", "payload": {"partial": True}}


def test_stream_reply_accepts_created_ids_for_later_references():
    items = [_card("tmp_1"), _card("tmp_2"), _edge("tmp_e1", "tmp_1", "tmp_2")]
    events = list(stream_reply(items))

    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1", "tmp_2", "tmp_e1"]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_stream_reply_honors_known_ids_for_references_to_existing_canvas():
    items = [_edge("tmp_e1", "card_9f3a", "card_1b2c")]
    events = list(stream_reply(items, known_ids={"card_9f3a", "card_1b2c"}))

    assert [e["type"] for e in events] == ["connected", "generation_started", "tool_call", "done"]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_stream_reply_no_progress_events_emitted():
    items = [_card("tmp_1"), _card("tmp_2")]
    events = list(stream_reply(items))
    assert "progress" not in [e["type"] for e in events]


def test_stream_reply_done_always_terminates_an_empty_turn():
    events = list(stream_reply([]))
    assert [e["type"] for e in events] == ["connected", "generation_started", "done"]
    assert events[-1] == {"type": "done", "payload": {"partial": False}}


def test_stream_reply_every_event_has_type_and_payload():
    items = [TextDelta(text="hi"), _edge("tmp_e1", "tmp_1", "does_not_exist")]
    events = list(stream_reply(items))
    for event in events:
        assert set(event.keys()) == {"type", "payload"}
        assert isinstance(event["payload"], dict)
