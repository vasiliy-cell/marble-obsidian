import asyncio
import json
import logging
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi import HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from marble_server import embedding
from marble_server.ai_router import (
    BASE_SYSTEM_PROMPT,
    CHAT_BASE_SYSTEM_PROMPT,
    EMBEDDING_ERROR_DETAIL,
    EXPLAIN_BASE_SYSTEM_PROMPT,
    get_llm_provider,
    get_rate_limiter,
    resolve_llm_provider,
)
from marble_server.app import app
from marble_server.auth import get_auth_rate_limiter
from marble_server.billing import DAILY_LIMIT, DailyCounterUsageGate
from marble_server.chunking import Chunk, chunk_text
from marble_server.db import get_db
from marble_server.embedding import EmbeddingError
from marble_server.llm_provider import LLMProvider, TextDelta, Usage
from marble_server.models import UsageRecord, User
from marble_server.rate_limit import SlidingWindowRateLimiter
from marble_server.sources import create_source
from marble_server.streaming import MAX_RETRIES_DEFAULT
from marble_server.tool_calls import ToolCall
from marble_server.vector_store import store_embedded_chunks

SERVER_ROOT = Path(__file__).resolve().parents[1]
SECRET = "test-secret"


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


class _FakeProvider(LLMProvider):
    name = "fake"

    def __init__(self, tool_calls: list[ToolCall], usage_per_call: list[Usage] | None = None):
        self._tool_calls = tool_calls
        self.calls: list[dict] = []
        # One scripted `Usage` consumed per call to `generate_tool_calls`, in
        # order (BACKEND-016) -- `None` (the default) means every call stays
        # unaccounted, matching every pre-existing test's `tokens == 0`
        # expectation. Accumulates via the real `LLMProvider._accumulate_usage`
        # so `.usage()` behaves exactly like `GeminiProvider`/`ClaudeProvider`,
        # including across `streaming._regenerate` retries on this same
        # instance.
        self._usage_per_call = list(usage_per_call) if usage_per_call is not None else None

    def generate_tool_calls(self, *, system_prompt, user_prompt, tool_schemas=None):
        self.calls.append({"system_prompt": system_prompt, "user_prompt": user_prompt})
        if self._usage_per_call:
            self._accumulate_usage(self._usage_per_call.pop(0))
        return self._tool_calls

    def generate_reply(self, *, system_prompt, user_prompt, tool_schemas=None, force_tool_use=False):
        raise NotImplementedError("unused by ai_router's tests -- generate_reply is AI-004's chat path")


@pytest.fixture
def session_factory(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'ai_router_test.db'}"
    _migrate(db_url, monkeypatch)
    monkeypatch.setenv("JWT_SECRET_KEY", SECRET)
    # This module exercises real per-user Bearer-token auth and the real
    # daily usage gate (distinct registered users, per-user usage counts,
    # 429-past-cap) -- exactly the hosted-tier shape `MARBLE_REQUIRE_AUTH=
    # true` selects (docs/backend/Billing.md "Deployment model"). Local-
    # host's own default (no auth, no gate) has its own coverage in
    # test_local_host_auth.py.
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "true")
    engine = sa.create_engine(db_url)
    return sessionmaker(bind=engine)


@pytest.fixture
def client(session_factory):
    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    # SEC-004's burst rate limiter (`rate_limit.default_rate_limiter`) is a
    # process-wide singleton keyed by user id -- without this override, every
    # test in this module would share its request history, and since each
    # test's fresh sqlite db reassigns small autoincrement user ids (1, 2,
    # ...), unrelated tests running within the same burst window would trip
    # each other's limit. Tests that actually want to exercise the limiter
    # override it again themselves with a small `max_requests`. The override
    # must be a single shared instance, not a factory that builds a fresh one
    # per call -- otherwise no request history ever accumulates and the
    # limiter never fires.
    generous_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_rate_limiter] = lambda: generous_limiter
    # SEC-007's own burst limiter on /auth/register (used by this file's
    # `_register` helper) is a separate process-wide singleton -- override it
    # too, or the many `_register` calls across this module's tests would
    # trip each other's window the same way `get_rate_limiter` above guards
    # against for /ai/*.
    generous_auth_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: generous_auth_limiter
    yield TestClient(app), session_factory
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_llm_provider, None)
    app.dependency_overrides.pop(get_rate_limiter, None)
    app.dependency_overrides.pop(get_auth_rate_limiter, None)


def _register(client, email="user@example.com", password="s3cret!!") -> str:
    response = client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password},
    )
    assert response.status_code == 200
    return response.json()["token"]


def _use_provider(tool_calls: list[ToolCall], usage_per_call: list[Usage] | None = None) -> _FakeProvider:
    provider = _FakeProvider(tool_calls, usage_per_call=usage_per_call)
    app.dependency_overrides[get_llm_provider] = lambda: provider
    return provider


def _events(response) -> list[dict]:
    lines = [line for line in response.text.split("\n\n") if line.strip()]
    return [json.loads(line.removeprefix("data: ")) for line in lines]


def _card_call(id_: str, **overrides) -> ToolCall:
    payload = {"id": id_, "title": "t", "front": "f", "back": "b"}
    payload.update(overrides)
    return ToolCall(id=id_, type="create_card", payload=payload)


class _FakeChatProvider(LLMProvider):
    name = "fake"

    def __init__(self, items: list, usage: Usage | None = None):
        self._items = items
        self.calls: list[dict] = []
        # Scripted usage (BACKEND-016), accumulated only once the yielded
        # stream is fully drained -- mirrors `GeminiProvider`/`ClaudeProvider.
        # generate_reply`, which only learn real usage from the vendor
        # stream's last chunk/event.
        self._usage = usage

    def generate_tool_calls(self, *, system_prompt, user_prompt, tool_schemas=None):
        raise NotImplementedError("unused by /ai/chat tests -- generate_tool_calls is /ai/generate's path")

    def generate_reply(self, *, system_prompt, user_prompt, tool_schemas=None, force_tool_use=False):
        self.calls.append({"system_prompt": system_prompt, "user_prompt": user_prompt})
        yield from self._items
        if self._usage is not None:
            self._accumulate_usage(self._usage)


def _use_chat_provider(items: list, usage: Usage | None = None) -> _FakeChatProvider:
    provider = _FakeChatProvider(items, usage=usage)
    app.dependency_overrides[get_llm_provider] = lambda: provider
    return provider


class _ExplodingProvider(LLMProvider):
    name = "fake"

    def generate_tool_calls(self, *, system_prompt, user_prompt, tool_schemas=None):
        raise RuntimeError(f"vendor rejected prompt: {user_prompt}")

    def generate_reply(self, *, system_prompt, user_prompt, tool_schemas=None, force_tool_use=False):
        raise NotImplementedError("unused")


def _ai_log_lines(caplog) -> list[dict]:
    return [
        json.loads(record.message)
        for record in caplog.records
        if record.name == "marble_server.ai"
    ]


def test_all_three_base_prompts_include_a_concrete_tmp_id_example_and_a_negative_example():
    # AI-007: strengthens the pre-existing "mint tmp_-prefixed ids" rule with
    # a concrete positive example and an explicit negative example, across
    # every base system prompt -- not just the ones a given endpoint happens
    # to exercise most.
    for prompt in (
        BASE_SYSTEM_PROMPT,
        CHAT_BASE_SYSTEM_PROMPT,
        EXPLAIN_BASE_SYSTEM_PROMPT,
    ):
        assert "tmp_card_1" in prompt
        assert "tmp_group_1" in prompt
        assert "group_derivative" in prompt  # the exact bad id from the live failure report


def test_all_three_base_prompts_include_the_front_back_content_rule():
    # CLIENT-153: docs/backend/AI.md's "Generation principles" section
    # (project-owner decision 2026-07-24) defines what belongs on a card's
    # front/back -- every base prompt that can emit create_card/update_card
    # must carry that rule, not just BASE_SYSTEM_PROMPT which creates/updates
    # cards directly.
    for prompt in (
        BASE_SYSTEM_PROMPT,
        CHAT_BASE_SYSTEM_PROMPT,
        EXPLAIN_BASE_SYSTEM_PROMPT,
    ):
        assert "a fact, a relationship, or a theory" in prompt
        assert "question that tests recall of the front's own content" in prompt
        assert "leave back deliberately empty" in prompt


def test_chat_and_explain_prompts_instruct_mirroring_the_users_own_language():
    # Live-testing report 2026-12-24: the user asked in English (with an
    # English-language source attached, confirmed live -- ruled out as the
    # cause) and got a reply entirely in Russian. Root cause: the user's own
    # systemPromptOverride (storage/systemPrompt.ts) was itself written
    # entirely in Russian -- it's appended to every chat/explain request
    # regardless of the Canvas/source/message language, and with nothing
    # telling the model the user's own message language always wins, it
    # mirrored the dominant language of its own instructions instead.
    # BASE_SYSTEM_PROMPT (/ai/generate) is deliberately excluded: it has no
    # user-authored message to mirror at all (GENERATE_REQUEST is one fixed
    # instruction string), unlike chat/explain which always answer a real
    # user message.
    for prompt in (CHAT_BASE_SYSTEM_PROMPT, EXPLAIN_BASE_SYSTEM_PROMPT):
        assert "same language" in prompt
        assert "user-added customization" in prompt
        assert "only thing that decides reply language" in prompt


def test_generate_rejects_missing_token(client):
    http, _ = client
    response = http.post("/api/v1/ai/generate", json={"canvas": {}, "sources": []})
    assert response.status_code == 401


def test_system_prompt_returns_all_three_base_prompts_labeled_by_mode(client):
    # CLIENT-154 acceptance: labeled by mode, matches the router's own
    # module-level constants verbatim (no drift/paraphrase).
    http, _ = client
    token = _register(http)

    response = http.get(
        "/api/v1/ai/system-prompt",
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.json() == {
        "generate": BASE_SYSTEM_PROMPT,
        "chat": CHAT_BASE_SYSTEM_PROMPT,
        "explain": EXPLAIN_BASE_SYSTEM_PROMPT,
    }


def test_system_prompt_rejects_missing_token(client):
    # CLIENT-154 acceptance: same auth as the other /ai/* endpoints, no
    # anonymous access.
    http, _ = client
    response = http.get("/api/v1/ai/system-prompt")
    assert response.status_code == 401


def test_generate_without_a_configured_provider_returns_500(client):
    http, _ = client
    token = _register(http)

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 500


def test_get_llm_provider_raises_500_with_key_unset(monkeypatch):
    """BACKEND-014 acceptance: no GEMINI_API_KEY -> a clean 500 config
    error, never a crash or a silent no-op. `resolve_llm_provider` is
    `get_llm_provider`'s testable sync core (BACKEND-021 made
    `get_llm_provider` itself an async FastAPI dependency that peeks at the
    request body for a per-request `provider` override, so it can no longer
    be called directly with zero arguments)."""
    from fastapi import HTTPException

    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("MARBLE_LLM_PROVIDER", raising=False)

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider()

    assert exc_info.value.status_code == 500
    assert exc_info.value.detail == "AI provider is not configured"


def test_get_llm_provider_returns_a_configured_gemini_provider_with_key_set(monkeypatch):
    """BACKEND-014 acceptance: `resolve_llm_provider` returns a configured
    `GeminiProvider` built from `GEMINI_API_KEY`, via the provider registry
    -- no vendor branching in this module. Only constructs the SDK client
    (local, lazy); never makes a network call, so this never touches a real
    key."""
    from marble_server.llm_provider import GeminiProvider

    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    monkeypatch.delenv("MARBLE_LLM_PROVIDER", raising=False)

    provider = resolve_llm_provider()

    assert isinstance(provider, GeminiProvider)
    assert provider.name == "gemini"


def test_generate_streams_tool_call_events_ending_in_done(client):
    http, _ = client
    token = _register(http)
    scripted = [_card_call("tmp_1"), _card_call("tmp_2")]
    _use_provider(scripted)

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {"cards": [], "edges": [], "groups": []}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")

    events = _events(response)
    types = [event["type"] for event in events]
    assert types == [
        "connected",
        "generation_started",
        "tool_call",
        "progress",
        "tool_call",
        "progress",
        "done",
    ]
    assert types[-1] == "done"
    assert events[-1]["payload"]["partial"] is False

    tool_call_ids = [e["payload"]["id"] for e in events if e["type"] == "tool_call"]
    assert tool_call_ids == ["tmp_1", "tmp_2"]


def test_generate_surfaces_rejected_calls_as_error_and_partial_done(client):
    http, _ = client
    token = _register(http)
    # update_card targeting an id absent from the (empty) canvas snapshot
    # fails ID-reference validation (tool_validator.py) and must never reach
    # the client as a tool_call event.
    bad_call = ToolCall(id="card-missing", type="update_card", payload={"id": "card-missing", "changes": {}})
    _use_provider([bad_call])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    events = _events(response)
    types = [event["type"] for event in events]
    assert "tool_call" not in types
    assert "error" in types
    assert types[-1] == "done"
    assert events[-1]["payload"]["partial"] is True


def test_generate_terminates_with_done_for_an_empty_tool_call_list(client):
    http, _ = client
    token = _register(http)
    _use_provider([])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    events = _events(response)
    assert [event["type"] for event in events] == ["connected", "generation_started", "done"]
    assert events[-1]["payload"]["partial"] is False


def test_generate_snapshot_ids_come_from_the_submitted_canvas(client):
    http, _ = client
    token = _register(http)
    # move_card targeting an id that *is* present in the submitted canvas
    # snapshot must be accepted, proving snapshot_ids flows from the request
    # body's canvas through to validate_stream.
    move_call = ToolCall(
        id="card-1", type="move_card", payload={"id": "card-1", "position": {"x": 1, "y": 2}}
    )
    _use_provider([move_call])

    response = http.post(
        "/api/v1/ai/generate",
        json={
            "canvas": {"cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}]},
            "sources": [],
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    events = _events(response)
    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert len(tool_call_events) == 1
    assert tool_call_events[0]["payload"]["id"] == "card-1"


def test_generate_snapshot_ids_include_note_ids_from_the_submitted_canvas(client):
    # INFRA-016 (docs/data-model/NoteNode.md): an AI-generated edge may
    # target a Note id the same way it targets a Card id -- a create_edge
    # referencing only a Note id (no Card at all) must still validate,
    # proving `_entity_ids` pulls from `canvas["notes"]` too, not just
    # cards/edges/groups.
    http, _ = client
    token = _register(http)
    edge_call = ToolCall(
        id="tmp_edge-1",
        type="create_edge",
        payload={"id": "tmp_edge-1", "from": "card-1", "to": "note-1", "type": "RELATED_TO"},
    )
    _use_provider([edge_call])

    response = http.post(
        "/api/v1/ai/generate",
        json={
            "canvas": {
                "cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}],
                "notes": [{"id": "note-1", "filePath": "notes/existing.md"}],
            },
            "sources": [],
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    events = _events(response)
    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert len(tool_call_events) == 1
    assert tool_call_events[0]["payload"]["payload"]["to"] == "note-1"


def test_generate_only_requests_source_and_canvas_context(client):
    http, session_factory = client
    token = _register(http)
    provider = _use_provider([])

    with session_factory() as session:
        from marble_server.models import User

        owner = session.query(User).filter(User.email == "user@example.com").one()
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )
        source_id = source.id

    response = http.post(
        "/api/v1/ai/generate",
        json={
            "canvas": {"cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}]},
            "sources": [str(source_id)],
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert len(provider.calls) == 1
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Photosynthesis" in user_prompt
    assert "Canvas Context" in user_prompt
    assert "card-1" in user_prompt


def test_generate_scopes_source_retrieval_to_the_requesting_owner(client):
    http, session_factory = client
    token_a = _register(http, email="a@example.com")
    _register(http, email="b@example.com")
    provider = _use_provider([])

    with session_factory() as session:
        from marble_server.models import User

        owner_b = session.query(User).filter(User.email == "b@example.com").one()
        source = create_source(session, owner_id=owner_b.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Secret content only B owns.")
        )

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token_a}"},
    )

    assert response.status_code == 200
    assert "Secret content only B owns" not in provider.calls[0]["user_prompt"]


def test_generate_sends_every_chunk_of_a_source_at_or_below_the_threshold(client):
    # AI.md's "Source snapshot size threshold" (config.source.fullReadMaxChunks
    # = 20): at or below the threshold, every chunk goes in -- proven with a
    # query that matches none of them, so a top-k fallback would have dropped
    # most of them.
    http, session_factory = client
    token = _register(http)
    provider = _use_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [Chunk(index=i, text=f"Filler paragraph number {i} about gardening.") for i in range(20)]
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)
        source_id = source.id

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": [str(source_id)]},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    user_prompt = provider.calls[0]["user_prompt"]
    for i in range(20):
        assert f"Filler paragraph number {i} about gardening." in user_prompt


def test_generate_falls_back_to_source_rag_above_the_threshold_using_a_real_query(client):
    # Above the threshold, retrieval must rank against a real (non-empty)
    # query -- proven by a source where only one of 21 chunks is relevant to
    # the fixed generate-request text and it's the one that survives top-k.
    http, session_factory = client
    token = _register(http)
    provider = _use_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [Chunk(index=i, text=f"Filler paragraph number {i} about gardening.") for i in range(20)]
        chunks.append(
            Chunk(
                index=20,
                text="Generate an initial knowledge map from the attached sources about mitochondria.",
            )
        )
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)
        source_id = source.id

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": [str(source_id)]},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    user_prompt = provider.calls[0]["user_prompt"]
    assert "mitochondria" in user_prompt
    # Not every chunk made it in -- proves this went through top-k retrieval,
    # not a full read (which would carry all 21 filler occurrences).
    assert user_prompt.count("about gardening.") < 20


def test_generate_returns_429_past_daily_cap(client):
    http, session_factory = client
    token = _register(http)
    provider = _use_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        gate = DailyCounterUsageGate()
        for _ in range(DAILY_LIMIT):
            gate.record_usage(session, owner.id, {"model": "gemini", "tokens": 10})

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 429
    # the gate must short-circuit before the LLM Provider is ever called —
    # the whole point of asking canExecute first (docs/backend/Billing.md).
    assert provider.calls == []


def test_generate_returns_429_on_burst_even_within_daily_cap(client):
    # SEC-004: a burst of requests can trip the rate limiter well before the
    # user is anywhere near their (much larger, day-scale) DAILY_LIMIT —
    # proving the two gates are independent, not aliases of each other.
    http, _ = client
    token = _register(http)
    provider = _use_provider([])
    burst_limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0)
    app.dependency_overrides[get_rate_limiter] = lambda: burst_limiter

    responses = [
        http.post(
            "/api/v1/ai/generate",
            json={"canvas": {}, "sources": []},
            headers={"Authorization": f"Bearer {token}"},
        )
        for _ in range(3)
    ]

    assert [r.status_code for r in responses] == [200, 200, 429]
    # the limiter must short-circuit before the LLM Provider is ever called,
    # same as the usage gate above.
    assert len(provider.calls) == 2


def test_generate_records_usage_per_request(client):
    http, session_factory = client
    token = _register(http)
    _use_provider([])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == 1
        assert records[0].model == "fake"


def test_generate_records_real_token_usage_from_provider(client):
    """BACKEND-016: `record_usage` must receive the provider's real vendor
    usage instead of the old hardcoded `0`."""
    http, session_factory = client
    token = _register(http)
    _use_provider([_card_call("tmp_1")], usage_per_call=[Usage(input_tokens=120, output_tokens=30)])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {"cards": [], "edges": [], "groups": []}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    _events(response)

    assert response.status_code == 200
    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == 1
        assert records[0].tokens == 150


def test_generate_retry_regeneration_usage_is_counted_in_recorded_and_logged_tokens(client, caplog):
    """A rejected call is retried up to `MAX_RETRIES_DEFAULT` times
    (AI-003) -- each retry is a real extra inference and must add to, not be
    dropped from, the request's recorded/logged token total (BACKEND-016)."""
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, session_factory = client
    token = _register(http)
    # References an id that never joins `known_ids` -- every attempt (the
    # initial call and both retries) fails validation identically, so this
    # exercises the full retry budget deterministically.
    bad_call = ToolCall(id="card-missing", type="update_card", payload={"id": "card-missing", "changes": {}})
    provider = _use_provider(
        [bad_call],
        usage_per_call=[Usage(100, 20), Usage(50, 10), Usage(50, 10)],
    )

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    _events(response)

    assert len(provider.calls) == 1 + MAX_RETRIES_DEFAULT
    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == 1
        assert records[0].tokens == 240

    entry = _ai_log_lines(caplog)[0]
    assert entry["tokens"] == 240
    assert entry["retries"] == MAX_RETRIES_DEFAULT
    assert entry["status"] == "partial"


def test_chat_records_real_token_usage_from_provider(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, session_factory = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Hi!")], usage=Usage(input_tokens=40, output_tokens=15))

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "Hello", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    _events(response)

    assert response.status_code == 200
    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == 1
        assert records[0].tokens == 55

    entry = _ai_log_lines(caplog)[0]
    assert entry["tokens"] == 55


def test_generate_denied_request_does_not_record_additional_usage(client):
    http, session_factory = client
    token = _register(http)
    _use_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        gate = DailyCounterUsageGate()
        for _ in range(DAILY_LIMIT):
            gate.record_usage(session, owner.id, {"model": "gemini", "tokens": 10})

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 429
    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == DAILY_LIMIT


def test_chat_rejects_missing_token(client):
    http, _ = client
    response = http.post("/api/v1/ai/chat", json={"message": "Explain TCP"})
    assert response.status_code == 401


def test_chat_without_a_configured_provider_returns_500(client):
    http, _ = client
    token = _register(http)

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "Explain TCP"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 500


def test_chat_streams_text_delta_events_ending_in_done_for_a_pure_conversation_turn(client):
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="TCP is "), TextDelta(text="a transport protocol.")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "Explain TCP", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")

    events = _events(response)
    assert [e["type"] for e in events] == [
        "connected",
        "generation_started",
        "text_delta",
        "text_delta",
        "done",
    ]
    # a pure-conversation turn never emits a tool_call event
    assert "tool_call" not in [e["type"] for e in events]
    assert events[-1]["payload"]["partial"] is False
    text = "".join(e["payload"]["text"] for e in events if e["type"] == "text_delta")
    assert text == "TCP is a transport protocol."


def test_chat_emits_a_tool_call_event_only_when_the_model_requests_a_change(client):
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Sure, adding a card."), _card_call("tmp_1")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "Add a card about TCP", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    events = _events(response)
    types = [e["type"] for e in events]
    assert types == ["connected", "generation_started", "text_delta", "tool_call", "done"]
    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert tool_call_events[0]["payload"]["id"] == "tmp_1"
    assert events[-1]["payload"]["partial"] is False


def test_chat_rejected_tool_call_becomes_error_event_with_no_retry(client):
    http, _ = client
    token = _register(http)
    bad_call = ToolCall(id="card-missing", type="update_card", payload={"id": "card-missing", "changes": {}})
    _use_chat_provider([bad_call])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "Rename a card", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    events = _events(response)
    types = [e["type"] for e in events]
    assert "tool_call" not in types
    assert "warning" not in types
    assert "error" in types
    assert events[-1]["payload"]["partial"] is True


def test_chat_snapshot_ids_come_from_the_submitted_canvas(client):
    http, _ = client
    token = _register(http)
    move_call = ToolCall(
        id="card-1", type="move_card", payload={"id": "card-1", "position": {"x": 1, "y": 2}}
    )
    _use_chat_provider([move_call])

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "canvasId": "canvas-1",
            "message": "Move the existing card",
            "contexts": [],
            "canvas": {"cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}]},
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    events = _events(response)
    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert len(tool_call_events) == 1
    assert tool_call_events[0]["payload"]["id"] == "card-1"


def test_chat_only_requests_contexts_the_client_asked_for(client):
    http, session_factory = client
    token = _register(http)
    provider = _use_chat_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "canvasId": "canvas-1",
            "message": "Explain photosynthesis",
            "contexts": ["source"],
            "canvas": {"cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}]},
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Photosynthesis" in user_prompt
    # "canvas" was never in the requested contexts, so no Canvas Context leaks in
    assert "Canvas Context" not in user_prompt


def test_chat_pure_conversation_turn_requests_no_contexts_and_still_streams_text(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Hi there!")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "Hello", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Canvas Context" not in user_prompt
    assert "Source Context" not in user_prompt


def test_chat_sends_the_history_window_into_the_prompt(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="It's about photosynthesis.")])

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "canvasId": "canvas-1",
            "message": "What did we just talk about?",
            "contexts": [],
            "history": [
                {"role": "user", "content": "What is this map about?"},
                {"role": "assistant", "content": "It's about photosynthesis."},
            ],
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Conversation History" in user_prompt
    history_pos = user_prompt.index("What is this map about?")
    request_pos = user_prompt.index("What did we just talk about?")
    assert history_pos < request_pos


def test_chat_history_is_optional_and_omits_the_history_section(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "Explain TCP", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert "Conversation History" not in provider.calls[0]["user_prompt"]


def test_chat_a_long_history_window_still_streams_with_no_error(client):
    # A conversation exceeding the client's ~8-10 message window must still
    # work when it's sent in full -- the backend never bounds `history`
    # itself (stateless, Principle 4); bounding it is the client's job.
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Sure.")])
    long_history = [
        {"role": "user" if i % 2 == 0 else "assistant", "content": f"turn {i}"} for i in range(40)
    ]

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "One more turn", "contexts": [], "history": long_history},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert "turn 39" in provider.calls[0]["user_prompt"]


def test_chat_returns_429_past_daily_cap(client):
    http, session_factory = client
    token = _register(http)
    provider = _use_chat_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        gate = DailyCounterUsageGate()
        for _ in range(DAILY_LIMIT):
            gate.record_usage(session, owner.id, {"model": "gemini", "tokens": 10})

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "Explain TCP"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 429
    assert provider.calls == []


def test_chat_burst_limit_is_per_user_not_global(client):
    # Two different users bursting must not affect each other -- the limiter
    # is keyed by user id (`rate_limit.SlidingWindowRateLimiter`), not shared
    # across the whole process.
    http, _ = client
    token_a = _register(http, email="a@example.com")
    token_b = _register(http, email="b@example.com")
    provider = _use_chat_provider([])
    burst_limiter = SlidingWindowRateLimiter(max_requests=1, window_seconds=60.0)
    app.dependency_overrides[get_rate_limiter] = lambda: burst_limiter

    response_a1 = http.post(
        "/api/v1/ai/chat", json={"message": "hi"}, headers={"Authorization": f"Bearer {token_a}"}
    )
    response_a2 = http.post(
        "/api/v1/ai/chat", json={"message": "hi again"}, headers={"Authorization": f"Bearer {token_a}"}
    )
    response_b1 = http.post(
        "/api/v1/ai/chat", json={"message": "hi"}, headers={"Authorization": f"Bearer {token_b}"}
    )

    assert response_a1.status_code == 200
    assert response_a2.status_code == 429
    assert response_b1.status_code == 200
    assert len(provider.calls) == 2


def test_chat_records_usage_per_request(client):
    http, session_factory = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "Hello"},
        headers={"Authorization": f"Bearer {token}"},
    )
    # `response.text` (used inside `_events`) forces the (lazily-evaluated)
    # SSE generator to run to exhaustion, so the provider call actually runs.
    assert response.status_code == 200
    _events(response)

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == 1
        assert records[0].model == "fake"


def test_generate_logs_request_id_model_latency_tokens_retries_failures(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, _ = client
    token = _register(http)
    _use_provider([_card_call("tmp_1")])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {"cards": [], "edges": [], "groups": []}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    _events(response)

    lines = _ai_log_lines(caplog)
    assert len(lines) == 1
    entry = lines[0]
    assert entry["endpoint"] == "/ai/generate"
    assert entry["model"] == "fake"
    assert isinstance(entry["request_id"], str) and entry["request_id"]
    assert isinstance(entry["latency_ms"], (int, float))
    assert entry["tokens"] == 0
    assert entry["retries"] == 0
    assert entry["failures"] == 0
    assert entry["status"] == "success"


def test_generate_two_requests_get_two_distinct_request_ids(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, _ = client
    token = _register(http)
    _use_provider([])

    for _ in range(2):
        response = http.post(
            "/api/v1/ai/generate",
            json={"canvas": {}, "sources": []},
            headers={"Authorization": f"Bearer {token}"},
        )
        _events(response)

    lines = _ai_log_lines(caplog)
    assert len(lines) == 2
    assert lines[0]["request_id"] != lines[1]["request_id"]


def test_generate_provider_failure_logs_failure_status_without_the_prompt(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, _ = client
    token = _register(http)
    app.dependency_overrides[get_llm_provider] = lambda: _ExplodingProvider()

    # An unhandled provider exception (unlike the caught-by-FastAPI
    # `HTTPException` in test_generate_without_a_configured_provider_
    # returns_500) propagates through TestClient by default.
    with pytest.raises(RuntimeError):
        http.post(
            "/api/v1/ai/generate",
            json={"canvas": {}, "sources": []},
            headers={"Authorization": f"Bearer {token}"},
        )

    lines = _ai_log_lines(caplog)
    assert len(lines) == 1
    entry = lines[0]
    assert entry["status"] == "failure"
    assert entry["failures"] == 1
    assert entry["error"] == "RuntimeError"
    for record in caplog.records:
        if record.name == "marble_server.ai":
            assert "vendor rejected prompt" not in record.message


def test_generate_embedding_error_returns_503_with_actionable_detail(client, monkeypatch):
    """Reliability audit 2026-09-08: a keyless local-host user's `/ai/*`
    request hitting retrieval's `EmbeddingError` (neither GEMINI_API_KEY nor
    OPENAI_API_KEY set, docs/backend/AI.md's "independent of the chat LLM
    provider") previously fell through to a bare, unhandled 500 -- outside
    CORSMiddleware, so the plugin saw only an opaque "Failed to fetch" with
    zero diagnostic content. It must now surface as a 503 HTTPException (goes
    through ExceptionMiddleware, inside CORS) with a message that actually
    tells the user what to do."""
    http, _ = client
    token = _register(http)
    _use_provider([_card_call("c1")])

    def _raise_embedding_error(*args, **kwargs):
        raise EmbeddingError("neither GEMINI_API_KEY nor OPENAI_API_KEY is set")

    monkeypatch.setattr("marble_server.ai_router.generate", _raise_embedding_error)

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 503
    assert response.json()["detail"] == EMBEDDING_ERROR_DETAIL


def test_chat_with_no_vendor_key_uses_real_local_semantic_search_end_to_end(client, monkeypatch):
    """BACKEND-029 acceptance, exercised end to end (source upload -> chat
    retrieval), not just `vector_store`'s scoring function in isolation:
    with neither GEMINI_API_KEY nor OPENAI_API_KEY set, a source upload still
    succeeds (no 500/502), and a chat turn attaching source context still
    answers using the source's real content -- via the zero-key local model
    (the fake embedding client stands in for it here), not BACKEND-026's
    lexical fallback, and the response does NOT signal a degraded path, since
    a healthy zero-key install gets real semantic search with zero Settings
    configuration."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    http, _ = client
    token = _register(http)

    upload_response = http.post(
        "/api/v1/sources/upload",
        json={
            "canvasId": "canvas-1",
            "type": "text",
            "content": "Photosynthesis converts light energy into chemical energy.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert upload_response.status_code == 200
    assert upload_response.json()["status"] == "ready"

    provider = _use_chat_provider([TextDelta(text="Photosynthesis explanation.")])

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "canvasId": "canvas-1",
            "message": "Explain photosynthesis",
            "contexts": ["source"],
            "canvas": {},
        },
        headers={"Authorization": f"Bearer {token}", "Origin": "app://obsidian.md"},
    )

    assert response.status_code == 200
    assert "x-marble-retrieval-degraded" not in response.headers
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Photosynthesis" in user_prompt
    assert _events(response)[-1]["type"] == "done"


def test_chat_with_local_model_unavailable_uses_lexical_fallback_end_to_end(client, monkeypatch):
    """BACKEND-026 acceptance, still reachable end to end (source upload ->
    chat retrieval) once BACKEND-029 narrows its trigger: with neither
    GEMINI_API_KEY nor OPENAI_API_KEY set *and* the zero-key local model
    itself unusable, a source upload still succeeds (no 500/502), and a chat
    turn attaching source context still answers using the source's real
    content -- ranked by local lexical fallback, never a raised
    `EmbeddingError` -- and the response signals the degraded path via
    `X-Marble-Retrieval-Degraded` (exposed through CORS, so the plugin's
    `response.headers.get(...)` can actually see it) so the client can show
    a one-time Notice."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    http, _ = client
    token = _register(http)

    upload_response = http.post(
        "/api/v1/sources/upload",
        json={
            "canvasId": "canvas-1",
            "type": "text",
            "content": "Photosynthesis converts light energy into chemical energy.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert upload_response.status_code == 200
    assert upload_response.json()["status"] == "ready"

    def _raise():
        raise EmbeddingError("local embedding model unavailable in this test")

    monkeypatch.setattr(embedding, "_default_client", _raise)

    provider = _use_chat_provider([TextDelta(text="Photosynthesis explanation.")])

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "canvasId": "canvas-1",
            "message": "Explain photosynthesis",
            "contexts": ["source"],
            "canvas": {},
        },
        headers={"Authorization": f"Bearer {token}", "Origin": "app://obsidian.md"},
    )

    assert response.status_code == 200
    assert response.headers.get("x-marble-retrieval-degraded") == "true"
    assert "x-marble-retrieval-degraded" in response.headers.get("access-control-expose-headers", "").lower()
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Photosynthesis" in user_prompt
    assert _events(response)[-1]["type"] == "done"


def test_chat_with_a_configured_key_does_not_signal_retrieval_degraded(client):
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="hi")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "hi", "contexts": ["source"], "canvas": {}},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert "x-marble-retrieval-degraded" not in response.headers


def test_chat_with_no_key_but_no_source_context_does_not_signal_retrieval_degraded(client, monkeypatch):
    """`_retrieval_degraded_headers` only fires for a request that actually
    requested `"source"` context -- a pure-conversation turn (no `"source"`
    in `contexts`) never calls `retrieve_context` at all, so claiming a
    degraded path here would be a false signal, key or no key."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="hi")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"canvasId": "canvas-1", "message": "hi", "contexts": [], "canvas": {}},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert "x-marble-retrieval-degraded" not in response.headers


def test_generate_with_no_vendor_key_does_not_signal_retrieval_degraded(client, monkeypatch):
    """BACKEND-029: `/ai/generate` always requests `["source", "canvas"]`
    (`docs/backend/API.md`), but a bare absence of a vendor key no longer
    means degraded -- the zero-key local model (healthy here, standing in as
    the fake embedding client) is the new default, so this must NOT claim a
    degraded path it didn't take."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    http, _ = client
    token = _register(http)
    _use_provider([_card_call("c1")])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {"cards": [], "edges": [], "groups": []}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert "x-marble-retrieval-degraded" not in response.headers


def test_generate_with_local_model_unavailable_signals_retrieval_degraded(client, monkeypatch):
    """`/ai/generate` always requests `["source", "canvas"]`
    (`docs/backend/API.md`), so it degrades (and signals it) exactly like
    `/ai/chat` whenever no vendor key is configured *and* the zero-key local
    model itself can't be built, without needing any source actually
    attached."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    def _raise():
        raise EmbeddingError("local embedding model unavailable in this test")

    monkeypatch.setattr(embedding, "_default_client", _raise)
    http, _ = client
    token = _register(http)
    _use_provider([_card_call("c1")])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {"cards": [], "edges": [], "groups": []}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.headers.get("x-marble-retrieval-degraded") == "true"


def test_unhandled_exception_returns_a_cors_safe_500_not_an_opaque_failure(session_factory):
    """Reliability audit 2026-09-08: any exception NOT specifically handled
    (not just EmbeddingError) must still reach the client as a real, CORS-
    safe response -- Starlette's own `ServerErrorMiddleware` sits outside
    `CORSMiddleware` (app.py), so a response that only reaches it carries no
    CORS headers and reads as a generic network failure to the plugin's
    renderer (origin "app://obsidian.md"). `raise_server_exceptions=False`
    here mirrors how a real deployed uvicorn process behaves (TestClient's
    default `True` instead re-raises in-process for debugging convenience,
    which is what every *other* unhandled-exception test in this file
    deliberately relies on via `pytest.raises`)."""
    no_reraise_client = TestClient(app, raise_server_exceptions=False)

    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    generous_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_rate_limiter] = lambda: generous_limiter
    app.dependency_overrides[get_auth_rate_limiter] = lambda: generous_limiter
    try:
        token = _register(no_reraise_client)
        app.dependency_overrides[get_llm_provider] = lambda: _ExplodingProvider()

        response = no_reraise_client.post(
            "/api/v1/ai/generate",
            json={"canvas": {}, "sources": []},
            headers={"Authorization": f"Bearer {token}", "Origin": "app://obsidian.md"},
        )

        assert response.status_code == 500
        assert response.json() == {"detail": "Internal server error"}
        assert response.headers.get("access-control-allow-origin") == "app://obsidian.md"
    finally:
        app.dependency_overrides.pop(get_db, None)
        app.dependency_overrides.pop(get_llm_provider, None)
        app.dependency_overrides.pop(get_rate_limiter, None)
        app.dependency_overrides.pop(get_auth_rate_limiter, None)


def test_generate_surfaced_error_events_are_logged_as_partial_with_a_failure(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, _ = client
    token = _register(http)
    bad_call = ToolCall(id="card-missing", type="update_card", payload={"id": "card-missing", "changes": {}})
    _use_provider([bad_call])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    _events(response)

    entry = _ai_log_lines(caplog)[0]
    assert entry["status"] == "partial"
    assert entry["failures"] == 1


def test_chat_logs_request_id_model_latency_tokens_retries_failures(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "Hello", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    _events(response)

    entry = _ai_log_lines(caplog)[0]
    assert entry["endpoint"] == "/ai/chat"
    assert entry["model"] == "fake"
    assert entry["status"] == "success"


def test_generate_assembles_base_plus_user_override_into_the_system_prompt(client):
    http, _ = client
    token = _register(http)
    provider = _use_provider([])

    response = http.post(
        "/api/v1/ai/generate",
        json={
            "canvas": {},
            "sources": [],
            "systemPromptOverride": "Prefer shorter cards. Use British English.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    system_prompt = provider.calls[0]["system_prompt"]
    assert "Marble's map-generation assistant" in system_prompt
    assert "Prefer shorter cards. Use British English." in system_prompt


def test_generate_omits_the_override_section_when_none_is_sent(client):
    http, _ = client
    token = _register(http)
    provider = _use_provider([])

    response = http.post(
        "/api/v1/ai/generate",
        json={"canvas": {}, "sources": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert provider.calls[0]["system_prompt"] == BASE_SYSTEM_PROMPT


def test_chat_assembles_base_plus_user_override_into_the_system_prompt(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "message": "Hello",
            "contexts": [],
            "systemPromptOverride": "Keep replies under two sentences.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    system_prompt = provider.calls[0]["system_prompt"]
    assert "Marble's chat assistant" in system_prompt
    assert "Keep replies under two sentences." in system_prompt


def test_chat_restates_the_language_reminder_after_a_user_override(client):
    """Live-testing report 2026-12-24: a language-mirroring instruction only
    at the *start* of the system prompt was unreliably overridden by a
    non-trivial `systemPromptOverride` that followed it -- the reminder must
    come *after* the override, not just once at the start."""
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/chat",
        json={
            "message": "Hello",
            "contexts": [],
            "systemPromptOverride": "Пиши карточки покороче.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    system_prompt = provider.calls[0]["system_prompt"]
    override_pos = system_prompt.index("покороче")
    reminder_pos = system_prompt.rindex("own current message")
    assert override_pos < reminder_pos


def test_chat_omits_the_language_reminder_when_no_override_is_sent(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "Hello", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert "own current message" not in provider.calls[0]["system_prompt"]


def test_explain_restates_the_language_reminder_after_a_user_override(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/explain",
        json={
            "question": "What is this?",
            "contexts": [],
            "systemPromptOverride": "Пиши карточки покороче.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    system_prompt = provider.calls[0]["system_prompt"]
    override_pos = system_prompt.index("покороче")
    reminder_pos = system_prompt.rindex("own current message")
    assert override_pos < reminder_pos


def test_explain_rejects_missing_token(client):
    http, _ = client
    response = http.post("/api/v1/ai/explain", json={"question": "Explain TCP"})
    assert response.status_code == 401


def test_explain_without_a_configured_provider_returns_500(client):
    http, _ = client
    token = _register(http)

    response = http.post(
        "/api/v1/ai/explain",
        json={"question": "Explain TCP"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 500


def test_explain_streams_text_delta_events_ending_in_done(client):
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="TCP is "), TextDelta(text="a transport protocol.")])

    response = http.post(
        "/api/v1/ai/explain",
        json={"canvasId": "canvas-1", "question": "Explain TCP", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")

    events = _events(response)
    assert [e["type"] for e in events] == [
        "connected",
        "generation_started",
        "text_delta",
        "text_delta",
        "done",
    ]
    assert "tool_call" not in [e["type"] for e in events]
    assert events[-1]["payload"]["partial"] is False
    text = "".join(e["payload"]["text"] for e in events if e["type"] == "text_delta")
    assert text == "TCP is a transport protocol."


def test_explain_emits_a_tool_call_event_only_when_the_model_requests_a_change(client):
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Sure, adding a card."), _card_call("tmp_1")])

    response = http.post(
        "/api/v1/ai/explain",
        json={"canvasId": "canvas-1", "question": "Add a card about TCP", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    events = _events(response)
    types = [e["type"] for e in events]
    assert types == ["connected", "generation_started", "text_delta", "tool_call", "done"]
    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert tool_call_events[0]["payload"]["id"] == "tmp_1"
    assert events[-1]["payload"]["partial"] is False


def test_explain_rejected_tool_call_becomes_error_event_with_no_retry(client):
    http, _ = client
    token = _register(http)
    bad_call = ToolCall(id="card-missing", type="update_card", payload={"id": "card-missing", "changes": {}})
    _use_chat_provider([bad_call])

    response = http.post(
        "/api/v1/ai/explain",
        json={"canvasId": "canvas-1", "question": "Rename a card", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    events = _events(response)
    types = [e["type"] for e in events]
    assert "tool_call" not in types
    assert "error" in types
    assert events[-1]["payload"]["partial"] is True


def test_explain_snapshot_ids_come_from_the_submitted_canvas(client):
    http, _ = client
    token = _register(http)
    move_call = ToolCall(
        id="card-1", type="move_card", payload={"id": "card-1", "position": {"x": 1, "y": 2}}
    )
    _use_chat_provider([move_call])

    response = http.post(
        "/api/v1/ai/explain",
        json={
            "canvasId": "canvas-1",
            "question": "Move the existing card",
            "contexts": [],
            "canvas": {"cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}]},
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    events = _events(response)
    tool_call_events = [e for e in events if e["type"] == "tool_call"]
    assert len(tool_call_events) == 1
    assert tool_call_events[0]["payload"]["id"] == "card-1"


def test_explain_only_requests_contexts_the_client_asked_for(client):
    http, session_factory = client
    token = _register(http)
    provider = _use_chat_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )

    response = http.post(
        "/api/v1/ai/explain",
        json={
            "canvasId": "canvas-1",
            "question": "Explain photosynthesis",
            "contexts": ["source"],
            "canvas": {"cards": [{"id": "card-1", "title": "Existing", "front": "f", "back": "b"}]},
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    user_prompt = provider.calls[0]["user_prompt"]
    assert "Photosynthesis" in user_prompt
    # "canvas" was never in the requested contexts, so no Canvas Context leaks in
    assert "Canvas Context" not in user_prompt


def test_explain_returns_429_past_daily_cap(client):
    http, session_factory = client
    token = _register(http)
    provider = _use_chat_provider([])

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        gate = DailyCounterUsageGate()
        for _ in range(DAILY_LIMIT):
            gate.record_usage(session, owner.id, {"model": "gemini", "tokens": 10})

    response = http.post(
        "/api/v1/ai/explain",
        json={"question": "Explain TCP"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 429
    assert provider.calls == []


def test_explain_records_usage_per_request(client):
    http, session_factory = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/explain",
        json={"question": "Explain TCP"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    _events(response)

    with session_factory() as session:
        owner = session.query(User).filter(User.email == "user@example.com").one()
        records = session.query(UsageRecord).filter(UsageRecord.user_id == owner.id).all()
        assert len(records) == 1
        assert records[0].model == "fake"


def test_explain_logs_request_id_model_latency_tokens_retries_failures(client, caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    http, _ = client
    token = _register(http)
    _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/explain",
        json={"question": "Explain TCP", "contexts": []},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    _events(response)

    entry = _ai_log_lines(caplog)[0]
    assert entry["endpoint"] == "/ai/explain"
    assert entry["model"] == "fake"
    assert entry["status"] == "success"


def test_explain_assembles_base_plus_user_override_into_the_system_prompt(client):
    http, _ = client
    token = _register(http)
    provider = _use_chat_provider([TextDelta(text="Hi!")])

    response = http.post(
        "/api/v1/ai/explain",
        json={
            "question": "Explain TCP",
            "contexts": [],
            "systemPromptOverride": "Keep replies under two sentences.",
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    system_prompt = provider.calls[0]["system_prompt"]
    assert "Marble's explain assistant" in system_prompt
    assert "Keep replies under two sentences." in system_prompt


# ---------------------------------------------------------------------------
# Provider selection (BACKEND-021, `docs/backend/AI.md` "LLM provider
# abstraction"): MARBLE_LLM_PROVIDER env default, per-request `provider`
# field, GET /api/v1/providers discovery.
# ---------------------------------------------------------------------------


def _fake_request(body: bytes):
    """A minimal Starlette `Request` carrying a scripted JSON body -- enough
    for `get_llm_provider` to call `await request.json()` against, without
    spinning up a real ASGI connection."""
    from starlette.requests import Request

    async def receive():
        return {"type": "http.request", "body": body, "more_body": False}

    return Request({"type": "http", "headers": []}, receive)


def test_resolve_llm_provider_defaults_to_gemini_when_unset(monkeypatch):
    """Acceptance: unset MARBLE_LLM_PROVIDER preserves today's Gemini
    behavior exactly."""
    monkeypatch.delenv("MARBLE_LLM_PROVIDER", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    from marble_server.llm_provider import GeminiProvider

    provider = resolve_llm_provider()

    assert isinstance(provider, GeminiProvider)


def test_resolve_llm_provider_marble_llm_provider_env_selects_the_default(monkeypatch):
    monkeypatch.setenv("MARBLE_LLM_PROVIDER", "claude")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    from marble_server.llm_provider import ClaudeProvider

    provider = resolve_llm_provider()

    assert isinstance(provider, ClaudeProvider)


def test_resolve_llm_provider_request_name_overrides_the_env_default(monkeypatch):
    monkeypatch.setenv("MARBLE_LLM_PROVIDER", "claude")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    from marble_server.llm_provider import GeminiProvider

    provider = resolve_llm_provider("gemini")

    assert isinstance(provider, GeminiProvider)


def test_resolve_llm_provider_unknown_name_fails_closed_never_a_crash():
    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("not-a-real-provider")

    assert exc_info.value.status_code == 500
    assert exc_info.value.detail == "AI provider is not configured"


def test_resolve_llm_provider_cli_agent_reaches_cli_agent_provider(monkeypatch):
    """Acceptance: `provider='cli-agent'` reaches `CLIAgentProvider` with no
    `ai_router` branching beyond name resolution."""
    from marble_server.cli_agent_provider import CLIAgentProvider

    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    provider = resolve_llm_provider("cli-agent")

    assert isinstance(provider, CLIAgentProvider)


def test_resolve_llm_provider_cli_agent_blocked_when_require_auth_true(monkeypatch):
    """CLI providers are honored only when `require_auth()` is false
    (`docs/backend/Billing.md`'s local-host/hosted-tier split) -- a future
    hosted tier must not shell out for arbitrary authenticated users."""
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "true")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("cli-agent")

    assert exc_info.value.status_code == 500


def test_get_llm_provider_reads_the_provider_field_from_the_request_body(monkeypatch):
    """`get_llm_provider` (the FastAPI dependency) peeks at the already-
    parsed JSON body for the `provider` field -- exercised here without a
    real ASGI connection."""
    from marble_server.cli_agent_provider import CLIAgentProvider

    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    request = _fake_request(b'{"canvas": {}, "provider": "cli-agent"}')

    provider = asyncio.run(get_llm_provider(request))

    assert isinstance(provider, CLIAgentProvider)


def test_get_llm_provider_falls_back_to_env_default_with_no_provider_field(monkeypatch):
    monkeypatch.delenv("MARBLE_LLM_PROVIDER", raising=False)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    from marble_server.llm_provider import GeminiProvider

    request = _fake_request(b'{"canvas": {}}')

    provider = asyncio.run(get_llm_provider(request))

    assert isinstance(provider, GeminiProvider)


def test_get_providers_reflects_configuration_truthfully(client, monkeypatch):
    """Acceptance: `GET /api/v1/providers` reflects configuration truthfully
    under pytest with env manipulated per-test."""
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setenv("MARBLE_LLM_PROVIDER", "gemini")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 200
    body = response.json()
    assert body["default"] == "gemini"
    by_name = {p["name"]: p for p in body["providers"]}
    assert by_name["gemini"]["configured"] is True
    assert by_name["claude"]["configured"] is False


def test_get_providers_excludes_cli_providers_when_require_auth_true(client, monkeypatch):
    """The `client` fixture already runs with `MARBLE_REQUIRE_AUTH=true`
    (the hosted-tier shape this module exercises)."""
    http, _ = client
    token = _register(http)
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    names = {p["name"] for p in response.json()["providers"]}
    assert "cli-agent" not in names


def test_get_providers_includes_cli_providers_when_require_auth_false(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    by_name = {p["name"]: p for p in response.json()["providers"]}
    # `cli-agent` is a hidden backward-compatible alias of `claude-cli`
    # (BACKEND-023) -- discovery only ever shows the canonical name, never
    # both as indistinguishable duplicate dropdown entries.
    assert "cli-agent" not in by_name
    assert by_name["claude-cli"]["configured"] is True


def test_get_providers_never_lists_the_hidden_cli_agent_alias(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    names = [p["name"] for p in response.json()["providers"]]
    assert names.count("claude-cli") == 1
    assert "cli-agent" not in names


def test_get_providers_surfaces_install_hint_and_login_command_for_cli_providers(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: None)

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    by_name = {p["name"]: p for p in response.json()["providers"]}
    assert by_name["claude-cli"]["configured"] is False
    assert by_name["claude-cli"]["install_hint"] == "Install Claude Code"
    assert by_name["claude-cli"]["login_command"] == "claude login"
    assert by_name["codex-cli"]["install_hint"] == "Install the Codex CLI"
    assert by_name["codex-cli"]["login_command"] == "codex login"
    assert by_name["gemini"]["install_hint"] is None
    assert by_name["gemini"]["login_command"] is None


# ---------------------------------------------------------------------------
# Per-request model/effort selection (BACKEND-027, `docs/backend/API.md`
# "Provider selection"): GET /providers' models/default_model/effort_levels
# shape, request-level override reaching the resolved provider, and the two
# clean-400 cases (unknown model, effort outside effort_levels).
# ---------------------------------------------------------------------------


def test_get_providers_includes_models_default_model_and_effort_levels(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    by_name = {p["name"]: p for p in response.json()["providers"]}
    gemini = by_name["gemini"]
    assert gemini["models"] == [
        {"name": "gemini-flash-latest", "label": "Gemini Flash"},
        {"name": "gemini-pro-latest", "label": "Gemini Pro"},
    ]
    assert gemini["default_model"] == "gemini-flash-latest"
    assert gemini["effort_levels"] is None

    claude = by_name["claude"]
    assert {m["name"] for m in claude["models"]} == {"claude-sonnet-5", "claude-opus-5"}
    assert claude["default_model"] == "claude-sonnet-5"
    assert claude["effort_levels"] == ["low", "medium", "high"]


def test_get_providers_claude_cli_advertises_real_model_aliases_and_effort_levels(client, monkeypatch):
    # BACKEND-033: claude-cli used to always report empty/None/None here --
    # now the CLI's own documented --model/--effort options.
    from marble_server.llm_provider import CLAUDE_CLI_EFFORT_LEVELS, CLAUDE_CLI_MODELS

    http, _ = client
    token = _register(http)
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    claude_cli = {p["name"]: p for p in response.json()["providers"]}["claude-cli"]
    assert claude_cli["models"] == CLAUDE_CLI_MODELS
    assert claude_cli["default_model"] == "sonnet"
    assert claude_cli["effort_levels"] == CLAUDE_CLI_EFFORT_LEVELS


def test_get_providers_codex_cli_advertises_effort_levels_but_no_models(client, monkeypatch):
    from marble_server.llm_provider import CODEX_CLI_EFFORT_LEVELS

    http, _ = client
    token = _register(http)
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/codex")

    response = http.get("/api/v1/providers", headers={"Authorization": f"Bearer {token}"})

    codex_cli = {p["name"]: p for p in response.json()["providers"]}["codex-cli"]
    assert codex_cli["models"] == []
    assert codex_cli["default_model"] is None
    assert codex_cli["effort_levels"] == CODEX_CLI_EFFORT_LEVELS


def test_resolve_llm_provider_request_model_overrides_the_provider_default(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    provider = resolve_llm_provider("gemini", "gemini-pro-latest")

    assert provider._model == "gemini-pro-latest"


def test_resolve_llm_provider_request_effort_reaches_the_claude_provider(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    provider = resolve_llm_provider("claude", None, "high")

    assert provider._effort == "high"


def test_resolve_llm_provider_unknown_model_returns_400_not_500(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("gemini", "not-a-real-model")

    assert exc_info.value.status_code == 400


def test_resolve_llm_provider_effort_outside_effort_levels_returns_400_not_500(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("claude", None, "extreme")

    assert exc_info.value.status_code == 400


def test_resolve_llm_provider_rejects_any_effort_for_a_provider_with_no_effort_concept(monkeypatch):
    """Gemini's registry entry advertises `effort_levels=None` -- any
    `effort` value at all is a 400, not a silent ignore."""
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("gemini", None, "low")

    assert exc_info.value.status_code == 400


def test_resolve_llm_provider_cli_provider_rejects_a_model_field_with_400(monkeypatch):
    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("cli-agent", "whatever-model")

    assert exc_info.value.status_code == 400


def test_resolve_llm_provider_cli_provider_accepts_and_threads_a_real_effort_level(monkeypatch):
    # BACKEND-033: "high" is now one of claude-cli's own real effort_levels
    # (its --effort flag), not an auto-rejected field the way every CLI
    # provider used to treat any effort at all.
    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    provider = resolve_llm_provider("cli-agent", None, "high")

    assert provider._effort == "high"


def test_resolve_llm_provider_cli_provider_rejects_an_effort_outside_its_own_levels_with_400(monkeypatch):
    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    with pytest.raises(HTTPException) as exc_info:
        resolve_llm_provider("cli-agent", None, "not-a-real-effort-level")

    assert exc_info.value.status_code == 400


def test_get_llm_provider_reads_model_and_effort_fields_from_the_request_body(monkeypatch):
    from marble_server.llm_provider import ClaudeProvider

    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")

    request = _fake_request(
        b'{"canvas": {}, "provider": "claude", "model": "claude-opus-5", "effort": "high"}'
    )

    provider = asyncio.run(get_llm_provider(request))

    assert isinstance(provider, ClaudeProvider)
    assert provider._model == "claude-opus-5"
    assert provider._effort == "high"


def test_get_llm_provider_unknown_model_in_body_raises_400(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    request = _fake_request(b'{"canvas": {}, "model": "not-a-real-model"}')

    with pytest.raises(HTTPException) as exc_info:
        asyncio.run(get_llm_provider(request))

    assert exc_info.value.status_code == 400


def test_ai_chat_unknown_model_returns_clean_400(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "hi", "model": "not-a-real-model"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400


def test_ai_chat_effort_outside_levels_returns_clean_400(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key-not-real")
    monkeypatch.setenv("MARBLE_LLM_PROVIDER", "claude")

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "hi", "effort": "extreme"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400


def test_ai_chat_cli_provider_rejects_model_field_with_clean_400(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    monkeypatch.setattr("marble_server.llm_provider.shutil.which", lambda name: "/usr/local/bin/claude")

    response = http.post(
        "/api/v1/ai/chat",
        json={"message": "hi", "provider": "cli-agent", "model": "whatever"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400


def test_ai_generate_unknown_model_returns_clean_400(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    response = http.post(
        "/api/v1/ai/generate",
        json={"model": "not-a-real-model"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400


def test_ai_explain_unknown_model_returns_clean_400(client, monkeypatch):
    http, _ = client
    token = _register(http)
    monkeypatch.setenv("GEMINI_API_KEY", "test-key-not-real")

    response = http.post(
        "/api/v1/ai/explain",
        json={"question": "Explain TCP", "model": "not-a-real-model"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400
