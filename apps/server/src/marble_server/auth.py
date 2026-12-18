"""Auth: register/login + JWT (`docs/backend/API.md` "Auth API").

Passwords are hashed with bcrypt — never stored or compared in plaintext
(`docs/storage/Storage.md`: "password hash, never plaintext"). Successful
register/login both issue a Bearer token (`docs/backend/API.md`
"Authentication"); SEC-002 adds the middleware that verifies that token on
protected endpoints.

Project-owner decision 2026-08-23 (docs/backend/Billing.md "Deployment
model"): local-host is the only shipped mode (no company-hosted server) and
requires no login/registration at all -- the user brings their own LLM
key/CLI agent and nobody else's usage needs policing. `MARBLE_REQUIRE_AUTH`
(default unset/false) gates `get_current_user` below between that mode and
the original Bearer-token-required behavior, which a future, additive
company-hosted paid tier (same codebase) would turn back on via that same
env var -- the register/login endpoints, JWT machinery, and `User` table
are untouched either way, only whether they're *required* changes.

SEC-007: /auth/login and /auth/register are unauthenticated (no user id
exists yet), so they get their own hardening --

- Pydantic-level validation on `RegisterRequest` (email format, minimum
  password length) via `field_validator`s, checked manually with
  `model_validate` inside the endpoint rather than as a FastAPI body
  parameter, so a validation failure returns this task's own `400` with a
  generic, non-leaky message instead of FastAPI's default `422` (which
  would echo back exactly which field/rule failed).
- A `SlidingWindowRateLimiter` (`rate_limit.py`) keyed by client identity
  (`request.client.host`) rather than user id, since neither endpoint has a
  user id to key on yet -- see `default_auth_rate_limiter` there.
- Login failure stays a single generic 401 for both wrong-email and
  wrong-password (already true before this task; preserved, not changed) so
  a caller can't use the response to enumerate registered accounts.

No canonical doc pins an exact minimum password length or email-format
grammar, so `MIN_PASSWORD_LENGTH` and `_EMAIL_FORMAT_RE` below are this
task's own scoped defaults (same pattern `rate_limit.py`'s and `limits.py`'s
own docstrings already use for undocumented numeric choices).
"""
from __future__ import annotations

import os
import re
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import bcrypt
import jwt
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from marble_server.db import get_db
from marble_server.models import User
from marble_server.rate_limit import RateLimiter, default_auth_rate_limiter

JWT_ALGORITHM = "HS256"
TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60  # 7 days

MIN_PASSWORD_LENGTH = 8
_EMAIL_FORMAT_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_INVALID_REGISTRATION_DETAIL = "invalid email or password"


class EmailAlreadyRegisteredError(ValueError):
    pass


def jwt_secret() -> str:
    secret = os.environ.get("JWT_SECRET_KEY")
    if not secret:
        raise RuntimeError("JWT_SECRET_KEY is not set")
    return secret


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))


def create_access_token(user_id: int, *, secret: Optional[str] = None) -> tuple[str, int]:
    """Returns (token, expires) where `expires` is a Unix timestamp (seconds),
    matching `docs/backend/API.md`'s `POST /auth/login` response shape."""
    expires_at = datetime.now(timezone.utc) + timedelta(seconds=TOKEN_TTL_SECONDS)
    expires = int(expires_at.timestamp())
    payload = {"sub": str(user_id), "exp": expires}
    token = jwt.encode(payload, secret or jwt_secret(), algorithm=JWT_ALGORITHM)
    return token, expires


def decode_access_token(token: str, *, secret: Optional[str] = None) -> dict[str, Any]:
    """Raises `jwt.InvalidTokenError` (or a subclass) for an invalid/expired token."""
    return jwt.decode(token, secret or jwt_secret(), algorithms=[JWT_ALGORITHM])


def _extract_bearer_token(authorization: Optional[str]) -> Optional[str]:
    """Parses an `Authorization: Bearer <token>` header value.

    Returns `None` for a missing header, wrong scheme, or empty token — all
    of which the caller should treat as unauthenticated.
    """
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return None
    return token


LOCAL_USER_EMAIL = "local@marble.local"


def require_auth() -> bool:
    """See this module's own top comment. Read live (not cached at import)
    so tests can flip `os.environ` per-case, same pattern `billing.py`'s
    `_daily_limit_from_env` established."""
    return os.environ.get("MARBLE_REQUIRE_AUTH", "false").strip().lower() == "true"


def _get_or_create_local_user(session: Session) -> User:
    """The single implicit account local-host mode runs as when
    `require_auth()` is false — no password anyone could log in with (a
    random value, never returned or logged), just a stable row for
    `Source`/`UsageRecord` foreign keys to point at."""
    user = session.scalar(select(User).where(User.email == LOCAL_USER_EMAIL))
    if user is not None:
        return user
    user = User(email=LOCAL_USER_EMAIL, password_hash=hash_password(secrets.token_urlsafe(32)))
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def get_current_user(
    authorization: Optional[str] = Header(default=None),
    session: Session = Depends(get_db),
) -> User:
    """FastAPI dependency. In local-host's default mode (`require_auth()`
    false) every protected endpoint runs as the single auto-provisioned
    local user, no `Authorization` header needed at all. With
    `MARBLE_REQUIRE_AUTH=true` (a future hosted tier), the original
    behavior applies unchanged: `Authorization: Bearer <token>` is required
    (`docs/backend/API.md` "Authentication"), raising HTTP 401 for a
    missing header, malformed scheme, invalid/expired token, or a token
    whose subject no longer maps to a user.
    """
    if not require_auth():
        return _get_or_create_local_user(session)

    token = _extract_bearer_token(authorization)
    if token is None:
        raise HTTPException(status_code=401, detail="missing bearer token")

    try:
        payload = decode_access_token(token)
    except jwt.InvalidTokenError as err:
        raise HTTPException(status_code=401, detail="invalid or expired token") from err

    user = session.get(User, int(payload["sub"]))
    if user is None:
        raise HTTPException(status_code=401, detail="invalid or expired token")
    return user


def register_user(session: Session, *, email: str, password: str) -> User:
    existing = session.scalar(select(User).where(User.email == email))
    if existing is not None:
        raise EmailAlreadyRegisteredError(f"email already registered: {email}")

    user = User(email=email, password_hash=hash_password(password))
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def authenticate_user(session: Session, *, email: str, password: str) -> Optional[User]:
    user = session.scalar(select(User).where(User.email == email))
    if user is None or not verify_password(password, user.password_hash):
        return None
    return user


class RegisterRequest(BaseModel):
    email: str
    password: str

    @field_validator("email")
    @classmethod
    def _validate_email_format(cls, value: str) -> str:
        if not _EMAIL_FORMAT_RE.match(value):
            raise ValueError("invalid email format")
        return value

    @field_validator("password")
    @classmethod
    def _validate_password_length(cls, value: str) -> str:
        if len(value) < MIN_PASSWORD_LENGTH:
            raise ValueError("password too short")
        return value


class RegisterResponse(BaseModel):
    userId: str
    token: str


class LoginRequest(BaseModel):
    email: str
    password: str


class LoginResponse(BaseModel):
    token: str
    expires: int


def get_auth_rate_limiter() -> RateLimiter:
    """FastAPI dependency for the unauthenticated-endpoint `RateLimiter`
    (`rate_limit.py`, SEC-007) -- always the same `default_auth_rate_limiter`
    instance so attempt history accumulates across requests, mirroring
    `ai_router.get_rate_limiter`'s shape. Overridable in tests via
    `app.dependency_overrides`."""
    return default_auth_rate_limiter


def _client_identity(request: Request) -> str:
    """Best-effort caller identity for endpoints reached before a user id
    exists. Keyed on the connecting IP as seen by this process; a deployment
    behind a proxy would need to trust `X-Forwarded-For` instead -- out of
    scope for MVP's single-process deployment (`rate_limit.py`'s own
    single-process scoping note)."""
    return request.client.host if request.client is not None else "unknown"


router = APIRouter(prefix="/auth", tags=["auth"])


def _ensure_hosted_auth_available() -> None:
    """CLIENT-242: local-host's default mode (`require_auth()` false,
    `docs/backend/Billing.md` "Deployment model") has no login/registration
    at all -- `JWT_SECRET_KEY` is never set there, so `create_access_token`'s
    `jwt_secret()` used to raise a bare `RuntimeError`, surfacing as an
    opaque 500 on a default local install. These endpoints only exist for
    the future hosted tier (`MARBLE_REQUIRE_AUTH=true`); in local-host mode
    they fail clean instead, as if never mounted."""
    if not require_auth():
        raise HTTPException(status_code=404, detail="not found")


@router.post(
    "/register",
    response_model=RegisterResponse,
    # API-009: the handler takes a raw `dict` (not `RegisterRequest`) so a
    # validation failure returns this endpoint's own non-leaky `400`
    # (see module docstring) instead of FastAPI's default `422` -- but that
    # means FastAPI can't infer the request schema for `/openapi.json` the
    # normal way. `openapi_extra` documents the real `{email, password}`
    # shape for external callers without changing runtime validation.
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"application/json": {"schema": RegisterRequest.model_json_schema()}},
        }
    },
)
def register(
    body: dict[str, Any],
    request: Request,
    session: Session = Depends(get_db),
    limiter: RateLimiter = Depends(get_auth_rate_limiter),
) -> RegisterResponse:
    _ensure_hosted_auth_available()
    if not limiter.allow(_client_identity(request)):
        raise HTTPException(status_code=429, detail="too many requests, slow down")

    try:
        payload = RegisterRequest.model_validate(body)
    except ValidationError as err:
        raise HTTPException(status_code=400, detail=_INVALID_REGISTRATION_DETAIL) from err

    try:
        user = register_user(session, email=payload.email, password=payload.password)
    except EmailAlreadyRegisteredError as err:
        raise HTTPException(status_code=400, detail="email already registered") from err

    token, _ = create_access_token(user.id)
    return RegisterResponse(userId=str(user.id), token=token)


@router.post("/login", response_model=LoginResponse)
def login(
    body: LoginRequest,
    request: Request,
    session: Session = Depends(get_db),
    limiter: RateLimiter = Depends(get_auth_rate_limiter),
) -> LoginResponse:
    _ensure_hosted_auth_available()
    if not limiter.allow(_client_identity(request)):
        raise HTTPException(status_code=429, detail="too many requests, slow down")

    user = authenticate_user(session, email=body.email, password=body.password)
    if user is None:
        raise HTTPException(status_code=401, detail="invalid email or password")

    token, expires = create_access_token(user.id)
    return LoginResponse(token=token, expires=expires)
