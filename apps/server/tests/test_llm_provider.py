import pytest

from marble_server.llm_provider import (
    CLAUDE_DEFAULT_MODEL,
    CLAUDE_EFFORT_LEVELS,
    CLAUDE_MAX_TOKENS_DEFAULT,
    CLAUDE_MODELS,
    DEFAULT_PROVIDER,
    GEMINI_DEFAULT_MODEL,
    GEMINI_MODELS,
    ClaudeProvider,
    ClaudeToolCallAdapter,
    GeminiProvider,
    GeminiToolCallAdapter,
    LLMProvider,
    ProviderSpec,
    TextDelta,
    Usage,
    anthropic_client_from_env,
    build_claude_client,
    build_gemini_client,
    create_provider,
    gemini_client_from_env,
    get_provider_spec,
    list_providers,
    load_extra_providers,
    register_provider,
)
from marble_server.tool_calls import ToolCall

# ---------------------------------------------------------------------------
# Fake Gemini SDK shapes (mirrors google-genai's response structure closely
# enough to exercise the adapter without depending on the real SDK).
# ---------------------------------------------------------------------------


class _FakeFunctionCall:
    def __init__(self, name, args):
        self.name = name
        self.args = args


class _FakePart:
    def __init__(self, function_call=None, text=None):
        self.function_call = function_call
        self.text = text


class _FakeUsageMetadata:
    def __init__(self, prompt_token_count, candidates_token_count):
        self.prompt_token_count = prompt_token_count
        self.candidates_token_count = candidates_token_count


class _FakeGeminiResponse:
    def __init__(self, parts, usage_metadata=None):
        self.candidates = [type("Candidate", (), {"content": type("Content", (), {"parts": parts})()})()]
        self.usage_metadata = usage_metadata


class _FakeGeminiClient:
    def __init__(self, response=None, stream=None):
        self._response = response
        self._stream = stream
        self.received_tools = None
        self.received_model = None
        self.received_tool_config = None

    def generate_content(self, *, model, system_instruction, contents, tools):
        self.received_model = model
        self.received_tools = tools
        return self._response

    def generate_content_stream(self, *, model, system_instruction, contents, tools, tool_config=None):
        self.received_model = model
        self.received_tools = tools
        self.received_tool_config = tool_config
        return self._stream


# ---------------------------------------------------------------------------
# Fake Anthropic SDK shapes.
# ---------------------------------------------------------------------------


class _FakeToolUseBlock:
    def __init__(self, name, input):
        self.type = "tool_use"
        self.name = name
        self.input = input


class _FakeClaudeUsage:
    def __init__(self, input_tokens, output_tokens):
        self.input_tokens = input_tokens
        self.output_tokens = output_tokens


class _FakeClaudeResponse:
    def __init__(self, content, usage=None):
        self.content = content
        self.usage = usage


class _FakeClaudeClient:
    def __init__(self, response=None, stream=None):
        self._response = response
        self._stream = stream
        self.received_tools = None
        self.received_tool_choice = None

    def create_message(self, *, model, system, messages, tools):
        self.received_tools = tools
        return self._response

    def create_message_stream(self, *, model, system, messages, tools, thinking=None, tool_choice=None):
        self.received_tools = tools
        self.received_tool_choice = tool_choice
        return self._stream


# ---------------------------------------------------------------------------
# Fake Anthropic message-stream events (`content_block_start` /
# `content_block_delta` / `content_block_stop`) for `generate_reply`.
# ---------------------------------------------------------------------------


class _FakeContentBlockStart:
    def __init__(self, block_type, name=None):
        self.type = "content_block_start"
        self.content_block = type("Block", (), {"type": block_type, "name": name})()


class _FakeTextDeltaEvent:
    def __init__(self, text):
        self.type = "content_block_delta"
        self.delta = type("Delta", (), {"type": "text_delta", "text": text})()


class _FakeInputJsonDeltaEvent:
    def __init__(self, partial_json):
        self.type = "content_block_delta"
        self.delta = type("Delta", (), {"type": "input_json_delta", "partial_json": partial_json})()


class _FakeContentBlockStop:
    def __init__(self):
        self.type = "content_block_stop"


class _FakeMessageStart:
    def __init__(self, input_tokens, output_tokens=0):
        self.type = "message_start"
        self.message = type(
            "Message", (), {"usage": _FakeClaudeUsage(input_tokens, output_tokens)}
        )()


class _FakeMessageDelta:
    def __init__(self, output_tokens):
        self.type = "message_delta"
        self.usage = _FakeClaudeUsage(0, output_tokens)


# ---------------------------------------------------------------------------
# Gemini adapter
# ---------------------------------------------------------------------------


def test_gemini_adapter_emits_vendor_tools_from_canonical_schema():
    adapter = GeminiToolCallAdapter()
    vendor_tools = adapter.to_vendor_tools(
        [{"name": "create_card", "description": "d", "parameters": {"type": "object"}}]
    )
    assert vendor_tools[0]["function_declarations"][0]["name"] == "create_card"


def test_gemini_adapter_parses_vendor_response_into_canonical_tool_calls():
    adapter = GeminiToolCallAdapter()
    create_card_payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    response = _FakeGeminiResponse(
        [
            _FakePart(_FakeFunctionCall("create_card", create_card_payload)),
            _FakePart(),  # a text-only part with no function call
            _FakePart(_FakeFunctionCall("delete_card", {"id": "abc-123"})),
        ]
    )

    calls = adapter.parse_tool_calls(response)

    assert calls == [
        ToolCall(id="tmp_1", type="create_card", payload=create_card_payload),
        ToolCall(id="abc-123", type="delete_card", payload={"id": "abc-123"}),
    ]


# ---------------------------------------------------------------------------
# Claude adapter
# ---------------------------------------------------------------------------


def test_claude_adapter_emits_vendor_tools_from_canonical_schema():
    adapter = ClaudeToolCallAdapter()
    vendor_tools = adapter.to_vendor_tools(
        [{"name": "create_card", "description": "d", "parameters": {"type": "object"}}]
    )
    assert vendor_tools[0] == {"name": "create_card", "description": "d", "input_schema": {"type": "object"}}


def test_claude_adapter_parses_vendor_response_into_canonical_tool_calls():
    adapter = ClaudeToolCallAdapter()
    create_card_payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    response = _FakeClaudeResponse(
        [
            _FakeToolUseBlock("create_card", create_card_payload),
            _FakeToolUseBlock("delete_card", {"id": "abc-123"}),
        ]
    )

    calls = adapter.parse_tool_calls(response)

    assert calls == [
        ToolCall(id="tmp_1", type="create_card", payload=create_card_payload),
        ToolCall(id="abc-123", type="delete_card", payload={"id": "abc-123"}),
    ]


# ---------------------------------------------------------------------------
# Providers
# ---------------------------------------------------------------------------


def test_gemini_provider_generate_tool_calls_returns_canonical_tool_calls():
    response = _FakeGeminiResponse([_FakePart(_FakeFunctionCall("delete_card", {"id": "abc-123"}))])
    provider = GeminiProvider(_FakeGeminiClient(response))

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert calls == [ToolCall(id="abc-123", type="delete_card", payload={"id": "abc-123"})]


def test_claude_provider_generate_tool_calls_returns_canonical_tool_calls():
    response = _FakeClaudeResponse([_FakeToolUseBlock("delete_card", {"id": "abc-123"})])
    provider = ClaudeProvider(_FakeClaudeClient(response))

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert calls == [ToolCall(id="abc-123", type="delete_card", payload={"id": "abc-123"})]


def test_default_provider_is_gemini():
    assert DEFAULT_PROVIDER == "gemini"
    provider = create_provider(_FakeGeminiClient(_FakeGeminiResponse([])))
    assert isinstance(provider, GeminiProvider)


def test_swapping_providers_requires_no_ai_service_change():
    """The (not-yet-built) AI Service is expected to call
    `provider.generate_tool_calls(...)` without branching on vendor. This
    simulates that call site and runs it unmodified against both providers —
    proving the interface, not the vendor, is what the AI Service depends on."""

    def ai_service_call(provider: LLMProvider) -> list[ToolCall]:
        return provider.generate_tool_calls(system_prompt="sys", user_prompt="generate a card")

    same_payload = {"id": "abc-123", "title": "t", "front": "f", "back": "b"}
    gemini = create_provider(
        _FakeGeminiClient(_FakeGeminiResponse([_FakePart(_FakeFunctionCall("update_card", same_payload))])),
        name="gemini",
    )
    claude = create_provider(
        _FakeClaudeClient(_FakeClaudeResponse([_FakeToolUseBlock("update_card", same_payload)])),
        name="claude",
    )

    assert ai_service_call(gemini) == ai_service_call(claude)


# ---------------------------------------------------------------------------
# generate_reply (AI-004): interleaved text/tool-call streaming for chat.
# ---------------------------------------------------------------------------


def test_gemini_adapter_parse_reply_stream_pure_text_only():
    adapter = GeminiToolCallAdapter()
    stream = [
        _FakeGeminiResponse([_FakePart(text="Hello ")]),
        _FakeGeminiResponse([_FakePart(text="world")]),
    ]

    items = list(adapter.parse_reply_stream(stream))

    assert items == [TextDelta(text="Hello "), TextDelta(text="world")]


def test_gemini_adapter_parse_reply_stream_interleaves_text_and_tool_calls_in_order():
    adapter = GeminiToolCallAdapter()
    create_card_payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    stream = [
        _FakeGeminiResponse([_FakePart(text="Sure, adding a card.")]),
        _FakeGeminiResponse([_FakePart(_FakeFunctionCall("create_card", create_card_payload))]),
        _FakeGeminiResponse([_FakePart(text=" Done!")]),
    ]

    items = list(adapter.parse_reply_stream(stream))

    assert items == [
        TextDelta(text="Sure, adding a card."),
        ToolCall(id="tmp_1", type="create_card", payload=create_card_payload),
        TextDelta(text=" Done!"),
    ]


def test_claude_adapter_parse_reply_stream_pure_text_only():
    adapter = ClaudeToolCallAdapter()
    stream = [
        _FakeContentBlockStart("text"),
        _FakeTextDeltaEvent("Hello "),
        _FakeTextDeltaEvent("world"),
        _FakeContentBlockStop(),
    ]

    items = list(adapter.parse_reply_stream(stream))

    assert items == [TextDelta(text="Hello "), TextDelta(text="world")]


def test_claude_adapter_parse_reply_stream_interleaves_text_and_tool_calls_in_order():
    adapter = ClaudeToolCallAdapter()
    stream = [
        _FakeContentBlockStart("text"),
        _FakeTextDeltaEvent("Sure, adding a card."),
        _FakeContentBlockStop(),
        _FakeContentBlockStart("tool_use", name="create_card"),
        _FakeInputJsonDeltaEvent('{"id": "tmp_1", "title": "t", '),
        _FakeInputJsonDeltaEvent('"front": "f", "back": "b"}'),
        _FakeContentBlockStop(),
        _FakeContentBlockStart("text"),
        _FakeTextDeltaEvent(" Done!"),
        _FakeContentBlockStop(),
    ]

    items = list(adapter.parse_reply_stream(stream))

    create_card_payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    assert items == [
        TextDelta(text="Sure, adding a card."),
        ToolCall(id="tmp_1", type="create_card", payload=create_card_payload),
        TextDelta(text=" Done!"),
    ]


def test_gemini_provider_generate_reply_streams_from_client():
    stream = [_FakeGeminiResponse([_FakePart(text="hi")])]
    client = _FakeGeminiClient(stream=stream)
    provider = GeminiProvider(client)

    items = list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert items == [TextDelta(text="hi")]
    # the full canonical tool schema set is attached even for pure text
    # (`docs/backend/AI.md`, "Chat: interleaved text and tool calls").
    assert len(client.received_tools[0]["function_declarations"]) == 10


def test_claude_provider_generate_reply_streams_from_client():
    stream = [_FakeContentBlockStart("text"), _FakeTextDeltaEvent("hi"), _FakeContentBlockStop()]
    client = _FakeClaudeClient(stream=stream)
    provider = ClaudeProvider(client)

    items = list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert items == [TextDelta(text="hi")]
    assert len(client.received_tools) == 10


def test_gemini_provider_generate_reply_leaves_tool_config_unset_by_default():
    client = _FakeGeminiClient(stream=[_FakeGeminiResponse([_FakePart(text="hi")])])
    provider = GeminiProvider(client)

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert client.received_tool_config is None


def test_gemini_provider_generate_reply_forces_tool_use_mode_any():
    # CHAT-013: `force_tool_use=True` is `generation.chat`'s own one-shot
    # retry after detecting a narrated tool call -- must be a real API-level
    # guarantee on an SDK provider, not just a prompt nudge.
    client = _FakeGeminiClient(stream=[_FakeGeminiResponse([_FakePart(text="hi")])])
    provider = GeminiProvider(client)

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello", force_tool_use=True))

    assert client.received_tool_config == {"function_calling_config": {"mode": "ANY"}}


def test_claude_provider_generate_reply_leaves_tool_choice_unset_by_default():
    client = _FakeClaudeClient(
        stream=[_FakeContentBlockStart("text"), _FakeTextDeltaEvent("hi"), _FakeContentBlockStop()]
    )
    provider = ClaudeProvider(client)

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert client.received_tool_choice is None


def test_claude_provider_generate_reply_forces_tool_choice_any():
    # CHAT-013, same reasoning as the Gemini test above.
    client = _FakeClaudeClient(
        stream=[_FakeContentBlockStart("text"), _FakeTextDeltaEvent("hi"), _FakeContentBlockStop()]
    )
    provider = ClaudeProvider(client)

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello", force_tool_use=True))

    assert client.received_tool_choice == {"type": "any"}


def test_claude_provider_generate_reply_does_not_force_tool_choice_when_thinking_is_enabled():
    # The Anthropic API rejects a non-"auto" tool_choice while extended
    # thinking is enabled -- forcing must back off rather than send an
    # invalid combination (ClaudeProvider.generate_reply's own comment).
    client = _FakeClaudeClient(
        stream=[_FakeContentBlockStart("text"), _FakeTextDeltaEvent("hi"), _FakeContentBlockStop()]
    )
    provider = ClaudeProvider(client, effort="high")

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello", force_tool_use=True))

    assert client.received_tool_choice is None


def test_generate_tool_calls_behavior_is_unchanged_by_generate_reply_addition():
    """AI-004 acceptance: existing generate_tool_calls must be unaffected."""
    response = _FakeGeminiResponse([_FakePart(_FakeFunctionCall("delete_card", {"id": "abc-123"}))])
    provider = GeminiProvider(_FakeGeminiClient(response=response))

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert calls == [ToolCall(id="abc-123", type="delete_card", payload={"id": "abc-123"})]


# ---------------------------------------------------------------------------
# Token usage (BACKEND-016): real per-request vendor usage surfaced through
# `LLMProvider.usage()`, accumulated across every call made on one instance.
# ---------------------------------------------------------------------------


def test_gemini_adapter_parse_usage_extracts_prompt_and_candidate_tokens():
    adapter = GeminiToolCallAdapter()
    response = _FakeGeminiResponse([], usage_metadata=_FakeUsageMetadata(100, 20))

    assert adapter.parse_usage(response) == Usage(input_tokens=100, output_tokens=20)


def test_gemini_adapter_parse_usage_defaults_to_zero_when_missing():
    adapter = GeminiToolCallAdapter()
    response = _FakeGeminiResponse([])

    assert adapter.parse_usage(response) == Usage()


def test_claude_adapter_parse_usage_extracts_input_and_output_tokens():
    adapter = ClaudeToolCallAdapter()
    response = _FakeClaudeResponse([], usage=_FakeClaudeUsage(50, 12))

    assert adapter.parse_usage(response) == Usage(input_tokens=50, output_tokens=12)


def test_claude_adapter_parse_usage_defaults_to_zero_when_missing():
    adapter = ClaudeToolCallAdapter()
    response = _FakeClaudeResponse([])

    assert adapter.parse_usage(response) == Usage()


def test_new_provider_usage_defaults_to_zero_before_any_call():
    provider = GeminiProvider(_FakeGeminiClient(_FakeGeminiResponse([])))

    assert provider.usage() == Usage()


def test_gemini_provider_generate_tool_calls_surfaces_scripted_usage():
    response = _FakeGeminiResponse(
        [_FakePart(_FakeFunctionCall("delete_card", {"id": "abc-123"}))],
        usage_metadata=_FakeUsageMetadata(80, 15),
    )
    provider = GeminiProvider(_FakeGeminiClient(response))

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert provider.usage() == Usage(input_tokens=80, output_tokens=15)


def test_claude_provider_generate_tool_calls_surfaces_scripted_usage():
    response = _FakeClaudeResponse(
        [_FakeToolUseBlock("delete_card", {"id": "abc-123"})], usage=_FakeClaudeUsage(60, 10)
    )
    provider = ClaudeProvider(_FakeClaudeClient(response))

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert provider.usage() == Usage(input_tokens=60, output_tokens=10)


def test_provider_usage_accumulates_across_repeated_generate_tool_calls_calls():
    """Mirrors `streaming._regenerate`, which calls `generate_tool_calls`
    again on the same provider instance for a retry -- the retry's usage
    must add to, not replace, the first call's."""
    client = _FakeGeminiClient(
        response=_FakeGeminiResponse([], usage_metadata=_FakeUsageMetadata(100, 20))
    )
    provider = GeminiProvider(client)

    provider.generate_tool_calls(system_prompt="sys", user_prompt="first")
    client._response = _FakeGeminiResponse([], usage_metadata=_FakeUsageMetadata(30, 5))
    provider.generate_tool_calls(system_prompt="sys", user_prompt="retry")

    assert provider.usage() == Usage(input_tokens=130, output_tokens=25)


def test_gemini_provider_generate_reply_accumulates_usage_from_stream():
    stream = [
        _FakeGeminiResponse([_FakePart(text="hi")], usage_metadata=_FakeUsageMetadata(40, 3)),
        _FakeGeminiResponse([_FakePart(text=" there")], usage_metadata=_FakeUsageMetadata(40, 6)),
    ]
    provider = GeminiProvider(_FakeGeminiClient(stream=stream))

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    # the last chunk's usage_metadata carries the cumulative total.
    assert provider.usage() == Usage(input_tokens=40, output_tokens=6)


def test_claude_provider_generate_reply_accumulates_usage_from_stream():
    stream = [
        _FakeMessageStart(input_tokens=25),
        _FakeContentBlockStart("text"),
        _FakeTextDeltaEvent("hi"),
        _FakeContentBlockStop(),
        _FakeMessageDelta(output_tokens=4),
    ]
    provider = ClaudeProvider(_FakeClaudeClient(stream=stream))

    list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert provider.usage() == Usage(input_tokens=25, output_tokens=4)


def test_provider_usage_accumulates_across_a_generate_tool_calls_call_and_a_generate_reply_call():
    """Chat's usage gate also needs the combined total when a chat turn
    involves both a tool call and interleaved text on the same instance."""
    client = _FakeGeminiClient(
        response=_FakeGeminiResponse([], usage_metadata=_FakeUsageMetadata(10, 2)),
        stream=[_FakeGeminiResponse([_FakePart(text="hi")], usage_metadata=_FakeUsageMetadata(5, 1))],
    )
    provider = GeminiProvider(client)

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")
    list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert provider.usage() == Usage(input_tokens=15, output_tokens=3)


# ---------------------------------------------------------------------------
# Live Gemini bootstrap (BACKEND-014): building a real `google-genai` SDK
# client from `GEMINI_API_KEY` and adapting it to `GeminiClient`. No test
# here ever makes a network call -- constructing `genai.Client(api_key=...)`
# is local/lazy (no handshake), and the adapter is exercised against a fake
# `.models` object instead of the real SDK's HTTP transport.
# ---------------------------------------------------------------------------


class _FakeVendorModels:
    """Mimics `genai.Client().models` -- the real SDK shape the
    `_GeminiSDKClient` adapter translates into."""

    def __init__(self, response=None, stream=None):
        self._response = response
        self._stream = stream
        self.received: dict | None = None
        self.received_stream: dict | None = None

    def generate_content(self, *, model, contents, config):
        self.received = {"model": model, "contents": contents, "config": config}
        return self._response

    def generate_content_stream(self, *, model, contents, config):
        self.received_stream = {"model": model, "contents": contents, "config": config}
        return self._stream


class _FakeVendorSDKClient:
    def __init__(self, models: _FakeVendorModels):
        self.models = models


def test_gemini_client_from_env_raises_when_key_unset(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    with pytest.raises(RuntimeError):
        gemini_client_from_env()


def test_gemini_client_from_env_builds_a_client_when_key_set(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    client = gemini_client_from_env()

    # Duck-typed against `GeminiClient` -- constructible into a real
    # `GeminiProvider` without any further vendor branching.
    assert hasattr(client, "generate_content")
    assert hasattr(client, "generate_content_stream")
    provider = create_provider(client)
    assert isinstance(provider, GeminiProvider)
    assert provider.name == "gemini"


def test_build_gemini_client_never_reads_the_key_via_env(monkeypatch):
    """`build_gemini_client` takes the key as an explicit argument -- it must
    not fall back to reading `GEMINI_API_KEY` itself (that's
    `gemini_client_from_env`'s job), so tests/callers can pass any string."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    client = build_gemini_client("explicit-key")

    assert hasattr(client, "generate_content")


def test_gemini_sdk_client_adapter_translates_system_instruction_and_tools_into_config():
    from marble_server.llm_provider import _GeminiSDKClient

    models = _FakeVendorModels(response="sentinel-response")
    adapter_client = _GeminiSDKClient(_FakeVendorSDKClient(models))
    tools = [{"function_declarations": [{"name": "create_card", "description": "d", "parameters": {}}]}]

    result = adapter_client.generate_content(
        model="gemini-2.5-flash", system_instruction="sys", contents="do it", tools=tools
    )

    assert result == "sentinel-response"
    assert models.received["model"] == "gemini-2.5-flash"
    assert models.received["contents"] == "do it"
    assert models.received["config"].system_instruction == "sys"
    assert models.received["config"].tools[0].function_declarations[0].name == "create_card"


def test_gemini_sdk_client_adapter_translates_streaming_calls_too():
    from marble_server.llm_provider import _GeminiSDKClient

    models = _FakeVendorModels(stream=iter(["chunk-1", "chunk-2"]))
    adapter_client = _GeminiSDKClient(_FakeVendorSDKClient(models))

    result = list(
        adapter_client.generate_content_stream(
            model="gemini-2.5-flash", system_instruction="sys", contents="do it", tools=[]
        )
    )

    assert result == ["chunk-1", "chunk-2"]
    assert models.received_stream["model"] == "gemini-2.5-flash"
    assert models.received_stream["config"].system_instruction == "sys"


# ---------------------------------------------------------------------------
# Live Anthropic bootstrap (BACKEND-021): building a real `anthropic`-SDK
# client from `ANTHROPIC_API_KEY` and adapting it to `ClaudeClient`. Mirrors
# the Gemini bootstrap section above -- no test here ever makes a network
# call, since `anthropic.Anthropic(api_key=...)` is local/lazy (no
# handshake).
# ---------------------------------------------------------------------------


def test_anthropic_client_from_env_raises_when_key_unset(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    with pytest.raises(RuntimeError):
        anthropic_client_from_env()


def test_anthropic_client_from_env_builds_a_client_when_key_set(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    client = anthropic_client_from_env()

    # Duck-typed against `ClaudeClient` -- constructible into a real
    # `ClaudeProvider` without any further vendor branching.
    assert hasattr(client, "create_message")
    assert hasattr(client, "create_message_stream")
    provider = create_provider(client, name="claude")
    assert isinstance(provider, ClaudeProvider)
    assert provider.name == "claude"


def test_build_claude_client_never_reads_the_key_via_env(monkeypatch):
    """`build_claude_client` takes the key as an explicit argument -- it must
    not fall back to reading `ANTHROPIC_API_KEY` itself (that's
    `anthropic_client_from_env`'s job)."""
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)

    client = build_claude_client("explicit-key")

    assert hasattr(client, "create_message")


class _FakeAnthropicMessages:
    """Mimics `anthropic.Anthropic().messages` -- the real SDK shape the
    `_AnthropicSDKClient` adapter translates into."""

    def __init__(self, response=None, stream=None):
        self._response = response
        self._stream = stream
        self.received: dict | None = None

    def create(self, *, model, system, messages, tools, max_tokens, stream=False, **kwargs):
        self.received = {
            "model": model,
            "system": system,
            "messages": messages,
            "tools": tools,
            "max_tokens": max_tokens,
            "stream": stream,
            **kwargs,
        }
        return self._stream if stream else self._response


class _FakeAnthropicSDKClient:
    def __init__(self, messages: _FakeAnthropicMessages):
        self.messages = messages


def test_anthropic_sdk_client_adapter_translates_create_message_calls():
    from marble_server.llm_provider import _AnthropicSDKClient

    messages = _FakeAnthropicMessages(response="sentinel-response")
    adapter_client = _AnthropicSDKClient(_FakeAnthropicSDKClient(messages))

    result = adapter_client.create_message(
        model="claude-sonnet-5", system="sys", messages=[{"role": "user", "content": "hi"}], tools=[]
    )

    assert result == "sentinel-response"
    assert messages.received["model"] == "claude-sonnet-5"
    assert messages.received["system"] == "sys"
    assert messages.received["max_tokens"] == CLAUDE_MAX_TOKENS_DEFAULT
    assert messages.received["stream"] is False


def test_anthropic_sdk_client_adapter_translates_streaming_calls_too():
    from marble_server.llm_provider import _AnthropicSDKClient

    messages = _FakeAnthropicMessages(stream=iter(["chunk-1", "chunk-2"]))
    adapter_client = _AnthropicSDKClient(_FakeAnthropicSDKClient(messages))

    result = list(
        adapter_client.create_message_stream(
            model="claude-sonnet-5", system="sys", messages=[{"role": "user", "content": "hi"}], tools=[]
        )
    )

    assert result == ["chunk-1", "chunk-2"]
    assert messages.received["stream"] is True


# ---------------------------------------------------------------------------
# ProviderSpec registry (BACKEND-021, `docs/backend/AI.md` "LLM provider
# abstraction"): runtime provider discovery + the third-party extension hook.
# ---------------------------------------------------------------------------


def test_built_in_providers_are_all_registered():
    # `cli-agent` is a hidden backward-compatible alias of `claude-cli`
    # (BACKEND-023) -- it stays resolvable (test_get_provider_spec_still_
    # resolves_the_hidden_cli_agent_alias below) but discovery only shows
    # the canonical name.
    names = {spec.name for spec in list_providers()}
    assert names == {"gemini", "claude", "claude-cli", "codex-cli"}


def test_only_cli_providers_are_marked_cli_only():
    assert get_provider_spec("gemini").cli_only is False
    assert get_provider_spec("claude").cli_only is False
    assert get_provider_spec("cli-agent").cli_only is True
    assert get_provider_spec("claude-cli").cli_only is True
    assert get_provider_spec("codex-cli").cli_only is True


def test_list_providers_excludes_cli_only_when_requested():
    names = {spec.name for spec in list_providers(include_cli=False)}
    assert names == {"gemini", "claude"}


def test_get_provider_spec_returns_none_for_unknown_name():
    assert get_provider_spec("not-a-real-provider") is None


def test_cli_agent_alias_is_hidden_from_discovery_but_still_resolves():
    """BACKEND-023 acceptance: `list_providers` never lists `cli-agent` as a
    separate entry from `claude-cli` (same label, would be an indistinguishable
    duplicate dropdown entry), but `get_provider_spec`/`create_provider` still
    accept the alias by name -- resolution is unaffected by discovery hiding."""
    names = {spec.name for spec in list_providers(include_cli=True)}
    assert "cli-agent" not in names
    assert "claude-cli" in names

    spec = get_provider_spec("cli-agent")
    assert spec is not None
    assert spec.hidden is True
    assert spec.name == "cli-agent"

    provider = create_provider(name="cli-agent")
    assert provider.name == "cli-agent"


def test_cli_providers_expose_install_hint_and_login_command():
    claude_cli = get_provider_spec("claude-cli")
    assert claude_cli.install_hint == "Install Claude Code"
    assert claude_cli.login_command == "claude login"

    codex_cli = get_provider_spec("codex-cli")
    assert codex_cli.install_hint == "Install the Codex CLI"
    assert codex_cli.login_command == "codex login"


def test_non_cli_providers_have_no_install_hint_or_login_command():
    assert get_provider_spec("gemini").install_hint is None
    assert get_provider_spec("gemini").login_command is None
    assert get_provider_spec("claude").install_hint is None
    assert get_provider_spec("claude").login_command is None


def test_gemini_is_configured_reflects_gemini_api_key_live(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert get_provider_spec("gemini").is_configured() is False

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    assert get_provider_spec("gemini").is_configured() is True


def test_claude_is_configured_reflects_anthropic_api_key_live(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert get_provider_spec("claude").is_configured() is False

    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")
    assert get_provider_spec("claude").is_configured() is True


def test_cli_agent_is_configured_reflects_binary_on_path(monkeypatch):
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: None)
    assert get_provider_spec("cli-agent").is_configured() is False

    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")
    assert get_provider_spec("cli-agent").is_configured() is True


def test_claude_cli_is_configured_uses_marble_claude_cli_path_override(monkeypatch):
    """BACKEND-023 acceptance: `MARBLE_CLAUDE_CLI_PATH`, when set, overrides
    the PATH-based `shutil.which` lookup -- the override value is looked up
    instead of the bare `"claude"` name."""
    seen: list[str] = []
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: seen.append(name) or None)
    monkeypatch.delenv("MARBLE_CLAUDE_CLI_PATH", raising=False)

    get_provider_spec("claude-cli").is_configured()
    assert seen[-1] == "claude"

    monkeypatch.setenv("MARBLE_CLAUDE_CLI_PATH", "/opt/claude/bin/claude")
    get_provider_spec("claude-cli").is_configured()
    assert seen[-1] == "/opt/claude/bin/claude"


def test_codex_cli_is_configured_uses_marble_codex_cli_path_override(monkeypatch):
    seen: list[str] = []
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: seen.append(name) or None)
    monkeypatch.delenv("MARBLE_CODEX_CLI_PATH", raising=False)

    get_provider_spec("codex-cli").is_configured()
    assert seen[-1] == "codex"

    monkeypatch.setenv("MARBLE_CODEX_CLI_PATH", "/opt/codex/bin/codex")
    get_provider_spec("codex-cli").is_configured()
    assert seen[-1] == "/opt/codex/bin/codex"


def test_claude_cli_from_env_uses_marble_claude_cli_path_override(monkeypatch):
    """BACKEND-023 acceptance: `MARBLE_CLAUDE_CLI_PATH`, when set, is
    threaded through `from_env` into `CLIAgentProvider`'s own `cli_path`
    (private `_cli_path`, checked directly rather than by real subprocess
    invocation -- a real `claude`/`codex` binary may genuinely be on this
    host's PATH, and a unit test must never shell out to it)."""
    monkeypatch.setenv("MARBLE_CLAUDE_CLI_PATH", "/opt/claude/bin/claude")
    provider = get_provider_spec("claude-cli").from_env()
    assert provider._cli_path == "/opt/claude/bin/claude"


def test_codex_cli_from_env_uses_marble_codex_cli_path_override(monkeypatch):
    monkeypatch.setenv("MARBLE_CODEX_CLI_PATH", "/opt/codex/bin/codex")
    provider = get_provider_spec("codex-cli").from_env()
    assert provider._cli_path == "/opt/codex/bin/codex"


def test_claude_cli_from_env_falls_back_to_default_path_when_override_unset(monkeypatch):
    """No override -> `CLIAgentProvider` still gets the spec's own default
    (`"claude"`), unchanged from before BACKEND-023."""
    monkeypatch.delenv("MARBLE_CLAUDE_CLI_PATH", raising=False)
    provider = get_provider_spec("claude-cli").from_env()
    assert provider._cli_path == "claude"


def test_codex_cli_from_env_falls_back_to_default_path_when_override_unset(monkeypatch):
    monkeypatch.delenv("MARBLE_CODEX_CLI_PATH", raising=False)
    provider = get_provider_spec("codex-cli").from_env()
    assert provider._cli_path == "codex"


def test_cli_agent_alias_from_env_also_honors_marble_claude_cli_path_override(monkeypatch):
    """`cli-agent` shares `claude-cli`'s spec and its `_cli_agent_from_env`
    reads the same override -- alias and canonical name stay behaviorally
    identical, only the registry name differs (module docstring)."""
    monkeypatch.setenv("MARBLE_CLAUDE_CLI_PATH", "/opt/claude/bin/claude")
    provider = get_provider_spec("cli-agent").from_env()
    assert provider._cli_path == "/opt/claude/bin/claude"


def test_register_provider_adds_a_fake_provider_without_touching_core_files():
    """BACKEND-021 acceptance: the public extension point works standalone --
    no edit to `llm_provider.py`'s own built-in registrations needed."""
    fake_provider = GeminiProvider(_FakeGeminiClient(_FakeGeminiResponse([])))
    register_provider(
        ProviderSpec(
            name="fake-extra",
            label="Fake Extra",
            build=lambda client: fake_provider,
            from_env=lambda: fake_provider,
            is_configured=lambda: True,
        )
    )
    try:
        spec = get_provider_spec("fake-extra")
        assert spec is not None
        assert spec.from_env() is fake_provider
        assert "fake-extra" in {s.name for s in list_providers()}
    finally:
        from marble_server.llm_provider import _REGISTRY

        del _REGISTRY["fake-extra"]


def test_load_extra_providers_is_a_noop_when_env_unset(monkeypatch):
    monkeypatch.delenv("MARBLE_EXTRA_PROVIDERS", raising=False)

    load_extra_providers()  # must not raise, must not touch the registry

    assert get_provider_spec("another-fake-extra") is None


def test_load_extra_providers_imports_module_and_calls_named_function(monkeypatch):
    """`MARBLE_EXTRA_PROVIDERS='module:function'` -- imports `module` and
    calls `function()`, which is expected to call `register_provider` itself.
    Uses a `sys.modules`-injected fake module so this stays a pure unit test
    (no real importable package needed on disk)."""
    import sys
    import types

    fake_provider = GeminiProvider(_FakeGeminiClient(_FakeGeminiResponse([])))
    calls: list[str] = []

    def _register_fake() -> None:
        calls.append("called")
        register_provider(
            ProviderSpec(
                name="another-fake-extra",
                label="Another Fake Extra",
                build=lambda client: fake_provider,
                from_env=lambda: fake_provider,
                is_configured=lambda: True,
            )
        )

    fake_module = types.ModuleType("marble_test_extra_providers")
    fake_module.register = _register_fake
    monkeypatch.setitem(sys.modules, "marble_test_extra_providers", fake_module)
    monkeypatch.setenv("MARBLE_EXTRA_PROVIDERS", "marble_test_extra_providers:register")

    try:
        load_extra_providers()

        assert calls == ["called"]
        assert get_provider_spec("another-fake-extra") is not None
    finally:
        from marble_server.llm_provider import _REGISTRY

        _REGISTRY.pop("another-fake-extra", None)


def test_load_extra_providers_rejects_a_malformed_target(monkeypatch):
    monkeypatch.setenv("MARBLE_EXTRA_PROVIDERS", "no-colon-here")

    with pytest.raises(RuntimeError):
        load_extra_providers()


# ---------------------------------------------------------------------------
# Per-provider models/default_model/effort_levels + request-level model/
# effort override (BACKEND-027, `docs/backend/API.md` "Provider selection").
# ---------------------------------------------------------------------------


def test_gemini_registry_entry_exposes_models_default_and_null_effort_levels():
    spec = get_provider_spec("gemini")

    assert spec.models == GEMINI_MODELS
    assert spec.default_model == GEMINI_DEFAULT_MODEL
    assert spec.effort_levels is None


def test_claude_registry_entry_exposes_models_default_and_effort_levels():
    spec = get_provider_spec("claude")

    assert spec.models == CLAUDE_MODELS
    assert spec.default_model == CLAUDE_DEFAULT_MODEL
    assert spec.effort_levels == CLAUDE_EFFORT_LEVELS


@pytest.mark.parametrize("name", ["claude-cli", "cli-agent"])
def test_claude_cli_registry_entries_advertise_real_model_aliases_and_effort_levels(name):
    # BACKEND-033: these used to always be empty/None/None -- now the CLI's
    # own documented `--model`/`--effort` options (claude-cli), confirmed
    # against `claude --help`, not guessed.
    from marble_server.llm_provider import CLAUDE_CLI_EFFORT_LEVELS, CLAUDE_CLI_MODELS

    spec = get_provider_spec(name)

    assert spec.models == CLAUDE_CLI_MODELS
    assert spec.default_model == "sonnet"
    assert spec.effort_levels == CLAUDE_CLI_EFFORT_LEVELS


def test_codex_cli_registry_entry_advertises_effort_levels_but_no_models():
    # BACKEND-033: codex's `--effort` equivalent (`-c
    # model_reasoning_effort=`) gets real effort_levels (OpenAI's own
    # standard reasoning_effort vocabulary); `models` stays empty since codex
    # has no equivalent stable alias system the way claude's `--model` does
    # -- guessing a hardcoded model id risks a broken invocation, worse than
    # not offering a picker.
    from marble_server.llm_provider import CODEX_CLI_EFFORT_LEVELS

    spec = get_provider_spec("codex-cli")

    assert spec.models == []
    assert spec.default_model is None
    assert spec.effort_levels == CODEX_CLI_EFFORT_LEVELS


def test_gemini_from_env_falls_back_to_the_default_model_when_omitted(monkeypatch):
    from marble_server.llm_provider import _gemini_from_env

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    provider = _gemini_from_env()

    assert isinstance(provider, GeminiProvider)
    assert provider._model == GEMINI_DEFAULT_MODEL


def test_gemini_from_env_uses_the_requested_model_override(monkeypatch):
    from marble_server.llm_provider import _gemini_from_env

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    provider = _gemini_from_env("gemini-pro-latest")

    assert provider._model == "gemini-pro-latest"


def test_claude_from_env_falls_back_to_the_default_model_and_no_effort_when_omitted(monkeypatch):
    from marble_server.llm_provider import _claude_from_env

    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    provider = _claude_from_env()

    assert isinstance(provider, ClaudeProvider)
    assert provider._model == CLAUDE_DEFAULT_MODEL
    assert provider._effort is None


def test_claude_from_env_uses_the_requested_model_and_effort_override(monkeypatch):
    from marble_server.llm_provider import _claude_from_env

    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    provider = _claude_from_env("claude-opus-5", "high")

    assert provider._model == "claude-opus-5"
    assert provider._effort == "high"


def test_claude_provider_generate_tool_calls_omits_thinking_kwarg_when_no_effort_set():
    """No `effort` set is the common case -- the vendor call must stay
    exactly as it was before this task, so a fake client that has never
    heard of `thinking` (like every existing `_FakeClaudeClient` in this
    file) keeps working unchanged."""
    client = _FakeClaudeClient(response=_FakeClaudeResponse(content=[]))
    provider = ClaudeProvider(client, effort=None)

    provider.generate_tool_calls(system_prompt="s", user_prompt="u")


def test_claude_provider_generate_tool_calls_threads_effort_into_a_real_thinking_config():
    received = {}

    class _RecordingClaudeClient:
        def create_message(self, *, model, system, messages, tools, **kwargs):
            received.update(kwargs)
            return _FakeClaudeResponse(content=[])

        def create_message_stream(self, *, model, system, messages, tools, **kwargs):
            received.update(kwargs)
            return iter([])

    provider = ClaudeProvider(_RecordingClaudeClient(), effort="high")

    provider.generate_tool_calls(system_prompt="s", user_prompt="u")

    assert received["thinking"] == {"type": "enabled", "budget_tokens": 16000}


def test_claude_provider_generate_reply_threads_effort_into_a_real_thinking_config():
    received = {}

    class _RecordingClaudeClient:
        def create_message(self, *, model, system, messages, tools, **kwargs):
            received.update(kwargs)
            return _FakeClaudeResponse(content=[])

        def create_message_stream(self, *, model, system, messages, tools, **kwargs):
            received.update(kwargs)
            return iter([])

    provider = ClaudeProvider(_RecordingClaudeClient(), effort="low")

    list(provider.generate_reply(system_prompt="s", user_prompt="u"))

    assert received["thinking"] == {"type": "enabled", "budget_tokens": 1024}


def test_anthropic_sdk_client_adapter_passes_thinking_through_and_bumps_max_tokens():
    from marble_server.llm_provider import _AnthropicSDKClient

    messages = _FakeAnthropicMessages(response="sentinel-response")
    adapter_client = _AnthropicSDKClient(_FakeAnthropicSDKClient(messages))

    adapter_client.create_message(
        model="claude-sonnet-5",
        system="sys",
        messages=[{"role": "user", "content": "hi"}],
        tools=[],
        thinking={"type": "enabled", "budget_tokens": 16000},
    )

    assert messages.received["thinking"] == {"type": "enabled", "budget_tokens": 16000}
    # The real Anthropic API requires `max_tokens > thinking.budget_tokens` --
    # `CLAUDE_MAX_TOKENS_DEFAULT` alone (8192) isn't enough headroom for a
    # 16000-token "high" budget.
    assert messages.received["max_tokens"] > 16000


def test_anthropic_sdk_client_adapter_omits_thinking_when_not_requested():
    from marble_server.llm_provider import _AnthropicSDKClient

    messages = _FakeAnthropicMessages(response="sentinel-response")
    adapter_client = _AnthropicSDKClient(_FakeAnthropicSDKClient(messages))

    adapter_client.create_message(
        model="claude-sonnet-5", system="sys", messages=[{"role": "user", "content": "hi"}], tools=[]
    )

    assert "thinking" not in messages.received
