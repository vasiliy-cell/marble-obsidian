"""API-009: the OpenAPI schema FastAPI serves must match `docs/backend/
API.md`'s documented endpoint set, and must describe every documented
endpoint's request/response shape accurately -- not just default to
whatever FastAPI infers from a handler's Python signature (which is wrong
for `/auth/register`'s raw-`dict` body and every `/ai/*` SSE endpoint's
`StreamingResponse` return type, both fixed by this task).

This is a regression guard: silent drift between the two (a new endpoint
added to one but not the other) should fail CI, per this task's acceptance
("drift between the two is itself a finding -- reconcile via the docs
process, not silently").
"""

from __future__ import annotations

import re
from pathlib import Path

from marble_server.app import app

REPO_ROOT = Path(__file__).resolve().parents[3]
API_MD = REPO_ROOT / "docs" / "backend" / "API.md"


_PATH_PARAM_RE = re.compile(r"(:\w+|\{\w+\})")


def _normalize_path(path: str) -> str:
    """Collapses both API.md's `:id` and OpenAPI's `{source_id}` path-param
    styles to a single placeholder so the two can be compared structurally."""
    return _PATH_PARAM_RE.sub("{}", path)


def _documented_endpoints() -> set[tuple[str, str]]:
    """Parses the fenced "Endpoint overview" code block in API.md into a set
    of (METHOD, path) pairs, e.g. {("POST", "/auth/register"), ...}."""
    text = API_MD.read_text()
    block = text.split("## Endpoint overview")[1].split("```")[1]
    endpoints = set()
    for line in block.strip().splitlines():
        if not line.strip():
            continue
        method, path = line.split()[:2]
        endpoints.add((method, _normalize_path(path)))
    return endpoints


def _schema_endpoints() -> set[tuple[str, str]]:
    """Every (METHOD, path) FastAPI actually serves, with the `/api/v1`
    version prefix stripped (API.md documents unversioned paths) and
    `/health` excluded (not part of the documented API surface)."""
    schema = app.openapi()
    endpoints = set()
    for path, methods in schema["paths"].items():
        if path == "/health":
            continue
        assert path.startswith("/api/v1")
        stripped = path[len("/api/v1") :]
        for method in methods:
            if method.upper() in ("GET", "POST", "PUT", "DELETE", "PATCH"):
                endpoints.add((method.upper(), _normalize_path(stripped)))
    return endpoints


def test_openapi_schema_matches_documented_endpoint_set():
    assert _schema_endpoints() == _documented_endpoints()


def test_register_request_body_is_documented_not_opaque():
    """`/auth/register` takes `body: dict[str, Any]` (SEC-007: a manual
    `model_validate` so a bad body returns this endpoint's own non-leaky
    `400` instead of FastAPI's default `422`) -- without `openapi_extra`,
    FastAPI can't infer the real `{email, password}` shape from that
    signature and reports an opaque, schema-less object."""
    body_schema = app.openapi()["paths"]["/api/v1/auth/register"]["post"]["requestBody"]["content"][
        "application/json"
    ]["schema"]
    assert set(body_schema["required"]) == {"email", "password"}


def test_generation_endpoints_document_sse_content_type():
    """`/ai/generate`, `/ai/chat`, `/ai/explain` all respond
    `text/event-stream` (`StreamingResponse`), never `application/json` --
    FastAPI's default inference reports an empty JSON body for a return type
    it doesn't recognize, which is misleading for an external client."""
    schema = app.openapi()
    for path in ("/ai/generate", "/ai/chat", "/ai/explain"):
        responses = schema["paths"][f"/api/v1{path}"]["post"]["responses"]
        assert "text/event-stream" in responses["200"]["content"], path


def test_billing_endpoints_are_not_falsely_documented_as_live():
    """`docs/backend/Billing.md` always described `GET /billing`/`POST
    /billing/webhook` as endpoints that "may exist as stubs ... but carry no
    real logic in MVP" -- no stub was ever added. API.md's endpoint overview
    must not list them as if they were live (API-009 found and fixed this
    drift; this guards against it silently coming back)."""
    assert ("GET", "/billing") not in _documented_endpoints()
    assert ("POST", "/billing/webhook") not in _documented_endpoints()
