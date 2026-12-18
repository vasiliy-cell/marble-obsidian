# Minimal FastAPI app bootstrap. Real services (Source, AI, RAG, Tool
# Validator, Billing — docs/backend/Backend.md) land in later tasks.
import logging

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from marble_server.ai_router import RETRIEVAL_DEGRADED_HEADER, providers_router
from marble_server.ai_router import router as ai_router
from marble_server.auth import router as auth_router
from marble_server.limits import RequestSizeLimitMiddleware
from marble_server.llm_provider import load_extra_providers
from marble_server.sources_router import router as sources_router
from marble_server.user import router as user_router

# BACKEND-021's third-party extension hook: MARBLE_EXTRA_PROVIDERS, if set,
# registers additional LLM providers once here at import time, before any
# request can resolve one.
load_extra_providers()

# INFRA-013: the plugin runs inside Obsidian's desktop renderer, whose origin
# is always this fixed value. Shared between CORSMiddleware below and
# `unhandled_exception_handler` (see its own comment for why the latter can't
# just rely on CORSMiddleware).
OBSIDIAN_ORIGIN = "app://obsidian.md"

app = FastAPI(title="Marble Server")

# All endpoints are versioned under /api/v1 (docs/backend/API.md).
app.include_router(auth_router, prefix="/api/v1")
app.include_router(user_router, prefix="/api/v1")
app.include_router(sources_router, prefix="/api/v1")
app.include_router(ai_router, prefix="/api/v1")
app.include_router(providers_router, prefix="/api/v1")

# Local dev wiring (INFRA-013): the plugin runs inside Obsidian's desktop
# renderer. allow_methods now includes POST for SEC-001's /auth/register +
# /auth/login and DELETE for API-004's DELETE /sources/:id; further CORS/
# security hardening beyond that is later SEC-*'s concern, not this
# bootstrap task's.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[OBSIDIAN_ORIGIN],
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["*"],
    # BACKEND-026: browsers only expose a small default allowlist of response
    # headers to cross-origin JS (Obsidian's renderer is one) regardless of
    # `allow_headers` above, which governs *request* headers, not response
    # ones -- `RETRIEVAL_DEGRADED_HEADER` needs its own explicit opt-in or
    # `response.headers.get(...)` silently returns null client-side even
    # though the header is really on the wire.
    expose_headers=[RETRIEVAL_DEGRADED_HEADER],
)

# SEC-003: reject oversized request bodies before they reach any handler.
app.add_middleware(RequestSizeLimitMiddleware)

logger = logging.getLogger(__name__)


# Reliability audit finding 2026-09-08: an exception that reaches none of
# ai_router.py's own `except` clauses (or any future endpoint's) previously
# fell through to Starlette's `ServerErrorMiddleware` with no handler at all,
# producing a bare, un-jsoned 500 the plugin's renderer (origin
# OBSIDIAN_ORIGIN) sees as an opaque "Failed to fetch" -- no diagnostic
# content regardless of what actually broke server-side. This is a backstop
# for any unanticipated exception, not a substitute for specific handling
# (ai_router.py's own `EmbeddingError` -> `HTTPException(503, ...)` catch is
# the specific case this same audit added, and -- being an `HTTPException`,
# handled by `ExceptionMiddleware` inside `CORSMiddleware` above -- already
# gets a correct CORS header for free).
#
# This generic `Exception` handler is different: Starlette wires a handler
# registered for the literal `Exception` class into `ServerErrorMiddleware`
# specifically, which Starlette always places as the *unconditional outermost
# layer of the entire app* -- wrapping every `add_middleware` layer above,
# including CORSMiddleware, regardless of registration or `add_middleware`
# order (confirmed empirically: reordering the two `add_middleware` calls
# above made no difference, since neither one is actually where this
# handler's response passes through at all). So a response built here can
# never rely on CORSMiddleware running afterward and must carry the header
# itself.
@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled exception on %s %s", request.method, request.url.path)
    origin = request.headers.get("origin")
    headers = {"Access-Control-Allow-Origin": OBSIDIAN_ORIGIN} if origin == OBSIDIAN_ORIGIN else None
    return JSONResponse(status_code=500, content={"detail": "Internal server error"}, headers=headers)


@app.get("/health")
def health() -> dict[str, str]:
    # "name" (reliability audit 2026-09-08): lets a caller confirm whatever's
    # answering on a given port is actually a Marble server -- e.g. the
    # plugin-managed local-server lifecycle (localServerManager.ts) uses this
    # to detect and reap a stale orphan from a prior session before spawning
    # a fresh one, rather than trusting "something answered /health" alone.
    return {"status": "ok", "name": "marble"}
