import sys
from pathlib import Path

import pytest
import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient

import marble_server.db as db_module
from marble_server.app import app

SERVER_ROOT = Path(__file__).resolve().parents[1]


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


@pytest.fixture(autouse=True)
def _reset_engine_cache():
    """Every other test file drives `get_db` only via `app.dependency_overrides`,
    so it never touches this module's cache. This file calls the real
    `get_db`/`get_engine` directly, so it must reset the process-wide cache
    around each test to stay isolated from the other tests in this file.
    """
    db_module._engine = None
    db_module._session_factory = None
    yield
    db_module._engine = None
    db_module._session_factory = None


def test_get_engine_is_cached_across_calls(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'engine_reuse.db'}"
    monkeypatch.setenv("DATABASE_URL", db_url)

    first = db_module.get_engine()
    second = db_module.get_engine()

    assert first is second


def test_get_db_reuses_the_same_engine_across_requests(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'get_db_reuse.db'}"
    monkeypatch.setenv("DATABASE_URL", db_url)

    gen1 = db_module.get_db()
    session1 = next(gen1)
    engine1 = session1.get_bind()
    gen1.close()

    gen2 = db_module.get_db()
    session2 = next(gen2)
    engine2 = session2.get_bind()
    gen2.close()

    assert engine1 is engine2
    assert engine1 is db_module.get_engine()


def test_get_db_yields_independent_sessions_closed_after_use(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'independent_sessions.db'}"
    monkeypatch.setenv("DATABASE_URL", db_url)
    engine = db_module.get_engine()

    gen1 = db_module.get_db()
    session1 = next(gen1)
    session1.execute(sa.text("SELECT 1"))
    assert engine.pool.checkedout() == 1
    gen1.close()
    assert engine.pool.checkedout() == 0

    gen2 = db_module.get_db()
    session2 = next(gen2)
    gen2.close()

    assert session1 is not session2


def test_two_requests_share_one_engine_end_to_end(tmp_path, monkeypatch):
    """No `app.dependency_overrides` here: exercises the real `get_db` through
    two full HTTP requests and asserts `create_engine` (`docs/backend/
    Backend.md` statelessness aside) only ever runs once for the process.
    """
    db_url = f"sqlite:///{tmp_path / 'e2e_engine_reuse.db'}"
    _migrate(db_url, monkeypatch)

    calls = []
    original_create_engine = db_module.create_engine

    def counting_create_engine(*args, **kwargs):
        calls.append((args, kwargs))
        return original_create_engine(*args, **kwargs)

    monkeypatch.setattr(db_module, "create_engine", counting_create_engine)

    # GET /user rather than /auth/register -- CLIENT-242 made /auth/register
    # a clean 404 in local-host's default mode (no JWT_SECRET_KEY needed or
    # set here), and /user is the endpoint that mode actually serves.
    client = TestClient(app)
    first = client.get("/api/v1/user")
    second = client.get("/api/v1/user")

    assert first.status_code == 200
    assert second.status_code == 200
    assert len(calls) == 1


def test_server_starts_and_serves_requests_against_sqlite_without_psycopg(tmp_path, monkeypatch):
    """BACKEND-024: local-host's sanctioned store is SQLite with zero
    external services (`docs/backend/LocalHost.md` "Why SQLite, not
    Postgres") -- `requirements.txt` no longer pins a Postgres driver, so
    anyone who only installs it (the plugin-managed bootstrap's path) won't
    have `psycopg` importable at all. Blocking the import here proves
    migrating, starting the app, and serving real requests (not just
    isolated store functions) never needs it for a sqlite:// DATABASE_URL.
    """
    monkeypatch.setitem(sys.modules, "psycopg", None)

    db_url = f"sqlite:///{tmp_path / 'no_postgres_driver.db'}"
    _migrate(db_url, monkeypatch)

    client = TestClient(app)

    health = client.get("/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "name": "marble"}

    # GET /user rather than /auth/register -- see the engine-reuse test
    # above for why (CLIENT-242).
    user = client.get("/api/v1/user")
    assert user.status_code == 200
