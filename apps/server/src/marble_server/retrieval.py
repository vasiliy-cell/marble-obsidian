"""Source RAG retrieval: Query -> Vector Search over chunks -> top-k chunks
-> Retrieved Context (`docs/backend/RAG.md`, "Source RAG (retrieval)").

`vector_store.search_chunks` already performs the query embedding + ranked
vector search; this module is the retrieval-facing entry point that turns its
`SearchResult` list into the **Retrieved Context** RAG.md hands off to the
Prompt Builder (`docs/backend/RAG.md`, "Interaction with the AI pipeline").
Assembling that context is deliberately kept separate from `vector_store`, so
callers needing raw ranked chunks (e.g. future Canvas RAG reuse) and callers
needing an LLM-ready context blob both have a direct, single-purpose function.
"""
from dataclasses import dataclass
from typing import Optional

from sqlalchemy.orm import Session

from marble_server.vector_store import SearchResult, count_chunks, list_chunks, search_chunks

FULL_READ_MAX_CHUNKS_DEFAULT = 20  # config.source.fullReadMaxChunks


@dataclass(frozen=True)
class RetrievedContext:
    query: str
    chunks: list[SearchResult]

    def as_text(self) -> str:
        """Concatenate retrieved chunk texts in ranked (or, for a full read,
        stored) order — the shape the Prompt Builder consumes as the
        Retrieved Context component."""
        return "\n\n".join(chunk.text for chunk in self.chunks)


def retrieve_context(
    session: Session,
    *,
    query: str,
    top_k: int = 5,
    owner_id: Optional[int] = None,
    source_id: Optional[int] = None,
    full_read_max_chunks: int = FULL_READ_MAX_CHUNKS_DEFAULT,
) -> RetrievedContext:
    """Query -> vector search over chunks -> top-k -> Retrieved Context.

    Mirrors the Canvas snapshot size threshold (`docs/backend/AI.md`,
    "Source snapshot size threshold"): when `source_id` names a single
    source at or below `full_read_max_chunks`, every chunk of that source is
    returned in stored order regardless of `query` (cheap, strictly complete
    for a short/medium source); above the threshold, or with no single
    source named, retrieval falls back to top-k similarity search ranked
    against `query`.
    """
    if (
        source_id is not None
        and count_chunks(session, source_id=source_id, owner_id=owner_id) <= full_read_max_chunks
    ):
        chunks = list_chunks(session, source_id=source_id, owner_id=owner_id)
    else:
        chunks = search_chunks(session, query=query, top_k=top_k, owner_id=owner_id, source_id=source_id)
    return RetrievedContext(query=query, chunks=chunks)
