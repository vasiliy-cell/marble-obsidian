"""Local-host's default deployment mode (project-owner decision 2026-08-23,
docs/backend/Billing.md "Deployment model"): no login/registration and no
usage gate when `MARBLE_REQUIRE_AUTH` is unset/false. The hosted-tier shape
(`MARBLE_REQUIRE_AUTH=true` -- real per-user Bearer auth, real daily usage
gate) keeps its own full coverage in test_user.py/test_ai_router.py/
test_sources_router.py, which now opt into that flag explicitly.
"""
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from marble_server.ai_router import get_usage_gate
from marble_server.app import app
from marble_server.auth import LOCAL_USER_EMAIL, get_auth_rate_limiter, require_auth
from marble_server.billing import DailyCounterUsageGate, UnlimitedUsageGate
from marble_server.db import get_db
from marble_server.rate_limit import SlidingWindowRateLimiter

SERVER_ROOT = Path(__file__).resolve().parents[1]


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


@pytest.fixture
def session_factory(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'local_host_auth_test.db'}"
    _migrate(db_url, monkeypatch)
    monkeypatch.setenv("JWT_SECRET_KEY", "test-secret")
    # The point of this module: MARBLE_REQUIRE_AUTH is deliberately left
    # unset, exercising local-host's actual shipped default.
    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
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
    generous_auth_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: generous_auth_limiter
    yield TestClient(app)
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_auth_rate_limiter, None)


def test_require_auth_defaults_to_false(monkeypatch):
    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    assert require_auth() is False


def test_require_auth_true_only_for_the_literal_string_true(monkeypatch):
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "true")
    assert require_auth() is True
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "TRUE")
    assert require_auth() is True
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "false")
    assert require_auth() is False
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "")
    assert require_auth() is False


def test_get_user_succeeds_with_no_authorization_header(client):
    response = client.get("/api/v1/user")
    assert response.status_code == 200
    assert response.json()["email"] == LOCAL_USER_EMAIL


def test_get_user_succeeds_with_a_garbage_authorization_header(client):
    """No token is required, so an old/garbage stored token from before this
    mode was on (or from a hosted-tier session) must not be treated as an
    error either -- the header is simply ignored."""
    response = client.get("/api/v1/user", headers={"Authorization": "Bearer not-a-real-token"})
    assert response.status_code == 200
    assert response.json()["email"] == LOCAL_USER_EMAIL


def test_repeated_requests_share_the_same_auto_provisioned_local_user(client):
    first = client.get("/api/v1/user").json()["userId"]
    second = client.get("/api/v1/user").json()["userId"]
    assert first == second


def test_auth_register_returns_clean_404_without_jwt_secret_in_local_host_mode(client, monkeypatch):
    """The actual shipped default (`docs/backend/LocalHost.md` "Automatic"):
    JWT_SECRET_KEY is never set at all. Before CLIENT-242 this reached
    `create_access_token`'s `jwt_secret()`, which raised a bare
    `RuntimeError` -- an opaque 500 on a default local install. Now it's a
    clean 404, as if the route doesn't exist in this mode."""
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    response = client.post(
        "/api/v1/auth/register",
        json={"email": "nope@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 404


def test_auth_login_returns_clean_404_without_jwt_secret_in_local_host_mode(client, monkeypatch):
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    response = client.post(
        "/api/v1/auth/login",
        json={"email": "nope@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 404


def test_auth_register_still_404s_even_with_a_jwt_secret_set_in_local_host_mode(client):
    """Not a side-effect of the missing key specifically -- the whole
    hosted-tier login/registration surface is inert in local-host mode
    (`require_auth()` false) regardless of whether JWT_SECRET_KEY happens to
    be set (this fixture's `session_factory` always sets one)."""
    response = client.post(
        "/api/v1/auth/register",
        json={"email": "nope@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 404


def test_auth_register_still_works_when_hosted_auth_is_required(client, monkeypatch):
    """The other half of CLIENT-242's acceptance: the hosted-auth path
    (`MARBLE_REQUIRE_AUTH=true`) must be completely unaffected by the
    local-host guard above."""
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "true")
    response = client.post(
        "/api/v1/auth/register",
        json={"email": "hosted@example.com", "password": "s3cret!!"},
    )
    assert response.status_code == 200


def test_get_usage_gate_returns_unlimited_gate_by_default(monkeypatch):
    monkeypatch.delenv("MARBLE_REQUIRE_AUTH", raising=False)
    assert isinstance(get_usage_gate(), UnlimitedUsageGate)


def test_get_usage_gate_returns_daily_counter_gate_when_auth_required(monkeypatch):
    monkeypatch.setenv("MARBLE_REQUIRE_AUTH", "true")
    assert isinstance(get_usage_gate(), DailyCounterUsageGate)


def test_unlimited_usage_gate_always_allows_and_never_records(session_factory):
    session = session_factory()
    gate = UnlimitedUsageGate()
    try:
        for _ in range(5):
            assert gate.can_execute(session, user_id=1) is True
        gate.record_usage(session, user_id=1, meta={"model": "x", "tokens": 100})
        from marble_server.models import UsageRecord

        assert session.query(UsageRecord).count() == 0
    finally:
        session.close()
