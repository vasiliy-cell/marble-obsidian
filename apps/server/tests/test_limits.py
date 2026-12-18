from fastapi import FastAPI
from fastapi.testclient import TestClient

from marble_server.limits import RequestSizeLimitMiddleware


def _make_app(max_bytes: int) -> FastAPI:
    test_app = FastAPI()
    test_app.add_middleware(RequestSizeLimitMiddleware, max_bytes=max_bytes)

    @test_app.post("/echo")
    def echo(payload: dict) -> dict:
        return payload

    return test_app


def test_request_within_limit_passes_through():
    client = TestClient(_make_app(max_bytes=1024))

    response = client.post("/echo", json={"value": "small"})

    assert response.status_code == 200
    assert response.json() == {"value": "small"}


def test_request_over_content_length_limit_rejected_with_413():
    client = TestClient(_make_app(max_bytes=10))

    response = client.post("/echo", json={"value": "this body is way over ten bytes"})

    assert response.status_code == 413
    assert "exceeds maximum allowed size" in response.json()["detail"]


def test_request_with_no_content_length_header_still_rejected():
    # A body streamed without a Content-Length header must not bypass the
    # cap — the middleware's streaming fallback has to catch it too.
    client = TestClient(_make_app(max_bytes=10))

    def body_stream():
        yield b"0123456789"
        yield b"this pushes the running total well past the cap"

    response = client.post("/echo", content=body_stream())

    assert response.status_code == 413
    assert "exceeds maximum allowed size" in response.json()["detail"]
