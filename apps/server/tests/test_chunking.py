import pytest

from marble_server.chunking import Chunk, chunk_text


def test_empty_text_produces_no_chunks():
    assert chunk_text("") == []
    assert chunk_text("   \n\n  ") == []


def test_short_text_produces_a_single_chunk_at_index_zero():
    chunks = chunk_text("one paragraph of a few words")
    assert chunks == [Chunk(index=0, text="one paragraph of a few words")]


def test_chunk_order_is_preserved_via_index():
    paragraphs = [f"paragraph {i} " + "word " * 300 for i in range(5)]
    text = "\n\n".join(paragraphs)

    chunks = chunk_text(text, chunk_size=100)

    assert len(chunks) > 1
    assert [c.index for c in chunks] == list(range(len(chunks)))


def test_paragraphs_are_packed_together_under_the_size_limit():
    text = "short one\n\nshort two\n\nshort three"
    chunks = chunk_text(text, chunk_size=100)
    assert len(chunks) == 1
    assert chunks[0].text == text


def test_paragraph_exceeding_chunk_size_is_split_by_word_count():
    words = ["word"] * 250
    text = " ".join(words)

    chunks = chunk_text(text, chunk_size=100)

    assert [c.index for c in chunks] == [0, 1, 2]
    assert sum(len(c.text.split()) for c in chunks) == 250


def test_no_content_is_lost_across_chunks():
    paragraphs = [f"p{i}: " + "word " * 40 for i in range(10)]
    text = "\n\n".join(paragraphs)

    chunks = chunk_text(text, chunk_size=50)
    rejoined_words = sum((c.text.split() for c in chunks), [])
    original_words = sum((p.split() for p in paragraphs), [])

    assert rejoined_words == original_words


def test_invalid_chunk_size_raises():
    with pytest.raises(ValueError):
        chunk_text("some text", chunk_size=0)
