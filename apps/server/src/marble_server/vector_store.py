"""Vector store: embed + persist chunks, and search them by similarity
(`Embed -> Store` + "Source RAG (retrieval)", `docs/backend/RAG.md`).

Per `docs/storage/Storage.md`, chunks and embeddings are stored separately so
embeddings can be regenerated without touching chunk text. No vector-search
extension (e.g. pgvector) is provisioned for this MVP, so `search_chunks`
loads candidate rows and ranks them by cosine similarity in process — a
placeholder swappable for a real vector database later (RAG.md's "Future
extensions: multiple vector databases").

`SearchResult` deliberately excludes the raw vector: it is the only read path
this module exposes, so nothing built on top of it (a future retrieval
endpoint included) can leak an embedding to the client, satisfying "Embeddings
are server-only" (`docs/backend/RAG.md`, `docs/storage/Storage.md`).

BACKEND-018: `search_chunks`/`list_chunks` only ever see chunks whose
`Embedding.model` matches `embedding.current_embedding_model_name()` -- rows
left over from the pre-BACKEND-018 hashing-trick placeholder, a different
vendor, or a different embedding tier entirely (any future model change) are
silently excluded rather than compared against embeddings from a different
vector space. `reembed_stale_chunks` upgrades those rows in place.

BACKEND-026 / BACKEND-029: a chunk can end up with no `Embedding` row at all
-- not a failed upload, a *stored-but-not-yet-embedded* chunk -- only when
the zero-key local embedding model itself fails to load/run on this
platform/install (a configured vendor key that fails still raises and aborts
the upload, unchanged). When that happens, `search_chunks` ranks by local
lexical (token-overlap) scoring over the stored text instead of embedding
the query (BACKEND-026's original fallback, now reached only through this
narrower door). `list_chunks`'s full-read path includes a no-embedding chunk
(it only ever needs raw text, never a vector); `reembed_stale_chunks`'s
maintenance upgrade treats "no row" the same as "a stale row from some other
model" -- both need the same upgrade once the local model (or a real vendor
key) is finally usable.
"""
import re
from dataclasses import dataclass
from typing import Optional

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from marble_server.chunking import Chunk as ChunkData
from marble_server.embedding import (
    TASK_TYPE_DOCUMENT,
    TASK_TYPE_QUERY,
    EmbeddingError,
    cosine_similarity,
    current_embedding_model_name,
    embed_batch,
    embed_text,
    has_configured_embedding_provider,
)
from marble_server.models import Chunk, Embedding, Source

_TOKEN_RE = re.compile(r"[a-z0-9]+")


def _tokenize(text: str) -> set[str]:
    return set(_TOKEN_RE.findall(text.lower()))


def _lexical_score(query_tokens: set[str], text: str) -> float:
    """Fraction of `query_tokens` literally present in `text` -- the
    token-overlap ranking `search_chunks` falls back to when no
    embedding-capable key is configured (BACKEND-026, `docs/backend/AI.md`
    "Embedding provider (retrieval) is independent of the chat LLM
    provider"). No vector math, no network call -- literal term overlap
    instead of semantic similarity, deliberately lower quality."""
    if not query_tokens:
        return 0.0
    return len(query_tokens & _tokenize(text)) / len(query_tokens)


def _embed_or_skip(texts: list[str]) -> list[Optional[list[float]]]:
    """`embed_batch`, unless the zero-key local embedding model itself fails
    to load/run on this platform (BACKEND-029) -- then every text gets
    `None` instead of a vector, so callers store the raw chunk text with no
    `Embedding` row rather than raising `EmbeddingError`. A *configured*
    vendor key (Gemini/OpenAI) that fails (offline/quota/invalid) still
    raises normally and aborts the upload -- only the zero-key local tier
    degrades silently, since "never fail closed with no key at all" is the
    product's zero-config guarantee (BACKEND-026, now reached through this
    narrower door)."""
    try:
        return embed_batch(texts, task_type=TASK_TYPE_DOCUMENT)
    except EmbeddingError:
        if has_configured_embedding_provider():
            raise
        return [None] * len(texts)


def store_embedded_chunks(session: Session, *, source_id: int, chunks: list[ChunkData]) -> list[Chunk]:
    """Persist `chunks` for `source_id`, embedding all of them in a single
    batched provider call (BACKEND-018) before writing anything -- if
    embedding fails (offline/quota), no `Chunk`/`Embedding` rows are created
    at all, so callers can cleanly abort the whole source upload. If no
    embedding-capable key is configured at all, chunks are still stored --
    just without an `Embedding` row -- so `search_chunks`'s local lexical
    fallback has raw text to rank (BACKEND-026)."""
    if not chunks:
        return []

    vectors = _embed_or_skip([chunk.text for chunk in chunks])

    stored: list[Chunk] = []
    for chunk, vector in zip(chunks, vectors):
        row = Chunk(source_id=source_id, index=chunk.index, text=chunk.text)
        session.add(row)
        session.flush()  # assigns row.id, needed to key the embedding row

        if vector is not None:
            session.add(Embedding(chunk_id=row.id, model=current_embedding_model_name(), vector=vector))
        stored.append(row)

    session.commit()
    for row in stored:
        session.refresh(row)
    return stored


def replace_embedded_chunks(session: Session, *, source_id: int, chunks: list[ChunkData]) -> list[Chunk]:
    """Atomically swap `source_id`'s entire chunk+embedding set for `chunks`
    (API-010 content re-sync). Mirrors `store_embedded_chunks`'s
    embed-before-write ordering: the new chunks are embedded first, so an
    `EmbeddingError` (offline/quota) leaves the existing rows completely
    untouched. The new rows are then inserted and the old rows deleted in
    the same transaction/commit, so a concurrent `search_chunks`/
    `list_chunks` call -- reading under its own transaction -- only ever
    observes the complete old set (pre-commit) or the complete new set
    (post-commit), never a torn mix. Same no-key fallback as
    `store_embedded_chunks` (BACKEND-026): with no embedding-capable key
    configured, the new chunks are stored without `Embedding` rows instead of
    raising."""
    vectors = _embed_or_skip([chunk.text for chunk in chunks]) if chunks else []

    old_chunk_ids = list(session.scalars(select(Chunk.id).where(Chunk.source_id == source_id)))

    stored: list[Chunk] = []
    for chunk, vector in zip(chunks, vectors):
        row = Chunk(source_id=source_id, index=chunk.index, text=chunk.text)
        session.add(row)
        session.flush()  # assigns row.id, needed to key the embedding row

        if vector is not None:
            session.add(Embedding(chunk_id=row.id, model=current_embedding_model_name(), vector=vector))
        stored.append(row)

    if old_chunk_ids:
        session.execute(delete(Embedding).where(Embedding.chunk_id.in_(old_chunk_ids)))
        session.execute(delete(Chunk).where(Chunk.id.in_(old_chunk_ids)))

    session.commit()
    for row in stored:
        session.refresh(row)
    return stored


@dataclass(frozen=True)
class SearchResult:
    chunk_id: int
    source_id: int
    index: int
    text: str
    score: float


def search_chunks(
    session: Session,
    *,
    query: str,
    top_k: int = 5,
    owner_id: Optional[int] = None,
    source_id: Optional[int] = None,
) -> list[SearchResult]:
    """Vector search over stored chunks: embed `query`, rank stored chunks by
    cosine similarity, return the top `top_k` as text + score (never the
    vector). Optionally scoped to an owner and/or a single source.

    Always attempts a real embedding first -- the zero-key local model
    (BACKEND-029) included, not just a configured vendor key. Only falls
    back to local lexical (token-overlap) ranking over the stored chunk text
    if that embedding attempt itself fails *and* no vendor key is
    configured (BACKEND-026, now the local model's failure path rather than
    the first-line zero-key behavior) -- a configured-but-failing vendor key
    still raises `EmbeddingError` normally."""
    try:
        query_vector = embed_text(query, task_type=TASK_TYPE_QUERY)
    except EmbeddingError:
        if has_configured_embedding_provider():
            raise
        return _lexical_search_chunks(
            session, query=query, top_k=top_k, owner_id=owner_id, source_id=source_id
        )

    stmt = (
        select(Chunk, Embedding)
        .join(Embedding, Embedding.chunk_id == Chunk.id)
        .where(Embedding.model == current_embedding_model_name())
    )
    if source_id is not None:
        stmt = stmt.where(Chunk.source_id == source_id)
    if owner_id is not None:
        stmt = stmt.join(Source, Source.id == Chunk.source_id).where(Source.owner_id == owner_id)

    results = [
        SearchResult(
            chunk_id=chunk.id,
            source_id=chunk.source_id,
            index=chunk.index,
            text=chunk.text,
            score=cosine_similarity(query_vector, embedding.vector),
        )
        for chunk, embedding in session.execute(stmt).all()
    ]
    results.sort(key=lambda r: r.score, reverse=True)
    return results[:top_k]


def _lexical_search_chunks(
    session: Session,
    *,
    query: str,
    top_k: int,
    owner_id: Optional[int],
    source_id: Optional[int],
) -> list[SearchResult]:
    """`search_chunks`'s local-model-unavailable fallback body (BACKEND-026):
    every stored chunk in scope, ranked by `_lexical_score` instead of cosine
    similarity. Deliberately ignores `Embedding` rows entirely -- a chunk
    stored while the local model was unavailable has none
    (`store_embedded_chunks`), and a chunk that does have a real embedding
    still ranks lexically here since the whole point is "no usable embedder
    right now to embed the query with"."""
    stmt = select(Chunk)
    if source_id is not None:
        stmt = stmt.where(Chunk.source_id == source_id)
    if owner_id is not None:
        stmt = stmt.join(Source, Source.id == Chunk.source_id).where(Source.owner_id == owner_id)

    query_tokens = _tokenize(query)
    results = [
        SearchResult(
            chunk_id=row.id,
            source_id=row.source_id,
            index=row.index,
            text=row.text,
            score=_lexical_score(query_tokens, row.text),
        )
        for row in session.execute(stmt).scalars().all()
    ]
    results.sort(key=lambda r: r.score, reverse=True)
    return results[:top_k]


def count_chunks(session: Session, *, source_id: Optional[int] = None, owner_id: Optional[int] = None) -> int:
    """Total stored chunks, optionally scoped to a source and/or owner --
    the size check `retrieval.retrieve_context` uses to decide full-read vs.
    top-k (`docs/backend/AI.md`, "Source snapshot size threshold")."""
    stmt = select(func.count(Chunk.id))
    if source_id is not None:
        stmt = stmt.where(Chunk.source_id == source_id)
    if owner_id is not None:
        stmt = stmt.join(Source, Source.id == Chunk.source_id).where(Source.owner_id == owner_id)
    return session.execute(stmt).scalar_one()


def list_chunks(session: Session, *, source_id: int, owner_id: Optional[int] = None) -> list[SearchResult]:
    """Every chunk of `source_id`, in stored (`Chunk.index`) order -- the
    full-read path of the Source snapshot size threshold. `score` is not a
    similarity rank here (there is no query); it is fixed at 1.0 since every
    returned chunk is being sent in full, not ranked against anything.

    Outer-joins `Embedding` and keeps a chunk when its embedding matches the
    current model (`embedding.current_embedding_model_name()`) *or* it has
    no `Embedding` row at all -- the latter is exactly what a chunk stored
    under BACKEND-026/BACKEND-029's local-model-unavailable fallback looks
    like (`store_embedded_chunks`), and a full read needs raw text only,
    never a vector, so it has no reason to exclude those. A stale,
    not-yet-re-embedded chunk (some *other* model) still doesn't silently
    slip into a full-read context alongside real-model chunks."""
    stmt = (
        select(Chunk)
        .outerjoin(Embedding, Embedding.chunk_id == Chunk.id)
        .where(
            Chunk.source_id == source_id,
            (Embedding.model == current_embedding_model_name()) | (Embedding.id.is_(None)),
        )
        .order_by(Chunk.index)
    )
    if owner_id is not None:
        stmt = stmt.join(Source, Source.id == Chunk.source_id).where(Source.owner_id == owner_id)
    rows = session.execute(stmt).scalars().all()
    return [
        SearchResult(chunk_id=row.id, source_id=row.source_id, index=row.index, text=row.text, score=1.0)
        for row in rows
    ]


def reembed_stale_chunks(session: Session, *, batch_size: int = 100) -> int:
    """Upgrade every chunk whose `Embedding` row isn't the current model
    (`embedding.current_embedding_model_name()`) -- either a different model
    (e.g. rows left over from the pre-BACKEND-018 hashing-trick placeholder,
    or a chunk embedded under a different provider/tier) or, per
    BACKEND-026/BACKEND-029, no `Embedding` row at all (a chunk stored while
    the zero-key local model was unavailable, `store_embedded_chunks`) -- in
    place, so `search_chunks`/`list_chunks`'s model filter picks them back up
    without a re-upload. This is the "upgrading to a real key later"
    maintenance path `docs/backend/AI.md` promises for the fallback tiers.
    Embeds in `batch_size`-sized provider calls so a large stale backlog
    doesn't blow past the provider's per-request batch size. Returns the
    number of rows upgraded."""
    current_model = current_embedding_model_name()
    stale = session.execute(
        select(Chunk, Embedding)
        .outerjoin(Embedding, Embedding.chunk_id == Chunk.id)
        .where((Embedding.model != current_model) | (Embedding.id.is_(None)))
    ).all()

    upgraded = 0
    for start in range(0, len(stale), batch_size):
        batch = stale[start : start + batch_size]
        vectors = embed_batch([chunk.text for chunk, _ in batch], task_type=TASK_TYPE_DOCUMENT)
        for (chunk, embedding_row), vector in zip(batch, vectors):
            if embedding_row is None:
                session.add(Embedding(chunk_id=chunk.id, model=current_model, vector=vector))
            else:
                embedding_row.model = current_model
                embedding_row.vector = vector
            upgraded += 1

    session.commit()
    return upgraded
