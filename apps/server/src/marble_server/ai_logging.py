"""Structured request logging for the AI Service (`docs/backend/Backend.md`,
"Logging"): "Every request records: request ID, model, latency, token usage,
retries, failures. Sensitive user content is never logged unnecessarily."

Two entry points cover the two ways a `/ai/generate`/`/ai/chat` request can
end (`ai_router.py`):

- `log_generation_failure` -- the LLM Provider call itself raised, before any
  SSE event was ever yielded (e.g. a vendor API error). Only the exception's
  *type name* is logged, never `str(exc)`, since a vendor SDK error can embed
  the prompt it failed on.
- `log_request_stream` -- wraps the SSE event iterator
  (`streaming.stream_generation`/`stream_reply`) and emits one line once it
  is exhausted, deriving retries/failures/status from event *types* only
  (`warning` -> retry, AI-003; `error` -> failure; `done.payload.partial` ->
  status) -- event *payloads* (tool call content, chat text) are never read.

Both funnel into `_emit`, which logs exactly the fields Backend.md lists and
nothing else -- no prompt, no tool-call payload, no chat text.
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from collections.abc import Iterator
from typing import Callable, Optional, Union

logger = logging.getLogger("marble_server.ai")


def new_request_id() -> str:
    return uuid.uuid4().hex


def _emit(
    *,
    request_id: str,
    endpoint: str,
    model: str,
    latency_ms: float,
    tokens: int,
    retries: int,
    failures: int,
    status: str,
    error: Optional[str] = None,
) -> None:
    fields = {
        "request_id": request_id,
        "endpoint": endpoint,
        "model": model,
        "latency_ms": latency_ms,
        "tokens": tokens,
        "retries": retries,
        "failures": failures,
        "status": status,
    }
    if error is not None:
        fields["error"] = error
    logger.info(json.dumps(fields))


def log_generation_failure(
    *, request_id: str, endpoint: str, model: str, start: float, exc: Exception
) -> None:
    _emit(
        request_id=request_id,
        endpoint=endpoint,
        model=model,
        latency_ms=round((time.monotonic() - start) * 1000, 2),
        tokens=0,
        retries=0,
        failures=1,
        status="failure",
        error=type(exc).__name__,
    )


def log_request_stream(
    events: Iterator[dict],
    *,
    request_id: str,
    endpoint: str,
    model: str,
    start: float,
    tokens: Union[int, Callable[[], int]] = 0,
) -> Iterator[dict]:
    """Yield every event in `events` unchanged, then emit one structured log
    line for the whole request (`docs/backend/Backend.md`, "Logging").

    `chat()`'s LLM Provider call is a lazy generator (`generation.py`'s
    `_build_prompt`/`generate_reply` doc comment) -- a vendor error can
    surface mid-iteration here rather than before this function is ever
    called, unlike `generate()`'s synchronous `generate_tool_calls`. Either
    way, exactly one log line is emitted: on a mid-stream exception it is
    `status="failure"` (via `except`) instead of the normal end-of-stream
    line (via `else`), never both.

    `tokens` may be a zero-arg callable instead of a plain int (BACKEND-016):
    real per-request usage — including every retry regeneration inference —
    is only fully known once `events` is completely drained (`ai_router.py`
    reads `provider.usage()` here), so a callable lets the caller defer that
    read to the point of emission, below, rather than snapshotting it early."""
    retries = 0
    failures = 0
    partial = False

    try:
        for event in events:
            event_type = event.get("type")
            if event_type == "warning":
                retries += 1
            elif event_type == "error":
                failures += 1
            elif event_type == "done":
                partial = bool((event.get("payload") or {}).get("partial"))
            yield event
    except Exception as exc:
        _emit(
            request_id=request_id,
            endpoint=endpoint,
            model=model,
            latency_ms=round((time.monotonic() - start) * 1000, 2),
            tokens=tokens() if callable(tokens) else tokens,
            retries=retries,
            failures=failures + 1,
            status="failure",
            error=type(exc).__name__,
        )
        raise
    else:
        _emit(
            request_id=request_id,
            endpoint=endpoint,
            model=model,
            latency_ms=round((time.monotonic() - start) * 1000, 2),
            tokens=tokens() if callable(tokens) else tokens,
            retries=retries,
            failures=failures,
            status="partial" if partial else "success",
        )
