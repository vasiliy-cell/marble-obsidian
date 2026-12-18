from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import sessionmaker

from marble_server import embedding
from marble_server.chunking import Chunk as ChunkData
from marble_server.chunking import chunk_text
from marble_server.embedding import (
    LOCAL_EMBEDDING_MODEL,
    OPENAI_EMBEDDING_MODEL,
    TASK_TYPE_DOCUMENT,
    TASK_TYPE_QUERY,
    EmbeddingError,
)
from marble_server.models import Chunk, Embedding, User
from marble_server.sources import create_source
from marble_server.vector_store import (
    SearchResult,
    count_chunks,
    list_chunks,
    reembed_stale_chunks,
    replace_embedded_chunks,
    search_chunks,
    store_embedded_chunks,
)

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


def test_chunks_are_embedded_and_retrievable_by_vector_search(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")

        chunks = chunk_text(
            "Photosynthesis converts light energy into chemical energy.\n\n"
            "Stock markets react to interest rate changes."
        )
        stored = store_embedded_chunks(session, source_id=source.id, chunks=chunks)
        assert len(stored) == len(chunks)

        results = search_chunks(session, query="light energy and photosynthesis", top_k=1)

    assert len(results) == 1
    assert isinstance(results[0], SearchResult)
    assert "Photosynthesis" in results[0].text


def test_search_is_scoped_by_source_and_owner(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_scope.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner_a = _make_user(session, "a@example.com")
        owner_b = _make_user(session, "b@example.com")
        source_a = create_source(session, owner_id=owner_a.id, type="TEXT")
        source_b = create_source(session, owner_id=owner_b.id, type="TEXT")

        store_embedded_chunks(session, source_id=source_a.id, chunks=chunk_text("Cats are pets."))
        store_embedded_chunks(session, source_id=source_b.id, chunks=chunk_text("Dogs are pets too."))

        results_owner_a = search_chunks(session, query="pets", owner_id=owner_a.id, top_k=10)
        results_source_b = search_chunks(session, query="pets", source_id=source_b.id, top_k=10)
        source_a_id, source_b_id = source_a.id, source_b.id

    assert {r.source_id for r in results_owner_a} == {source_a_id}
    assert {r.source_id for r in results_source_b} == {source_b_id}


def test_search_results_never_expose_the_raw_vector(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_server_only.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Neural networks learn from data.")
        )

        results = search_chunks(session, query="neural networks", top_k=5)

        assert session.query(Embedding).count() == 1

    result_fields = {f for f in results[0].__dataclass_fields__}
    assert "vector" not in result_fields
    assert result_fields == {"chunk_id", "source_id", "index", "text", "score"}


def test_embeddings_persist_across_connections(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_persist.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("Durable embedding storage."))
        source_id = source.id

    reopened_engine = sa.create_engine(db_url)
    with sessionmaker(bind=reopened_engine)() as session:
        results = search_chunks(session, query="durable embedding storage", source_id=source_id)

    assert len(results) == 1


def test_count_and_list_chunks_scoped_by_source_and_owner(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_count_list.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner_a = _make_user(session, "a@example.com")
        owner_b = _make_user(session, "b@example.com")
        source_a = create_source(session, owner_id=owner_a.id, type="TEXT")
        source_b = create_source(session, owner_id=owner_b.id, type="TEXT")

        chunks_a = [ChunkData(index=i, text=f"A chunk {i}") for i in range(3)]
        chunks_b = [ChunkData(index=i, text=f"B chunk {i}") for i in range(5)]
        store_embedded_chunks(session, source_id=source_a.id, chunks=chunks_a)
        store_embedded_chunks(session, source_id=source_b.id, chunks=chunks_b)

        assert count_chunks(session, source_id=source_a.id) == 3
        assert count_chunks(session, source_id=source_b.id) == 5
        assert count_chunks(session) == 8
        # Owner scoping: source_a belongs to owner_a, not owner_b.
        assert count_chunks(session, source_id=source_a.id, owner_id=owner_b.id) == 0
        assert count_chunks(session, source_id=source_a.id, owner_id=owner_a.id) == 3

        listed = list_chunks(session, source_id=source_b.id)
        assert [c.index for c in listed] == [0, 1, 2, 3, 4]
        assert all(c.source_id == source_b.id for c in listed)
        assert list_chunks(session, source_id=source_b.id, owner_id=owner_a.id) == []


def test_store_embedded_chunks_batches_into_a_single_provider_call(
    tmp_path, monkeypatch, fake_embedding_client
):
    db_url = f"sqlite:///{tmp_path / 'vector_store_batch.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")

        chunks = [ChunkData(index=i, text=f"chunk {i}") for i in range(4)]
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)

    assert len(fake_embedding_client.calls) == 1
    assert fake_embedding_client.calls[0]["task_type"] == TASK_TYPE_DOCUMENT
    assert fake_embedding_client.calls[0]["texts"] == [f"chunk {i}" for i in range(4)]


def test_search_chunks_embeds_the_query_with_retrieval_query_task_type(
    tmp_path, monkeypatch, fake_embedding_client
):
    db_url = f"sqlite:///{tmp_path / 'vector_store_query_task_type.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("Some indexed content."))

        fake_embedding_client.calls.clear()
        search_chunks(session, query="a search query", top_k=5)

    assert fake_embedding_client.calls == [{"texts": ["a search query"], "task_type": TASK_TYPE_QUERY}]


def test_search_and_list_ignore_chunks_embedded_with_a_stale_model(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_stale_model.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        stored = store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("Fresh content."))

        # Simulate a pre-BACKEND-018 row left over from the hashing-trick
        # placeholder -- same shape, different `model`.
        embedding_row = session.query(Embedding).filter(Embedding.chunk_id == stored[0].id).one()
        embedding_row.model = "local-hash-v1"
        session.commit()

        source_id = source.id
        assert search_chunks(session, query="fresh content", source_id=source_id, top_k=5) == []
        assert list_chunks(session, source_id=source_id) == []


def test_reembed_stale_chunks_upgrades_rows_in_place(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_reembed.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        stored = store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )
        chunk_id = stored[0].id

        embedding_row = session.query(Embedding).filter(Embedding.chunk_id == chunk_id).one()
        embedding_row.model = "local-hash-v1"
        session.commit()
        source_id = source.id

        assert search_chunks(session, query="photosynthesis", source_id=source_id, top_k=5) == []

        upgraded = reembed_stale_chunks(session)
        assert upgraded == 1

        embedding_row = session.query(Embedding).filter(Embedding.chunk_id == chunk_id).one()
        assert embedding_row.model == OPENAI_EMBEDDING_MODEL

        results = search_chunks(session, query="photosynthesis", source_id=source_id, top_k=5)
        assert len(results) == 1
        assert "Photosynthesis" in results[0].text


def test_replace_embedded_chunks_swaps_old_rows_for_new_preserving_source_id(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_replace.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        old_stored = store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Old content about cats.")
        )
        old_ids = {row.id for row in old_stored}
        source_id = source.id

        new_stored = replace_embedded_chunks(
            session, source_id=source_id, chunks=chunk_text("New content about dogs.")
        )
        new_ids = {row.id for row in new_stored}

        assert new_ids.isdisjoint(old_ids)
        assert session.query(Chunk).filter(Chunk.source_id == source_id).count() == len(new_stored)
        assert session.query(Chunk).filter(Chunk.id.in_(old_ids)).count() == 0
        assert session.query(Embedding).filter(Embedding.chunk_id.in_(old_ids)).count() == 0

        results = search_chunks(session, query="dogs", source_id=source_id, top_k=5)
        assert len(results) == 1
        assert "dogs" in results[0].text.lower()


def _local_model_unavailable(monkeypatch) -> None:
    """BACKEND-029's deepest-fallback scenario: no vendor key configured
    *and* the zero-key local embedding model itself can't be built on this
    platform/install -- the only remaining trigger for BACKEND-026's local
    lexical fallback. The `fake_embedding_client` autouse fixture plants a
    fake `OPENAI_API_KEY` by default (so every other test keeps using real
    vector search against the fake client) *and* always makes
    `embedding._default_client` succeed -- these tests explicitly undo both,
    so `_embed_or_skip`/`search_chunks`'s real embed attempt genuinely
    fails, the same way it would if `fastembed`/`onnxruntime` couldn't load
    on a given machine."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    def _raise():
        raise EmbeddingError("local embedding model unavailable in this test")

    monkeypatch.setattr(embedding, "_default_client", _raise)


def _no_vendor_key(monkeypatch) -> None:
    """BACKEND-029's zero-key *default* scenario: no vendor key configured,
    but the local model (the fake client, standing in for a real one) still
    works fine -- real semantic search, not a degraded fallback."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)


def test_store_and_search_chunks_use_real_embeddings_with_no_vendor_key_configured(
    tmp_path, monkeypatch, fake_embedding_client
):
    """BACKEND-029 acceptance: a completely fresh install with no vendor key
    still gets real (semantic, not lexical) search, tagged under the local
    model's own identity -- the zero-key local model is the new default, not
    a last resort."""
    db_url = f"sqlite:///{tmp_path / 'vector_store_no_vendor_key_store.db'}"
    _migrate(db_url, monkeypatch)
    _no_vendor_key(monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")

        stored = store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )

        assert len(stored) == 1
        embedding_row = session.query(Embedding).filter(Embedding.chunk_id == stored[0].id).one()
        assert embedding_row.model == LOCAL_EMBEDDING_MODEL

        results = search_chunks(session, query="light energy and photosynthesis", top_k=5)

    assert len(results) == 1
    assert "Photosynthesis" in results[0].text


def test_store_embedded_chunks_with_local_model_unavailable_stores_text_without_an_embedding_row(
    tmp_path, monkeypatch
):
    db_url = f"sqlite:///{tmp_path / 'vector_store_no_key_store.db'}"
    _migrate(db_url, monkeypatch)
    _local_model_unavailable(monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")

        stored = store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("No key configured here.")
        )

        assert len(stored) == 1
        assert session.query(Embedding).filter(Embedding.chunk_id == stored[0].id).count() == 0
        assert session.query(Chunk).filter(Chunk.id == stored[0].id).one().text == "No key configured here."


def test_search_chunks_falls_back_to_lexical_ranking_when_local_model_unavailable(tmp_path, monkeypatch):
    """Acceptance: "returns the most literally-relevant stored chunks for a
    query (token-overlap or equivalent scoring) rather than an arbitrary/
    unranked slice" -- and never raises `EmbeddingError` even though no
    embedder is usable at all."""
    db_url = f"sqlite:///{tmp_path / 'vector_store_no_key_search.db'}"
    _migrate(db_url, monkeypatch)
    _local_model_unavailable(monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(
            session,
            source_id=source.id,
            chunks=[
                ChunkData(index=0, text="Photosynthesis converts light energy into chemical energy."),
                ChunkData(index=1, text="Stock markets react to interest rate changes."),
                ChunkData(index=2, text="Light and energy are both words that also appear here."),
            ],
        )

        results = search_chunks(session, query="light energy photosynthesis", top_k=5)

    assert [r.index for r in results[:2]] == [0, 2]
    assert results[0].score > results[1].score > results[2].score
    assert all(0.0 <= r.score <= 1.0 for r in results)


def test_search_chunks_with_local_model_unavailable_never_raises_embedding_error(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'vector_store_no_key_no_raise.db'}"
    _migrate(db_url, monkeypatch)
    _local_model_unavailable(monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("Some content."))

        # Would raise EmbeddingError pre-BACKEND-026 (embed_text -> _default_client
        # -> embedding_client_from_env, here forced to fail).
        results = search_chunks(session, query="unrelated query with no overlap at all", top_k=5)

    assert results[0].score == 0.0


def test_search_chunks_with_a_configured_vendor_key_that_fails_still_raises(tmp_path, monkeypatch):
    """A *configured* vendor key that fails is a different, louder failure
    mode than the zero-key local model failing -- it must still raise
    `EmbeddingError` (BACKEND-029 only softens the zero-key path)."""
    db_url = f"sqlite:///{tmp_path / 'vector_store_vendor_key_fails.db'}"
    _migrate(db_url, monkeypatch)
    monkeypatch.setenv("GEMINI_API_KEY", "a-configured-key")

    def _raise():
        raise EmbeddingError("vendor request failed")

    monkeypatch.setattr(embedding, "_default_client", _raise)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        with pytest.raises(EmbeddingError):
            store_embedded_chunks(session, source_id=source.id, chunks=chunk_text("Some content."))


def test_list_chunks_full_read_includes_chunks_stored_with_local_model_unavailable(tmp_path, monkeypatch):
    """A full-read (small source, `retrieval.retrieve_context`'s
    at-or-below-threshold path) only ever needs raw text, never a vector, so
    it must not silently drop chunks that were stored with no `Embedding` row
    at all under BACKEND-026's fallback."""
    db_url = f"sqlite:///{tmp_path / 'vector_store_no_key_list.db'}"
    _migrate(db_url, monkeypatch)
    _local_model_unavailable(monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        chunks = [ChunkData(index=i, text=f"chunk {i}") for i in range(3)]
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)

        source_id = source.id
        listed = list_chunks(session, source_id=source_id)

    assert [c.index for c in listed] == [0, 1, 2]
    assert all(c.score == 1.0 for c in listed)


def test_reembed_stale_chunks_upgrades_chunks_that_were_never_embedded(
    tmp_path, monkeypatch, fake_embedding_client
):
    """`docs/backend/AI.md`'s promise: "upgrading to a real key later and
    re-embedding is the same maintenance re-embed" -- a chunk stored while
    the local model was unavailable (no `Embedding` row, not just a stale
    model) must also be picked up by the existing maintenance job once a
    real key is configured."""
    db_url = f"sqlite:///{tmp_path / 'vector_store_reembed_never_embedded.db'}"
    _migrate(db_url, monkeypatch)
    _local_model_unavailable(monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        stored = store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Photosynthesis converts light energy.")
        )
        chunk_id = stored[0].id
        source_id = source.id
        assert session.query(Embedding).filter(Embedding.chunk_id == chunk_id).count() == 0

    # A real key becomes available later -- restore a working client (undoing
    # `_local_model_unavailable`'s forced failure, which stood in for the
    # local model being unusable, not a real vendor key also being broken).
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key-embedding-provider-configured")
    monkeypatch.setattr(embedding, "_default_client", lambda: fake_embedding_client)

    with sessionmaker(bind=engine)() as session:
        upgraded = reembed_stale_chunks(session)
        assert upgraded == 1

        embedding_row = session.query(Embedding).filter(Embedding.chunk_id == chunk_id).one()
        assert embedding_row.model == OPENAI_EMBEDDING_MODEL

        results = search_chunks(session, query="photosynthesis", source_id=source_id, top_k=5)
        assert len(results) == 1
        assert "Photosynthesis" in results[0].text


def test_replace_embedded_chunks_leaves_old_rows_untouched_when_embedding_fails(
    tmp_path, monkeypatch, fake_embedding_client
):
    db_url = f"sqlite:///{tmp_path / 'vector_store_replace_failure.db'}"
    _migrate(db_url, monkeypatch)

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        owner = _make_user(session, "owner@example.com")
        source = create_source(session, owner_id=owner.id, type="TEXT")
        old_stored = store_embedded_chunks(
            session, source_id=source.id, chunks=chunk_text("Original content that must survive.")
        )
        old_ids = {row.id for row in old_stored}
        source_id = source.id

        def _boom(*, texts, task_type):
            raise EmbeddingError("boom")

        monkeypatch.setattr(fake_embedding_client, "embed_batch", _boom)

        with pytest.raises(EmbeddingError):
            replace_embedded_chunks(session, source_id=source_id, chunks=chunk_text("New content."))

        remaining = session.query(Chunk).filter(Chunk.source_id == source_id).all()
        assert {row.id for row in remaining} == old_ids
