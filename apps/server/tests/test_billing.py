import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import sessionmaker

from marble_server import billing
from marble_server.billing import DAILY_LIMIT, DailyCounterUsageGate, requests_today
from marble_server.models import UsageRecord, User

SERVER_ROOT = Path(__file__).resolve().parents[1]


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


def _make_user(session, email: str) -> User:
    user = User(email=email, password_hash="hash")
    session.add(user)
    session.commit()
    session.refresh(user)
    return user


def _session(tmp_path, monkeypatch, name: str):
    db_url = f"sqlite:///{tmp_path / name}"
    _migrate(db_url, monkeypatch)
    engine = sa.create_engine(db_url)
    return sessionmaker(bind=engine)()


def test_can_execute_true_when_under_cap(tmp_path, monkeypatch):
    session = _session(tmp_path, monkeypatch, "billing_under_cap.db")
    user = _make_user(session, "under@example.com")
    gate = DailyCounterUsageGate()

    assert gate.can_execute(session, user.id) is True


def test_can_execute_false_past_daily_cap(tmp_path, monkeypatch):
    session = _session(tmp_path, monkeypatch, "billing_over_cap.db")
    user = _make_user(session, "over@example.com")
    gate = DailyCounterUsageGate()

    for _ in range(DAILY_LIMIT):
        assert gate.can_execute(session, user.id) is True
        gate.record_usage(session, user.id, {"model": "gemini-pro", "tokens": 100})

    assert requests_today(session, user.id) == DAILY_LIMIT
    assert gate.can_execute(session, user.id) is False


def test_record_usage_persists_model_and_tokens(tmp_path, monkeypatch):
    session = _session(tmp_path, monkeypatch, "billing_record.db")
    user = _make_user(session, "record@example.com")
    gate = DailyCounterUsageGate()

    gate.record_usage(session, user.id, {"model": "claude-sonnet", "tokens": 42})

    records = session.query(UsageRecord).filter(UsageRecord.user_id == user.id).all()
    assert len(records) == 1
    assert records[0].model == "claude-sonnet"
    assert records[0].tokens == 42


def test_cap_resets_daily(tmp_path, monkeypatch):
    session = _session(tmp_path, monkeypatch, "billing_reset.db")
    user = _make_user(session, "reset@example.com")
    gate = DailyCounterUsageGate()

    yesterday = datetime.now(timezone.utc) - timedelta(days=1)
    for _ in range(DAILY_LIMIT):
        session.add(UsageRecord(user_id=user.id, model="gemini-pro", tokens=10, created_at=yesterday))
    session.commit()

    assert requests_today(session, user.id) == 0
    assert gate.can_execute(session, user.id) is True


def test_cap_is_scoped_per_user(tmp_path, monkeypatch):
    session = _session(tmp_path, monkeypatch, "billing_scoped.db")
    user_a = _make_user(session, "a@example.com")
    user_b = _make_user(session, "b@example.com")
    gate = DailyCounterUsageGate()

    for _ in range(DAILY_LIMIT):
        gate.record_usage(session, user_a.id, {"model": "gemini-pro", "tokens": 10})

    assert gate.can_execute(session, user_a.id) is False
    assert gate.can_execute(session, user_b.id) is True


def test_concurrent_can_execute_never_exceeds_daily_limit(tmp_path, monkeypatch):
    """BILLING-003: a burst of concurrent requests for the same user, each
    doing its own `can_execute` + `record_usage` on its own thread/session
    (mirroring one `DailyCounterUsageGate` per FastAPI request), must never
    grant more than `DAILY_LIMIT` of them -- the race the two-statement
    check-then-write used to allow. `check_same_thread=False` +
    `timeout` (sqlite3's busy-timeout) let genuinely concurrent threads share
    one on-disk SQLite file the way separate request-scoped connections
    would in production."""
    monkeypatch.setattr("marble_server.billing.DAILY_LIMIT", 5)
    db_url = f"sqlite:///{tmp_path / 'billing_concurrent.db'}"
    _migrate(db_url, monkeypatch)
    engine = sa.create_engine(db_url, connect_args={"timeout": 30, "check_same_thread": False})
    session_factory = sessionmaker(bind=engine)

    setup_session = session_factory()
    user = _make_user(setup_session, "concurrent@example.com")
    user_id = user.id
    setup_session.close()

    thread_count = 20
    granted: list[int] = []
    granted_lock = threading.Lock()
    start_together = threading.Barrier(thread_count)

    def worker() -> None:
        session = session_factory()
        gate = DailyCounterUsageGate()
        try:
            start_together.wait()
            if gate.can_execute(session, user_id):
                gate.record_usage(session, user_id, {"model": "gemini-pro", "tokens": 10})
                with granted_lock:
                    granted.append(1)
        finally:
            session.close()

    threads = [threading.Thread(target=worker) for _ in range(thread_count)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    verify_session = session_factory()
    assert len(granted) == 5
    assert requests_today(verify_session, user_id) == 5
    verify_session.close()


def test_daily_limit_defaults_to_50_when_env_unset(monkeypatch):
    """BACKEND-019: MARBLE_DAILY_LIMIT is optional (docs/backend/Billing.md
    "a self-hosted single user tuning their own cap") -- unset must fall
    back to the documented default, not crash or read as 0."""
    monkeypatch.delenv("MARBLE_DAILY_LIMIT", raising=False)
    assert billing._daily_limit_from_env() == 50


def test_daily_limit_reads_from_env_var(monkeypatch):
    """BACKEND-019 acceptance: "DAILY_LIMIT is read from an env var
    (MARBLE_DAILY_LIMIT) ... not hardcoded"."""
    monkeypatch.setenv("MARBLE_DAILY_LIMIT", "7")
    assert billing._daily_limit_from_env() == 7
