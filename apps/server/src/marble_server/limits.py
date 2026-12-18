"""Request/upload size limits (`docs/backend/Backend.md` "Security": "The
backend validates ... request size, uploaded file size, and supported file
types. Never trust client input.").

No canonical doc pins exact byte thresholds, so the numbers below are this
task's own defaults — generous enough for any real Source/Canvas payload
(`context_builder.FULL_SNAPSHOT_MAX_CARDS_DEFAULT` caps Canvas snapshots at
40 cards well before these limits matter) while still rejecting the
unbounded-payload case the doc calls out.
"""
from __future__ import annotations

from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

# Generic ceiling on any request body, enforced for every route via
# RequestSizeLimitMiddleware below.
MAX_REQUEST_BODY_BYTES = 10 * 1024 * 1024  # 10 MiB

# Max size of a single TEXT/MARKDOWN source's `content` field
# (`sources_router.upload_source`) — smaller than the generic request cap
# since a single document should never need the full request envelope.
MAX_UPLOAD_CONTENT_BYTES = 5 * 1024 * 1024  # 5 MiB

# Max bytes read from an external URL fetch (`url_parsing.fetch_url`) — this
# downloads attacker-influenced remote content (the client picks the URL),
# so the response body is capped the same way an uploaded file would be.
MAX_FETCH_RESPONSE_BYTES = 5 * 1024 * 1024  # 5 MiB

_TOO_LARGE_DETAIL = "request body exceeds maximum allowed size"


class RequestSizeLimitMiddleware(BaseHTTPMiddleware):
    """Rejects any request whose body exceeds `max_bytes` with 413.

    Checks `Content-Length` first (fast path, no body read needed). If that
    header is absent or understated, falls back to streaming the body in
    chunks and aborting as soon as the running total crosses the cap — so a
    request can never smuggle an oversized body past a missing/wrong
    `Content-Length`, and memory use is bounded to ~`max_bytes` even for a
    body that never stops sending.
    """

    def __init__(self, app, max_bytes: int = MAX_REQUEST_BODY_BYTES) -> None:
        super().__init__(app)
        self.max_bytes = max_bytes

    async def dispatch(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) > self.max_bytes:
                    return _too_large_response()
            except ValueError:
                pass

        chunks: list[bytes] = []
        total = 0
        async for chunk in request.stream():
            total += len(chunk)
            if total > self.max_bytes:
                return _too_large_response()
            chunks.append(chunk)

        # Starlette's BaseHTTPMiddleware replays the body to downstream
        # handlers from this exact private cache attribute (see
        # `_CachedRequest.wrapped_receive` in starlette.middleware.base) once
        # `request.stream()`/`request.body()` has been consumed here — this
        # is the documented way to "give back" an already-read body.
        request._body = b"".join(chunks)  # noqa: SLF001 - Starlette's own re-inject idiom
        return await call_next(request)


def _too_large_response() -> JSONResponse:
    return JSONResponse({"detail": _TOO_LARGE_DETAIL}, status_code=413)
