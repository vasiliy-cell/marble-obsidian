from marble_server.generation import chat, generate
from marble_server.llm_provider import LLMProvider, ReplyItem, TextDelta
from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall


def _card(card_id: str, title: str) -> dict:
    return {"id": card_id, "title": title, "front": "f", "back": "b"}


class _FakeProvider(LLMProvider):
    """Records every call so tests can assert single-pass behavior, and
    returns a scripted list of ToolCalls to simulate the vendor response."""

    name = "fake"

    def __init__(self, tool_calls: list[ToolCall]):
        self._tool_calls = tool_calls
        self.calls: list[dict] = []

    def generate_tool_calls(self, *, system_prompt, user_prompt, tool_schemas=CANONICAL_TOOL_SCHEMAS):
        self.calls.append(
            {"system_prompt": system_prompt, "user_prompt": user_prompt, "tool_schemas": tool_schemas}
        )
        return self._tool_calls

    def generate_reply(
        self, *, system_prompt, user_prompt, tool_schemas=CANONICAL_TOOL_SCHEMAS, force_tool_use=False
    ):
        raise NotImplementedError("unused by generation.py's tests -- generate_reply is AI-004's chat path")


class _FakeChatProvider(LLMProvider):
    """Records every call and returns a scripted `ReplyItem` stream from
    `generate_reply`, so `chat()`'s tests can assert single-pass behavior
    without a real vendor client (mirrors `_FakeProvider` above).

    CHAT-013: `retry_items`, when given, is what the *second* call returns
    instead of `items` -- lets a test script "first attempt narrates a tool
    call, second (forced) attempt actually calls it" without needing a real
    vendor client. `None` (every existing call site before this task) keeps
    the old single-script behavior: every call, including a retry, returns
    the same `items`."""

    name = "fake"

    def __init__(self, items: list[ReplyItem], *, retry_items: list[ReplyItem] | None = None):
        self._items = items
        self._retry_items = retry_items
        self.calls: list[dict] = []

    def generate_tool_calls(self, *, system_prompt, user_prompt, tool_schemas=CANONICAL_TOOL_SCHEMAS):
        raise NotImplementedError("unused by chat()'s tests -- generate_tool_calls is generate()'s path")

    def generate_reply(
        self, *, system_prompt, user_prompt, tool_schemas=CANONICAL_TOOL_SCHEMAS, force_tool_use=False
    ):
        self.calls.append(
            {
                "system_prompt": system_prompt,
                "user_prompt": user_prompt,
                "tool_schemas": tool_schemas,
                "force_tool_use": force_tool_use,
            }
        )
        if len(self.calls) >= 2 and self._retry_items is not None:
            yield from self._retry_items
        else:
            yield from self._items


def test_generate_returns_ordered_tool_calls_from_provider():
    scripted = [
        ToolCall(
            id="tmp_1", type="create_card", payload={"id": "tmp_1", "title": "A", "front": "f", "back": "b"}
        ),
        ToolCall(
            id="tmp_2", type="create_card", payload={"id": "tmp_2", "title": "B", "front": "f", "back": "b"}
        ),
        ToolCall(
            id="tmp_e1",
            type="create_edge",
            payload={"id": "tmp_e1", "from": "tmp_1", "to": "tmp_2", "type": "RELATED_TO"},
        ),
    ]
    provider = _FakeProvider(scripted)

    result = generate(provider=provider, base_system_prompt="BASE", request="Generate a map about X.")

    assert result == scripted


def test_generate_preserves_tmp_ids_for_new_objects_and_snapshot_ids_for_existing():
    existing_cards = [_card("card-9f3a", "Existing card")]
    scripted = [
        ToolCall(
            id="tmp_1",
            type="create_card",
            payload={"id": "tmp_1", "title": "New card", "front": "f", "back": "b"},
        ),
        ToolCall(
            id="card-9f3a",
            type="update_card",
            payload={"id": "card-9f3a", "changes": {"title": "Updated"}},
        ),
        ToolCall(
            id="tmp_e1",
            type="create_edge",
            payload={"id": "tmp_e1", "from": "tmp_1", "to": "card-9f3a", "type": "RELATED_TO"},
        ),
    ]
    provider = _FakeProvider(scripted)

    result = generate(
        provider=provider,
        base_system_prompt="BASE",
        request="Add a related card.",
        contexts=["canvas"],
        cards=existing_cards,
    )

    assert result == scripted
    assert result[0].payload["id"].startswith("tmp_")
    assert result[1].payload["id"] == "card-9f3a"
    # the edge references the new tmp_ card and the pre-existing snapshot id
    assert result[2].payload["from"] == "tmp_1"
    assert result[2].payload["to"] == "card-9f3a"
    # the real snapshot id from `cards` reached the model unchanged
    assert "card-9f3a" in provider.calls[0]["user_prompt"]


def test_generate_calls_provider_exactly_once_regardless_of_tool_call_count():
    scripted = [
        ToolCall(
            id=f"tmp_{i}",
            type="create_card",
            payload={"id": f"tmp_{i}", "title": "t", "front": "f", "back": "b"},
        )
        for i in range(5)
    ]
    provider = _FakeProvider(scripted)

    generate(provider=provider, base_system_prompt="BASE", request="Generate five cards.")

    assert len(provider.calls) == 1


def test_generate_does_not_call_provider_again_after_receiving_tool_calls():
    """There is no agentic loop: `generate` must not re-invoke the provider
    with the (now-changed) Canvas state after seeing what it produced."""
    scripted_call = ToolCall(
        id="tmp_1", type="create_card", payload={"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    )
    provider = _FakeProvider([scripted_call])

    generate(provider=provider, base_system_prompt="BASE", request="Generate.", contexts=["canvas"], cards=[])
    generate(provider=provider, base_system_prompt="BASE", request="Generate.", contexts=["canvas"], cards=[])

    # two independent top-level calls to `generate` -> two provider calls,
    # never more than one provider call per `generate` invocation
    assert len(provider.calls) == 2


def test_generate_only_includes_requested_contexts_in_prompt():
    provider = _FakeProvider([])

    generate(
        provider=provider,
        base_system_prompt="BASE",
        request="req",
        contexts=["canvas"],
        cards=[_card("card-1", "Only card")],
        learning={"masteredCount": 3},
    )

    user_prompt = provider.calls[0]["user_prompt"]
    assert "Canvas Context" in user_prompt
    assert "Learning Context" not in user_prompt


def test_generate_applies_base_system_prompt_and_user_overrides():
    provider = _FakeProvider([])

    generate(
        provider=provider,
        base_system_prompt="BASE_PROMPT",
        user_overrides="Keep cards short.",
        request="req",
    )

    assert provider.calls[0]["system_prompt"] == "BASE_PROMPT\n\nKeep cards short."


def test_generate_passes_tool_schemas_through_to_provider():
    provider = _FakeProvider([])

    generate(provider=provider, base_system_prompt="BASE", request="req")

    assert provider.calls[0]["tool_schemas"] == CANONICAL_TOOL_SCHEMAS


# --- chat() (API-007): the chat-turn sibling of generate() ------------------


def test_chat_returns_ordered_reply_items_from_provider():
    scripted = [TextDelta(text="Sure, "), TextDelta(text="here you go.")]
    provider = _FakeChatProvider(scripted)

    result = list(chat(provider=provider, base_system_prompt="BASE", request="Explain TCP."))

    assert result == scripted


def test_chat_interleaves_text_and_tool_calls_from_provider_unmodified():
    tool_call = ToolCall(
        id="tmp_1", type="create_card", payload={"id": "tmp_1", "title": "TCP", "front": "f", "back": "b"}
    )
    scripted = [TextDelta(text="Adding a card."), tool_call, TextDelta(text=" Done!")]
    provider = _FakeChatProvider(scripted)

    result = list(chat(provider=provider, base_system_prompt="BASE", request="Add a card about TCP."))

    assert result == scripted


def test_chat_calls_provider_generate_reply_exactly_once_per_call():
    provider = _FakeChatProvider([])

    list(chat(provider=provider, base_system_prompt="BASE", request="Hi."))
    list(chat(provider=provider, base_system_prompt="BASE", request="Hi again."))

    assert len(provider.calls) == 2


def test_chat_only_includes_requested_contexts_in_prompt():
    provider = _FakeChatProvider([])

    list(
        chat(
            provider=provider,
            base_system_prompt="BASE",
            request="req",
            contexts=["canvas"],
            cards=[_card("card-1", "Only card")],
            learning={"masteredCount": 3},
        )
    )

    user_prompt = provider.calls[0]["user_prompt"]
    assert "Canvas Context" in user_prompt
    assert "Learning Context" not in user_prompt


def test_chat_applies_base_system_prompt_and_user_overrides():
    provider = _FakeChatProvider([])

    list(
        chat(
            provider=provider,
            base_system_prompt="BASE_PROMPT",
            user_overrides="Keep answers short.",
            request="req",
        )
    )

    assert provider.calls[0]["system_prompt"] == "BASE_PROMPT\n\nKeep answers short."


def test_chat_passes_tool_schemas_through_to_provider():
    provider = _FakeChatProvider([])

    list(chat(provider=provider, base_system_prompt="BASE", request="req"))

    assert provider.calls[0]["tool_schemas"] == CANONICAL_TOOL_SCHEMAS


# --- chat()'s narrated-tool-call retry (CHAT-013) ---------------------------


def test_chat_does_not_retry_a_clean_reply_with_no_narration():
    scripted = [TextDelta(text="Sure, here's an explanation.")]
    provider = _FakeChatProvider(scripted)

    result = list(chat(provider=provider, base_system_prompt="BASE", request="Explain TCP."))

    assert result == scripted
    assert len(provider.calls) == 1
    assert provider.calls[0]["force_tool_use"] is False


def test_chat_retries_once_with_forced_tool_use_when_the_first_reply_narrates_a_tool_call():
    narrated = [TextDelta(text='create_card Front: "x" Back: "y"')]
    real_call = ToolCall(
        id="tmp_1", type="create_card", payload={"id": "tmp_1", "title": "t", "front": "x", "back": "y"}
    )
    provider = _FakeChatProvider(narrated, retry_items=[real_call])

    result = list(chat(provider=provider, base_system_prompt="BASE", request="Create a card about x."))

    assert result == [real_call]
    assert len(provider.calls) == 2
    assert provider.calls[0]["force_tool_use"] is False
    assert provider.calls[1]["force_tool_use"] is True


def test_chat_retry_appends_the_forced_tool_use_suffix_to_the_system_prompt_only_on_retry():
    narrated = [TextDelta(text='create_card Front: "x" Back: "y"')]
    provider = _FakeChatProvider(narrated, retry_items=[])

    list(chat(provider=provider, base_system_prompt="BASE_PROMPT", request="req"))

    assert provider.calls[0]["system_prompt"] == "BASE_PROMPT"
    assert provider.calls[1]["system_prompt"].startswith("BASE_PROMPT")
    assert provider.calls[1]["system_prompt"] != provider.calls[0]["system_prompt"]
    assert "must call the real function" in provider.calls[1]["system_prompt"]


def test_chat_never_retries_more_than_once_even_if_the_retry_also_narrates():
    narrated = [TextDelta(text='create_card Front: "x" Back: "y"')]
    provider = _FakeChatProvider(narrated, retry_items=narrated)

    result = list(chat(provider=provider, base_system_prompt="BASE", request="req"))

    # The still-narrated retry is returned as-is -- not retried again.
    assert result == narrated
    assert len(provider.calls) == 2
