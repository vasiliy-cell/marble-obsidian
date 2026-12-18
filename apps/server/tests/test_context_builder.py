from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import sessionmaker

from marble_server.chunking import Chunk, chunk_text
from marble_server.context_builder import BuiltContext, build_context
from marble_server.models import User
from marble_server.retrieval import RetrievedContext
from marble_server.sources import create_source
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


def _card(card_id: str, title: str, front: str) -> dict:
    return {"id": card_id, "title": title, "front": front, "back": ""}


def test_generate_uses_source_and_canvas(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'ctx_generate.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )

        cards = [_card("card-1", "Existing card", "Some existing content.")]

        context = build_context(
            ["source", "canvas"],
            session=session,
            query="light energy",
            cards=cards,
        )

    assert isinstance(context, BuiltContext)
    assert isinstance(context.source, RetrievedContext)
    assert len(context.source.chunks) > 0
    assert context.canvas == cards
    assert context.learning is None
    assert context.local is None


def test_unneeded_contexts_are_excluded_even_when_data_is_available(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'ctx_review.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("Irrelevant source text."))

        cards = [_card("card-1", "Existing card", "Some existing content.")]
        learning = {"masteredCardIds": ["card-1"]}
        local = {"selection": {"type": "card", "id": "card-1"}}

        # "Review questions" only needs Canvas + Learning (AI.md) — Source and
        # Local are available but must not leak in even though callers passed
        # data for them, since token savings come from what's *requested*.
        context = build_context(
            ["canvas", "learning"],
            session=session,
            query="anything",
            cards=cards,
            learning=learning,
            local=local,
        )

    assert context.canvas == cards
    assert context.learning == learning
    assert context.source is None
    assert context.local is None


def test_explain_uses_local_and_source(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'ctx_explain.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("TCP is a transport protocol."))

        local = {"selection": {"type": "card", "id": "card-1"}}

        context = build_context(
            ["local", "source"],
            session=session,
            query="TCP",
            local=local,
        )

    assert context.local == local
    assert context.source is not None
    assert context.canvas is None
    assert context.learning is None


def test_canvas_at_or_below_threshold_sends_full_snapshot():
    cards = [_card(f"card-{i}", f"Title {i}", f"Content {i}") for i in range(3)]

    context = build_context(["canvas"], query="anything", cards=cards, full_snapshot_max_cards=3)

    assert context.canvas == cards


def test_canvas_above_threshold_uses_canvas_rag():
    cards = [_card(f"card-{i}", f"Title {i}", "Irrelevant filler content.") for i in range(6)]
    cards.append(_card("card-target", "Photosynthesis", "Plants convert light into chemical energy."))

    context = build_context(
        ["canvas"], query="how do plants make energy from light", cards=cards, full_snapshot_max_cards=3
    )

    assert context.canvas is not None
    assert len(context.canvas) < len(cards)
    assert context.canvas[0]["id"] == "card-target"


def test_no_contexts_requested_returns_all_none():
    context = build_context([], query="anything", cards=[_card("card-1", "T", "C")])

    assert context == BuiltContext()


def test_source_requires_a_session():
    context = build_context(["source"], query="anything")

    assert context.source is None


def test_source_at_or_below_full_read_threshold_sends_every_chunk_ignoring_query(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'ctx_source_full_read.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [Chunk(index=i, text=f"Filler paragraph number {i} about gardening.") for i in range(5)]
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)

        context = build_context(
            ["source"],
            session=session,
            query="a query matching none of these chunks",
            source_id=source.id,
            owner_id=owner.id,
            full_read_max_chunks=5,
        )

    assert len(context.source.chunks) == 5


def test_source_above_full_read_threshold_falls_back_to_source_rag(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'ctx_source_above_threshold.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [Chunk(index=i, text=f"Filler paragraph number {i} about gardening.") for i in range(5)]
        chunks.append(Chunk(index=5, text="Photosynthesis converts light energy into chemical energy."))
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)

        context = build_context(
            ["source"],
            session=session,
            query="how do plants make energy from light",
            source_id=source.id,
            owner_id=owner.id,
            full_read_max_chunks=5,
        )

    # Above the threshold there are 6 chunks total but retrieval is top-k
    # (default top_k=5) -- proves this is ranked retrieval, not a full read,
    # and the one truly relevant chunk ranks first.
    assert len(context.source.chunks) < 6
    assert context.source.chunks[0].text == "Photosynthesis converts light energy into chemical energy."
