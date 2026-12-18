from pathlib import Path

import jwt
import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from marble_server.app import app
from marble_server.auth import (
    EmailAlreadyRegisteredError,
    authenticate_user,
    create_access_token,
    get_auth_rate_limiter,
    hash_password,
    register_user,
    verify_password,
)
from marble_server.db import get_db
from marble_server.rate_limit import SlidingWindowRateLimiter

SERVER_ROOT = Path(__file__).resolve().parents[1]
SECRET = "test-secret"


class _FakeClock:
    """Same shape as `test_rate_limit.py`'s -- injectable clock so a test
    can advance time without a real `sleep()` to prove a rate-limit window
    resets."""

    def __init__(self, start: float = 0.0):
        self._now = start

    def __call__(self) -> float:
        return self._now

    def advance(self, seconds: float) -> None:
        self._now += seconds


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


@pytest.fixture
def session_factory(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'auth_test.db'}"
    _migrate(db_url, monkeypatch)
    monkeypatch.setenv("JWT_SECRET_KEY", SECRET)
    # CLIENT-242: /auth/register and /auth/login are hosted-tier-only
    # machinery (local-host's default has no login/registration at all,
    # `docs/backend/Billing.md` "Deployment model") -- this whole file
    # exercises that machinery directly, so it opts into the hosted shape
    # explicitly, same pattern test_user.py/test_sources_router.py/
    # test_ai_router.py already established.
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "true")
    engine = sa.create_engine(db_url)
    return sessionmaker(bind=engine)


@pytest.fixture
def client(session_factory):
    def override_get_db():
        session = session_factory()
        try:
            yield session
        finally:
            session.close()

    app.dependency_overrides[get_db] = override_get_db
    # SEC-007's burst rate limiter (`rate_limit.default_auth_rate_limiter`)
    # is a process-wide singleton keyed by client identity -- without this
    # override, every test in this module would share request history (the
    # TestClient always presents the same client identity), and unrelated
    # tests running within the same burst window would trip each other's
    # limit. Tests that actually want to exercise the limiter override it
    # again themselves, mirroring `test_ai_router.py`'s identical pattern
    # for `get_rate_limiter`.
    generous_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: generous_limiter
    yield TestClient(app)
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_auth_rate_limiter, None)


# -- password hashing --------------------------------------------------


def test_hash_password_never_stores_plaintext():
    hashed = hash_password("correct horse battery staple")
    assert hashed != "correct horse battery staple"
    assert verify_password("correct horse battery staple", hashed)
    assert not verify_password("wrong password", hashed)


def test_register_user_persists_hashed_password(session_factory):
    with session_factory() as session:
        user = register_user(session, email="a@example.com", password="hunter2")

    assert user.password_hash != "hunter2"
    assert verify_password("hunter2", user.password_hash)


def test_register_user_rejects_duplicate_email(session_factory):
    with session_factory() as session:
        register_user(session, email="dupe@example.com", password="pw1")
        with pytest.raises(EmailAlreadyRegisteredError):
            register_user(session, email="dupe@example.com", password="pw2")


def test_authenticate_user_rejects_wrong_password(session_factory):
    with session_factory() as session:
        register_user(session, email="b@example.com", password="right-pw")
        assert authenticate_user(session, email="b@example.com", password="wrong-pw") is None
        assert authenticate_user(session, email="nobody@example.com", password="right-pw") is None
        user = authenticate_user(session, email="b@example.com", password="right-pw")
        assert user is not None
        assert user.email == "b@example.com"


# -- JWT -----------------------------------------------------------------


def test_create_access_token_encodes_user_id_and_expiry(monkeypatch):
    monkeypatch.setenv("JWT_SECRET_KEY", SECRET)
    token, expires = create_access_token(42)

    payload = jwt.decode(token, SECRET, algorithms=["HS256"])
    assert payload["sub"] == "42"
    assert payload["exp"] == expires


# -- HTTP endpoints --------------------------------------------------------


def test_register_endpoint_returns_token(client):
    response = client.post(
        "/api/v1/auth/register",
        json={"email": "new@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 200
    body = response.json()
    assert "userId" in body
    assert "token" in body
    jwt.decode(body["token"], SECRET, algorithms=["HS256"])  # doesn't raise


def test_register_endpoint_rejects_duplicate_email(client):
    payload = {"email": "taken@example.com", "password": "s3cret!!"}
    first = client.post("/api/v1/auth/register", json=payload)
    assert first.status_code == 200

    second = client.post("/api/v1/auth/register", json=payload)
    assert second.status_code == 400


def test_login_endpoint_returns_token_and_expiry(client):
    client.post(
        "/api/v1/auth/register",
        json={"email": "login@example.com", "password": "s3cret!!"},
    )

    response = client.post(
        "/api/v1/auth/login",
        json={"email": "login@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 200
    body = response.json()
    decoded = jwt.decode(body["token"], SECRET, algorithms=["HS256"])
    assert decoded["exp"] == body["expires"]


def test_login_endpoint_rejects_wrong_password(client):
    client.post(
        "/api/v1/auth/register",
        json={"email": "wrongpw@example.com", "password": "s3cret!!"},
    )

    response = client.post(
        "/api/v1/auth/login",
        json={"email": "wrongpw@example.com", "password": "not-it"},
    )
    assert response.status_code == 401


def test_login_endpoint_rejects_unknown_email(client):
    response = client.post(
        "/api/v1/auth/login",
        json={"email": "ghost@example.com", "password": "whatever"},
    )
    assert response.status_code == 401


def test_login_endpoint_gives_identical_response_for_wrong_email_and_password(client):
    # SEC-007 acceptance: a caller must not be able to tell "this account
    # doesn't exist" from "this account exists but the password is wrong" --
    # both status code AND body must match, or the body itself would leak
    # what the status code alone doesn't.
    client.post(
        "/api/v1/auth/register",
        json={"email": "enumeration@example.com", "password": "s3cret!!"},
    )

    wrong_password = client.post(
        "/api/v1/auth/login",
        json={"email": "enumeration@example.com", "password": "not-it"},
    )
    unknown_email = client.post(
        "/api/v1/auth/login",
        json={"email": "ghost2@example.com", "password": "whatever"},
    )

    assert wrong_password.status_code == unknown_email.status_code == 401
    assert wrong_password.json() == unknown_email.json()


# -- SEC-007: input validation --------------------------------------------


def test_register_endpoint_rejects_invalid_email_format(client):
    response = client.post(
        "/api/v1/auth/register",
        json={"email": "not-an-email", "password": "s3cret!!"},
    )
    assert response.status_code == 400
    # non-leaky: no echo of the field/rule that failed, e.g. no "email"
    # substring or a repeat of the submitted value in the response.
    assert response.json() == {"detail": "invalid email or password"}


def test_register_endpoint_rejects_short_password(client):
    response = client.post(
        "/api/v1/auth/register",
        json={"email": "shortpw@example.com", "password": "short1"},
    )
    assert response.status_code == 400
    assert response.json() == {"detail": "invalid email or password"}


def test_register_endpoint_short_password_is_never_persisted(client, session_factory):
    client.post(
        "/api/v1/auth/register",
        json={"email": "shortpw2@example.com", "password": "short1"},
    )

    with session_factory() as session:
        assert authenticate_user(session, email="shortpw2@example.com", password="short1") is None


# -- SEC-007: burst throttling ---------------------------------------------


def test_register_endpoint_returns_429_past_burst_threshold(client):
    burst_limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: burst_limiter

    responses = [
        client.post(
            "/api/v1/auth/register",
            json={"email": f"burst{i}@example.com", "password": "s3cret!!"},
        )
        for i in range(3)
    ]

    assert [r.status_code for r in responses] == [200, 200, 429]


def test_login_endpoint_returns_429_past_burst_threshold(client):
    client.post(
        "/api/v1/auth/register",
        json={"email": "burstlogin@example.com", "password": "s3cret!!"},
    )
    burst_limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: burst_limiter

    responses = [
        client.post(
            "/api/v1/auth/login",
            json={"email": "burstlogin@example.com", "password": "wrong"},
        )
        for _ in range(3)
    ]

    assert [r.status_code for r in responses] == [401, 401, 429]


def test_login_endpoint_burst_window_resets_after_it_elapses(client):
    clock = _FakeClock()
    burst_limiter = SlidingWindowRateLimiter(max_requests=2, window_seconds=60.0, clock=clock)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: burst_limiter
    client.post(
        "/api/v1/auth/register",
        json={"email": "resetwindow@example.com", "password": "s3cret!!"},
    )
    # the register call above already spent one slot of the same
    # client-identity-keyed window, so two more login attempts trips it.
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"email": "resetwindow@example.com", "password": "s3cret!!"},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"email": "resetwindow@example.com", "password": "s3cret!!"},
        ).status_code
        == 429
    )

    clock.advance(60.1)

    response = client.post(
        "/api/v1/auth/login",
        json={"email": "resetwindow@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 200
