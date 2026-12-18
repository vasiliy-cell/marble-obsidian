from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import sessionmaker

from marble_server.chunking import Chunk, chunk_text
from marble_server.models import User
from marble_server.retrieval import FULL_READ_MAX_CHUNKS_DEFAULT, RetrievedContext, retrieve_context
from marble_server.sources import create_source
from marble_server.vector_store import SearchResult, store_embedded_chunks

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


def test_retrieval_returns_relevant_chunks_for_a_query(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'retrieval.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")

        chunks = chunk_text(
            "Photosynthesis converts light energy into chemical energy.\n\n"
            "Stock markets react to interest rate changes."
        )
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)

        context = retrieve_context(session, query="light energy and photosynthesis", top_k=1)

    assert isinstance(context, RetrievedContext)
    assert context.query == "light energy and photosynthesis"
    assert len(context.chunks) == 1
    assert isinstance(context.chunks[0], SearchResult)
    assert "Photosynthesis" in context.chunks[0].text
    assert "Photosynthesis" in context.as_text()


def test_retrieval_is_scoped_by_source(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'retrieval_scope.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source_a = create_source(session, owner_id=owner.id, type="TEXT")
        source_b = create_source(session, owner_id=owner.id, type="TEXT")

        store_embedded_chunks(session, source_id=source_a.id, chunks=chunk_text("Cats are pets."))
        store_embedded_chunks(session, source_id=source_b.id, chunks=chunk_text("Dogs are pets too."))

        context = retrieve_context(session, query="pets", source_id=source_b.id, top_k=10)

    assert {chunk.source_id for chunk in context.chunks} == {source_b.id}


def test_retrieved_context_never_exposes_the_raw_vector(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'retrieval_server_only.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Neural networks learn from data.")
        )

        context = retrieve_context(session, query="neural networks", top_k=5)

    fields = {f for f in context.chunks[0].__dataclass_fields__}
    assert "vector" not in fields


def test_retrieve_context_full_reads_a_source_at_the_threshold_ignoring_query(tmp_path, monkeypatch):
    """AI.md's "Source snapshot size threshold": at or below
    `full_read_max_chunks`, every chunk of the source comes back regardless
    of the query -- proven here with a query that matches none of them."""
    db_url = f"sqlite:///{tmp_path / 'retrieval_full_read.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [Chunk(index=i, text=f"Filler paragraph number {i} about gardening.") for i in range(20)]
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)
        source_id = source.id

        context = retrieve_context(
            session,
            query="a query about something else entirely, unrelated to any chunk",
            source_id=source_id,
            top_k=5,
        )

    assert len(context.chunks) == 20
    assert sorted(chunk.index for chunk in context.chunks) == list(range(20))


def test_retrieve_context_falls_back_to_top_k_above_the_threshold(tmp_path, monkeypatch):
    """Above `full_read_max_chunks`, retrieval falls back to top-k similarity
    search ranked against a real (non-empty) query -- not a first-N slice."""
    db_url = f"sqlite:///{tmp_path / 'retrieval_above_threshold.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [Chunk(index=i, text=f"Filler paragraph number {i} about gardening.") for i in range(20)]
        chunks.append(Chunk(index=20, text="Photosynthesis converts light energy into chemical energy."))
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)
        source_id = source.id

        assert FULL_READ_MAX_CHUNKS_DEFAULT == 20  # 21 chunks is one past the default threshold

        context = retrieve_context(
            session, query="how do plants make energy from light", source_id=source_id, top_k=1
        )

    assert len(context.chunks) == 1
    assert "Photosynthesis" in context.chunks[0].text


def test_retrieve_context_full_read_is_scoped_to_the_owner(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'retrieval_full_read_scope.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner_a = _make_user(session, "a@example.com")
        owner_b = _make_user(session, "b@example.com")
        source_b = create_source(session, owner_id=owner_b.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source_b.id, chunks=chunk_text("Secret content only B owns.")
        )
        source_b_id = source_b.id

        context = retrieve_context(session, query="anything", source_id=source_b_id, owner_id=owner_a.id)

    assert context.chunks == []
