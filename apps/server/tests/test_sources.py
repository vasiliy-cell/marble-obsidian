from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import sessionmaker

from marble_server.chunking import chunk_text
from marble_server.models import Chunk, Embedding, Source, User
from marble_server.sources import (
    create_source,
    delete_source_for_owner,
    first_chunk_text_by_source,
    list_sources_for_owner_and_canvas,
)
from marble_server.vector_store import store_embedded_chunks

SERVER_ROOT = Path(__file__).resolve().parents[1]


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


def _make_user(session, email: str) -> User:
    user = User(email=email, password_hash="hash")
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def test_sources_persist_across_connections(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_persist.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    Session = sessionmaker(bind=engine)
    with Session() as session:
        owner = _make_user(session, "owner@example.com")
        create_source(
            session,
            owner_id=owner.id,
            type="URL",
            metadata={"url": "https://example.com", "canvasId": "canvas-1"},
            status="pending",
        )
        owner_id = owner.id

    # Fresh engine/session against the same file: proves the row is durably
    # persisted, not just visible within the writing session.
    reopened_engine = sa.create_engine(db_url)
    with sessionmaker(bind=reopened_engine)() as session:
        sources = list_sources_for_owner_and_canvas(session, owner_id=owner_id, canvas_id="canvas-1")

    assert len(sources) == 1
    assert sources[0].type == "URL"
    assert sources[0].status == "pending"
    assert sources[0].source_metadata == {"url": "https://example.com", "canvasId": "canvas-1"}


def test_list_sources_scoped_per_user(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_list.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner_a = _make_user(session, "a@example.com")
        owner_b = _make_user(session, "b@example.com")

        create_source(session, owner_id=owner_a.id, type="TEXT", metadata={"canvasId": "canvas-a"})
        create_source(session, owner_id=owner_a.id, type="MARKDOWN", metadata={"canvasId": "canvas-a"})
        create_source(session, owner_id=owner_b.id, type="URL", metadata={"canvasId": "canvas-b"})

        a_sources = list_sources_for_owner_and_canvas(session, owner_id=owner_a.id, canvas_id="canvas-a")
        b_sources = list_sources_for_owner_and_canvas(session, owner_id=owner_b.id, canvas_id="canvas-b")

    assert {s.type for s in a_sources} == {"TEXT", "MARKDOWN"}
    assert all(s.owner_id == owner_a.id for s in a_sources)
    assert [s.type for s in b_sources] == ["URL"]
    assert all(s.owner_id == owner_b.id for s in b_sources)


def test_list_sources_scoped_per_canvas(tmp_path, monkeypatch):
    """Project-owner decision 2026-12-24 (live-testing report: a source
    added from one Canvas appeared in every other Canvas's own Knowledge
    Panel): two Canvases belonging to the SAME owner must never see each
    other's sources."""
    db_url = f"sqlite:///{tmp_path / 'sources_list_per_canvas.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")

        create_source(session, owner_id=owner.id, type="TEXT", metadata={"canvasId": "canvas-1"})
        create_source(session, owner_id=owner.id, type="URL", metadata={"canvasId": "canvas-2"})

        canvas_1_sources = list_sources_for_owner_and_canvas(session, owner_id=owner.id, canvas_id="canvas-1")
        canvas_2_sources = list_sources_for_owner_and_canvas(session, owner_id=owner.id, canvas_id="canvas-2")
        canvas_3_sources = list_sources_for_owner_and_canvas(session, owner_id=owner.id, canvas_id="canvas-3")

    assert [s.type for s in canvas_1_sources] == ["TEXT"]
    assert [s.type for s in canvas_2_sources] == ["URL"]
    assert canvas_3_sources == []


def test_first_chunk_text_by_source(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_first_chunk.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session,
            source_id=source.id,
            chunks=chunk_text("First paragraph.\n\nSecond paragraph.", chunk_size=3),
        )
        no_chunks_source = create_source(session, owner_id=owner.id, type="TEXT")

        result = first_chunk_text_by_source(session, [source.id, no_chunks_source.id])

    assert result == {source.id: "First paragraph."}


def test_first_chunk_text_by_source_empty_input(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_first_chunk_empty.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        assert first_chunk_text_by_source(session, []) == {}


def test_delete_source_removes_source_chunks_and_embeddings(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_delete.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session,
            source_id=source.id,
            chunks=chunk_text("First paragraph.\n\nSecond paragraph."),
        )
        source_id = source.id

        deleted = delete_source_for_owner(session, source_id=source_id, owner_id=owner.id)
        assert deleted is True

        assert session.get(Source, source_id) is None
        assert session.query(Chunk).filter(Chunk.source_id == source_id).count() == 0
        assert session.query(Embedding).join(Chunk).filter(Chunk.source_id == source_id).count() == 0


def test_delete_source_scoped_to_owner(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_delete_scoped.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner_a = _make_user(session, "a@example.com")
        owner_b = _make_user(session, "b@example.com")
        source = create_source(session, owner_id=owner_a.id, type="TEXT", metadata={"canvasId": "canvas-a"})

        deleted = delete_source_for_owner(session, source_id=source.id, owner_id=owner_b.id)

        assert deleted is False
        assert list_sources_for_owner_and_canvas(session, owner_id=owner_a.id, canvas_id="canvas-a")


def test_delete_source_returns_false_for_missing_source(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'sources_delete_missing.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")

        deleted = delete_source_for_owner(session, source_id=999, owner_id=owner.id)

        assert deleted is False
