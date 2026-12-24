"""Single-pass generation (`docs/backend/AI.md`, "Generation strategy (MVP:
single-pass)"): the shared Context Builder -> Prompt Builder step of the
request lifecycle

    User request -> Context Builder -> Prompt Builder -> LLM -> Tool Calls / Reply -> ...

`_build_prompt` wires the two already-built stages together: it assembles
only the requested contexts (`context_builder.build_context`, BACKEND-010)
and combines them into the final prompt (`prompt_builder.build_prompt`,
BACKEND-011). `generate` and `chat` each hand that one `Prompt` to a
different, single LLM Provider call:

- `generate` (`/ai/generate`, API-005/006) calls
  `LLMProvider.generate_tool_calls` (BACKEND-012) once and returns whatever
  ordered `ToolCall` list it produced, unmodified.
- `chat` (`/ai/chat`, API-007) calls `LLMProvider.generate_reply` (AI-004)
  once and returns its ordered `TextDelta`/`ToolCall` stream, unmodified.

Per AI.md: "The model makes one planning pass... The model does not observe
intermediate Canvas state and react to it between calls." There is
deliberately no loop in either function — each makes exactly one call to the
LLM Provider. Validation (AI-002) and streaming (STREAM-001/AI-004) are
separate stages that happen after this one; neither function touches them.
"""
from collections.abc import Iterable, Iterator
from typing import Any, Optional

from sqlalchemy.orm import Session

from marble_server.context_builder import (
    FULL_READ_MAX_CHUNKS_DEFAULT,
    FULL_SNAPSHOT_MAX_CARDS_DEFAULT,
    build_context,
)
from marble_server.llm_provider import LLMProvider, ReplyItem, TextDelta
from marble_server.prompt_builder import ConversationTurn, Prompt, build_prompt
from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall, looks_like_narrated_tool_call


def _build_prompt(
    *,
    base_system_prompt: str,
    request: str,
    contexts: Iterable[str],
    user_overrides: str,
    history: Optional[list[ConversationTurn]],
    session: Optional[Session],
    query: str,
    owner_id: Optional[int],
    source_id: Optional[int],
    cards: Optional[list[dict[str, Any]]],
    learning: Optional[dict[str, Any]],
    local: Optional[dict[str, Any]],
    full_snapshot_max_cards: int,
    full_read_max_chunks: int,
    language_reminder: str = "",
) -> Prompt:
    context = build_context(
        contexts,
        session=session,
        query=query,
        owner_id=owner_id,
        source_id=source_id,
        cards=cards,
        learning=learning,
        local=local,
        full_snapshot_max_cards=full_snapshot_max_cards,
        full_read_max_chunks=full_read_max_chunks,
    )
    return build_prompt(
        base_system_prompt=base_system_prompt,
        request=request,
        user_overrides=user_overrides,
        context=context,
        history=history,
        language_reminder=language_reminder,
    )


def generate(
    *,
    provider: LLMProvider,
    base_system_prompt: str,
    request: str,
    contexts: Iterable[str] = (),
    user_overrides: str = "",
    history: Optional[list[ConversationTurn]] = None,
    session: Optional[Session] = None,
    query: str = "",
    owner_id: Optional[int] = None,
    source_id: Optional[int] = None,
    cards: Optional[list[dict[str, Any]]] = None,
    learning: Optional[dict[str, Any]] = None,
    local: Optional[dict[str, Any]] = None,
    full_snapshot_max_cards: int = FULL_SNAPSHOT_MAX_CARDS_DEFAULT,
    full_read_max_chunks: int = FULL_READ_MAX_CHUNKS_DEFAULT,
    tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
    language_reminder: str = "",
) -> list[ToolCall]:
    """Run one single-pass generation and return the ordered tool calls it
    produced.

    Real snapshot IDs (existing cards/edges/groups, carried in via `cards`
    and included verbatim in Canvas Context) and `tmp_` placeholders (minted
    by the LLM for objects it creates) both flow through `provider.
    generate_tool_calls` untouched — `generate` never rewrites an id, so
    whichever kind the model chose is exactly what callers get back
    (`docs/backend/ToolCalls.md`, "ID scheme").
    """
    prompt = _build_prompt(
        base_system_prompt=base_system_prompt,
        request=request,
        contexts=contexts,
        user_overrides=user_overrides,
        history=history,
        session=session,
        query=query,
        owner_id=owner_id,
        source_id=source_id,
        cards=cards,
        learning=learning,
        local=local,
        full_snapshot_max_cards=full_snapshot_max_cards,
        full_read_max_chunks=full_read_max_chunks,
        language_reminder=language_reminder,
    )
    return provider.generate_tool_calls(
        system_prompt=prompt.system_prompt,
        user_prompt=prompt.user_prompt,
        tool_schemas=tool_schemas,
    )


# CHAT-013 (docs/backend/AI.md, "Chat" section, CLIENT-251/CLIENT-252's own
# prior fixes for this exact recurring symptom): appended to the system
# prompt *only* for the one-shot retry below, never the first attempt --
# the first attempt already carries this instruction via
# `CHAT_BASE_SYSTEM_PROMPT`/`EXPLAIN_BASE_SYSTEM_PROMPT` (ai_router.py), so
# repeating it verbatim wouldn't change anything; this is deliberately
# blunter and references the just-failed attempt directly, since a softer
# instruction already didn't work once this turn.
_FORCED_TOOL_USE_RETRY_SUFFIX = (
    "\n\nYour previous response for this exact request described a tool "
    "call in plain text instead of actually calling it -- do not repeat "
    "that mistake. You must call the real function now; do not write any "
    "tool/function name or its arguments as visible text under any "
    "circumstance."
)


def chat(
    *,
    provider: LLMProvider,
    base_system_prompt: str,
    request: str,
    contexts: Iterable[str] = (),
    user_overrides: str = "",
    history: Optional[list[ConversationTurn]] = None,
    session: Optional[Session] = None,
    query: str = "",
    owner_id: Optional[int] = None,
    source_id: Optional[int] = None,
    cards: Optional[list[dict[str, Any]]] = None,
    learning: Optional[dict[str, Any]] = None,
    local: Optional[dict[str, Any]] = None,
    full_snapshot_max_cards: int = FULL_SNAPSHOT_MAX_CARDS_DEFAULT,
    full_read_max_chunks: int = FULL_READ_MAX_CHUNKS_DEFAULT,
    tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
    language_reminder: str = "",
) -> Iterator[ReplyItem]:
    """Run one single-pass chat turn and yield the ordered `TextDelta`/
    `ToolCall` stream it produced (`docs/backend/AI.md`, "Chat: interleaved
    text and tool calls").

    Mirrors `generate` exactly, up to the one call it makes on the LLM
    Provider: same Context Builder -> Prompt Builder assembly, but handed to
    `provider.generate_reply` (AI-004) instead of `generate_tool_calls`, so a
    pure-conversation turn can yield text with no tool calls at all rather
    than being forced to plan Canvas operations.

    CHAT-013: the first attempt's full `ReplyItem` stream is buffered (not
    forwarded item-by-item) so its concatenated text can be checked against
    `looks_like_narrated_tool_call` before anything reaches the caller. A
    clean first attempt is simply replayed in its original order -- same
    end result as the old passthrough, one extra buffering step. A narrated
    first attempt is discarded outright and retried exactly once, with
    `force_tool_use=True` (a real API-level guarantee on the Gemini/Claude
    SDK providers; a strengthened system prompt -- the only lever
    available -- on a CLI-based one, see `CLIAgentProvider.generate_reply`'s
    own comment) and `_FORCED_TOOL_USE_RETRY_SUFFIX` appended to the system
    prompt. Only ever retries once -- a second narrated attempt is returned
    to the caller as-is rather than retried indefinitely.

    Trade-off, deliberately accepted: buffering the first attempt before
    yielding anything means this turn never streams to the client
    incrementally the way a clean passthrough used to -- the caller only
    starts seeing items once the whole first attempt (and, on the rare
    narrated path, the whole retry too) has already finished. Preventing a
    narrated-garbage reply from ever reaching the user is worth that cost;
    restoring true incremental streaming for the *common*, non-narrated
    case is CHAT-014/CHAT-016's own concern, not solved here.

    `_build_prompt` runs here, eagerly, at call time -- *not* inside the
    lazy generator `_run_with_narration_retry` returns -- so a context-
    building failure (e.g. `EmbeddingError`) still surfaces the instant
    `chat(...)` is called, the same as before this task. Folding that call
    into a generator body (`yield`-ing from this function directly) would
    silently defer it to first-iteration time instead, breaking
    `ai_router.ai_chat`'s own `except EmbeddingError` handling around its
    `chat(...)` call site."""
    prompt = _build_prompt(
        base_system_prompt=base_system_prompt,
        request=request,
        contexts=contexts,
        user_overrides=user_overrides,
        history=history,
        session=session,
        query=query,
        owner_id=owner_id,
        source_id=source_id,
        cards=cards,
        learning=learning,
        local=local,
        full_snapshot_max_cards=full_snapshot_max_cards,
        full_read_max_chunks=full_read_max_chunks,
        language_reminder=language_reminder,
    )
    return _run_with_narration_retry(provider, prompt, tool_schemas)


def _run_with_narration_retry(
    provider: LLMProvider, prompt: Prompt, tool_schemas: list[dict]
) -> Iterator[ReplyItem]:
    first_attempt = list(
        provider.generate_reply(
            system_prompt=prompt.system_prompt,
            user_prompt=prompt.user_prompt,
            tool_schemas=tool_schemas,
        )
    )
    text = "".join(item.text for item in first_attempt if isinstance(item, TextDelta))
    if not looks_like_narrated_tool_call(text, tool_schemas):
        yield from first_attempt
        return

    retry = list(
        provider.generate_reply(
            system_prompt=prompt.system_prompt + _FORCED_TOOL_USE_RETRY_SUFFIX,
            user_prompt=prompt.user_prompt,
            tool_schemas=tool_schemas,
            force_tool_use=True,
        )
    )
    yield from retry
