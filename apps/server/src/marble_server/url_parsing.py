"""URL source parsing: download a URL and extract article text
(`docs/backend/RAG.md`'s per-type parsing step, "URL: HTML extraction ->
article text").

Kept separate from `parsing.py`'s `parse_source` because URL parsing takes a
URL and performs the download itself, rather than transforming
already-provided content the way TEXT/MARKDOWN normalization does.
"""
import http.client
import ipaddress
import socket
import urllib.request
from html.parser import HTMLParser
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request

from marble_server.limits import MAX_FETCH_RESPONSE_BYTES

_FETCH_TIMEOUT_SECONDS = 10
_FETCH_USER_AGENT = "MarbleBot/1.0 (+source ingestion)"

# Tags whose text is never part of the article: boilerplate chrome
# (nav/header/footer/aside/form) and non-visible content (script/style).
_SKIP_TAGS = frozenset(
    {"script", "style", "noscript", "template", "nav", "header", "footer", "aside", "form"}
)
# Block-level tags mark paragraph boundaries in the extracted text.
_BLOCK_TAGS = frozenset(
    {
        "p", "div", "article", "section", "li", "br", "tr",
        "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre",
    }
)
_ARTICLE_TAG = "article"


class _HTMLTextExtractor(HTMLParser):
    """Collects visible text from HTML, dropping boilerplate chrome and
    preferring the contents of an `<article>` tag when one is present."""

    def __init__(self) -> None:
        super().__init__()
        self._skip_depth = 0
        self._article_depth = 0
        self._body_buffer: list[str] = []
        self._body_lines: list[str] = []
        self._article_buffer: list[str] = []
        self._article_lines: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in _SKIP_TAGS:
            self._skip_depth += 1
        elif tag == _ARTICLE_TAG:
            self._article_depth += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIP_TAGS and self._skip_depth > 0:
            self._skip_depth -= 1
        if tag == _ARTICLE_TAG and self._article_depth > 0:
            self._article_depth -= 1
        if tag in _BLOCK_TAGS:
            self._flush_body()
            self._flush_article()

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        text = " ".join(data.split())
        if not text:
            return
        self._body_buffer.append(text)
        if self._article_depth:
            self._article_buffer.append(text)

    def _flush_body(self) -> None:
        if self._body_buffer:
            self._body_lines.append(" ".join(self._body_buffer))
            self._body_buffer = []

    def _flush_article(self) -> None:
        if self._article_buffer:
            self._article_lines.append(" ".join(self._article_buffer))
            self._article_buffer = []

    def get_text(self) -> str:
        self._flush_body()
        self._flush_article()
        lines = self._article_lines if self._article_lines else self._body_lines
        return "\n\n".join(lines)


def extract_article_text(html: str) -> str:
    """Extracts clean article text from an HTML document: drops
    script/style/nav/header/footer/aside/form chrome, prefers an `<article>`
    tag's contents when present, and falls back to the full page body
    otherwise."""
    extractor = _HTMLTextExtractor()
    extractor.feed(html)
    extractor.close()
    return extractor.get_text().strip()


def fetch_url(url: str) -> str:
    """Downloads `url` and returns the response body decoded to text.

    Only http/https are accepted; anything else (file://, ftp://, ...) is
    rejected outright rather than handed to the opener. Every connection made
    to actually fetch `url` -- for its own host, and for any redirect target
    it follows -- goes through `_ValidatedHTTPConnection`/
    `_ValidatedHTTPSConnection` (SEC-006), which validate the resolved
    address via `_validated_create_connection` before ever connecting: this
    is the enforcement point that closes both the DNS-rebinding TOCTOU gap
    and the redirect-based SSRF bypass, independent of whatever
    `is_public_url`'s own, earlier check saw.
    """
    if not url.lower().startswith(("http://", "https://")):
        raise ValueError(f"fetch_url only supports http(s) URLs, got {url!r}")

    request = Request(url, headers={"User-Agent": _FETCH_USER_AGENT})
    try:
        with _opener.open(request, timeout=_FETCH_TIMEOUT_SECONDS) as response:
            # Read one byte past the cap rather than the whole body, so an
            # unbounded/streamed response never gets fully pulled into memory
            # before we notice it's too large.
            raw_bytes = response.read(MAX_FETCH_RESPONSE_BYTES + 1)
            charset = response.headers.get_content_charset() or "utf-8"
    except URLError as exc:
        raise ValueError(f"failed to fetch {url!r}: {exc}") from exc

    if len(raw_bytes) > MAX_FETCH_RESPONSE_BYTES:
        raise ValueError(
            f"response from {url!r} exceeds maximum allowed size of "
            f"{MAX_FETCH_RESPONSE_BYTES} bytes"
        )

    return raw_bytes.decode(charset, errors="replace")


def parse_url_source(url: str) -> str:
    """Full URL parsing step: download the page, then extract its clean
    article text."""
    return extract_article_text(fetch_url(url))


def _is_public_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str.split("%", 1)[0])
    except ValueError:
        # Unparseable address (e.g. a zone-scoped literal) — fail closed.
        return False
    return not (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


class _SSRFBlocked(OSError):
    """Raised by `_validated_create_connection` when a hostname resolves to
    a private/loopback/link-local/etc. address.

    Subclasses `OSError` because that's what `http.client`'s `connect()`
    lets propagate out of `_create_connection`, and `urllib.request` in turn
    catches any `OSError` raised while connecting and re-raises it as a
    `URLError` -- so this surfaces to `fetch_url` through its existing
    `except URLError` handling with no extra branch needed.
    """


def _validated_create_connection(address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None):
    """Drop-in replacement for `socket.create_connection`, installed as each
    connection's own `_create_connection` (SEC-006).

    Resolves `address`'s host exactly once via `getaddrinfo`, rejects the
    connection outright unless every resolved address is public (reusing
    `_is_public_ip`, the same check `is_public_url` uses), and then connects
    directly to one of *those already-validated* addresses. No second,
    independent resolution ever happens, so there is no TOCTOU window for a
    DNS-rebinding attacker to answer differently between "validate" and
    "connect".

    Because `http.client.HTTPConnection.connect()` calls this for every new
    connection it opens -- including the connection `urllib`'s redirect
    handling opens for a redirect target -- a redirect to a private address
    is rejected the same way, with no separate check needed.

    Unlike SEC-005's `_dns_rebinding_guard`, this never touches any
    process-global state (no monkey-patching `socket.getaddrinfo`):
    validation and connection are entirely local to this call, so concurrent,
    unrelated fetches or connections on other threads are never affected and
    there is no restore-vs-still-in-flight race.
    """
    host, port = address
    try:
        resolved = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise _SSRFBlocked(f"{host!r} could not be resolved: {exc}") from exc

    if not resolved or not all(_is_public_ip(info[4][0]) for info in resolved):
        raise _SSRFBlocked(f"{host!r} resolves to a non-public address")

    errors: list[OSError] = []
    for family, socktype, proto, _canonname, sockaddr in resolved:
        sock = None
        try:
            sock = socket.socket(family, socktype, proto)
            if timeout is not socket._GLOBAL_DEFAULT_TIMEOUT:
                sock.settimeout(timeout)
            if source_address:
                sock.bind(source_address)
            sock.connect(sockaddr)
            return sock
        except OSError as exc:
            errors.append(exc)
            if sock is not None:
                sock.close()
    raise errors[0]


class _ValidatedHTTPConnection(http.client.HTTPConnection):
    """`HTTPConnection` whose socket creation always goes through
    `_validated_create_connection` instead of the raw `socket.create_
    connection`, so every connection this makes -- including ones opened to
    follow a redirect -- is SSRF-validated (SEC-006)."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self._create_connection = _validated_create_connection


class _ValidatedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPS counterpart of `_ValidatedHTTPConnection`. Only socket creation
    is intercepted -- `HTTPSConnection.connect()`'s own TLS/SNI handling,
    which wraps whatever socket `_create_connection` returns, is
    untouched."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self._create_connection = _validated_create_connection


class _ValidatedHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_ValidatedHTTPConnection, req)


class _ValidatedHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(
            _ValidatedHTTPSConnection,
            req,
            context=self._context,
            check_hostname=self._check_hostname,
        )


# Module-level opener so every `fetch_url` call reuses the same validated
# handlers rather than rebuilding them per request.
_opener = urllib.request.build_opener(_ValidatedHTTPHandler, _ValidatedHTTPSHandler)


def is_public_url(url: str) -> bool:
    """Fail-fast SSRF check for the client-facing `/sources/url` endpoint
    (this module's other functions are also used server-side elsewhere with
    URLs the server itself trusts, so the check lives here as an opt-in
    helper rather than inside `fetch_url`).

    Resolves the URL's hostname and rejects it unless every resolved address
    is public — otherwise a client could point this server-side fetch at
    internal infrastructure (e.g. `169.254.169.254`, `127.0.0.1`, a private
    VPC address). This is a convenience check only, giving a clear 400
    before any fetch is attempted: the actual, TOCTOU-proof enforcement
    happens inside `fetch_url` itself via `_validated_create_connection`,
    which also covers redirect targets this function never sees.
    """
    if not url.lower().startswith(("http://", "https://")):
        return False

    hostname = urlsplit(url).hostname
    if not hostname:
        return False

    try:
        resolved = socket.getaddrinfo(hostname, None)
    except socket.gaierror:
        return False
    if not resolved:
        return False

    return all(_is_public_ip(addr_info[4][0]) for addr_info in resolved)
