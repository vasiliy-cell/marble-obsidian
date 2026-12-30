"""LLM provider abstraction (`docs/backend/AI.md`, "LLM provider abstraction"):

    AI Service -> LLM Provider -> { Gemini | Claude }

The (not-yet-built) AI Service depends only on `LLMProvider.generate_tool_calls`
(single-pass `generate`/`improve`) and `LLMProvider.generate_reply` (chat's
interleaved text/tool-call stream, `docs/backend/AI.md`, "Chat: interleaved
text and tool calls") — it never branches on vendor. Each provider owns a
`ToolCallAdapter` that isolates vendor differences: translating
`tool_calls.CANONICAL_TOOL_SCHEMAS` into that vendor's native function/tool-
calling format, and parsing the vendor's response back into canonical
`ToolCall`s (and, for `generate_reply`, interleaved `TextDelta`s too).
Nothing above the adapter knows which vendor produced a tool call.

Both providers take an already-constructed vendor SDK client rather than
building one from an API key -- constructing/authenticating the real client
is app-bootstrap concern (BACKEND-014): `gemini_client_from_env` reads
`GEMINI_API_KEY` and `build_gemini_client` wraps the real `google-genai` SDK
client in `_GeminiSDKClient` so it satisfies `GeminiClient` below; `ai_router.
get_llm_provider` is the only caller, and never touches the vendor SDK
directly.
"""
import importlib
import json
import os
import shutil
from abc import ABC, abstractmethod
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass, field
from typing import Any, Optional, Protocol, Union

import anthropic
from google import genai
from google.genai import types as genai_types

from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall


@dataclass(frozen=True)
class TextDelta:
    """One incremental fragment of assistant text from a chat turn
    (`docs/backend/AI.md`, "Chat: interleaved text and tool calls").
    Emitted in model-emission order, interleaved with `ToolCall`s, by
    `LLMProvider.generate_reply`."""

    text: str


@dataclass(frozen=True)
class Usage:
    """Vendor token usage for one provider call (BACKEND-016). Zero-valued
    by default so provider implementations that never report usage (test
    doubles, a vendor response missing usage metadata) surface as "no cost"
    rather than crashing."""

    input_tokens: int = 0
    output_tokens: int = 0

    @property
    def total_tokens(self) -> int:
        return self.input_tokens + self.output_tokens


# `chat` / `explain` turns emit a single ordered stream of these, in the
# order the model produced them (`docs/backend/Streaming.md`'s chat event
# sequence) -- unlike `generate_tool_calls`, which returns tool calls only.
ReplyItem = Union[TextDelta, ToolCall]


class ToolCallAdapter(ABC):
    """Isolates one vendor's native function-calling format."""

    @abstractmethod
    def to_vendor_tools(self, tool_schemas: list[dict]) -> Any:
        """Translate canonical tool schemas into the vendor's native tools param."""

    @abstractmethod
    def parse_tool_calls(self, vendor_response: Any) -> list[ToolCall]:
        """Parse a vendor response into canonical `ToolCall`s."""

    @abstractmethod
    def parse_reply_stream(self, vendor_stream: Any) -> Iterator[ReplyItem]:
        """Parse one vendor streaming response into canonical `ReplyItem`s,
        in the order the model produced them."""

    @abstractmethod
    def parse_usage(self, vendor_response: Any) -> Usage:
        """Extract token usage from one non-streaming vendor response
        (`generate_tool_calls`)."""


class LLMProvider(ABC):
    """A vendor-backed source of tool calls. The AI Service depends on this
    interface only — swapping providers requires no change at the call site."""

    name: str

    def usage(self) -> Usage:
        """Cumulative vendor token usage across every call made on this
        instance so far (BACKEND-016) — includes every `streaming.
        _regenerate` retry inference, since retries reuse the same provider
        instance for the whole request. `get_llm_provider` (`ai_router.py`)
        builds a fresh instance per request, so this state never leaks
        across requests. Defaults to zero for provider implementations
        (e.g. test doubles) that never call `_accumulate_usage`."""
        return getattr(self, "_usage_total", Usage())

    def _accumulate_usage(self, usage: Usage) -> None:
        total = getattr(self, "_usage_total", Usage())
        self._usage_total = Usage(
            input_tokens=total.input_tokens + usage.input_tokens,
            output_tokens=total.output_tokens + usage.output_tokens,
        )

    @abstractmethod
    def generate_tool_calls(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
    ) -> list[ToolCall]:
        """Run one single-pass generation (`docs/backend/AI.md`, "Generation
        strategy") and return the ordered canonical tool calls it produced."""

    @abstractmethod
    def generate_reply(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
        force_tool_use: bool = False,
    ) -> Iterator[ReplyItem]:
        """Run one single-pass chat turn (`docs/backend/AI.md`, "Chat:
        interleaved text and tool calls") and yield `TextDelta`/`ToolCall`
        items in model-emission order. The full tool schema set is always
        attached -- there is no separate "does this need tools" step; the
        model's own output is the switch between plain text and tool calls.

        `force_tool_use` (CHAT-013): when true, require the model to call a
        real tool this turn (AUTO mode otherwise) -- `generation.chat`'s own
        one-shot retry after detecting a narrated-instead-of-called tool
        call on the first attempt. Not every provider can honor this at the
        API level (a CLI-driven provider has no such parameter at all) --
        implementations that can't still accept the parameter for a uniform
        call signature, they just can't fully act on it."""


# ---------------------------------------------------------------------------
# Gemini (default production provider)
# ---------------------------------------------------------------------------


class GeminiClient(Protocol):
    """Duck-typed slice of the real Gemini SDK client this adapter drives."""

    def generate_content(self, *, model: str, system_instruction: str, contents: str, tools: Any) -> Any: ...

    def generate_content_stream(
        self, *, model: str, system_instruction: str, contents: str, tools: Any, tool_config: Any = None
    ) -> Iterable[Any]: ...


class _GeminiSDKClient:
    """Adapts a real, authenticated `google.genai.Client` to the duck-typed
    `GeminiClient` shape `GeminiProvider` drives. The real SDK's
    `client.models.generate_content(model=, contents=, config=...)` takes
    `system_instruction`/`tools` inside a `GenerateContentConfig`, not as
    top-level kwargs -- this adapter is the one place that translates
    between the two, so nothing above it needs to know."""

    def __init__(self, client: genai.Client) -> None:
        self._client = client

    def generate_content(self, *, model: str, system_instruction: str, contents: str, tools: Any) -> Any:
        return self._client.models.generate_content(
            model=model,
            contents=contents,
            config=genai_types.GenerateContentConfig(system_instruction=system_instruction, tools=tools),
        )

    def generate_content_stream(
        self, *, model: str, system_instruction: str, contents: str, tools: Any, tool_config: Any = None
    ) -> Iterable[Any]:
        return self._client.models.generate_content_stream(
            model=model,
            contents=contents,
            config=genai_types.GenerateContentConfig(
                system_instruction=system_instruction, tools=tools, tool_config=tool_config
            ),
        )


def build_gemini_client(api_key: str) -> GeminiClient:
    """Construct a real, authenticated Gemini SDK client from an API key,
    wrapped to satisfy `GeminiClient`. The only place in the app that
    constructs `genai.Client` -- callers (app bootstrap) never touch the
    vendor SDK directly (`docs/backend/AI.md`, "LLM provider abstraction")."""
    return _GeminiSDKClient(genai.Client(api_key=api_key))


def gemini_client_from_env() -> GeminiClient:
    """Construct `build_gemini_client` from the `GEMINI_API_KEY` env var
    (`.env.example`). Raises `RuntimeError` if the key is unset -- app
    bootstrap (`ai_router.get_llm_provider`) is expected to turn that into a
    clean 500 rather than let a deployment crash or silently no-op."""
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise RuntimeError("GEMINI_API_KEY is not set")
    return build_gemini_client(api_key)


class GeminiToolCallAdapter(ToolCallAdapter):
    def __init__(self) -> None:
        # Populated by `parse_reply_stream` once the stream is exhausted —
        # `GeminiProvider.generate_reply` reads it right after its
        # `yield from` returns (BACKEND-016).
        self.last_stream_usage = Usage()

    def to_vendor_tools(self, tool_schemas: list[dict]) -> Any:
        return [
            {
                "function_declarations": [
                    {"name": s["name"], "description": s["description"], "parameters": s["parameters"]}
                    for s in tool_schemas
                ]
            }
        ]

    def parse_tool_calls(self, vendor_response: Any) -> list[ToolCall]:
        calls: list[ToolCall] = []
        for candidate in vendor_response.candidates:
            for part in candidate.content.parts:
                function_call = getattr(part, "function_call", None)
                if function_call is None:
                    continue
                payload = dict(function_call.args)
                calls.append(ToolCall(id=payload["id"], type=function_call.name, payload=payload))
        return calls

    def parse_reply_stream(self, vendor_stream: Any) -> Iterator[ReplyItem]:
        self.last_stream_usage = Usage()
        for chunk in vendor_stream:
            # Real `google-genai` streaming chunks carry a cumulative
            # `usage_metadata` (final chunk holds the running total) —
            # overwriting on every sighting always leaves the latest value.
            usage_metadata = getattr(chunk, "usage_metadata", None)
            if usage_metadata is not None:
                self.last_stream_usage = Usage(
                    input_tokens=getattr(usage_metadata, "prompt_token_count", 0) or 0,
                    output_tokens=getattr(usage_metadata, "candidates_token_count", 0) or 0,
                )
            for candidate in chunk.candidates:
                for part in candidate.content.parts:
                    text = getattr(part, "text", None)
                    if text:
                        yield TextDelta(text=text)
                        continue
                    function_call = getattr(part, "function_call", None)
                    if function_call is not None:
                        payload = dict(function_call.args)
                        yield ToolCall(id=payload["id"], type=function_call.name, payload=payload)

    def parse_usage(self, vendor_response: Any) -> Usage:
        usage_metadata = getattr(vendor_response, "usage_metadata", None)
        if usage_metadata is None:
            return Usage()
        return Usage(
            input_tokens=getattr(usage_metadata, "prompt_token_count", 0) or 0,
            output_tokens=getattr(usage_metadata, "candidates_token_count", 0) or 0,
        )


# BACKEND-027: static per-provider model list + default, surfaced through
# `GET /providers` (`docs/backend/API.md` "Provider selection") so the
# client's dropdown never has to hardcode a vendor model name.
GEMINI_DEFAULT_MODEL = "gemini-flash-latest"
GEMINI_MODELS = [
    {"name": "gemini-flash-latest", "label": "Gemini Flash"},
    {"name": "gemini-pro-latest", "label": "Gemini Pro"},
]


class GeminiProvider(LLMProvider):
    name = "gemini"

    # BACKEND-014's live smoke test found "gemini-2.5-flash" returns 404
    # ("no longer available to new users") against a real free-tier key even
    # though it's still listed by the SDK's `models.list()` -- "-latest"
    # aliases stay valid as Gemini rolls specific model versions forward.
    def __init__(self, client: GeminiClient, model: str = GEMINI_DEFAULT_MODEL):
        self._client = client
        self._model = model
        self._adapter = GeminiToolCallAdapter()

    def generate_tool_calls(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
    ) -> list[ToolCall]:
        vendor_response = self._client.generate_content(
            model=self._model,
            system_instruction=system_prompt,
            contents=user_prompt,
            tools=self._adapter.to_vendor_tools(tool_schemas),
        )
        self._accumulate_usage(self._adapter.parse_usage(vendor_response))
        return self._adapter.parse_tool_calls(vendor_response)

    def generate_reply(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
        force_tool_use: bool = False,
    ) -> Iterator[ReplyItem]:
        # CHAT-013: `generate_reply` normally leaves `tool_config` unset
        # (AUTO mode -- the model chooses whether to call a tool at all).
        # `force_tool_use` is only ever set true for `generation.chat`'s own
        # one-shot retry after detecting a narrated tool call on the first
        # attempt -- `{"mode": "ANY"}` requires the model call *some*
        # declared tool this turn instead of returning plain text.
        tool_config = {"function_calling_config": {"mode": "ANY"}} if force_tool_use else None
        vendor_stream = self._client.generate_content_stream(
            model=self._model,
            system_instruction=system_prompt,
            contents=user_prompt,
            tools=self._adapter.to_vendor_tools(tool_schemas),
            tool_config=tool_config,
        )
        yield from self._adapter.parse_reply_stream(vendor_stream)
        self._accumulate_usage(self._adapter.last_stream_usage)


# ---------------------------------------------------------------------------
# Claude (development provider)
# ---------------------------------------------------------------------------


class ClaudeClient(Protocol):
    """Duck-typed slice of the real Anthropic SDK client this adapter drives."""

    def create_message(
        self, *, model: str, system: str, messages: list[dict], tools: Any, thinking: Optional[dict] = None
    ) -> Any: ...

    def create_message_stream(
        self,
        *,
        model: str,
        system: str,
        messages: list[dict],
        tools: Any,
        thinking: Optional[dict] = None,
        tool_choice: Optional[dict] = None,
    ) -> Iterable[Any]: ...


class ClaudeToolCallAdapter(ToolCallAdapter):
    def __init__(self) -> None:
        # Populated by `parse_reply_stream` once the stream is exhausted —
        # `ClaudeProvider.generate_reply` reads it right after its
        # `yield from` returns (BACKEND-016).
        self.last_stream_usage = Usage()

    def to_vendor_tools(self, tool_schemas: list[dict]) -> Any:
        return [
            {"name": s["name"], "description": s["description"], "input_schema": s["parameters"]}
            for s in tool_schemas
        ]

    def parse_tool_calls(self, vendor_response: Any) -> list[ToolCall]:
        calls: list[ToolCall] = []
        for block in vendor_response.content:
            if getattr(block, "type", None) != "tool_use":
                continue
            payload = dict(block.input)
            calls.append(ToolCall(id=payload["id"], type=block.name, payload=payload))
        return calls

    def parse_reply_stream(self, vendor_stream: Any) -> Iterator[ReplyItem]:
        # Anthropic's message stream emits `content_block_start` (announcing
        # a block's type/name), zero or more `content_block_delta`s carrying
        # the incremental payload, then `content_block_stop`. A tool_use
        # block's arguments arrive as `input_json_delta` fragments that must
        # be accumulated and parsed only once the block closes -- there is
        # no guarantee any individual fragment is valid JSON on its own.
        pending_name: Optional[str] = None
        pending_json = ""
        # Anthropic's stream reports usage in two places: `message_start`
        # carries the initial `input_tokens` (and a near-zero starting
        # `output_tokens`), then each `message_delta` carries the running
        # cumulative `output_tokens` -- there is no single final total, so
        # both are tracked and combined once the stream ends.
        input_tokens = 0
        output_tokens = 0
        for event in vendor_stream:
            event_type = getattr(event, "type", None)
            if event_type == "message_start":
                usage = getattr(getattr(event, "message", None), "usage", None)
                if usage is not None:
                    input_tokens = getattr(usage, "input_tokens", 0) or 0
                    output_tokens = getattr(usage, "output_tokens", 0) or 0
            elif event_type == "message_delta":
                usage = getattr(event, "usage", None)
                if usage is not None:
                    output_tokens = getattr(usage, "output_tokens", 0) or 0
            elif event_type == "content_block_start":
                block = event.content_block
                if getattr(block, "type", None) == "tool_use":
                    pending_name = block.name
                    pending_json = ""
            elif event_type == "content_block_delta":
                delta = event.delta
                delta_type = getattr(delta, "type", None)
                if delta_type == "text_delta":
                    yield TextDelta(text=delta.text)
                elif delta_type == "input_json_delta":
                    pending_json += delta.partial_json
            elif event_type == "content_block_stop":
                if pending_name is not None:
                    payload = dict(json.loads(pending_json)) if pending_json else {}
                    yield ToolCall(id=payload["id"], type=pending_name, payload=payload)
                    pending_name = None
                    pending_json = ""
        self.last_stream_usage = Usage(input_tokens=input_tokens, output_tokens=output_tokens)

    def parse_usage(self, vendor_response: Any) -> Usage:
        usage = getattr(vendor_response, "usage", None)
        if usage is None:
            return Usage()
        return Usage(
            input_tokens=getattr(usage, "input_tokens", 0) or 0,
            output_tokens=getattr(usage, "output_tokens", 0) or 0,
        )


# BACKEND-027: static per-provider model list + default, and the accepted
# reasoning-`effort` values for Claude's extended thinking (`docs/backend/
# AI.md` "LLM provider abstraction", `docs/backend/API.md` "Provider
# selection"). `CLAUDE_EFFORT_THINKING_BUDGET_TOKENS` is the one place that
# maps a vendor-agnostic effort label to the real SDK's `thinking.
# budget_tokens` -- keys must match `CLAUDE_EFFORT_LEVELS` exactly, since
# `ai_router.resolve_llm_provider` validates a request's `effort` against
# `CLAUDE_EFFORT_LEVELS` before it ever reaches `_claude_thinking_config`.
CLAUDE_DEFAULT_MODEL = "claude-sonnet-5"
CLAUDE_MODELS = [
    {"name": "claude-sonnet-5", "label": "Claude Sonnet 5"},
    {"name": "claude-opus-5", "label": "Claude Opus 5"},
]
CLAUDE_EFFORT_LEVELS = ["low", "medium", "high"]
CLAUDE_EFFORT_THINKING_BUDGET_TOKENS: dict[str, int] = {"low": 1024, "medium": 4096, "high": 16000}

# BACKEND-033 (project-owner, 2026-12-28, live-testing report: the Composer's
# Model/Effort pills showed nothing at all for claude-cli/codex-cli, since
# these never advertised any models/effort_levels): a *separate* set from
# the API-based Claude provider's own above -- the CLI's `--effort` flag and
# the API's `thinking.budget_tokens` are different mechanisms with different
# accepted values, confirmed directly against this host's installed
# `claude --help` ("Effort level for the current session (low, medium, high,
# xhigh, max)") rather than assumed. `CLAUDE_CLI_MODELS` uses the CLI's own
# documented alias names ("Provide an alias for the latest model (e.g.
# 'fable', 'opus', or 'sonnet')") rather than a raw versioned model-id
# string -- an alias is the CLI's own stable abstraction over "whichever
# model currently sits at that tier," so this list doesn't need updating
# every time the underlying model id changes, matching the project owner's
# explicit "don't hardcode this rigidly" direction better than a versioned
# id would.
CLAUDE_CLI_EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"]
CLAUDE_CLI_MODELS = [
    {"name": "haiku", "label": "Haiku"},
    {"name": "sonnet", "label": "Sonnet"},
    {"name": "opus", "label": "Opus"},
    {"name": "fable", "label": "Fable"},
]

# codex-cli: `-c model_reasoning_effort=` has no enumerated list in `codex
# exec --help` on this host (unlike claude's own `--effort`) -- these four
# are OpenAI's own publicly documented `reasoning_effort` values (platform-
# wide API convention), not specific to this CLI build, offered as presets
# rather than a closed set (`resolve_llm_provider` still only validates
# against this list the same generic way as every other provider, so an
# effort outside it is rejected the same clean-400 way -- a real limitation
# of the shared validation path, not a deliberate design choice here).
# `models` deliberately stays empty: codex has no equivalent stable alias
# system (`--model` takes a raw, frequently-changing model id, e.g. this
# host's own configured "gpt-6-luna") -- guessing a hardcoded list risks
# silently breaking a real invocation with a model name that doesn't exist,
# worse than just not offering a picker at all.
CODEX_CLI_EFFORT_LEVELS = ["minimal", "low", "medium", "high"]


def _claude_thinking_config(effort: Optional[str]) -> Optional[dict[str, Any]]:
    """Translate a canonical effort label into the real Anthropic SDK's
    `thinking` param, or `None` when no effort was requested (the common
    case -- omitting `thinking` entirely keeps every existing call site and
    test double, which never expected the kwarg, working unchanged)."""
    if effort is None:
        return None
    return {"type": "enabled", "budget_tokens": CLAUDE_EFFORT_THINKING_BUDGET_TOKENS[effort]}


class ClaudeProvider(LLMProvider):
    name = "claude"

    def __init__(self, client: ClaudeClient, model: str = CLAUDE_DEFAULT_MODEL, effort: Optional[str] = None):
        self._client = client
        self._model = model
        self._effort = effort
        self._adapter = ClaudeToolCallAdapter()

    def generate_tool_calls(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
    ) -> list[ToolCall]:
        thinking_kwargs = {}
        thinking = _claude_thinking_config(self._effort)
        if thinking is not None:
            thinking_kwargs["thinking"] = thinking
        vendor_response = self._client.create_message(
            model=self._model,
            system=system_prompt,
            messages=[{"role": "user", "content": user_prompt}],
            tools=self._adapter.to_vendor_tools(tool_schemas),
            **thinking_kwargs,
        )
        self._accumulate_usage(self._adapter.parse_usage(vendor_response))
        return self._adapter.parse_tool_calls(vendor_response)

    def generate_reply(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
        force_tool_use: bool = False,
    ) -> Iterator[ReplyItem]:
        thinking_kwargs = {}
        thinking = _claude_thinking_config(self._effort)
        if thinking is not None:
            thinking_kwargs["thinking"] = thinking
        # CHAT-013: `generate_reply` normally leaves `tool_choice` unset
        # (AUTO -- the model decides whether to call a tool at all).
        # `force_tool_use` is only ever set true for `generation.chat`'s own
        # one-shot retry after detecting a narrated tool call on the first
        # attempt -- `{"type": "any"}` requires the model call *some*
        # declared tool this turn. The Anthropic API rejects a non-"auto"
        # `tool_choice` while extended thinking is enabled, so this only
        # actually forces when no effort/thinking budget is configured --
        # an effort-enabled session still gets the retry call, just without
        # the hard API-level guarantee, same as a CLI-based provider.
        if force_tool_use and thinking is None:
            thinking_kwargs["tool_choice"] = {"type": "any"}
        vendor_stream = self._client.create_message_stream(
            model=self._model,
            system=system_prompt,
            messages=[{"role": "user", "content": user_prompt}],
            tools=self._adapter.to_vendor_tools(tool_schemas),
            **thinking_kwargs,
        )
        yield from self._adapter.parse_reply_stream(vendor_stream)
        self._accumulate_usage(self._adapter.last_stream_usage)


# Anthropic's Messages API requires `max_tokens` as a required top-level
# kwarg -- no canonical doc specifies a value, so this is a deliberate seam
# (BACKEND-021): generous enough for a full tool-call-heavy generation pass,
# revisit if real usage shows otherwise.
CLAUDE_MAX_TOKENS_DEFAULT = 8192


class _AnthropicSDKClient:
    """Adapts a real, authenticated `anthropic.Anthropic` client to the
    duck-typed `ClaudeClient` shape `ClaudeProvider` drives -- same role as
    `_GeminiSDKClient` above. `stream=True` stands in for the real SDK's
    separate streaming method."""

    def __init__(self, client: anthropic.Anthropic, max_tokens: int = CLAUDE_MAX_TOKENS_DEFAULT) -> None:
        self._client = client
        self._max_tokens = max_tokens

    def _max_tokens_for(self, thinking: Optional[dict]) -> int:
        # The real Anthropic API requires `max_tokens > thinking.budget_tokens`
        # -- `CLAUDE_MAX_TOKENS_DEFAULT` alone isn't enough headroom for the
        # "high" effort budget, so this bumps the ceiling only when thinking
        # is actually enabled, leaving the no-effort call site untouched.
        if thinking is None:
            return self._max_tokens
        return max(self._max_tokens, thinking["budget_tokens"] + 1024)

    def create_message(
        self, *, model: str, system: str, messages: list[dict], tools: Any, thinking: Optional[dict] = None
    ) -> Any:
        kwargs: dict[str, Any] = {}
        if thinking is not None:
            kwargs["thinking"] = thinking
        return self._client.messages.create(
            model=model,
            system=system,
            messages=messages,
            tools=tools,
            max_tokens=self._max_tokens_for(thinking),
            **kwargs,
        )

    def create_message_stream(
        self,
        *,
        model: str,
        system: str,
        messages: list[dict],
        tools: Any,
        thinking: Optional[dict] = None,
        tool_choice: Optional[dict] = None,
    ) -> Iterable[Any]:
        kwargs: dict[str, Any] = {}
        if thinking is not None:
            kwargs["thinking"] = thinking
        if tool_choice is not None:
            kwargs["tool_choice"] = tool_choice
        return self._client.messages.create(
            model=model,
            system=system,
            messages=messages,
            tools=tools,
            max_tokens=self._max_tokens_for(thinking),
            stream=True,
            **kwargs,
        )


def build_claude_client(api_key: str) -> ClaudeClient:
    """Construct a real, authenticated Anthropic SDK client from an API key,
    wrapped to satisfy `ClaudeClient`. Mirrors `build_gemini_client` -- the
    only place in the app that constructs `anthropic.Anthropic` directly."""
    return _AnthropicSDKClient(anthropic.Anthropic(api_key=api_key))


def anthropic_client_from_env() -> ClaudeClient:
    """Construct `build_claude_client` from the `ANTHROPIC_API_KEY` env var
    (`.env.example`). Raises `RuntimeError` if the key is unset -- same
    fail-closed contract as `gemini_client_from_env` (BACKEND-021: today the
    `claude` provider is unconstructable in production without this)."""
    api_key = os.environ.get("ANTHROPIC_API_KEY")
    if not api_key:
        raise RuntimeError("ANTHROPIC_API_KEY is not set")
    return build_claude_client(api_key)


# ---------------------------------------------------------------------------
# Provider selection — Gemini is the default (`docs/backend/AI.md`).
# ---------------------------------------------------------------------------

def _claude_cli_provider(client: Any) -> LLMProvider:
    # `CLIAgentProvider` (BACKEND-020, extended BACKEND-022) has no vendor
    # SDK client to accept — it shells out to a CLI binary itself. `client`,
    # when given, is treated as its `CLIProcessRunner` injection point
    # (tests' fake subprocess); `None` (the common case — `create_provider
    # (name="claude-cli")` with no client at all) builds a real one.
    # Imported lazily to keep `cli_agent_provider`'s subprocess/MCP-server
    # concerns out of every other provider's import graph.
    from marble_server.cli_agent_provider import CLAUDE_CLI_SPEC, CLIAgentProvider

    return CLIAgentProvider(client, spec=CLAUDE_CLI_SPEC, provider_name="claude-cli")


def _cli_agent_provider(client: Any) -> LLMProvider:
    # `cli-agent` is a backward-compatible alias for `claude-cli`
    # (docs/backend/AI.md's published name, BACKEND-022) — same spec, same
    # behavior, only the registry/provider name differs.
    from marble_server.cli_agent_provider import CLAUDE_CLI_SPEC, CLIAgentProvider

    return CLIAgentProvider(client, spec=CLAUDE_CLI_SPEC, provider_name="cli-agent")


def _codex_cli_provider(client: Any) -> LLMProvider:
    from marble_server.cli_agent_provider import CODEX_CLI_SPEC, CLIAgentProvider

    return CLIAgentProvider(client, spec=CODEX_CLI_SPEC, provider_name="codex-cli")


def _gemini_from_env(model: Optional[str] = None, effort: Optional[str] = None) -> LLMProvider:
    # `effort` is accepted only for signature parity with every other
    # `ProviderSpec.from_env` (BACKEND-027) -- Gemini's registry entry
    # advertises `effort_levels=None`, so `resolve_llm_provider` already
    # rejects any request that sets one before this is ever called.
    return GeminiProvider(gemini_client_from_env(), model=model or GEMINI_DEFAULT_MODEL)


def _claude_from_env(model: Optional[str] = None, effort: Optional[str] = None) -> LLMProvider:
    return ClaudeProvider(anthropic_client_from_env(), model=model or CLAUDE_DEFAULT_MODEL, effort=effort)


def _claude_cli_from_env(model: Optional[str] = None, effort: Optional[str] = None) -> LLMProvider:
    # BACKEND-033: this registry entry now advertises real CLAUDE_CLI_MODELS/
    # CLAUDE_CLI_EFFORT_LEVELS, so `resolve_llm_provider` does let a non-None
    # value reach here -- both now actually thread through to the `claude`
    # invocation (`--model`/`--effort`, cli_agent_provider.py), not dropped.
    from marble_server.cli_agent_provider import CLAUDE_CLI_SPEC, CLIAgentProvider

    return CLIAgentProvider(
        spec=CLAUDE_CLI_SPEC,
        provider_name="claude-cli",
        cli_path=_cli_path_override("MARBLE_CLAUDE_CLI_PATH"),
        model=model,
        effort=effort,
    )


def _cli_agent_from_env(model: Optional[str] = None, effort: Optional[str] = None) -> LLMProvider:
    from marble_server.cli_agent_provider import CLAUDE_CLI_SPEC, CLIAgentProvider

    return CLIAgentProvider(
        spec=CLAUDE_CLI_SPEC,
        provider_name="cli-agent",
        cli_path=_cli_path_override("MARBLE_CLAUDE_CLI_PATH"),
        model=model,
        effort=effort,
    )


def _codex_cli_from_env(model: Optional[str] = None, effort: Optional[str] = None) -> LLMProvider:
    # BACKEND-033: `model` still can't reach here non-None (this entry's own
    # `models=[]` means `resolve_llm_provider` rejects any requested model
    # before this is ever called) -- `effort` can, and now actually threads
    # through to the `codex exec` invocation (`-c model_reasoning_effort=`,
    # cli_agent_provider.py).
    from marble_server.cli_agent_provider import CODEX_CLI_SPEC, CLIAgentProvider

    return CLIAgentProvider(
        spec=CODEX_CLI_SPEC,
        provider_name="codex-cli",
        cli_path=_cli_path_override("MARBLE_CODEX_CLI_PATH"),
        model=model,
        effort=effort,
    )


def _gemini_configured() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY"))


def _claude_configured() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def _cli_path_override(env_var: str) -> Optional[str]:
    """Read a `MARBLE_*_CLI_PATH` override (`.env.example`) -- a GUI-spawned
    server process's `PATH` may not match a terminal shell's `PATH`, so this
    lets a deployment point directly at the binary instead of relying on
    `shutil.which` finding it by name. Empty/unset reads as "no override",
    same convention as every other optional env var in this module."""
    value = os.environ.get(env_var, "").strip()
    return value or None


def _claude_cli_configured() -> bool:
    return shutil.which(_cli_path_override("MARBLE_CLAUDE_CLI_PATH") or "claude") is not None


def _codex_cli_configured() -> bool:
    return shutil.which(_cli_path_override("MARBLE_CODEX_CLI_PATH") or "codex") is not None


@dataclass(frozen=True)
class ProviderSpec:
    """One registry entry (BACKEND-021, `docs/backend/AI.md`'s provider
    table, made runtime-discoverable via `GET /api/v1/providers`).

    - `build(client)` — construct around an already-built (or injected fake)
      vendor client/runner; `create_provider`'s shape, used by tests and by
      anything that already has a client to hand.
    - `from_env()` — construct entirely from the environment (real
      production path; `ai_router.resolve_llm_provider` calls this).
    - `is_configured()` — read live (env var present / CLI binary on PATH),
      never cached, so it always reflects the actual current environment
      (backend stays stateless, Principle 4).
    - `cli_only` — mirrors `docs/backend/Billing.md`'s `UnlimitedUsageGate`
      split: only listed/honored when `require_auth()` is false, since a
      future hosted tier must not execute subprocesses for arbitrary
      authenticated users.
    - `hidden` — excluded from `list_providers()` discovery (and so from
      `GET /api/v1/providers`) while still resolvable by name via
      `get_provider_spec`/`create_provider` (BACKEND-023). Marks a
      backward-compatible alias (`cli-agent` for `claude-cli`) so it never
      shows up as a second, indistinguishable dropdown entry next to the
      name it aliases.
    - `install_hint`/`login_command` — surfaced verbatim through `GET /api/v1/
      providers` (BACKEND-023) so a disabled CLI provider can show *why*
      instead of a bare disabled state. `None` for non-CLI providers, which
      have no such hint. Duplicated as string literals here rather than
      imported from `cli_agent_provider.AgentCLISpec` (which carries the
      same values) because `cli_agent_provider` already imports from this
      module -- importing it back at module scope here would be circular;
      every `build`/`from_env` callable below already imports it lazily for
      the same reason.
    - `models`/`default_model`/`effort_levels` (BACKEND-027, `docs/backend/
      API.md` "Provider selection") — a static, never-vendor-introspected
      `[{name, label}]` list, this provider's own default model name, and
      either `None` (no reasoning-effort concept) or the accepted `effort`
      strings, all surfaced verbatim through `GET /api/v1/providers` so the
      client's dropdowns never hardcode a vendor model name. `[]`/`None`/
      `None` for a CLI-agent provider, since the CLI itself picks its own
      model outside Marble's control. `from_env(model, effort)` receives
      whatever the request asked for (already validated against these two
      fields by `ai_router.resolve_llm_provider` -- an unknown `model` or an
      `effort` outside `effort_levels` never reaches this far) and threads
      them into the constructed provider; both `None` falls back to this
      provider's own construction-time default, unchanged from before this
      task.
    """

    name: str
    label: str
    build: Callable[[Any], LLMProvider]
    from_env: Callable[[Optional[str], Optional[str]], LLMProvider]
    is_configured: Callable[[], bool]
    cli_only: bool = False
    hidden: bool = False
    install_hint: Optional[str] = None
    login_command: Optional[str] = None
    models: list[dict[str, str]] = field(default_factory=list)
    default_model: Optional[str] = None
    effort_levels: Optional[list[str]] = None


_REGISTRY: dict[str, ProviderSpec] = {}


def register_provider(spec: ProviderSpec) -> None:
    """Public extension point (`docs/backend/AI.md`): add or replace a
    registry entry. Not a packaging-level plugin system — there is no
    discovery/scanning, just this one call, made either by this module's own
    built-ins below or by `load_extra_providers`' `MARBLE_EXTRA_PROVIDERS`
    hook."""
    _REGISTRY[spec.name] = spec


register_provider(
    ProviderSpec(
        name="gemini", label="Gemini", build=GeminiProvider, from_env=_gemini_from_env,
        is_configured=_gemini_configured, models=GEMINI_MODELS, default_model=GEMINI_DEFAULT_MODEL,
        effort_levels=None,
    )
)
register_provider(
    ProviderSpec(
        name="claude", label="Claude", build=ClaudeProvider, from_env=_claude_from_env,
        is_configured=_claude_configured, models=CLAUDE_MODELS, default_model=CLAUDE_DEFAULT_MODEL,
        effort_levels=CLAUDE_EFFORT_LEVELS,
    )
)
register_provider(
    ProviderSpec(
        name="claude-cli", label="CLI agent (claude)", build=_claude_cli_provider,
        from_env=_claude_cli_from_env, is_configured=_claude_cli_configured, cli_only=True,
        install_hint="Install Claude Code", login_command="claude login",
        models=CLAUDE_CLI_MODELS, default_model="sonnet", effort_levels=CLAUDE_CLI_EFFORT_LEVELS,
    )
)
register_provider(
    # Backward-compatible alias for `claude-cli` — `docs/backend/AI.md`'s
    # published name before BACKEND-022 added a second CLI provider.
    # `hidden=True` (BACKEND-023): still resolvable by name (`claude-cli`
    # callers that already pass "cli-agent" keep working), but excluded from
    # `list_providers()` discovery so it never shows up as a second,
    # identical-label dropdown entry next to `claude-cli`.
    ProviderSpec(
        name="cli-agent", label="CLI agent (claude)", build=_cli_agent_provider,
        from_env=_cli_agent_from_env, is_configured=_claude_cli_configured, cli_only=True,
        hidden=True, install_hint="Install Claude Code", login_command="claude login",
        models=CLAUDE_CLI_MODELS, default_model="sonnet", effort_levels=CLAUDE_CLI_EFFORT_LEVELS,
    )
)
register_provider(
    ProviderSpec(
        name="codex-cli", label="CLI agent (codex)", build=_codex_cli_provider,
        from_env=_codex_cli_from_env, is_configured=_codex_cli_configured, cli_only=True,
        install_hint="Install the Codex CLI", login_command="codex login",
        effort_levels=CODEX_CLI_EFFORT_LEVELS,
    )
)

DEFAULT_PROVIDER = "gemini"


def create_provider(client: Any = None, name: str = DEFAULT_PROVIDER) -> LLMProvider:
    """Construct the named provider (Gemini by default) around an
    already-authenticated vendor client. Adding a provider means registering
    one `ProviderSpec` — the AI Service call site never changes. `client`
    defaults to `None` because not every provider needs one (`cli-agent`
    shells out to a subprocess instead of an SDK client)."""
    return _REGISTRY[name].build(client)


def get_provider_spec(name: str) -> Optional[ProviderSpec]:
    """Look up one registry entry by name, or `None` if unregistered —
    `ai_router.resolve_llm_provider`'s single source of truth for "does this
    name exist at all"."""
    return _REGISTRY.get(name)


def list_providers(*, include_cli: bool = True) -> list[ProviderSpec]:
    """Every registered, non-`hidden` provider, in registration order — `GET
    /api/v1/providers`'s data source. `include_cli=False` (passed when
    `require_auth()` is true) drops `cli_only` entries. `hidden` aliases
    (BACKEND-023's `cli-agent`) are always dropped here regardless of
    `include_cli` -- discovery only ever shows the canonical name; resolution
    (`get_provider_spec`/`create_provider`) still accepts the alias by name,
    unaffected by this filter."""
    return [spec for spec in _REGISTRY.values() if not spec.hidden and (include_cli or not spec.cli_only)]


def load_extra_providers() -> None:
    """Optional third-party extension hook (`docs/backend/AI.md`).
    `MARBLE_EXTRA_PROVIDERS='module.path:function_name'` — if set, imports
    `module.path` and calls `function_name()` with no arguments, which is
    expected to call `register_provider(...)` itself for whatever it wants
    to add. Deliberately not a packaging-level plugin system (no discovery,
    no scanning) — called once at app bootstrap (`app.py`)."""
    target = os.environ.get("MARBLE_EXTRA_PROVIDERS", "").strip()
    if not target:
        return
    module_name, _, func_name = target.partition(":")
    if not module_name or not func_name:
        raise RuntimeError(f"MARBLE_EXTRA_PROVIDERS must be 'module:function', got {target!r}")
    module = importlib.import_module(module_name)
    getattr(module, func_name)()
