"""Source parsing: type-specific step of the ingestion pipeline
(`Upload -> Parse -> Normalize -> Chunk -> Embed -> Store`, `docs/backend/RAG.md`).

This module covers only the two types whose parsing is trivial per RAG.md's
table: TEXT ("none") and MARKDOWN ("structure preserved"). URL (HTML
extraction) is a separate, heavier parser and out of scope for this task.
"""

SUPPORTED_TYPES = ("TEXT", "MARKDOWN")


def parse_source(source_type: str, raw_content: str) -> str:
    """Normalize raw TEXT/MARKDOWN content to plain text.

    Per RAG.md, TEXT has no parsing step and MARKDOWN's structure (headers,
    lists, code fences, etc.) is preserved rather than stripped — both types
    end up as plain text via the same line-ending normalization, since
    neither parser rewrites content the way URL extraction does.
    """
    if source_type not in SUPPORTED_TYPES:
        raise ValueError(
            f"parse_source only supports {SUPPORTED_TYPES}, got {source_type!r}"
        )

    return raw_content.replace("\r\n", "\n").replace("\r", "\n")
