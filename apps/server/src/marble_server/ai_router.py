"""POST /ai/generate (`docs/backend/API.md`, "AI API"): the HTTP layer that
wires the already-built single-pass pipeline

    Usage Gate -> Context Builder -> Prompt Builder -> LLM Provider -> Tool Calls ->
    Validation -> Retry -> Streaming

(BILLING-001/002, BACKEND-010/011/012, AI-001/AI-002/AI-003, STREAM-001)
behind FastAPI's `StreamingResponse`, framed as SSE — one `data: <json>\\n\\n`
line per event (`docs/backend/Streaming.md`'s event sequence, produced
verbatim by `streaming.stream_generation`, which is also handed `provider`
so a validation failure can be capped-retried, AI-003, rather than going
straight to `error`).

Per API.md: "generate an initial map (Source + Canvas context)" — this
endpoint always requests `["source", "canvas"]` context, never lets the
client choose (that per-request context list is API.md's own "Context
transmission" rule: the client picks *which sources/canvas to attach*, not
which context *kinds* `/ai/generate` uses).

Per Billing.md: "The AI Service asks Billing exactly one question before
running a request: `canExecute(userId)`" — denied requests short-circuit
before the LLM Provider is ever called (that's the whole point of the gate:
avoid the cost of a request that will be thrown away) and return `429`
(API.md, "Error codes"). `recordUsage` runs once per accepted request, after
the SSE stream (`_record_usage_after_stream`, BACKEND-016) is fully drained
rather than right after the initial LLM call returns — real token usage,
including every `streaming._regenerate` retry inference, is only completely
known once streaming finishes, not before it starts. A request that never
reaches the provider (e.g. denied by the gate) is never recorded; a request
whose provider call itself raises before any stream exists is caught by the
`except` block below and also never recorded (that failure path is
`log_generation_failure`'s job, not billing's).

`/ai/chat` (API-007) reuses the same gate-then-record shape but swaps two
seams for their chat-turn siblings: `generation.chat` (which calls
`LLMProvider.generate_reply`, AI-004, instead of `generate_tool_calls`) in
place of `generation.generate`, and `streaming.stream_reply` (the
`text_delta`/`tool_call`/`done` chat event sequence, no `progress` events) in
place of `stream_generation`. Unlike `/ai/generate`, which hardcodes its
context list, `/ai/chat`'s contexts come from the request body
(API.md: "The client picks which contexts to send... The backend never
infers them") — a pure-conversation turn can ask for `["source"]` only and
never touch Canvas Context at all.

`/ai/explain` (API-008) is `/ai/chat`'s same wiring end to end (`generation.
chat` + `streaming.stream_reply`, client-picked `contexts`) with one seam
swapped: `EXPLAIN_BASE_SYSTEM_PROMPT` instead of `CHAT_BASE_SYSTEM_PROMPT`,
per API.md's own description of the two endpoints — `/ai/chat` is "general
conversation... may emit tool calls if requested" (an ongoing conversation),
`/ai/explain` is "answer questions; usually no tool calls" (one question, no
implied history) — so its request body carries a single `question` field
rather than `/ai/chat`'s conversational `message`.
"""
from __future__ import annotations

import json
import os
import time
from collections.abc import Iterable, Iterator
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from marble_server.ai_logging import log_generation_failure, log_request_stream, new_request_id
from marble_server.auth import get_current_user, require_auth
from marble_server.billing import DailyCounterUsageGate, UnlimitedUsageGate, UsageGate
from marble_server.db import get_db
from marble_server.embedding import EmbeddingError, local_model_unavailable
from marble_server.generation import chat, generate
from marble_server.llm_provider import DEFAULT_PROVIDER, LLMProvider, get_provider_spec, list_providers
from marble_server.models import User
from marble_server.prompt_builder import ConversationTurn
from marble_server.rate_limit import RateLimiter, default_rate_limiter
from marble_server.streaming import stream_generation, stream_reply
from marble_server.tool_calls import ToolCall

router = APIRouter(prefix="/ai", tags=["ai"])

# Live-testing report 2026-09-08: a keyless local-host user (chat via
# `claude-cli`, no GEMINI_API_KEY/OPENAI_API_KEY set) hit a bare, unreadable
# "Failed to fetch" from the plugin. Root cause: `embedding.py`'s
# `EmbeddingError` (retrieval's embedding provider is independent of the chat
# provider, docs/backend/AI.md) was never caught here -- it fell through to
# each endpoint's own generic `except Exception: ... raise`, re-raising a bare
# `RuntimeError` that FastAPI's `ServerErrorMiddleware` turns into a 500
# *outside* `CORSMiddleware`, so the response carries no CORS headers and the
# browser/Obsidian renderer sees only an opaque network failure, not the
# actual message. `HTTPException` goes through `ExceptionMiddleware` instead
# (inside CORS), so converting to one here is what actually gets this message
# to the user. A 503 (temporarily unavailable pending configuration), not a
# 400/500, since the request itself was valid.
EMBEDDING_ERROR_DETAIL = (
    "Retrieval's embedding provider failed. If you configured a Gemini or OpenAI API key for "
    "embeddings (independent of your chat provider), check it in Settings -> Marble; otherwise "
    "the built-in zero-key local embedding model failed to load on this install."
)

# BACKEND-026, narrowed by BACKEND-029: `context_builder.build_context` ->
# `retrieval.retrieve_context` no longer treats "no vendor key configured" as
# the degraded case -- the zero-key local embedding model (BACKEND-029) is
# the new default there, and gives real semantic search with no Settings
# configuration. This header now fires only in the narrower case that
# actually degrades: the local model itself can't be built on this
# platform/install *and* no vendor key is configured either, so
# `vector_store.py` silently ranks with its local lexical fallback instead of
# raising (docs/backend/AI.md, "Embedding provider... independent of the chat
# LLM provider"). The backend is stateless (Principle 4) and can't remember
# "already told this user" across requests, so it just signals *this*
# response used the degraded path via a response header; the client (main.ts,
# mirroring CLIENT-215's `notifyIfGeminiKeyMissing` Notice-on-first-use
# pattern) is the one that remembers not to repeat the Notice every turn.
RETRIEVAL_DEGRADED_HEADER = "X-Marble-Retrieval-Degraded"


def _retrieval_degraded_headers(contexts: Iterable[str]) -> Optional[dict[str, str]]:
    """`StreamingResponse(headers=...)` value for an endpoint whose
    `contexts` includes `"source"` (the only context that ever calls
    `retrieve_context`) when the zero-key local embedding model is
    unavailable (BACKEND-029: `embedding.local_model_unavailable` is `False`
    whenever a vendor key is configured, so this never fires for that case)
    -- `None` otherwise, so an unrelated request (e.g. `/ai/explain`, which
    may skip `"source"`) never claims a degraded path it didn't take, and
    a healthy zero-key install (the common case) never claims one either."""
    if "source" in contexts and local_model_unavailable():
        return {RETRIEVAL_DEGRADED_HEADER: "true"}
    return None

# Base System Prompt (`docs/backend/AI.md`'s "Final prompt = Base + User
# Overrides"): the app-owned half of the system prompt, never touched by
# callers (`prompt_builder.py`). No canonical doc specifies this prompt's
# exact wording as a whole, so most of it remains a minimal, task-scoped
# default -- revisit once a doc (or a dedicated prompt-content task) defines
# one. The front/back content rule below is the exception: AI.md's
# "Generation principles" section (project-owner decision 2026-07-24) does
# define that part verbatim, so it is transcribed rather than improvised
# (CLIENT-153).
BASE_SYSTEM_PROMPT = (
    "You are Marble's map-generation assistant. Given the attached Source and "
    "Canvas context, emit an ordered list of tool calls that builds an initial "
    "knowledge map: create_card, create_edge, and create_group calls for new "
    "material, using update/move/delete calls only to adjust something that "
    "already exists on the Canvas. Mint tmp_-prefixed ids for anything you "
    "create -- e.g. tmp_card_1, tmp_group_1 -- never a bare descriptive name "
    "like group_derivative or card_1; reference existing Canvas ids exactly "
    "as given. Each card's front states one concept -- a fact, a "
    "relationship, or a theory/explanation. If the user would plausibly want "
    "to recall that concept on demand, back is a question that tests recall "
    "of the front's own content -- not a restatement of it, not an unrelated "
    "fact. If the card is instead structural or organizational (a roadmap "
    "node, an outline heading, or anything else not meant for repetition-"
    "based memorization), leave back deliberately empty rather than "
    "inventing a question with nothing real behind it to test."
)

# `/ai/generate` carries no user-authored instruction (`GenerateRequest` has
# no such field) -- there is still a real intent behind the call, so this
# fixed request text doubles as both the LLM's `request` and the retrieval
# `query`, satisfying AI.md's "Source snapshot size threshold": "ranked
# against a real query (the generation instruction, or a derived summary of
# it -- never the empty string)".
GENERATE_REQUEST = "Generate an initial knowledge map from the attached sources."

# Base System Prompt for `/ai/chat` — same status as BASE_SYSTEM_PROMPT above
# (no canonical doc specifies most of this prompt's exact wording; the
# front/back content rule is the doc-defined exception, CLIENT-153).
CHAT_BASE_SYSTEM_PROMPT = (
    "You are Marble's chat assistant. Always reply in the same language the "
    "user's own message is written in, no matter what language this prompt "
    "itself (including any user-added customization below it), attached "
    "sources, or other context happen to be written in -- the user's own "
    "message is the only thing that decides reply language. Answer the "
    "user's message using "
    "whatever context is attached. Only emit tool calls (create_card, "
    "create_edge, create_group, update_card, move_card, delete_card, or "
    "their edge/group equivalents) if the user is explicitly asking you to "
    "change the Canvas -- a pure question-and-answer turn must emit no tool "
    "calls at all. If a request is ambiguous about whether it wants Canvas "
    "changes (e.g. 'generate me a roadmap for X'), prefer actually calling "
    "the tools over describing what you would do -- a request for a "
    "structure, plan, or set of items is almost always asking for that on "
    "the Canvas, not as a chat reply. There is no follow-up turn: if you "
    "decide a Canvas change is warranted, every tool call it needs must "
    "happen inside this one reply -- never end your reply with only an "
    "acknowledgment of what you're about to do ('I'll create that now', "
    "'Generating the cards...') and no actual call; by the time your reply "
    "ends, anything you said you'd do must already be done. Never write out "
    "tool call syntax "
    "(function names, JSON-looking arguments, ids) as part of your visible "
    "answer -- if you decide the turn needs a Canvas change, call the "
    "function for real instead of describing it in prose; if it doesn't, "
    "just answer in plain text with no mention of tool names at all. Mint "
    "tmp_-prefixed ids for anything you create -- e.g. "
    "tmp_card_1, tmp_group_1 -- never a bare descriptive name like "
    "group_derivative or card_1; reference existing Canvas ids exactly as "
    "given. If you do create or update a card, its front states one concept "
    "-- a fact, a relationship, or a theory/explanation. If the user would "
    "plausibly want to recall that concept on demand, back is a question "
    "that tests recall of the front's own content -- not a restatement of "
    "it, not an unrelated fact. If the card is instead structural or "
    "organizational (a roadmap node, an outline heading, or anything else "
    "not meant for repetition-based memorization), leave back deliberately "
    "empty rather than inventing a question with nothing real behind it to "
    "test."
)

# Base System Prompt for `/ai/explain` — same status as BASE_SYSTEM_PROMPT
# above (no canonical doc specifies most of this prompt's exact wording; the
# front/back content rule is the doc-defined exception, CLIENT-153). Per
# API.md, "answer questions; usually no tool calls" -- a narrower framing
# than `/ai/chat`'s general conversation, so the prompt anchors on "question"
# rather than "message" and states the no-Canvas-mutation default plainly.
EXPLAIN_BASE_SYSTEM_PROMPT = (
    "You are Marble's explain assistant. Always reply in the same language "
    "the user's own question is written in, no matter what language this "
    "prompt itself (including any user-added customization below it), "
    "attached sources, or other context happen to be written in -- the "
    "user's own question is the only thing that decides reply language. "
    "Answer the user's question clearly "
    "and concisely using whatever context is attached. Only emit tool calls "
    "(create_card, create_edge, create_group, update_card, move_card, "
    "delete_card, or their edge/group equivalents) if the user is explicitly "
    "asking you to change the Canvas -- answering a question must not modify "
    "the Canvas. Never write out tool call syntax (function names, JSON-"
    "looking arguments, ids) as part of your visible answer -- if a change "
    "is actually warranted, call the function for real instead of "
    "describing it in prose. Mint tmp_-prefixed ids for anything you create -- e.g. "
    "tmp_card_1, tmp_group_1 -- never a bare descriptive name like "
    "group_derivative or card_1; reference existing Canvas ids exactly as "
    "given. If you do create or update a card, its front states one concept "
    "-- a fact, a relationship, or a theory/explanation. If the user would "
    "plausibly want to recall that concept on demand, back is a question "
    "that tests recall of the front's own content -- not a restatement of "
    "it, not an unrelated fact. If the card is instead structural or "
    "organizational (a roadmap node, an outline heading, or anything else "
    "not meant for repetition-based memorization), leave back deliberately "
    "empty rather than inventing a question with nothing real behind it to "
    "test."
)

# Live-testing report 2026-12-24 (recurring ~every-other-turn, confirmed via
# a live transcript where the very first reply to an English message came
# back in Russian): `CHAT_BASE_SYSTEM_PROMPT`/`EXPLAIN_BASE_SYSTEM_PROMPT`'s
# own language-mirroring instruction, placed at the *start* of the system
# prompt, was unreliable whenever `systemPromptOverride` (a user's own
# `system_prompt.md`, `docs/storage/Storage.md`) is non-trivial and in a
# different language -- `prompt_builder.build_prompt` appends overrides
# *after* the base prompt, so the override becomes the last text before
# generation and sometimes wins by recency. Passed as `generation.chat`'s
# `language_reminder` (prompt_builder.py's own doc comment explains the
# positional-weight reasoning) so it's restated *after* the override instead
# of only competing with it from the start.
_LANGUAGE_REPLY_REMINDER = (
    "Reminder, restated here because it's the single most-violated rule in "
    "this prompt: your reply's language is decided ONLY by the language of "
    "the user's own current message/question (sent separately, after this "
    "whole system prompt) -- never by the language of this system prompt, "
    "any custom instructions a user added above this line, attached "
    "sources, or prior conversation history. If everything above this line "
    "is in one language and the user's current message is in a different "
    "one, reply in the user's message's language, not this prompt's."
)


# API-009: every /ai/* generation endpoint actually responds `text/event-
# stream` (`StreamingResponse` below), never `application/json` -- without
# this, FastAPI's default OpenAPI inference reports an empty JSON body,
# which is wrong. The event *sequence* itself (connected -> tool_call* ->
# done, etc.) is documented in prose in `docs/backend/Streaming.md` since
# OpenAPI has no construct for "a stream of heterogeneous JSON events."
SSE_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": (
            "SSE stream, one `data: <json>\\n\\n` line per event. "
            "Event shapes: docs/backend/Streaming.md."
        ),
        "content": {"text/event-stream": {"schema": {"type": "string"}}},
    }
}


def get_usage_gate() -> UsageGate:
    """FastAPI dependency for the configured `UsageGate` (`docs/backend/
    Billing.md`). `DailyCounterUsageGate` (BILLING-001) is real, storage-
    backed logic, not a stub needing app-bootstrap wiring like
    `get_llm_provider`. Project-owner decision 2026-08-23: local-host's
    default mode (`auth.require_auth()` false, same flag `get_current_user`
    checks) has no shared budget to protect, so it gets `UnlimitedUsageGate`
    instead -- a future hosted tier (`MARBLE_REQUIRE_AUTH=true`) switches
    back to the real counter. Overridable in tests via
    `app.dependency_overrides`."""
    if not require_auth():
        return UnlimitedUsageGate()
    return DailyCounterUsageGate()


def get_rate_limiter() -> RateLimiter:
    """FastAPI dependency for the configured `RateLimiter` (`rate_limit.py`,
    SEC-004) — separate from `get_usage_gate` above (that's the daily cap;
    this is the burst limiter). Always returns the same process-wide
    `default_rate_limiter` instance so request history accumulates across
    calls. Overridable in tests via `app.dependency_overrides`."""
    return default_rate_limiter


def resolve_llm_provider(
    requested_name: Optional[str] = None,
    requested_model: Optional[str] = None,
    requested_effort: Optional[str] = None,
) -> LLMProvider:
    """`request.provider ?? MARBLE_LLM_PROVIDER (env) ?? DEFAULT_PROVIDER`
    (BACKEND-021, `docs/backend/AI.md` "LLM provider abstraction") — the one
    place `ai_router` resolves a provider name into a live `LLMProvider`.
    Every vendor-specific concern (how to build it, how to check it's
    configured) lives in the `ProviderSpec` each provider already registered
    itself into (`llm_provider.register_provider`), so this never branches
    on vendor name. CLI providers are honored only when `require_auth()` is
    false (`docs/backend/Billing.md`'s local-host/hosted-tier split — a
    future hosted tier must not execute subprocesses for arbitrary
    authenticated users). Unknown/unconfigured names, and a CLI provider
    requested under `MARBLE_REQUIRE_AUTH=true`, all fail closed with the
    same clean 500 -- never a crash, never a hang.

    BACKEND-027 (`docs/backend/API.md` "Provider selection"): `requested_model`/
    `requested_effort` are validated against the resolved `ProviderSpec`'s own
    `models`/`effort_levels` before construction -- a `model` not in that
    provider's `models` list, or an `effort` outside its `effort_levels`
    (including a CLI provider, whose `models`/`effort_levels` are always
    empty/`None`), is a clean `400`, never a silent clamp or a crash. Omitted
    (`None`) values fall back to the provider's own construction-time
    default, exactly as before this task.
    """
    name = requested_name or os.environ.get("MARBLE_LLM_PROVIDER", "").strip() or DEFAULT_PROVIDER
    spec = get_provider_spec(name)
    if spec is None or (spec.cli_only and require_auth()) or not spec.is_configured():
        raise HTTPException(status_code=500, detail="AI provider is not configured")
    if requested_model is not None and requested_model not in {m["name"] for m in spec.models}:
        raise HTTPException(
            status_code=400, detail=f"Unknown model {requested_model!r} for provider {name!r}"
        )
    if requested_effort is not None and (
        spec.effort_levels is None or requested_effort not in spec.effort_levels
    ):
        raise HTTPException(
            status_code=400, detail=f"Unsupported effort {requested_effort!r} for provider {name!r}"
        )
    try:
        return spec.from_env(requested_model, requested_effort)
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail="AI provider is not configured") from exc


async def get_llm_provider(request: Request) -> LLMProvider:
    """FastAPI dependency for the configured `LLMProvider` (BACKEND-014,
    extended by BACKEND-021 for per-request provider selection, and by
    BACKEND-027 for per-request model/effort selection). Reads the request's
    own JSON body for optional `provider`/`model`/`effort` fields without
    re-parsing anything -- FastAPI has already buffered/parsed it
    (`Request.json()` is cached) before this dependency runs, so peeking at
    it here costs nothing extra and needs no per-endpoint-body-type
    duplication (`GenerateRequest`/`ChatRequest`/`ExplainRequest` all carry
    the same three optional fields). Overridden
    wholesale in most tests (`app.dependency_overrides`), which never reach
    this body at all.
    """
    try:
        payload = await request.json()
    except Exception:
        payload = None
    requested_name = payload.get("provider") if isinstance(payload, dict) else None
    requested_model = payload.get("model") if isinstance(payload, dict) else None
    requested_effort = payload.get("effort") if isinstance(payload, dict) else None
    return resolve_llm_provider(requested_name, requested_model, requested_effort)


class GenerateRequest(BaseModel):
    canvas: dict[str, Any] = Field(default_factory=dict)
    sources: list[str] = Field(default_factory=list)
    # User Prompt Overrides (`docs/storage/Storage.md`'s system_prompt.md,
    # `docs/backend/AI.md`: "Final prompt = Base + User Overrides"). Opaque
    # text the client persisted locally; the Base System Prompt above stays
    # server-owned and is never sent by the client.
    systemPromptOverride: str = ""
    # BACKEND-021: per-request provider override, resolved against the
    # registry by `get_llm_provider`/`resolve_llm_provider` -- omitted or
    # `None` falls back to `MARBLE_LLM_PROVIDER` (env) then Gemini.
    provider: Optional[str] = None
    # BACKEND-027 (`docs/backend/API.md` "Provider selection"): omitted
    # `model` falls back to the resolved provider's own `default_model`; an
    # `effort` value outside that provider's `effort_levels` is a `400`.
    model: Optional[str] = None
    effort: Optional[str] = None


class ChatHistoryTurn(BaseModel):
    role: str
    content: str


class ChatRequest(BaseModel):
    canvasId: str = ""
    message: str
    contexts: list[str] = Field(default_factory=list)
    canvas: dict[str, Any] = Field(default_factory=dict)
    systemPromptOverride: str = ""
    # Bounded recent-history window the client assembles from its local Chat
    # Session (docs/client/Chat.md, "History window": "the client sends the
    # last ~8-10 messages... as `history` on every /ai/chat call"; docs/
    # backend/API.md's /ai/chat example). The backend is stateless (Principle
    # 4) and never stores or bounds this itself -- an empty/omitted list is a
    # turn with no prior context, not an error.
    history: list[ChatHistoryTurn] = Field(default_factory=list)
    provider: Optional[str] = None
    model: Optional[str] = None
    effort: Optional[str] = None


class ExplainRequest(BaseModel):
    canvasId: str = ""
    question: str
    contexts: list[str] = Field(default_factory=list)
    canvas: dict[str, Any] = Field(default_factory=dict)
    systemPromptOverride: str = ""
    provider: Optional[str] = None
    model: Optional[str] = None
    effort: Optional[str] = None


def _entity_ids(canvas: dict[str, Any]) -> list[str]:
    """Every real id already on the Canvas snapshot — the `snapshot_ids`
    `tool_validator.validate_stream` checks update/move/delete/edge
    references against (`docs/backend/ToolCalls.md`, "ID scheme").
    `notes` (INFRA-016, docs/data-model/NoteNode.md) included so an
    AI-generated edge referencing an existing Note id validates the same way
    one referencing a Card id already does — Notes aren't AI-writable, but
    their ids are still valid edge endpoints."""
    ids: list[str] = []
    for key in ("cards", "edges", "groups", "notes"):
        for entity in canvas.get(key) or []:
            entity_id = entity.get("id")
            if entity_id is not None:
                ids.append(entity_id)
    return ids


def _single_source_id(sources: list[str]) -> int | None:
    """`retrieve_context` (BACKEND-008) filters by at most one `source_id`.
    With zero or several sources attached, search across every source the
    owner has (still scoped by `owner_id`) rather than narrowing to one;
    with exactly one, filter to it."""
    if len(sources) != 1:
        return None
    try:
        return int(sources[0])
    except ValueError:
        return None


def _sse_stream(events: Iterator[dict]) -> Iterator[str]:
    for event in events:
        yield f"data: {json.dumps(event)}\n\n"


def _record_usage_after_stream(
    events: Iterator[dict], *, gate: UsageGate, session: Session, user_id: int, provider: LLMProvider
) -> Iterator[dict]:
    """Wrap `events` so `gate.record_usage` runs exactly once, after `events`
    is fully drained, using whatever `provider.usage()` has accumulated by
    then (BACKEND-016) — including every `streaming._regenerate` retry
    inference, since retries run inside `events` and reuse the same
    `provider` instance. Runs in a `finally` so usage is recorded even if
    `events` raises mid-stream (tokens were still spent). Kept separate from
    `ai_logging.log_request_stream` per `docs/backend/Backend.md`'s
    "Billing (isolated from AI)"."""
    try:
        yield from events
    finally:
        gate.record_usage(session, user_id, {"model": provider.name, "tokens": provider.usage().total_tokens})


@router.post("/generate", responses=SSE_RESPONSES)
def ai_generate(
    body: GenerateRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
    provider: LLMProvider = Depends(get_llm_provider),
    gate: UsageGate = Depends(get_usage_gate),
    limiter: RateLimiter = Depends(get_rate_limiter),
) -> StreamingResponse:
    if not limiter.allow(user.id):
        raise HTTPException(status_code=429, detail="Too many requests, slow down")
    if not gate.can_execute(session, user.id):
        raise HTTPException(status_code=429, detail="Daily AI request limit reached")

    cards = body.canvas.get("cards") or []

    request_id = new_request_id()
    start = time.monotonic()
    try:
        tool_calls: list[ToolCall] = generate(
            provider=provider,
            base_system_prompt=BASE_SYSTEM_PROMPT,
            request=GENERATE_REQUEST,
            contexts=["source", "canvas"],
            user_overrides=body.systemPromptOverride,
            session=session,
            query=GENERATE_REQUEST,
            owner_id=user.id,
            source_id=_single_source_id(body.sources),
            cards=cards,
        )
    except EmbeddingError as exc:
        log_generation_failure(
            request_id=request_id, endpoint="/ai/generate", model=provider.name, start=start, exc=exc
        )
        raise HTTPException(status_code=503, detail=EMBEDDING_ERROR_DETAIL) from exc
    except Exception as exc:
        log_generation_failure(
            request_id=request_id, endpoint="/ai/generate", model=provider.name, start=start, exc=exc
        )
        raise

    events = stream_generation(tool_calls, snapshot_ids=_entity_ids(body.canvas), provider=provider)
    events = _record_usage_after_stream(
        events, gate=gate, session=session, user_id=user.id, provider=provider
    )
    events = log_request_stream(
        events,
        request_id=request_id,
        endpoint="/ai/generate",
        model=provider.name,
        start=start,
        tokens=lambda: provider.usage().total_tokens,
    )
    return StreamingResponse(
        _sse_stream(events),
        media_type="text/event-stream",
        headers=_retrieval_degraded_headers(["source", "canvas"]),
    )


@router.post("/chat", responses=SSE_RESPONSES)
def ai_chat(
    body: ChatRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
    provider: LLMProvider = Depends(get_llm_provider),
    gate: UsageGate = Depends(get_usage_gate),
    limiter: RateLimiter = Depends(get_rate_limiter),
) -> StreamingResponse:
    if not limiter.allow(user.id):
        raise HTTPException(status_code=429, detail="Too many requests, slow down")
    if not gate.can_execute(session, user.id):
        raise HTTPException(status_code=429, detail="Daily AI request limit reached")

    cards = body.canvas.get("cards") or []

    request_id = new_request_id()
    start = time.monotonic()
    try:
        items = chat(
            provider=provider,
            base_system_prompt=CHAT_BASE_SYSTEM_PROMPT,
            request=body.message,
            contexts=body.contexts,
            user_overrides=body.systemPromptOverride,
            history=[ConversationTurn(role=turn.role, content=turn.content) for turn in body.history],
            session=session,
            query=body.message,
            owner_id=user.id,
            cards=cards,
            language_reminder=_LANGUAGE_REPLY_REMINDER if body.systemPromptOverride else "",
        )
    except EmbeddingError as exc:
        log_generation_failure(
            request_id=request_id, endpoint="/ai/chat", model=provider.name, start=start, exc=exc
        )
        raise HTTPException(status_code=503, detail=EMBEDDING_ERROR_DETAIL) from exc
    except Exception as exc:
        log_generation_failure(
            request_id=request_id, endpoint="/ai/chat", model=provider.name, start=start, exc=exc
        )
        raise

    events = stream_reply(items, known_ids=_entity_ids(body.canvas))
    events = _record_usage_after_stream(
        events, gate=gate, session=session, user_id=user.id, provider=provider
    )
    events = log_request_stream(
        events,
        request_id=request_id,
        endpoint="/ai/chat",
        model=provider.name,
        start=start,
        tokens=lambda: provider.usage().total_tokens,
    )
    return StreamingResponse(
        _sse_stream(events),
        media_type="text/event-stream",
        headers=_retrieval_degraded_headers(body.contexts),
    )


@router.post("/explain", responses=SSE_RESPONSES)
def ai_explain(
    body: ExplainRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
    provider: LLMProvider = Depends(get_llm_provider),
    gate: UsageGate = Depends(get_usage_gate),
    limiter: RateLimiter = Depends(get_rate_limiter),
) -> StreamingResponse:
    if not limiter.allow(user.id):
        raise HTTPException(status_code=429, detail="Too many requests, slow down")
    if not gate.can_execute(session, user.id):
        raise HTTPException(status_code=429, detail="Daily AI request limit reached")

    cards = body.canvas.get("cards") or []

    request_id = new_request_id()
    start = time.monotonic()
    try:
        items = chat(
            provider=provider,
            base_system_prompt=EXPLAIN_BASE_SYSTEM_PROMPT,
            request=body.question,
            contexts=body.contexts,
            user_overrides=body.systemPromptOverride,
            session=session,
            query=body.question,
            owner_id=user.id,
            cards=cards,
            language_reminder=_LANGUAGE_REPLY_REMINDER if body.systemPromptOverride else "",
        )
    except EmbeddingError as exc:
        log_generation_failure(
            request_id=request_id, endpoint="/ai/explain", model=provider.name, start=start, exc=exc
        )
        raise HTTPException(status_code=503, detail=EMBEDDING_ERROR_DETAIL) from exc
    except Exception as exc:
        log_generation_failure(
            request_id=request_id, endpoint="/ai/explain", model=provider.name, start=start, exc=exc
        )
        raise

    events = stream_reply(items, known_ids=_entity_ids(body.canvas))
    events = _record_usage_after_stream(
        events, gate=gate, session=session, user_id=user.id, provider=provider
    )
    events = log_request_stream(
        events,
        request_id=request_id,
        endpoint="/ai/explain",
        model=provider.name,
        start=start,
        tokens=lambda: provider.usage().total_tokens,
    )
    return StreamingResponse(
        _sse_stream(events),
        media_type="text/event-stream",
        headers=_retrieval_degraded_headers(body.contexts),
    )


class SystemPromptResponse(BaseModel):
    generate: str
    chat: str
    explain: str


@router.get("/system-prompt")
def ai_system_prompt(user: User = Depends(get_current_user)) -> SystemPromptResponse:
    """CLIENT-154 (`docs/backend/API.md`'s "GET /ai/system-prompt"): a plain,
    read-only JSON response (no SSE, no request body) so the client's
    Settings tab can display the app's own current Base System Prompt(s)
    alongside the user's own editable override (`docs/storage/Storage.md`'s
    system_prompt.md). Requires the same bearer auth as every other `/ai/*`
    endpoint via `get_current_user` -- `user` is otherwise unused, its only
    job is to reject anonymous callers. Deliberately GET-only: there is no
    corresponding write/PUT anywhere in this router, matching `docs/backend/
    AI.md`'s "Users never edit this directly" -- the Base prompt stays
    app-owned.
    """
    return SystemPromptResponse(
        generate=BASE_SYSTEM_PROMPT,
        chat=CHAT_BASE_SYSTEM_PROMPT,
        explain=EXPLAIN_BASE_SYSTEM_PROMPT,
    )


# `GET /api/v1/providers` (BACKEND-021) lives outside the `/ai` prefix on
# purpose -- it's provider *discovery*, not an AI generation call -- so it
# gets its own router mounted directly under `/api/v1` in `app.py`, instead
# of `router` above (which would put it at `/ai/providers`).
providers_router = APIRouter(tags=["ai"])


class ModelInfo(BaseModel):
    name: str
    label: str


class ProviderInfo(BaseModel):
    name: str
    label: str
    configured: bool
    install_hint: Optional[str] = None
    login_command: Optional[str] = None
    # BACKEND-027 (`docs/backend/API.md` "Provider selection"): `models` is
    # `[]`/`default_model`/`effort_levels` are both `None` for a CLI-agent
    # provider, since the CLI itself picks its own model outside Marble's
    # control.
    models: list[ModelInfo] = Field(default_factory=list)
    default_model: Optional[str] = None
    effort_levels: Optional[list[str]] = None


class ProvidersResponse(BaseModel):
    default: str
    providers: list[ProviderInfo]


@providers_router.get("/providers")
def ai_providers(user: User = Depends(get_current_user)) -> ProvidersResponse:
    """BACKEND-021 (`docs/backend/AI.md`'s provider table): lets the
    client's Settings tab show which providers actually work in this
    deployment -- `configured` is computed live from `ProviderSpec.
    is_configured()` (env key present / CLI binary on PATH) on every call,
    never stored server-side (backend stays stateless, Principle 4). CLI
    providers are omitted entirely when `require_auth()` is true, mirroring
    `resolve_llm_provider`'s own hosted-tier gate -- the client should never
    even offer an option the server would refuse. Requires the same bearer
    auth as every other `/ai/*`-adjacent endpoint via `get_current_user` --
    `user` is otherwise unused, its only job is to reject anonymous callers.

    `install_hint`/`login_command` (BACKEND-023) are always `None` for
    non-CLI providers (`ProviderSpec`'s own default) and populated for
    `claude-cli`/`codex-cli`, so a disabled CLI provider's dropdown entry can
    show *why* ("Install Claude Code" / "claude login") instead of a bare
    disabled state. `list_providers` already excludes `hidden` aliases
    (`cli-agent`), so this response never lists it as a second entry next to
    `claude-cli`.

    `models`/`default_model`/`effort_levels` (BACKEND-027) mirror each
    registered `ProviderSpec` verbatim -- a static, never-vendor-introspected
    list per provider, `[]`/`None`/`None` for a CLI-agent provider since the
    CLI itself picks its own model.
    """
    return ProvidersResponse(
        default=os.environ.get("MARBLE_LLM_PROVIDER", "").strip() or DEFAULT_PROVIDER,
        providers=[
            ProviderInfo(
                name=spec.name,
                label=spec.label,
                configured=spec.is_configured(),
                install_hint=spec.install_hint,
                login_command=spec.login_command,
                models=[ModelInfo(**m) for m in spec.models],
                default_model=spec.default_model,
                effort_levels=spec.effort_levels,
            )
            for spec in list_providers(include_cli=not require_auth())
        ],
    )
