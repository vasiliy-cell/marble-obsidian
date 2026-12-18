from pathlib import Path

import jwt
import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from marble_server.app import app
from marble_server.auth import create_access_token, get_auth_rate_limiter
from marble_server.db import get_db
from marble_server.rate_limit import SlidingWindowRateLimiter

SERVER_ROOT = Path(__file__).resolve().parents[1]
SECRET = "test-secret"


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


@pytest.fixture
def session_factory(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'user_test.db'}"
    _migrate(db_url, monkeypatch)
    monkeypatch.setenv("JWT_SECRET_KEY", SECRET)
    # This module exercises real per-user Bearer-token auth (distinct
    # registered users, rejecting missing/invalid tokens) -- exactly the
    # hosted-tier shape `MARBLE_REQUIRE_AUTH=true` selects (docs/backend/
    # Billing.md "Deployment model"). Local-host's own default (no auth
    # required, single auto-provisioned local user) has its own coverage in
    # test_local_host_auth.py.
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
    # SEC-007's burst limiter on /auth/register (used by this file's
    # `_register` helper) is a process-wide singleton -- override it so the
    # many `_register` calls across this module's tests don't trip each
    # other's window.
    generous_auth_limiter = SlidingWindowRateLimiter(max_requests=1000, window_seconds=60.0)
    app.dependency_overrides[get_auth_rate_limiter] = lambda: generous_auth_limiter
    yield TestClient(app)
    app.dependency_overrides.pop(get_db, None)
    app.dependency_overrides.pop(get_auth_rate_limiter, None)


def _register(client, email="user@example.com", password="s3cret!!") -> str:
    response = client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password},
    )
    assert response.status_code == 200
    return response.json()["token"]


def test_get_user_rejects_missing_token(client):
    _register(client)
    response = client.get("/api/v1/user")
    assert response.status_code == 401


def test_get_user_rejects_malformed_authorization_header(client):
    _register(client)
    response = client.get("/api/v1/user", headers={"Authorization": "not-bearer-scheme"})
    assert response.status_code == 401


def test_get_user_rejects_invalid_token(client):
    _register(client)
    response = client.get(
        "/api/v1/user", headers={"Authorization": "Bearer not-a-real-token"}
    )
    assert response.status_code == 401


def test_get_user_rejects_expired_token(client):
    _register(client)
    expired = jwt.encode({"sub": "1", "exp": 0}, SECRET, algorithm="HS256")
    response = client.get(
        "/api/v1/user", headers={"Authorization": f"Bearer {expired}"}
    )
    assert response.status_code == 401


def test_get_user_rejects_token_for_deleted_user(client):
    _register(client)
    token, _ = create_access_token(999999)
    response = client.get("/api/v1/user", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 401


def test_get_user_returns_profile_for_valid_token(client):
    token = _register(client, email="valid@example.com")
    response = client.get("/api/v1/user", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200
    body = response.json()
    assert body["email"] == "valid@example.com"
    assert "userId" in body
