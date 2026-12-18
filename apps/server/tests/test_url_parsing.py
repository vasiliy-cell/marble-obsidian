import io
import socket
import threading
from unittest.mock import MagicMock, patch
from urllib.error import URLError

import pytest

from marble_server import url_parsing
from marble_server.limits import MAX_FETCH_RESPONSE_BYTES
from marble_server.url_parsing import (
    extract_article_text,
    fetch_url,
    is_public_url,
    parse_url_source,
)


def test_extract_article_text_prefers_article_tag_content():
    html = """
    <html>
      <head><title>Example</title></head>
      <body>
        <nav><a href="/">Home</a> <a href="/about">About</a></nav>
        <header><h1>Site Header</h1></header>
        <article>
          <h1>How Article Extraction Works</h1>
          <p>This is the first paragraph of the article.</p>
          <p>This is the second paragraph, with more detail.</p>
        </article>
        <footer>Copyright 2026 Example Inc.</footer>
      </body>
    </html>
    """

    text = extract_article_text(html)

    assert "How Article Extraction Works" in text
    assert "This is the first paragraph of the article." in text
    assert "This is the second paragraph, with more detail." in text
    assert "Home" not in text
    assert "About" not in text
    assert "Site Header" not in text
    assert "Copyright 2026 Example Inc." not in text


def test_extract_article_text_falls_back_to_body_when_no_article_tag():
    html = """
    <html>
      <body>
        <nav>Menu</nav>
        <div class="content">
          <p>Main page content lives here.</p>
        </div>
        <footer>Footer text</footer>
      </body>
    </html>
    """

    text = extract_article_text(html)

    assert "Main page content lives here." in text
    assert "Menu" not in text
    assert "Footer text" not in text


def test_extract_article_text_strips_script_and_style():
    html = """
    <html>
      <head><style>body { color: red; }</style></head>
      <body>
        <script>console.log("tracking pixel fired");</script>
        <article><p>Visible article text.</p></article>
      </body>
    </html>
    """

    text = extract_article_text(html)

    assert "Visible article text." in text
    assert "color: red" not in text
    assert "tracking pixel fired" not in text


def test_extract_article_text_preserves_paragraph_breaks():
    html = "<article><p>Paragraph one.</p><p>Paragraph two.</p></article>"

    text = extract_article_text(html)

    assert text == "Paragraph one.\n\nParagraph two."


def test_extract_article_text_collapses_internal_whitespace():
    html = "<article><p>Words   with\n\nweird    spacing.</p></article>"

    assert extract_article_text(html) == "Words with weird spacing."


def test_fetch_url_rejects_non_http_schemes():
    with pytest.raises(ValueError):
        fetch_url("file:///etc/passwd")

    with pytest.raises(ValueError):
        fetch_url("ftp://example.com/page")


@patch("marble_server.url_parsing._opener.open")
def test_fetch_url_decodes_response_using_declared_charset(mock_open):
    response = MagicMock()
    response.read.return_value = "café".encode("latin-1")
    response.headers.get_content_charset.return_value = "latin-1"
    response.__enter__.return_value = response
    mock_open.return_value = response

    result = fetch_url("https://example.com/article")

    assert result == "café"
    request = mock_open.call_args.args[0]
    assert request.full_url == "https://example.com/article"
    assert request.headers.get("User-agent")


@patch("marble_server.url_parsing._opener.open")
def test_fetch_url_defaults_to_utf8_when_no_charset_declared(mock_open):
    response = MagicMock()
    response.read.return_value = b"hello"
    response.headers.get_content_charset.return_value = None
    response.__enter__.return_value = response
    mock_open.return_value = response

    assert fetch_url("https://example.com") == "hello"


@patch("marble_server.url_parsing._opener.open")
def test_fetch_url_rejects_response_over_max_size(mock_open):
    response = MagicMock()
    response.read.return_value = b"a" * (MAX_FETCH_RESPONSE_BYTES + 1)
    response.headers.get_content_charset.return_value = "utf-8"
    response.__enter__.return_value = response
    mock_open.return_value = response

    with pytest.raises(ValueError, match="exceeds maximum allowed size"):
        fetch_url("https://example.com/huge-page")


@patch("marble_server.url_parsing._opener.open")
def test_fetch_url_accepts_response_at_exactly_max_size(mock_open):
    response = MagicMock()
    response.read.return_value = b"a" * MAX_FETCH_RESPONSE_BYTES
    response.headers.get_content_charset.return_value = "utf-8"
    response.__enter__.return_value = response
    mock_open.return_value = response

    result = fetch_url("https://example.com/max-size-page")

    assert len(result) == MAX_FETCH_RESPONSE_BYTES


@patch("marble_server.url_parsing._opener.open")
def test_fetch_url_wraps_network_errors(mock_open):
    mock_open.side_effect = URLError("name resolution failed")

    with pytest.raises(ValueError):
        fetch_url("https://does-not-exist.invalid")


@patch("marble_server.url_parsing.fetch_url")
def test_parse_url_source_downloads_then_extracts_article_text(mock_fetch_url):
    mock_fetch_url.return_value = "<article><p>Clean article text.</p></article>"

    result = parse_url_source("https://example.com/article")

    mock_fetch_url.assert_called_once_with("https://example.com/article")
    assert result == "Clean article text."


def _addrinfo(*ips):
    return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 443)) for ip in ips]


def test_is_public_url_rejects_non_http_schemes():
    assert is_public_url("file:///etc/passwd") is False
    assert is_public_url("ftp://example.com/page") is False


def test_is_public_url_rejects_url_with_no_hostname():
    assert is_public_url("https://") is False


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_is_public_url_true_for_public_address(mock_getaddrinfo):
    mock_getaddrinfo.return_value = _addrinfo("93.184.216.34")

    assert is_public_url("https://example.com/article") is True
    mock_getaddrinfo.assert_called_once_with("example.com", None)


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_is_public_url_false_for_loopback_address(mock_getaddrinfo):
    mock_getaddrinfo.return_value = _addrinfo("127.0.0.1")

    assert is_public_url("https://localhost/admin") is False


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_is_public_url_false_for_private_address(mock_getaddrinfo):
    mock_getaddrinfo.return_value = _addrinfo("10.0.5.2")

    assert is_public_url("https://internal.example/admin") is False


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_is_public_url_false_for_link_local_metadata_address(mock_getaddrinfo):
    # 169.254.169.254 is the AWS/GCP/Azure cloud-metadata endpoint — a classic
    # SSRF target.
    mock_getaddrinfo.return_value = _addrinfo("169.254.169.254")

    assert is_public_url("https://metadata.internal/") is False


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_is_public_url_false_if_any_resolved_address_is_private(mock_getaddrinfo):
    mock_getaddrinfo.return_value = _addrinfo("93.184.216.34", "10.0.0.1")

    assert is_public_url("https://example.com/article") is False


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_is_public_url_false_when_dns_resolution_fails(mock_getaddrinfo):
    mock_getaddrinfo.side_effect = socket.gaierror("name resolution failed")

    assert is_public_url("https://does-not-exist.invalid") is False


# SEC-006: DNS-rebinding TOCTOU + redirect-based SSRF, closed by
# `_validated_create_connection`, installed as each connection's own
# `_create_connection` (an `http.client.HTTPConnection`/`HTTPSConnection`
# per-instance attribute) instead of SEC-005's process-global monkey-patch of
# `socket.getaddrinfo`. It resolves a host once, validates every resolved
# address is public, and connects directly to one of those addresses -- no
# second, independent resolution, so no TOCTOU window -- and it runs again
# for every redirect hop since urllib opens a brand new connection for each.


class _FakeSocket:
    """Stand-in for a connected `socket.socket` good enough for
    `http.client` to read a canned HTTP response from -- lets tests drive a
    real `urllib`/`http.client` request/redirect flow without touching the
    network."""

    def __init__(self, response_bytes: bytes) -> None:
        self._response = io.BytesIO(response_bytes)

    def makefile(self, *_args, **_kwargs):
        return self._response

    def connect(self, _sockaddr) -> None:
        pass

    def sendall(self, _data) -> None:
        pass

    def send(self, data) -> int:
        return len(data)

    def settimeout(self, *_args, **_kwargs) -> None:
        pass

    def setsockopt(self, *_args, **_kwargs) -> None:
        pass

    def close(self) -> None:
        pass


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_validated_create_connection_rejects_private_address(mock_getaddrinfo):
    mock_getaddrinfo.return_value = _addrinfo("169.254.169.254")

    with pytest.raises(OSError):
        url_parsing._validated_create_connection(("metadata.internal", 80), 10, None)


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_validated_create_connection_rejects_when_resolution_fails(mock_getaddrinfo):
    mock_getaddrinfo.side_effect = socket.gaierror("name resolution failed")

    with pytest.raises(OSError):
        url_parsing._validated_create_connection(("does-not-exist.invalid", 80), 10, None)


@patch("marble_server.url_parsing.socket.socket")
@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_validated_create_connection_connects_to_the_resolved_address_without_reresolving(
    mock_getaddrinfo, mock_socket_cls
):
    mock_getaddrinfo.return_value = _addrinfo("93.184.216.34")
    fake_sock = MagicMock()
    mock_socket_cls.return_value = fake_sock

    sock = url_parsing._validated_create_connection(("example.com", 443), 10, None)

    assert sock is fake_sock
    mock_getaddrinfo.assert_called_once_with("example.com", 443, 0, socket.SOCK_STREAM)
    fake_sock.connect.assert_called_once_with(("93.184.216.34", 443))


@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_fetch_url_rejects_when_actual_connect_resolution_is_private(mock_getaddrinfo):
    # Simulates the full DNS-rebinding scenario end-to-end: is_public_url
    # would have seen a public address (not called here -- this is
    # fetch_url's own, independent enforcement), but the resolution that
    # actually happens when the connection is opened answers private/
    # link-local (169.254.169.254, the cloud-metadata endpoint). fetch_url
    # must refuse rather than connect, and must never touch the network to
    # do so (no other mocking of the socket/HTTP layer is needed here).
    mock_getaddrinfo.return_value = _addrinfo("169.254.169.254")

    with pytest.raises(ValueError):
        fetch_url("https://attacker-controlled.example/data")

    mock_getaddrinfo.assert_called()


@patch("marble_server.url_parsing.socket.socket")
@patch("marble_server.url_parsing.socket.getaddrinfo")
def test_fetch_url_rejects_redirect_to_private_address(mock_getaddrinfo, mock_socket_cls):
    # public.example resolves publicly and its (single, canned) response is
    # a 302 redirect to a second host that resolves privately. The redirect
    # target must be validated exactly like the original URL -- fetch_url
    # must refuse rather than ever connect to it.
    def fake_getaddrinfo(host, port, *_args, **_kwargs):
        if host == "public.example":
            return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("169.254.169.254", port))]

    mock_getaddrinfo.side_effect = fake_getaddrinfo
    mock_socket_cls.return_value = _FakeSocket(
        b"HTTP/1.1 302 Found\r\n"
        b"Location: http://internal.example/secret\r\n"
        b"Content-Length: 0\r\n\r\n"
    )

    with pytest.raises(ValueError):
        fetch_url("http://public.example/start")

    # Only the first (public) connection is ever attempted -- the redirect
    # target is rejected before a socket for it is created.
    mock_socket_cls.assert_called_once()


def test_fetch_url_does_not_block_unrelated_concurrent_getaddrinfo_calls():
    """Regression test for SEC-006: the old `_dns_rebinding_guard` reassigned
    process-global `socket.getaddrinfo` for the duration of a fetch, so an
    unrelated, concurrent resolution on another thread (e.g. a DB connection
    resolving 'localhost') was intercepted by the same guard and could be
    falsely blocked, or race with its restore. The fix validates only inside
    `_validated_create_connection`, touching no global state, so a
    concurrent unrelated call must complete immediately, unaffected."""
    entered = threading.Event()
    release = threading.Event()
    unrelated_result = {}
    fetch_result = {}

    def fake_getaddrinfo(host, *_args, **_kwargs):
        if host == "blocked.example":
            entered.set()
            release.wait(timeout=5)
            return _addrinfo("169.254.169.254")
        return _addrinfo("127.0.0.1")

    with patch("marble_server.url_parsing.socket.getaddrinfo", side_effect=fake_getaddrinfo):

        def run_blocked_fetch():
            try:
                fetch_url("http://blocked.example/data")
            except ValueError as exc:
                fetch_result["error"] = exc

        fetch_thread = threading.Thread(target=run_blocked_fetch)
        fetch_thread.start()
        assert entered.wait(timeout=5)

        # While the fetch above is still stuck mid-resolution, an unrelated
        # concurrent resolution for a different host must complete
        # immediately, without being blocked or delayed by it.
        unrelated_done = threading.Event()

        def run_unrelated_call():
            unrelated_result["addrinfo"] = socket.getaddrinfo("localhost", None)
            unrelated_done.set()

        unrelated_thread = threading.Thread(target=run_unrelated_call)
        unrelated_thread.start()
        assert unrelated_done.wait(timeout=5)
        assert unrelated_result["addrinfo"] == _addrinfo("127.0.0.1")

        release.set()
        fetch_thread.join(timeout=5)

    assert "error" in fetch_result
