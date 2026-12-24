from pathlib import Path
from unittest.mock import patch

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from marble_server.app import app
from marble_server.auth import get_auth_rate_limiter
from marble_server.db import get_db
from marble_server.embedding import EmbeddingError
from marble_server.limits import MAX_UPLOAD_CONTENT_BYTES
from marble_server.models import Chunk, Embedding, Source
from marble_server.rate_limit import SlidingWindowRateLimiter
from marble_server.sources_router import _source_title

SERVER_ROOT = Path(__file__).resolve().parents[1]
SECRET = "test-secret"


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


@pytest.fixture
def session_factory(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_router_test.db'}"
    _migrate(db_url, monkeypatch)
    monkeypatch.setenv("JWT_SECRET_KEY", SECRET)
    # This module exercises real per-user Bearer-token auth and per-owner
    # data scoping (distinct registered users, "not visible to another
    # user") -- exactly the hosted-tier shape `MARBLE_REQUIRE_AUTH=true`
    # selects (docs/backend/Billing.md "Deployment model"). Local-host's own
    # default (no auth, single shared local user) has its own coverage in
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
    # SEC-007's burst limiter on /auth/register (used by this file's
    # `_register` helper) is a process-wide singleton -- override it so the
    # many `_register` calls across this module's tests don't trip each
    # other's window.
    generous_auth_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: generous_auth_limiter
    yield TestClient(app), session_factory
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_auth_rate_limiter, None)


def _register(client, email="user@example.com", password="s3cret!!") -> str:
    response = client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password},
    )
    assert response.status_code == 200
    return response.json()["token"]


def test_upload_rejects_missing_token(client):
    http, _ = client
    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "hello"},
    )
    assert response.status_code == 401


def test_upload_rejects_unsupported_type(client):
    http, _ = client
    token = _register(http)
    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "pdf", "content": "hello"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 400


def test_upload_rejects_content_over_max_size(client):
    http, session_factory = client
    token = _register(http)

    oversized_content = "a" * (MAX_UPLOAD_CONTENT_BYTES + 1)
    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": oversized_content},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 413
    assert "exceeds maximum upload size" in response.json()["detail"]
    with session_factory() as session:
        assert session.query(Source).count() == 0


def test_upload_accepts_content_at_exactly_max_size(client):
    http, _ = client
    token = _register(http)

    max_size_content = "a" * MAX_UPLOAD_CONTENT_BYTES
    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": max_size_content},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200


def test_upload_creates_source_and_ingests_chunks(client):
    http, session_factory = client
    token = _register(http)

    content = "First paragraph about networking.\n\nSecond paragraph about TCP."
    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": content},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ready"
    source_id = int(body["id"])

    with session_factory() as session:
        source = session.get(Source, source_id)
        assert source is not None
        assert source.type == "TEXT"
        assert source.status == "ready"
        assert source.source_metadata == {"canvasId": "canvas-1"}

        chunks = session.query(Chunk).filter(Chunk.source_id == source_id).all()
        assert len(chunks) == 1
        assert "TCP" in chunks[0].text

        embeddings = session.query(Embedding).filter(Embedding.chunk_id == chunks[0].id).all()
        assert len(embeddings) == 1


@patch("marble_server.sources_router.store_embedded_chunks")
def test_upload_returns_502_without_leaking_provider_message_when_embedding_fails(
    mock_store_embedded_chunks, client
):
    http, session_factory = client
    token = _register(http)
    mock_store_embedded_chunks.side_effect = EmbeddingError("vendor said: invalid api key sk-secret-123")

    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "some content to embed"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 502
    detail = response.json()["detail"]
    assert "sk-secret-123" not in detail

    with session_factory() as session:
        assert session.query(Source).count() == 0


def test_upload_accepts_markdown_type_case_insensitively(client):
    http, session_factory = client
    token = _register(http, email="md@example.com")

    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-2", "type": "MARKDOWN", "content": "# Heading\n\nBody text."},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    source_id = int(response.json()["id"])

    with session_factory() as session:
        source = session.get(Source, source_id)
        assert source.type == "MARKDOWN"


def test_upload_scopes_sources_to_owner(client):
    http, session_factory = client
    token_a = _register(http, email="a@example.com")
    _register(http, email="b@example.com")

    response = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "owned by a"},
        headers={"Authorization": f"Bearer {token_a}"},
    )
    source_id = int(response.json()["id"])

    with session_factory() as session:
        source = session.get(Source, source_id)
        from marble_server.models import User

        owner_a = session.query(User).filter(User.email == "a@example.com").one()
        assert source.owner_id == owner_a.id


def test_source_title_prefers_metadata_title():
    source = Source(type="URL", source_metadata={"title": "My Page"})
    assert _source_title(source, "some chunk text") == "My Page"


def test_source_title_truncates_long_first_chunk_preview():
    source = Source(type="TEXT", source_metadata=None)
    long_text = "word " * 30
    title = _source_title(source, long_text)
    assert title.endswith("…")
    assert len(title) == 61  # 60-char preview + ellipsis


def test_source_title_falls_back_to_generic_label_with_no_chunks():
    source = Source(type="URL", source_metadata=None)
    assert _source_title(source, None) == "Untitled Url source"


def test_list_sources_rejects_missing_token(client):
    http, _ = client
    response = http.get("/api/v1/sources")
    assert response.status_code == 401


def test_list_sources_empty_for_new_user(client):
    http, _ = client
    token = _register(http)
    response = http.get("/api/v1/sources", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    assert response.json() == []


def test_list_sources_returns_uploaded_sources_with_title(client):
    http, _ = client
    token = _register(http)
    headers = {"Authorization": f"Bearer {token}"}

    http.post(
        "/api/v1/sources/upload",
        json={
            "canvasId": "canvas-1",
            "type": "text",
            "content": "Hello networking world.",
        },
        headers=headers,
    )

    response = http.get("/api/v1/sources", params={"canvas_id": "canvas-1"}, headers=headers)
    assert response.status_code == 200
    body = response.json()
    assert len(body) == 1
    assert body[0]["type"] == "TEXT"
    assert body[0]["title"] == "Hello networking world."
    assert "id" in body[0]


def test_list_sources_scoped_to_owner(client):
    http, _ = client
    token_a = _register(http, email="a@example.com")
    token_b = _register(http, email="b@example.com")

    http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "owned by a"},
        headers={"Authorization": f"Bearer {token_a}"},
    )

    response = http.get(
        "/api/v1/sources", params={"canvas_id": "canvas-1"}, headers={"Authorization": f"Bearer {token_b}"}
    )
    assert response.status_code == 200
    assert response.json() == []


def test_list_sources_scoped_to_canvas(client):
    """Project-owner decision 2026-12-24 (live-testing report: a source
    added from one Canvas appeared in every other Canvas's own Knowledge
    Panel): two Canvases belonging to the SAME owner must never see each
    other's sources."""
    http, _ = client
    token = _register(http)
    headers = {"Authorization": f"Bearer {token}"}

    http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "canvas 1's own source"},
        headers=headers,
    )

    canvas_1 = http.get("/api/v1/sources", params={"canvas_id": "canvas-1"}, headers=headers)
    canvas_2 = http.get("/api/v1/sources", params={"canvas_id": "canvas-2"}, headers=headers)

    assert len(canvas_1.json()) == 1
    assert canvas_2.json() == []


def test_delete_source_rejects_missing_token(client):
    http, _ = client
    response = http.delete("/api/v1/sources/1")
    assert response.status_code == 401


def test_delete_source_returns_404_for_missing_source(client):
    http, _ = client
    token = _register(http)
    response = http.delete(
        "/api/v1/sources/999", headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 404


def test_delete_source_returns_404_for_other_owners_source(client):
    http, session_factory = client
    token_a = _register(http, email="a@example.com")
    token_b = _register(http, email="b@example.com")

    upload = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "owned by a"},
        headers={"Authorization": f"Bearer {token_a}"},
    )
    source_id = upload.json()["id"]

    response = http.delete(
        f"/api/v1/sources/{source_id}",
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert response.status_code == 404

    with session_factory() as session:
        assert session.get(Source, int(source_id)) is not None


def test_delete_source_removes_chunks_and_embeddings_but_not_other_data(client):
    http, session_factory = client
    token = _register(http)
    headers = {"Authorization": f"Bearer {token}"}

    content = "First paragraph about networking.\n\nSecond paragraph about TCP."
    upload = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": content},
        headers=headers,
    )
    source_id = upload.json()["id"]

    response = http.delete(f"/api/v1/sources/{source_id}", headers=headers)
    assert response.status_code == 204

    with session_factory() as session:
        assert session.get(Source, int(source_id)) is None
        assert session.query(Chunk).filter(Chunk.source_id == int(source_id)).count() == 0
        assert (
            session.query(Embedding)
            .join(Chunk)
            .filter(Chunk.source_id == int(source_id))
            .count()
            == 0
        )
        # The user account itself (unrelated data) is untouched by the delete.
        from marble_server.models import User

        assert session.query(User).count() == 1

    listing = http.get("/api/v1/sources", params={"canvas_id": "canvas-1"}, headers=headers)
    assert listing.json() == []


def test_update_content_rejects_missing_token(client):
    http, _ = client
    response = http.put("/api/v1/sources/1/content", json={"content": "new content"})
    assert response.status_code == 401


def test_update_content_returns_404_for_missing_source(client):
    http, _ = client
    token = _register(http)
    response = http.put(
        "/api/v1/sources/999/content",
        json={"content": "new content"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 404


def test_update_content_returns_404_for_other_owners_source(client):
    http, _ = client
    token_a = _register(http, email="a@example.com")
    token_b = _register(http, email="b@example.com")

    upload = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "owned by a"},
        headers={"Authorization": f"Bearer {token_a}"},
    )
    source_id = upload.json()["id"]

    response = http.put(
        f"/api/v1/sources/{source_id}/content",
        json={"content": "hijacked"},
        headers={"Authorization": f"Bearer {token_b}"},
    )
    assert response.status_code == 404


def test_update_content_rejects_unsupported_source_type(client):
    http, session_factory = client
    token = _register(http)

    with session_factory() as session:
        from marble_server.models import User

        owner = session.query(User).filter(User.email == "user@example.com").one()
        source = Source(
            owner_id=owner.id, type="URL", status="ready", source_metadata={"url": "https://example.com"}
        )
        session.add(source)
        session.commit()
        session.refresh(source)
        source_id = source.id

    response = http.put(
        f"/api/v1/sources/{source_id}/content",
        json={"content": "new content"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 400


def test_update_content_rejects_content_over_max_size(client):
    http, session_factory = client
    token = _register(http)
    headers = {"Authorization": f"Bearer {token}"}

    upload = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "original content"},
        headers=headers,
    )
    source_id = upload.json()["id"]

    oversized_content = "a" * (MAX_UPLOAD_CONTENT_BYTES + 1)
    response = http.put(
        f"/api/v1/sources/{source_id}/content",
        json={"content": oversized_content},
        headers=headers,
    )

    assert response.status_code == 413
    assert "exceeds maximum upload size" in response.json()["detail"]
    with session_factory() as session:
        chunks = session.query(Chunk).filter(Chunk.source_id == int(source_id)).all()
        assert len(chunks) == 1
        assert "original content" in chunks[0].text


def test_update_content_replaces_chunks_and_embeddings_preserving_source_id(client):
    http, session_factory = client
    token = _register(http)
    headers = {"Authorization": f"Bearer {token}"}

    upload = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "First paragraph about networking."},
        headers=headers,
    )
    source_id = upload.json()["id"]
    with session_factory() as session:
        old_chunk_ids = {
            c.id for c in session.query(Chunk).filter(Chunk.source_id == int(source_id)).all()
        }

    response = http.put(
        f"/api/v1/sources/{source_id}/content",
        json={"content": "Completely different content about photosynthesis."},
        headers=headers,
    )
    assert response.status_code == 200
    body = response.json()
    assert body["id"] == source_id
    assert body["status"] == "ready"

    with session_factory() as session:
        source = session.get(Source, int(source_id))
        assert source is not None  # same row -- id preserved, not a new Source

        chunks = session.query(Chunk).filter(Chunk.source_id == int(source_id)).all()
        assert len(chunks) == 1
        assert "photosynthesis" in chunks[0].text
        new_chunk_ids = {c.id for c in chunks}
        assert new_chunk_ids.isdisjoint(old_chunk_ids)

        assert session.query(Chunk).filter(Chunk.id.in_(old_chunk_ids)).count() == 0
        embeddings = session.query(Embedding).filter(Embedding.chunk_id.in_(new_chunk_ids)).all()
        assert len(embeddings) == 1


@patch("marble_server.sources_router.replace_embedded_chunks")
def test_update_content_returns_502_and_keeps_old_content_when_embedding_fails(
    mock_replace_embedded_chunks, client
):
    http, session_factory = client
    token = _register(http)
    headers = {"Authorization": f"Bearer {token}"}

    upload = http.post(
        "/api/v1/sources/upload",
        json={"canvasId": "canvas-1", "type": "text", "content": "original content that stays"},
        headers=headers,
    )
    source_id = upload.json()["id"]
    mock_replace_embedded_chunks.side_effect = EmbeddingError("vendor said: invalid api key sk-secret-123")

    response = http.put(
        f"/api/v1/sources/{source_id}/content",
        json={"content": "new content"},
        headers=headers,
    )

    assert response.status_code == 502
    detail = response.json()["detail"]
    assert "sk-secret-123" not in detail

    with session_factory() as session:
        source = session.get(Source, int(source_id))
        assert source is not None
        chunks = session.query(Chunk).filter(Chunk.source_id == int(source_id)).all()
        assert len(chunks) == 1
        assert "original content that stays" in chunks[0].text


def test_url_source_rejects_missing_token(client):
    http, _ = client
    response = http.post(
        "/api/v1/sources/url", json={"url": "https://example.com/article", "canvasId": "canvas-1"}
    )
    assert response.status_code == 401


@patch("marble_server.sources_router.is_public_url", return_value=False)
def test_url_source_rejects_non_public_url(mock_is_public_url, client):
    http, session_factory = client
    token = _register(http)

    response = http.post(
        "/api/v1/sources/url",
        json={"url": "https://169.254.169.254/latest/meta-data/", "canvasId": "canvas-1"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400
    with session_factory() as session:
        assert session.query(Source).count() == 0


@patch("marble_server.sources_router.is_public_url", return_value=True)
@patch("marble_server.sources_router.parse_url_source")
def test_url_source_creates_source_and_ingests_chunks(
    mock_parse_url_source, mock_is_public_url, client
):
    http, session_factory = client
    token = _register(http)
    mock_parse_url_source.return_value = (
        "First paragraph about networking.\n\nSecond paragraph about TCP."
    )

    response = http.post(
        "/api/v1/sources/url",
        json={"url": "https://example.com/article", "canvasId": "canvas-1"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ready"
    source_id = int(body["id"])
    mock_parse_url_source.assert_called_once_with("https://example.com/article")

    with session_factory() as session:
        source = session.get(Source, source_id)
        assert source is not None
        assert source.type == "URL"
        assert source.status == "ready"
        assert source.source_metadata == {"url": "https://example.com/article", "canvasId": "canvas-1"}

        chunks = session.query(Chunk).filter(Chunk.source_id == source_id).all()
        assert len(chunks) == 1
        assert "TCP" in chunks[0].text

        embeddings = (
            session.query(Embedding).filter(Embedding.chunk_id == chunks[0].id).all()
        )
        assert len(embeddings) == 1

    listing = http.get(
        "/api/v1/sources", params={"canvas_id": "canvas-1"}, headers={"Authorization": f"Bearer {token}"}
    )
    assert listing.json()[0]["type"] == "URL"


@patch("marble_server.sources_router.is_public_url", return_value=True)
@patch("marble_server.sources_router.parse_url_source")
def test_url_source_returns_400_and_creates_no_row_on_fetch_failure(
    mock_parse_url_source, mock_is_public_url, client
):
    http, session_factory = client
    token = _register(http)
    mock_parse_url_source.side_effect = ValueError("failed to fetch: timed out")

    response = http.post(
        "/api/v1/sources/url",
        json={"url": "https://unreachable.example/article", "canvasId": "canvas-1"},
        headers={"Authorization": f"Bearer {token}"},
    )

    assert response.status_code == 400
    with session_factory() as session:
        assert session.query(Source).count() == 0


@patch("marble_server.sources_router.is_public_url", return_value=True)
@patch("marble_server.sources_router.parse_url_source")
def test_url_source_scopes_created_source_to_owner(
    mock_parse_url_source, mock_is_public_url, client
):
    http, session_factory = client
    token_a = _register(http, email="a@example.com")
    mock_parse_url_source.return_value = "Some article content about TCP."

    response = http.post(
        "/api/v1/sources/url",
        json={"url": "https://example.com/article", "canvasId": "canvas-1"},
        headers={"Authorization": f"Bearer {token_a}"},
    )
    source_id = int(response.json()["id"])

    with session_factory() as session:
        from marble_server.models import User

        owner_a = session.query(User).filter(User.email == "a@example.com").one()
        source = session.get(Source, source_id)
        assert source.owner_id == owner_a.id


