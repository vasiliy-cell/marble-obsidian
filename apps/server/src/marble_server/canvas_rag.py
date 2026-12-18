"""Canvas RAG: ephemeral retrieval over a client-sent Canvas snapshot
(`docs/backend/RAG.md`, "Canvas RAG (retrieval)").

Canvas RAG's retrieval unit is the Card, not the Chunk (contrast Source RAG,
`retrieval.py`). Per RAG.md's "Where Canvas embeddings live" and
`docs/02-Architecture.md`'s "backend is stateless / client always owns the
Canvas", the backend never durably stores the Canvas: this module reuses
`chunking.chunk_text` and `embedding.embed_text` (both pure, no I/O) to build
chunks + embeddings only in memory, for the lifetime of a single
`retrieve_cards` call. It never opens a DB session and never writes to the
`Chunk`/`Embedding` tables, so there is nothing to discard afterward — the
temporary chunks/embeddings simply fall out of scope when the call returns.

Cards arrive as the plain JSON a client-sent Canvas snapshot would contain
(the canonical `Card` shape lives in `packages/types/src/card.ts`, a
TypeScript entity this Python backend can't import) — accessed by key rather
than re-declared as a second Card type here, per CLAUDE.md's "shared types
live once" rule.
"""
from typing import Any

from marble_server.chunking import chunk_text
from marble_server.embedding import cosine_similarity, embed_text


def _card_text(card: dict[str, Any]) -> str:
    """Concatenate a card's text fields into one blob for chunking. Most
    cards fit in a single chunk; `chunk_text` splits the rare oversized card
    into multiple chunks, each still tagged with the same parent card id by
    the caller below (RAG.md: "very large cards may be internally chunked,
    and every such chunk stores its parent Card ID")."""
    parts = [card.get("title"), card.get("front"), card.get("back")]
    return "\n\n".join(part for part in parts if isinstance(part, str) and part.strip())


def retrieve_cards(
    cards: list[dict[str, Any]],
    *,
    query: str,
    top_k: int = 5,
) -> list[dict[str, Any]]:
    """Card -> (optional) chunks -> embeddings -> similarity search -> group
    by Card -> reconstruct full Card (RAG.md's Canvas RAG pipeline diagram).

    Builds temporary chunks + embeddings from `cards` (a Canvas snapshot),
    ranks them by cosine similarity to `query`, and groups matches back to
    their parent card — keeping each card's single best-scoring chunk so a
    card with several matching chunks is still returned once. Returns up to
    `top_k` complete card dicts (never a bare chunk) in descending relevance
    order, satisfying "the model always reasons over complete cards, never
    isolated fragments."
    """
    if not query.strip():
        return []

    query_vector = embed_text(query)

    best_score_by_card_id: dict[str, float] = {}
    cards_by_id: dict[str, dict[str, Any]] = {}

    for card in cards:
        card_id = card.get("id")
        if card_id is None:
            continue
        text = _card_text(card)
        if not text:
            continue
        cards_by_id[card_id] = card

        for chunk in chunk_text(text):
            score = cosine_similarity(query_vector, embed_text(chunk.text))
            if card_id not in best_score_by_card_id or score > best_score_by_card_id[card_id]:
                best_score_by_card_id[card_id] = score

    ranked_ids = sorted(best_score_by_card_id, key=lambda cid: best_score_by_card_id[cid], reverse=True)
    return [cards_by_id[cid] for cid in ranked_ids[:top_k]]
