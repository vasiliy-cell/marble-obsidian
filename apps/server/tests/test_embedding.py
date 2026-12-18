import math

import pytest

from marble_server import embedding
from marble_server.embedding import (
    EMBEDDING_DIM,
    GEMINI_EMBEDDING_MODEL,
    LOCAL_EMBEDDING_MODEL,
    OPENAI_EMBEDDING_MODEL,
    TASK_TYPE_DOCUMENT,
    TASK_TYPE_QUERY,
    EmbeddingError,
    _GeminiEmbeddingSDKClient,
    _LocalEmbeddingClient,
    _OpenAIEmbeddingSDKClient,
    cosine_similarity,
    current_embedding_model_name,
    embed_batch,
    embed_text,
    embedding_client_from_env,
    has_configured_embedding_provider,
    local_model_unavailable,
)


def test_embedding_model_is_the_real_gemini_model():
    assert GEMINI_EMBEDDING_MODEL == "gemini-embedding-001"


def test_embed_text_is_deterministic():
    a = embed_text("The quick brown fox jumps over the lazy dog.")
    b = embed_text("The quick brown fox jumps over the lazy dog.")
    assert a == b


def test_embed_text_has_expected_dimension():
    vector = embed_text("some source text")
    assert len(vector) == EMBEDDING_DIM


def test_embed_text_is_unit_normalized():
    vector = embed_text("photosynthesis converts light energy into chemical energy")
    norm = math.sqrt(sum(v * v for v in vector))
    assert math.isclose(norm, 1.0, abs_tol=1e-9)


def test_embed_text_defaults_to_query_task_type(fake_embedding_client):
    embed_text("a search query")
    assert fake_embedding_client.calls == [{"texts": ["a search query"], "task_type": TASK_TYPE_QUERY}]


def test_embed_batch_defaults_to_document_task_type(fake_embedding_client):
    embed_batch(["chunk one", "chunk two"])
    assert fake_embedding_client.calls == [
        {"texts": ["chunk one", "chunk two"], "task_type": TASK_TYPE_DOCUMENT}
    ]


def test_embed_batch_is_a_single_call_for_multiple_texts(fake_embedding_client):
    embed_batch(["a", "b", "c"])
    assert len(fake_embedding_client.calls) == 1
    assert fake_embedding_client.calls[0]["texts"] == ["a", "b", "c"]


def test_embed_batch_of_empty_list_makes_no_provider_call(fake_embedding_client):
    assert embed_batch([]) == []
    assert fake_embedding_client.calls == []


def test_similar_text_scores_higher_than_dissimilar_text():
    query = embed_text("cats and dogs are common household pets")
    similar = embed_text("dogs and cats are popular pets kept at home")
    dissimilar = embed_text("stock market volatility affects interest rates")

    assert cosine_similarity(query, similar) > cosine_similarity(query, dissimilar)


def test_identical_text_scores_highest_possible_similarity():
    vector = embed_text("neural networks learn representations from data")
    assert math.isclose(cosine_similarity(vector, vector), 1.0, abs_tol=1e-9)


def test_embedding_client_from_env_falls_back_to_local_model_when_neither_key_set(monkeypatch):
    """BACKEND-029: this used to raise `EmbeddingError` -- now it resolves
    the zero-key local model instead, never failing closed just because no
    vendor key is configured."""
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(
        embedding, "build_local_embedding_client", lambda **kwargs: "local-client"
    )
    assert embedding_client_from_env() == "local-client"


def test_embedding_client_from_env_passes_the_configured_cache_dir_to_the_local_client(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setenv("MARBLE_LOCAL_EMBEDDING_CACHE_DIR", "/plugin-data/embedding-cache")
    captured = {}
    monkeypatch.setattr(
        embedding,
        "build_local_embedding_client",
        lambda **kwargs: captured.update(kwargs) or "local-client",
    )
    embedding_client_from_env()
    assert captured == {"cache_dir": "/plugin-data/embedding-cache"}


def test_has_configured_embedding_provider_false_when_neither_key_set(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert has_configured_embedding_provider() is False


@pytest.mark.parametrize(
    "gemini_key,openai_key",
    [("gemini-key", None), (None, "openai-key"), ("gemini-key", "openai-key")],
)
def test_has_configured_embedding_provider_true_when_either_key_set(monkeypatch, gemini_key, openai_key):
    if gemini_key:
        monkeypatch.setenv("GEMINI_API_KEY", gemini_key)
    else:
        monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    if openai_key:
        monkeypatch.setenv("OPENAI_API_KEY", openai_key)
    else:
        monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert has_configured_embedding_provider() is True


def test_gemini_sdk_client_wraps_vendor_failure_without_leaking_its_message():
    class _ExplodingModels:
        def embed_content(self, **kwargs):
            raise RuntimeError("vendor said: invalid api key sk-secret-123")

    class _ExplodingSDKClient:
        models = _ExplodingModels()

    client = _GeminiEmbeddingSDKClient(_ExplodingSDKClient())
    with pytest.raises(EmbeddingError) as exc_info:
        client.embed_batch(texts=["chunk text"], task_type=TASK_TYPE_DOCUMENT)
    assert "sk-secret-123" not in str(exc_info.value)


# --- BACKEND-025: OpenAI as a second embedding-capable provider ---


class _FakeOpenAIEmbeddingData:
    def __init__(self, embedding):
        self.embedding = embedding


class _FakeOpenAIEmbeddingResponse:
    def __init__(self, vectors):
        self.data = [_FakeOpenAIEmbeddingData(v) for v in vectors]


class _FakeOpenAIEmbeddings:
    def __init__(self):
        self.calls = []

    def create(self, *, model, input, dimensions):
        self.calls.append({"model": model, "input": input, "dimensions": dimensions})
        return _FakeOpenAIEmbeddingResponse([[0.1, 0.2, 0.3] for _ in input])


class _FakeOpenAISDKClient:
    def __init__(self):
        self.embeddings = _FakeOpenAIEmbeddings()


def test_openai_sdk_client_calls_expected_model_and_dimension():
    sdk_client = _FakeOpenAISDKClient()
    client = _OpenAIEmbeddingSDKClient(sdk_client)
    vectors = client.embed_batch(texts=["a", "b"], task_type=TASK_TYPE_DOCUMENT)
    assert len(vectors) == 2
    assert sdk_client.embeddings.calls == [
        {"model": OPENAI_EMBEDDING_MODEL, "input": ["a", "b"], "dimensions": EMBEDDING_DIM}
    ]


def test_openai_sdk_client_wraps_vendor_failure_without_leaking_its_message():
    class _ExplodingEmbeddings:
        def create(self, **kwargs):
            raise RuntimeError("vendor said: invalid api key sk-secret-456")

    class _ExplodingSDKClient:
        embeddings = _ExplodingEmbeddings()

    client = _OpenAIEmbeddingSDKClient(_ExplodingSDKClient())
    with pytest.raises(EmbeddingError) as exc_info:
        client.embed_batch(texts=["chunk text"], task_type=TASK_TYPE_DOCUMENT)
    assert "sk-secret-456" not in str(exc_info.value)


def test_embedding_client_from_env_prefers_gemini_when_both_keys_set(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-key")
    monkeypatch.setenv("OPENAI_API_KEY", "openai-key")
    monkeypatch.setattr(
        embedding, "build_embedding_client", lambda api_key: "gemini-client"
    )
    monkeypatch.setattr(
        embedding, "build_openai_embedding_client", lambda api_key: "openai-client"
    )
    assert embedding_client_from_env() == "gemini-client"


def test_embedding_client_from_env_uses_gemini_alone(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-key")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(
        embedding, "build_embedding_client", lambda api_key: "gemini-client"
    )
    assert embedding_client_from_env() == "gemini-client"


def test_embedding_client_from_env_falls_back_to_openai_alone(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "openai-key")
    monkeypatch.setattr(
        embedding, "build_openai_embedding_client", lambda api_key: "openai-client"
    )
    assert embedding_client_from_env() == "openai-client"


# --- BACKEND-029: zero-key local embedding model (fastembed) ---


class _FakeFastembedVector:
    """Stand-in for a `numpy.ndarray` row `fastembed.TextEmbedding.embed`
    yields -- only `.tolist()` is ever called on it."""

    def __init__(self, values):
        self._values = values

    def tolist(self):
        return self._values


class _FakeTextEmbeddingModel:
    def __init__(self):
        self.calls = []

    def embed(self, texts):
        self.calls.append(list(texts))
        return [_FakeFastembedVector([0.1, 0.2, 0.3]) for _ in texts]


def test_local_embedding_client_wraps_fastembed_output_as_plain_lists():
    model = _FakeTextEmbeddingModel()
    client = _LocalEmbeddingClient(model)
    vectors = client.embed_batch(texts=["a", "b"], task_type=TASK_TYPE_DOCUMENT)
    assert vectors == [[0.1, 0.2, 0.3], [0.1, 0.2, 0.3]]
    assert model.calls == [["a", "b"]]


def test_local_embedding_client_wraps_fastembed_failure_without_leaking_its_message():
    class _ExplodingModel:
        def embed(self, texts):
            raise RuntimeError("onnxruntime: some internal, potentially sensitive detail")

    client = _LocalEmbeddingClient(_ExplodingModel())
    with pytest.raises(EmbeddingError) as exc_info:
        client.embed_batch(texts=["chunk text"], task_type=TASK_TYPE_DOCUMENT)
    assert "onnxruntime" not in str(exc_info.value)


def test_build_local_embedding_client_constructs_fastembed_with_configured_model_and_cache_dir(monkeypatch):
    captured = {}

    def _fake_text_embedding(*, model_name, cache_dir):
        captured["model_name"] = model_name
        captured["cache_dir"] = cache_dir
        return _FakeTextEmbeddingModel()

    monkeypatch.setattr(embedding, "TextEmbedding", _fake_text_embedding)
    client = embedding.build_local_embedding_client(cache_dir="/plugin-data/embedding-cache")
    assert isinstance(client, _LocalEmbeddingClient)
    assert captured == {"model_name": LOCAL_EMBEDDING_MODEL, "cache_dir": "/plugin-data/embedding-cache"}


def test_build_local_embedding_client_wraps_construction_failure_as_embedding_error(monkeypatch):
    def _raise(*, model_name, cache_dir):
        raise RuntimeError("unsupported platform")

    monkeypatch.setattr(embedding, "TextEmbedding", _raise)
    with pytest.raises(EmbeddingError):
        embedding.build_local_embedding_client()


def test_current_embedding_model_name_prefers_gemini_then_openai_then_local(monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-key")
    monkeypatch.setenv("OPENAI_API_KEY", "openai-key")
    assert current_embedding_model_name() == GEMINI_EMBEDDING_MODEL

    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    assert current_embedding_model_name() == OPENAI_EMBEDDING_MODEL

    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    assert current_embedding_model_name() == LOCAL_EMBEDDING_MODEL


def test_local_model_unavailable_is_false_when_a_vendor_key_is_configured(monkeypatch):
    """A configured-but-broken vendor key is a different, louder failure
    mode (EmbeddingError -> 503) -- this only ever answers for the zero-key
    tier, so it must not even attempt to build the local model when a vendor
    key is present."""
    monkeypatch.setenv("GEMINI_API_KEY", "gemini-key")

    def _explode():
        raise AssertionError("must not attempt local-model construction when a vendor key is set")

    monkeypatch.setattr(embedding, "_default_client", _explode)
    assert local_model_unavailable() is False


def test_local_model_unavailable_is_false_when_the_local_model_loads(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setattr(embedding, "_default_client", lambda: "local-client")
    assert local_model_unavailable() is False


def test_local_model_unavailable_is_true_when_the_local_model_fails_to_load(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)

    def _raise():
        raise EmbeddingError("local embedding model failed to load")

    monkeypatch.setattr(embedding, "_default_client", _raise)
    assert local_model_unavailable() is True
