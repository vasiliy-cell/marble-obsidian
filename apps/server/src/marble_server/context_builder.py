"""Context Builder: assemble only the contexts a request needs from
{Source, Canvas, Learning, Local} (`docs/backend/AI.md`, "Context Model" +
"Canvas snapshot size threshold").

Per `docs/backend/API.md` ("Context transmission"): "The client picks which
contexts to send ... The backend never infers them." So `build_context`
never decides *which* contexts a request needs on its own (that mapping —
e.g. `generate` -> Source + Canvas — is a client-side decision documented in
AI.md's "Which contexts each request needs" table). It takes the `contexts`
list straight from the request and assembles exactly those, leaving every
other context `None` so no token budget is spent on context nobody asked
for.

Source Context reuses `retrieval.retrieve_context` (BACKEND-008). Canvas
Context reuses `canvas_rag.retrieve_cards` (BACKEND-009) once the snapshot
exceeds `full_snapshot_max_cards`, per AI.md's threshold; at or below it, the
full snapshot is sent as-is. Learning and Local contexts are opaque,
client-owned data (`docs/02-Architecture.md`: "client always owns the
Canvas" / storage split puts Learning state in local SQLite) — the backend
has nothing to look up for them, so they pass through unchanged when
requested.
"""
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any, Optional

from sqlalchemy.orm import Session

from marble_server.canvas_rag import retrieve_cards
from marble_server.retrieval import FULL_READ_MAX_CHUNKS_DEFAULT, RetrievedContext, retrieve_context

FULL_SNAPSHOT_MAX_CARDS_DEFAULT = 40  # config.canvas.fullSnapshotMaxCards


@dataclass(frozen=True)
class BuiltContext:
    source: Optional[RetrievedContext] = None
    canvas: Optional[list[dict[str, Any]]] = None
    learning: Optional[dict[str, Any]] = None
    local: Optional[dict[str, Any]] = None


def build_context(
    contexts: Iterable[str],
    *,
    session: Optional[Session] = None,
    query: str = "",
    owner_id: Optional[int] = None,
    source_id: Optional[int] = None,
    cards: Optional[list[dict[str, Any]]] = None,
    learning: Optional[dict[str, Any]] = None,
    local: Optional[dict[str, Any]] = None,
    full_snapshot_max_cards: int = FULL_SNAPSHOT_MAX_CARDS_DEFAULT,
    full_read_max_chunks: int = FULL_READ_MAX_CHUNKS_DEFAULT,
) -> BuiltContext:
    """Assemble only the requested contexts; every other field stays `None`."""
    needed = set(contexts)

    source_context = None
    if "source" in needed and session is not None:
        source_context = retrieve_context(
            session,
            query=query,
            owner_id=owner_id,
            source_id=source_id,
            full_read_max_chunks=full_read_max_chunks,
        )

    canvas_context = None
    if "canvas" in needed and cards is not None:
        canvas_context = (
            cards if len(cards) <= full_snapshot_max_cards else retrieve_cards(cards, query=query)
        )

    return BuiltContext(
        source=source_context,
        canvas=canvas_context,
        learning=learning if "learning" in needed else None,
        local=local if "local" in needed else None,
    )
