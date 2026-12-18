"""Chunking: split normalized source text into ordered chunks
(`Upload -> Parse -> Normalize -> Chunk -> Embed -> Store`, `docs/backend/RAG.md`).

Per RAG.md, "Chunk size is implementation-specific"; this picks a paragraph-aware
splitter (paragraphs are the natural semantic unit for both TEXT and
parsing.py's structure-preserved MARKDOWN) that greedily packs paragraphs up to
`chunk_size` words, falling back to a word-count split for any single paragraph
that alone exceeds `chunk_size`. Ordering is preserved via `Chunk.index`
(`data-model/Source.md`).

`Chunk.id` / `sourceId` / `embeddingId` are storage identifiers assigned once a
chunks table exists (BACKEND-002's OPEN THREADS flagged this gap) — out of
scope here, so this module returns bare (index, text) pairs.
"""
from dataclasses import dataclass

DEFAULT_CHUNK_SIZE = 500  # words per chunk


@dataclass(frozen=True)
class Chunk:
    index: int
    text: str


def chunk_text(text: str, chunk_size: int = DEFAULT_CHUNK_SIZE) -> list[Chunk]:
    """Split normalized plain text into ordered, semantically-grouped chunks."""
    if chunk_size <= 0:
        raise ValueError("chunk_size must be positive")

    paragraphs = [p for p in text.split("\n\n") if p.strip()]
    if not paragraphs:
        return []

    chunks: list[Chunk] = []
    current: list[str] = []
    current_words = 0

    def flush() -> None:
        nonlocal current, current_words
        if current:
            chunks.append(Chunk(index=len(chunks), text="\n\n".join(current)))
            current = []
            current_words = 0

    for paragraph in paragraphs:
        words = paragraph.split()
        if len(words) > chunk_size:
            flush()
            for start in range(0, len(words), chunk_size):
                chunks.append(
                    Chunk(index=len(chunks), text=" ".join(words[start : start + chunk_size]))
                )
            continue

        if current_words + len(words) > chunk_size and current:
            flush()

        current.append(paragraph)
        current_words += len(words)

    flush()
    return chunks
