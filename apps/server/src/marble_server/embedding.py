"""Embedding: turn chunk text into vectors via whichever embedding-capable
provider is actually configured (`Upload -> Parse -> Normalize -> Chunk ->
Embed -> Store`, `docs/backend/RAG.md`).

Real embeddings from `gemini-embedding-001` (via `google-genai`) or, when no
Gemini key is present, `text-embedding-3-small` (via `openai` -- BACKEND-025).
Retrieval's embedding provider is independent of the chat LLM provider
(`docs/backend/AI.md` "Embedding provider (retrieval) is independent of the
chat LLM provider", project-owner decision 2026-09-07). If neither vendor key
is set at all, `embedding_client_from_env` resolves a third, zero-key tier
instead of raising: a local ONNX model run in-process via `fastembed`
(BACKEND-029, following Obsidian's own Smart Connections plugin precedent --
no network call, no API key, downloaded once and cached under the plugin's
data directory). BACKEND-026's local lexical (token-overlap) fallback still
exists, but only as a *deeper* fallback for when that local model itself
fails to load/run on a given platform (`has_configured_embedding_provider`'s
docstring) -- it is no longer the first-line zero-key behavior. All three
tiers follow `llm_provider.py`'s pattern: `EmbeddingClient` is a thin
duck-typed seam around the real SDK/runtime call, and `_default_client` is
the one place a real client gets built -- lazily, from env, memoized for the
process. This is "bootstrap" in the sense `llm_provider.py`'s BACKEND-014
comment uses the word, just as a lazy singleton rather than a FastAPI
`Depends` threaded through every retrieval call site, since `vector_store.py`'s
existing callers (`sources_router.py`, `retrieval.py`) must not change to
wire one through. Tests never build a real client: `tests/conftest.py`'s
autouse fixture replaces `_default_client` process-wide, so nothing below it
needs network access or a real key.
"""
import math
import os
from typing import Optional, Protocol

from fastembed import TextEmbedding
from google import genai
from google.genai import types as genai_types
from openai import OpenAI

GEMINI_EMBEDDING_MODEL = "gemini-embedding-001"
# gemini-embedding-001's native output is 3072-d; it supports Matryoshka
# truncation to smaller, still-strong sizes. 768 keeps the JSON-column vector
# storage (`models.Embedding.vector`) light for a single-user local-host
# corpus while staying well within the model's recommended truncation sizes.
EMBEDDING_DIM = 768

# BACKEND-025: OpenAI's fallback embedding model when GEMINI_API_KEY is
# unset. Its own `dimensions` param natively truncates/renormalizes to any
# smaller size (same Matryoshka-style trick as Gemini's), so both adapters
# request EMBEDDING_DIM directly from the vendor and no stored-vector
# dimensionality/schema change is needed to support a second provider.
OPENAI_EMBEDDING_MODEL = "text-embedding-3-small"

# BACKEND-029: the zero-key default when neither vendor key is set. The
# project owner's original suggestion (`docs/roadmap/tasks.json`) was
# `intfloat/multilingual-e5-small`, but `fastembed`'s supported-model
# registry does not carry that model at all -- only its much larger sibling
# `intfloat/multilingual-e5-large` (2.24GB, a poor fit for "just works, no
# fuss"). `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` is
# the concrete alternative used instead (acceptance: "or an
# explicitly-justified alternative, if evaluation finds a concrete problem
# with this pairing"): natively supported by fastembed, ~220MB, 384-dim,
# ~50 languages (covers the project owner's own non-English -- Russian --
# vault content), and needs no query/document prefix convention (fastembed's
# own registry metadata: "Prefixes for queries/documents: not necessary"),
# simplifying the adapter below relative to the E5 family. Its own native
# output dimensionality (384) is used as-is -- no Matryoshka-style
# truncation trick exists or is needed for a self-contained local model.
LOCAL_EMBEDDING_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
LOCAL_EMBEDDING_DIM = 384

TASK_TYPE_DOCUMENT = "RETRIEVAL_DOCUMENT"
TASK_TYPE_QUERY = "RETRIEVAL_QUERY"


class EmbeddingError(RuntimeError):
    """Raised when the embedding provider is unreachable, misconfigured, or
    rejects a request. `vector_store.py` lets this propagate as-is;
    HTTP-facing callers (`sources_router.py`) catch it and turn it into a
    clean, provider-message-free client error rather than a leaking 500."""


class EmbeddingClient(Protocol):
    """Duck-typed slice of a real SDK's embedding call (Gemini or OpenAI) this module drives."""

    def embed_batch(self, *, texts: list[str], task_type: str) -> list[list[float]]: ...


class _GeminiEmbeddingSDKClient:
    """Adapts a real, authenticated `google.genai.Client` to `EmbeddingClient`."""

    def __init__(self, client: genai.Client) -> None:
        self._client = client

    def embed_batch(self, *, texts: list[str], task_type: str) -> list[list[float]]:
        try:
            response = self._client.models.embed_content(
                model=GEMINI_EMBEDDING_MODEL,
                contents=texts,
                config=genai_types.EmbedContentConfig(
                    task_type=task_type, output_dimensionality=EMBEDDING_DIM
                ),
            )
        except Exception as exc:
            # The vendor SDK's exception message is not this module's
            # contract to expose to end users -- callers decide what (if
            # anything) is client-visible (`EmbeddingError`'s docstring).
            raise EmbeddingError("embedding provider request failed") from exc
        return [list(embedding.values or []) for embedding in (response.embeddings or [])]


class _OpenAIEmbeddingSDKClient:
    """Adapts a real, authenticated `openai.OpenAI` client to `EmbeddingClient`.

    OpenAI's embeddings API has no Gemini-style `task_type` concept (no
    separate document/query embedding mode), so `task_type` is accepted for
    protocol compatibility and otherwise unused.
    """

    def __init__(self, client: OpenAI) -> None:
        self._client = client

    def embed_batch(self, *, texts: list[str], task_type: str) -> list[list[float]]:
        try:
            response = self._client.embeddings.create(
                model=OPENAI_EMBEDDING_MODEL,
                input=texts,
                dimensions=EMBEDDING_DIM,
            )
        except Exception as exc:
            # The vendor SDK's exception message is not this module's
            # contract to expose to end users -- callers decide what (if
            # anything) is client-visible (`EmbeddingError`'s docstring).
            raise EmbeddingError("embedding provider request failed") from exc
        return [item.embedding for item in response.data]


class _LocalEmbeddingClient:
    """Adapts a real, constructed `fastembed.TextEmbedding` to
    `EmbeddingClient` -- the zero-key default (BACKEND-029). Unlike the
    vendor adapters above, there is no `task_type`-specific call shape to
    make (`LOCAL_EMBEDDING_MODEL`'s own registry metadata: "Prefixes for
    queries/documents: not necessary"), so `task_type` is accepted for
    protocol compatibility only, same as `_OpenAIEmbeddingSDKClient`."""

    def __init__(self, model: TextEmbedding) -> None:
        self._model = model

    def embed_batch(self, *, texts: list[str], task_type: str) -> list[list[float]]:
        try:
            return [vector.tolist() for vector in self._model.embed(texts)]
        except Exception as exc:
            # Same not-this-module's-contract-to-expose rule as the vendor
            # adapters above -- a fastembed/onnxruntime internal error
            # message is not guaranteed safe to show a user verbatim.
            raise EmbeddingError("local embedding model failed") from exc


def build_embedding_client(api_key: str) -> EmbeddingClient:
    """Construct a real, authenticated Gemini embedding client from an API
    key -- the only place in this module that constructs `genai.Client`."""
    return _GeminiEmbeddingSDKClient(genai.Client(api_key=api_key))


def build_openai_embedding_client(api_key: str) -> EmbeddingClient:
    """Construct a real, authenticated OpenAI embedding client from an API
    key -- the only place in this module that constructs `openai.OpenAI`."""
    return _OpenAIEmbeddingSDKClient(OpenAI(api_key=api_key))


def build_local_embedding_client(*, cache_dir: Optional[str] = None) -> EmbeddingClient:
    """Construct the zero-key local ONNX embedding client (`fastembed`,
    BACKEND-029) -- the only place in this module that constructs
    `fastembed.TextEmbedding`. `cache_dir` is where the model's weights are
    downloaded to on first construction and loaded from on every one after
    that (`MARBLE_LOCAL_EMBEDDING_CACHE_DIR`, set by the plugin to a
    directory under its own data directory, `docs/backend/LocalHost.md`) --
    `None` falls back to fastembed's own default cache location (e.g. a
    bare `apps/server` dev checkout with no plugin around it). Construction
    failures (unsupported platform, no network on a genuinely first-ever
    call, a corrupted cache) become `EmbeddingError` like every other
    adapter in this module, so callers never need a fastembed-specific
    except clause."""
    try:
        model = TextEmbedding(model_name=LOCAL_EMBEDDING_MODEL, cache_dir=cache_dir)
    except Exception as exc:
        raise EmbeddingError("local embedding model failed to load") from exc
    return _LocalEmbeddingClient(model)


def has_configured_embedding_provider() -> bool:
    """True if a real *vendor* embedding-capable key (`GEMINI_API_KEY` or
    `OPENAI_API_KEY`) is set -- a cheap, network-free env check with no
    client construction. Since BACKEND-029, the absence of a vendor key no
    longer means "no embeddings at all": `embedding_client_from_env` falls
    back to a zero-key local model instead of raising. This check now
    answers a narrower question -- "is a *paid/vendor* provider configured"
    -- used by `vector_store.py` to decide whether an `EmbeddingError`
    should propagate (a configured-but-failing vendor key is a real error,
    503) or be swallowed into BACKEND-026's local lexical fallback (the
    zero-key local model itself failed to load/run -- degrade, don't fail
    closed, matching the zero-config product promise)."""
    return bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("OPENAI_API_KEY"))


def embedding_client_from_env() -> EmbeddingClient:
    """Resolve an embedding client from whichever embedding-capable key is
    actually configured, in priority order (`docs/backend/AI.md` "Embedding
    provider (retrieval) is independent of the chat LLM provider"):
    `GEMINI_API_KEY` first (unchanged default/highest quality), then
    `OPENAI_API_KEY`, then -- BACKEND-029, replacing the old "raise
    EmbeddingError" behavior -- the zero-key local ONNX model. Real vendor
    keys still win on quality when present; this never raises for "no key
    configured" anymore, only for a local model that itself fails to load
    (still an `EmbeddingError`, handled by callers per
    `has_configured_embedding_provider`'s docstring).
    """
    gemini_key = os.environ.get("GEMINI_API_KEY")
    if gemini_key:
        return build_embedding_client(gemini_key)
    openai_key = os.environ.get("OPENAI_API_KEY")
    if openai_key:
        return build_openai_embedding_client(openai_key)
    return build_local_embedding_client(cache_dir=os.environ.get("MARBLE_LOCAL_EMBEDDING_CACHE_DIR"))


def current_embedding_model_name() -> str:
    """The `Embedding.model` tag `vector_store.py` stores rows under and
    filters `search_chunks`/`list_chunks`/`reembed_stale_chunks` by --
    whichever real model `embedding_client_from_env` would resolve to right
    now (BACKEND-029 generalizes this from a single hardcoded constant to a
    3-way choice). Stored vectors already carry the model that produced
    them, and retrieval already only ever considers rows matching the
    *current* model (`docs/backend/RAG.md`) -- adding a third tier is not a
    new invariant, just a third possible value here, so a provider change
    (adding/removing a vendor key) is still just a "model changed" event
    `reembed_stale_chunks` already knows how to reconcile."""
    if os.environ.get("GEMINI_API_KEY"):
        return GEMINI_EMBEDDING_MODEL
    if os.environ.get("OPENAI_API_KEY"):
        return OPENAI_EMBEDDING_MODEL
    return LOCAL_EMBEDDING_MODEL


_client_singleton: Optional[EmbeddingClient] = None


def _default_client() -> EmbeddingClient:
    """The process-wide default client, built once on first use and reused
    after. Tests replace this function itself (`tests/conftest.py`'s autouse
    fixture) rather than the cache, so no test needs to reason about
    singleton state leaking between runs."""
    global _client_singleton
    if _client_singleton is None:
        _client_singleton = embedding_client_from_env()
    return _client_singleton


def local_model_unavailable() -> bool:
    """True only when no vendor key is configured *and* the zero-key local
    model can't actually be built on this platform/install (BACKEND-029) --
    the one remaining trigger for BACKEND-026's lexical fallback, and the
    one case `ai_router.py`'s `X-Marble-Retrieval-Degraded` header still
    fires for a source-context request. A configured vendor key that fails
    is a different, louder failure mode (`EmbeddingError` -> 503, handled
    separately) -- this only ever answers for the zero-key tier. Reuses
    `_default_client`'s own memoized singleton, so once the local model has
    loaded successfully for this process, this is a free check, not a
    second model load; a genuine failure is retried each call (mirroring
    `_default_client`'s own behavior when `embedding_client_from_env`
    raises), since there is no successful client to memoize."""
    if has_configured_embedding_provider():
        return False
    try:
        _default_client()
        return False
    except EmbeddingError:
        return True


def _normalize(vector: list[float]) -> list[float]:
    norm = math.sqrt(sum(v * v for v in vector))
    if norm == 0:
        return vector
    return [v / norm for v in vector]


def embed_batch(
    texts: list[str],
    *,
    task_type: str = TASK_TYPE_DOCUMENT,
    client: Optional[EmbeddingClient] = None,
) -> list[list[float]]:
    """Embed `texts` in a single provider call (BACKEND-018: chunk embedding
    is batched per source upload, not per chunk). Empty input short-circuits
    without a network call. Vectors come back L2-normalized regardless of
    whether the provider already normalized them, so `cosine_similarity` can
    stay a plain dot product."""
    if not texts:
        return []
    vectors = (client or _default_client()).embed_batch(texts=texts, task_type=task_type)
    return [_normalize(vector) for vector in vectors]


def embed_text(
    text: str,
    *,
    task_type: str = TASK_TYPE_QUERY,
    client: Optional[EmbeddingClient] = None,
) -> list[float]:
    """Embed a single `text` -- default task type is query, matching
    `vector_store.search_chunks`'s use. Signature preserved from the
    pre-BACKEND-018 hashing placeholder (`text -> vector`), with `task_type`/
    `client` as optional keyword-only extensions, so no existing caller needs
    to change."""
    return embed_batch([text], task_type=task_type, client=client)[0]


def cosine_similarity(a: list[float], b: list[float]) -> float:
    """Cosine similarity between two vectors of equal length.

    `embed_text`/`embed_batch` output is L2-normalized, so for vectors they
    produced this is just the dot product.
    """
    return sum(x * y for x, y in zip(a, b))
