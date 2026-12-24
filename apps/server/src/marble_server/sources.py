"""Source persistence: create + list-per-user queries.

Per `docs/data-model/Source.md`, a Source is backend-only input data for AI
generation, never part of the Canvas. Chunks/content storage are a separate
concern (`docs/storage/Storage.md` notes large content may live separately)
and out of scope for this task.
"""
from typing import Any, Optional

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from marble_server.models import Chunk, Embedding, Source


def create_source(
    session: Session,
    *,
    owner_id: int,
    type: str,
    metadata: Optional[dict[str, Any]] = None,
    status: str = "pending",
) -> Source:
    source = Source(owner_id=owner_id, type=type, source_metadata=metadata, status=status)
    session.add(source)
    session.commit()
    session.refresh(source)
    return source


def list_sources_for_owner_and_canvas(session: Session, owner_id: int, canvas_id: str) -> list[Source]:
    """A Canvas's own sources only (`docs/data-model/Source.md`: project-owner
    decision 2026-12-24 -- a source belongs to exactly one Canvas, the one it
    was added from, and must never appear in any other Canvas's Knowledge
    Panel). Filtered in Python rather than a JSON SQL operator -- `metadata`
    is a bare JSON column with no index on it, and per-user source counts at
    this project's current scale don't make that a real concern."""
    stmt = select(Source).where(Source.owner_id == owner_id).order_by(Source.created_at)
    return [source for source in session.scalars(stmt) if (source.source_metadata or {}).get("canvasId") == canvas_id]


def first_chunk_text_by_source(session: Session, source_ids: list[int]) -> dict[int, str]:
    """Maps each of `source_ids` to its first chunk's text (`Chunk.index == 0`),
    omitting sources with no chunks. Used to derive a display title for
    sources that don't carry one in `source_metadata` (`docs/backend/API.md`
    "GET /sources"; the DB row itself has no `title` column — Source.md's
    canonical `title` field is otherwise unpopulated until URL ingestion,
    API-002, starts setting it from page titles)."""
    if not source_ids:
        return {}
    stmt = select(Chunk.source_id, Chunk.text).where(
        Chunk.source_id.in_(source_ids), Chunk.index == 0
    )
    return dict(session.execute(stmt).all())


def delete_source_for_owner(session: Session, *, source_id: int, owner_id: int) -> bool:
    """Deletes a source and its chunks + embeddings (`docs/data-model/Source.md`
    "Lifecycle note"). Scoped to `owner_id` so one user can't delete another's
    source; returns `False` (no-op) if no matching row exists. Never touches
    the Canvas — the backend is stateless with respect to it and holds no
    Card data to begin with (`docs/02-Architecture.md`)."""
    source = session.scalar(
        select(Source).where(Source.id == source_id, Source.owner_id == owner_id)
    )
    if source is None:
        return False

    chunk_ids = list(session.scalars(select(Chunk.id).where(Chunk.source_id == source_id)))
    if chunk_ids:
        session.execute(delete(Embedding).where(Embedding.chunk_id.in_(chunk_ids)))
        session.execute(delete(Chunk).where(Chunk.id.in_(chunk_ids)))
    session.delete(source)
    session.commit()
    return True
