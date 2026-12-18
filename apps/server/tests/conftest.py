"""Shared pytest fixtures.

BACKEND-018 swapped `embedding.py`'s placeholder hashing-trick embedding for
real `gemini-embedding-001` calls. Every test that exercises the ingestion or
retrieval path (directly, or indirectly through an HTTP endpoint via
`TestClient`) needs a network-free stand-in -- this autouse fixture provides
one process-wide by replacing `embedding._default_client`, the single seam
`embedding.embed_batch`/`embed_text` fall back to when no `client` kwarg is
passed explicitly. No existing test file needs to change: this fixture
covers every call path, including HTTP endpoints (`sources_router.py`) where
no test-visible parameter exists to inject a client directly.

The fake reuses the pre-BACKEND-018 hashing-trick algorithm (deterministic,
real geometry -- shared vocabulary scores higher on cosine similarity) so
every pre-existing similarity-based test assertion keeps holding.
"""
import hashlib
import math

import pytest

from marble_server import embedding


def _hash_embed(text: str) -> list[float]:
    vector = [0.0] * embedding.EMBEDDING_DIM
    words = text.lower().split()
    if not words:
        return vector

    for word in words:
        digest = hashlib.sha256(word.encode("utf-8")).digest()
        index = int.from_bytes(digest[:4], "big") % embedding.EMBEDDING_DIM
        sign = 1.0 if digest[4] % 2 == 0 else -1.0
        vector[index] += sign

    norm = math.sqrt(sum(v * v for v in vector))
    if norm == 0:
        return vector
    return [v / norm for v in vector]


class FakeEmbeddingClient:
    """Deterministic, network-free stand-in for `embedding.EmbeddingClient`.
    Records every call so tests can assert on batching/task-type behavior."""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    def embed_batch(self, *, texts: list[str], task_type: str) -> list[list[float]]:
        self.calls.append({"texts": list(texts), "task_type": task_type})
        return [_hash_embed(text) for text in texts]


@pytest.fixture(autouse=True)
def fake_embedding_client(monkeypatch):
    """Replaces `embedding._default_client` for the duration of each test.
    Tests that want to assert on call shape (batching, task type) can accept
    this fixture directly and inspect `.calls`.

    BACKEND-026's `has_configured_embedding_provider` reads `GEMINI_API_KEY`/
    `OPENAI_API_KEY` straight from the environment -- a separate seam from
    `_default_client` above, since `vector_store.py`'s call sites check it
    *before* ever reaching `_default_client`. Every pre-BACKEND-026 test
    assumes a configured provider (real vector search, this fake client), so
    this fixture also plants a fake `OPENAI_API_KEY` to keep that true by
    default -- `OPENAI_API_KEY` specifically, not `GEMINI_API_KEY`, since the
    latter also selects the chat LLM provider (`llm_provider.py`) and several
    existing tests intentionally unset/set it themselves to test *that*
    resolution; `OPENAI_API_KEY` has no such second meaning to collide with.
    Tests exercising the no-key fallback path delenv both themselves."""
    client = FakeEmbeddingClient()
    monkeypatch.setattr(embedding, "_default_client", lambda: client)
    monkeypatch.setenv("OPENAI_API_KEY", "test-openai-key-embedding-provider-configured")
    yield client
