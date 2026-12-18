import json
import logging

import pytest

from marble_server.ai_logging import log_generation_failure, log_request_stream, new_request_id


def _record_fields(caplog) -> list[dict]:
    return [json.loads(record.message) for record in caplog.records]


def test_new_request_id_returns_a_unique_string_each_call():
    a = new_request_id()
    b = new_request_id()
    assert isinstance(a, str) and a
    assert a != b


def test_log_request_stream_yields_every_event_unchanged():
    events = [{"type": "connected", "payload": {}}, {"type": "done", "payload": {"partial": False}}]

    with_logging = list(
        log_request_stream(iter(events), request_id="r1", endpoint="/ai/generate", model="fake", start=0.0)
    )

    assert with_logging == events


def test_log_request_stream_logs_required_fields_on_success(caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    events = [{"type": "connected", "payload": {}}, {"type": "done", "payload": {"partial": False}}]

    list(
        log_request_stream(
            iter(events), request_id="req-1", endpoint="/ai/generate", model="fake", start=0.0, tokens=42
        )
    )

    fields = _record_fields(caplog)
    assert len(fields) == 1
    entry = fields[0]
    assert entry["request_id"] == "req-1"
    assert entry["endpoint"] == "/ai/generate"
    assert entry["model"] == "fake"
    assert entry["tokens"] == 42
    assert entry["retries"] == 0
    assert entry["failures"] == 0
    assert entry["status"] == "success"
    assert isinstance(entry["latency_ms"], (int, float))
    assert "error" not in entry


def test_log_request_stream_accepts_a_lazy_callable_for_tokens(caplog):
    """BACKEND-016: real usage is only fully known once the stream is
    drained (e.g. after retry regenerations run), so `tokens` may be a
    zero-arg callable read at emission time instead of a value snapshotted
    before the stream starts."""
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    events = [{"type": "connected", "payload": {}}, {"type": "done", "payload": {"partial": False}}]
    calls = []

    def _tokens():
        calls.append(1)
        return 77

    list(
        log_request_stream(
            iter(events),
            request_id="req-lazy",
            endpoint="/ai/generate",
            model="fake",
            start=0.0,
            tokens=_tokens,
        )
    )

    entry = _record_fields(caplog)[0]
    assert entry["tokens"] == 77
    # evaluated exactly once, after the stream is drained (not before).
    assert len(calls) == 1


def test_log_request_stream_evaluates_lazy_tokens_on_mid_stream_exception_too(caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")

    def _boom():
        yield {"type": "connected", "payload": {}}
        raise ValueError("boom")

    with pytest.raises(ValueError):
        list(
            log_request_stream(
                _boom(),
                request_id="req-lazy-2",
                endpoint="/ai/chat",
                model="fake",
                start=0.0,
                tokens=lambda: 5,
            )
        )

    entry = _record_fields(caplog)[0]
    assert entry["tokens"] == 5
    assert entry["status"] == "failure"


def test_log_request_stream_counts_warnings_as_retries_and_marks_partial(caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    events = [
        {"type": "connected", "payload": {}},
        {"type": "warning", "payload": {"message": "retrying"}},
        {"type": "warning", "payload": {"message": "retrying again"}},
        {"type": "error", "payload": {"message": "still failed"}},
        {"type": "done", "payload": {"partial": True}},
    ]

    list(
        log_request_stream(iter(events), request_id="req-2", endpoint="/ai/generate", model="fake", start=0.0)
    )

    entry = _record_fields(caplog)[0]
    assert entry["retries"] == 2
    assert entry["failures"] == 1
    assert entry["status"] == "partial"


def test_log_request_stream_never_logs_event_payload_content(caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")
    events = [
        {"type": "connected", "payload": {}},
        {
            "type": "tool_call",
            "payload": {"id": "tmp_1", "type": "create_card", "payload": {"front": "SECRET"}},
        },
        {"type": "text_delta", "payload": {"text": "the user's private message"}},
        {"type": "done", "payload": {"partial": False}},
    ]

    list(log_request_stream(iter(events), request_id="req-3", endpoint="/ai/chat", model="fake", start=0.0))

    logged_text = caplog.records[0].message
    assert "SECRET" not in logged_text
    assert "private message" not in logged_text


def test_log_request_stream_logs_failure_and_reraises_on_mid_stream_exception(caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")

    def _boom():
        yield {"type": "connected", "payload": {}}
        raise ValueError("vendor error containing the prompt")

    with pytest.raises(ValueError):
        list(log_request_stream(_boom(), request_id="req-4", endpoint="/ai/chat", model="fake", start=0.0))

    entry = _record_fields(caplog)[0]
    assert entry["status"] == "failure"
    assert entry["failures"] == 1
    assert entry["error"] == "ValueError"
    assert "vendor error containing the prompt" not in caplog.records[0].message


def test_log_generation_failure_logs_required_fields_without_exception_message(caplog):
    caplog.set_level(logging.INFO, logger="marble_server.ai")

    log_generation_failure(
        request_id="req-5",
        endpoint="/ai/generate",
        model="fake",
        start=0.0,
        exc=RuntimeError("contains a user prompt fragment"),
    )

    entry = _record_fields(caplog)[0]
    assert entry["request_id"] == "req-5"
    assert entry["endpoint"] == "/ai/generate"
    assert entry["model"] == "fake"
    assert entry["tokens"] == 0
    assert entry["retries"] == 0
    assert entry["failures"] == 1
    assert entry["status"] == "failure"
    assert entry["error"] == "RuntimeError"
    assert "contains a user prompt fragment" not in caplog.records[0].message
