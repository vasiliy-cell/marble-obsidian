import pytest

from marble_server.parsing import parse_source


def test_text_produces_normalized_plain_text():
    raw = "line one\r\nline two\r\nline three"
    assert parse_source("TEXT", raw) == "line one\nline two\nline three"


def test_markdown_preserves_structure():
    raw = "# Heading\r\n\r\n- item one\r\n- item two\r\n\r\n```python\r\ncode\r\n```\r\n"
    expected = "# Heading\n\n- item one\n- item two\n\n```python\ncode\n```\n"
    assert parse_source("MARKDOWN", raw) == expected


def test_markdown_syntax_is_not_stripped():
    raw = "**bold** and *italic* and `code` and [link](https://example.com)"
    assert parse_source("MARKDOWN", raw) == raw


@pytest.mark.parametrize("source_type", ["URL", "PDF"])
def test_unsupported_types_raise(source_type):
    with pytest.raises(ValueError):
        parse_source(source_type, "content")
