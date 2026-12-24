"""Source endpoints (`docs/backend/API.md` "Source API"): upload, re-sync
content, list, delete.

Wires the already-built ingestion pipeline (parse -> chunk -> embed,
`docs/backend/RAG.md`) behind the HTTP endpoint for the two types this route
accepts per API.md: text and markdown (URL is a separate endpoint, not this
task's scope). No background-job infra exists anywhere in this repo yet, so
ingestion runs synchronously within the request.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from marble_server.auth import get_current_user
from marble_server.chunking import chunk_text
from marble_server.db import get_db
from marble_server.embedding import EmbeddingError
from marble_server.limits import MAX_UPLOAD_CONTENT_BYTES
from marble_server.models import Source, User
from marble_server.parsing import SUPPORTED_TYPES, parse_source
from marble_server.sources import (
    create_source,
    delete_source_for_owner,
    first_chunk_text_by_source,
    list_sources_for_owner_and_canvas,
)
from marble_server.url_parsing import is_public_url, parse_url_source
from marble_server.vector_store import replace_embedded_chunks, store_embedded_chunks

router = APIRouter(prefix="/sources", tags=["sources"])


def _embed_or_abort(session: Session, *, source: Source, chunks: list) -> None:
    """Shared by all three ingestion endpoints: embed `chunks` for `source`,
    or clean up the just-created `source` row and fail the request with a
    clean, provider-message-free error (BACKEND-018) if the embedding
    provider is unreachable/misconfigured -- `store_embedded_chunks` embeds
    before writing any `Chunk`/`Embedding` rows, so there is nothing else to
    roll back."""
    try:
        store_embedded_chunks(session, source_id=source.id, chunks=chunks)
    except EmbeddingError as exc:
        session.delete(source)
        session.commit()
        raise HTTPException(
            status_code=502,
            detail="failed to embed source content -- try again shortly",
        ) from exc


class UploadSourceRequest(BaseModel):
    canvasId: str
    type: str
    content: str


class UploadSourceResponse(BaseModel):
    id: str
    status: str


@router.post("/upload", response_model=UploadSourceResponse)
def upload_source(
    body: UploadSourceRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
) -> UploadSourceResponse:
    normalized_type = body.type.upper()
    if normalized_type not in SUPPORTED_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"unsupported source type for /sources/upload: {body.type!r}",
        )

    if len(body.content.encode("utf-8")) > MAX_UPLOAD_CONTENT_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"content exceeds maximum upload size of {MAX_UPLOAD_CONTENT_BYTES} bytes",
        )

    source = create_source(
        session,
        owner_id=user.id,
        type=normalized_type,
        metadata={"canvasId": body.canvasId},
        status="pending",
    )

    normalized_text = parse_source(normalized_type, body.content)
    chunks = chunk_text(normalized_text)
    _embed_or_abort(session, source=source, chunks=chunks)

    source.status = "ready"
    session.commit()
    session.refresh(source)

    return UploadSourceResponse(id=str(source.id), status=source.status)


class UpdateSourceContentRequest(BaseModel):
    content: str


@router.put("/{source_id}/content", response_model=UploadSourceResponse)
def update_source_content(
    source_id: int,
    body: UpdateSourceContentRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
) -> UploadSourceResponse:
    """Re-sync a source's content in place, preserving its id (API-010,
    `docs/data-model/NoteNode.md` "Content stays in sync"): a live-synced
    NoteNode's underlying vault note changed, so its registered Source's
    chunks/embeddings must be replaced without breaking the NoteNode ->
    Source link a brand-new upload would create. Auth + size validation
    mirror `/sources/upload`. `vector_store.replace_embedded_chunks` embeds
    the new content before touching any existing row, so a failure here
    leaves the source's current content fully intact."""
    source = session.scalar(
        select(Source).where(Source.id == source_id, Source.owner_id == user.id)
    )
    if source is None:
        # 404 for both "doesn't exist" and "belongs to another user" — same
        # non-leaking rule as DELETE.
        raise HTTPException(status_code=404, detail="source not found")

    if source.type not in SUPPORTED_TYPES:
        raise HTTPException(
            status_code=400,
            detail=f"content re-sync is only supported for {SUPPORTED_TYPES} sources, got {source.type!r}",
        )

    if len(body.content.encode("utf-8")) > MAX_UPLOAD_CONTENT_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"content exceeds maximum upload size of {MAX_UPLOAD_CONTENT_BYTES} bytes",
        )

    normalized_text = parse_source(source.type, body.content)
    chunks = chunk_text(normalized_text)

    try:
        replace_embedded_chunks(session, source_id=source.id, chunks=chunks)
    except EmbeddingError as exc:
        raise HTTPException(
            status_code=502,
            detail="failed to embed source content -- try again shortly",
        ) from exc

    source.status = "ready"
    session.commit()
    session.refresh(source)

    return UploadSourceResponse(id=str(source.id), status=source.status)


class UrlSourceRequest(BaseModel):
    url: str
    canvasId: str


@router.post("/url", response_model=UploadSourceResponse)
def ingest_url_source(
    body: UrlSourceRequest,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
) -> UploadSourceResponse:
    # Validate + fetch before creating a Source row, so a bad/unreachable URL
    # never leaves a dangling row behind (unlike /upload, whose parse step is
    # local normalization that can't meaningfully fail).
    if not is_public_url(body.url):
        raise HTTPException(
            status_code=400,
            detail="url must be a publicly reachable http(s) address",
        )

    try:
        article_text = parse_url_source(body.url)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    source = create_source(
        session,
        owner_id=user.id,
        type="URL",
        metadata={"url": body.url, "canvasId": body.canvasId},
        status="pending",
    )

    chunks = chunk_text(article_text)
    _embed_or_abort(session, source=source, chunks=chunks)

    source.status = "ready"
    session.commit()
    session.refresh(source)

    return UploadSourceResponse(id=str(source.id), status=source.status)


class SourceListItem(BaseModel):
    id: str
    title: str
    type: str


def _source_title(source: Source, first_chunk_text: Optional[str]) -> str:
    metadata_title = (source.source_metadata or {}).get("title")
    if isinstance(metadata_title, str) and metadata_title.strip():
        return metadata_title
    if first_chunk_text:
        preview = " ".join(first_chunk_text.split())
        return preview[:60] + ("…" if len(preview) > 60 else "")
    return f"Untitled {source.type.title()} source"


@router.get("", response_model=list[SourceListItem])
def list_sources(
    canvas_id: Optional[str] = None,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
) -> list[SourceListItem]:
    # `canvas_id` omitted means "no Canvas open" (client/sourcesService.ts's
    # own `canvasId: null` tolerance) -- nothing to show, not an error, and
    # not the pre-2026-12-24 vault-wide list (project-owner decision: a
    # source belongs to exactly one Canvas, never shared).
    if canvas_id is None:
        return []
    sources = list_sources_for_owner_and_canvas(session, owner_id=user.id, canvas_id=canvas_id)
    first_chunks = first_chunk_text_by_source(session, [source.id for source in sources])
    return [
        SourceListItem(
            id=str(source.id),
            title=_source_title(source, first_chunks.get(source.id)),
            type=source.type,
        )
        for source in sources
    ]


@router.delete("/{source_id}", status_code=204)
def delete_source(
    source_id: int,
    user: User = Depends(get_current_user),
    session: Session = Depends(get_db),
) -> Response:
    deleted = delete_source_for_owner(session, source_id=source_id, owner_id=user.id)
    if not deleted:
        # 404 for both "doesn't exist" and "belongs to another user" — avoids
        # leaking which source ids exist to a non-owner.
        raise HTTPException(status_code=404, detail="source not found")
    return Response(status_code=204)
