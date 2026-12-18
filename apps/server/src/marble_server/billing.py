"""Usage gate (`docs/backend/Billing.md`): "can this AI request run?" — a
counter, not billing. No payment provider, subscriptions, or invoices here.

Implements Option B from the doc: a per-user daily request counter backed by
`UsageRecord` rows, reset by the UTC calendar day. `UsageGate` is an ABC so a
future real-billing implementation is a drop-in swap at the call site (the
not-yet-built AI Service, wired in BILLING-002) without touching its
interface.

BILLING-003: `can_execute` (read) and `record_usage` (write) used to be two
independent statements, so a concurrent burst of requests for the same user
could all read "count < DAILY_LIMIT" before any of them committed a row,
slipping past the cap. `can_execute` now performs an atomic conditional
insert — a single `INSERT ... SELECT ... WHERE (count) < DAILY_LIMIT`
statement that reserves a slot (a placeholder `UsageRecord`) in the same
statement that re-checks the cap, so the check and the write can no longer
observe different points in time. It also takes a `SELECT ... FOR UPDATE`
lock on the user's row first: SQLite has no real row-level locking (the
`FOR UPDATE` is a harmless no-op there) but serializes concurrent *writers*
against the whole file, so the single-statement conditional insert alone is
enough for it; Postgres does support row-level locks and does NOT serialize
plain reads/writes against each other under its default READ COMMITTED
isolation, so without the row lock two concurrent transactions could each
evaluate the COUNT subquery before either commits and both pass. The lock
makes the second transaction's statement wait for the first to commit, so
its own COUNT subquery is guaranteed to see the first transaction's insert.
`record_usage` then fills in that same reserved row with the real
model/tokens once generation finishes, instead of inserting a second row —
so the eventual row count still matches the number of *granted* requests,
never double-counted. Calling `record_usage` without a preceding
`can_execute` on the same gate instance (as some tests do directly) falls
back to inserting a fresh row, unchanged from before this task.
"""
from __future__ import annotations

import os
from abc import ABC, abstractmethod
from datetime import datetime, timezone
from typing import TypedDict

from sqlalchemy import func, insert, literal, select
from sqlalchemy.orm import Session

from marble_server.models import UsageRecord, User


def _daily_limit_from_env() -> int:
    """BACKEND-019: env-configurable via MARBLE_DAILY_LIMIT, default 50 -- a
    self-hosted single user tuning their own cap needs a different default
    than a future shared hosted tier (docs/backend/Billing.md "Option B")."""
    return int(os.environ.get("MARBLE_DAILY_LIMIT", "50"))


# "a flat daily cap" (docs/backend/Billing.md) — no tiers/quotas in MVP.
# Read once at import, same as every other env-derived constant a fresh
# process picks up on start; a local-host deployment is one long-lived
# process, so "restart to change" is an acceptable knob here.
DAILY_LIMIT = _daily_limit_from_env()


class UsageMeta(TypedDict):
    model: str
    tokens: int


class UsageGate(ABC):
    """The stable interface the AI Service depends on
    (`docs/backend/Billing.md` "Interface contract")."""

    @abstractmethod
    def can_execute(self, session: Session, user_id: int) -> bool:
        """`canExecute(userId) -> bool` in the doc."""

    @abstractmethod
    def record_usage(self, session: Session, user_id: int, meta: UsageMeta) -> None:
        """`recordUsage(userId, meta)` in the doc."""


def _start_of_today_utc() -> datetime:
    now = datetime.now(timezone.utc)
    return now.replace(hour=0, minute=0, second=0, microsecond=0)


def requests_today(session: Session, user_id: int) -> int:
    stmt = select(func.count()).select_from(UsageRecord).where(
        UsageRecord.user_id == user_id,
        UsageRecord.created_at >= _start_of_today_utc(),
    )
    return session.scalar(stmt) or 0


class DailyCounterUsageGate(UsageGate):
    """Option B: simple per-user daily counter (`docs/backend/Billing.md`).

    One instance is handed out per request (`ai_router.get_usage_gate`), so
    `_reserved_id` below tracks, at most, the single reservation this
    instance's own `can_execute` call made — never shared across requests.
    """

    def __init__(self) -> None:
        self._reserved_id: int | None = None

    def can_execute(self, session: Session, user_id: int) -> bool:
        # Lock the user's own row first so a concurrent `can_execute` for the
        # same user (a second transaction) blocks here until this one
        # commits, instead of racing the COUNT subquery below against a
        # not-yet-committed sibling (see module docstring, BILLING-003).
        session.execute(select(User.id).where(User.id == user_id).with_for_update()).first()

        today_count = select(func.count()).select_from(UsageRecord).where(
            UsageRecord.user_id == user_id,
            UsageRecord.created_at >= _start_of_today_utc(),
        ).scalar_subquery()
        reserve = (
            insert(UsageRecord)
            .from_select(
                ["user_id", "model", "tokens", "created_at"],
                select(
                    literal(user_id), literal(""), literal(0), literal(datetime.now(timezone.utc))
                ).where(today_count < DAILY_LIMIT),
            )
            .returning(UsageRecord.id)
        )
        reserved_row = session.execute(reserve).first()
        session.commit()

        self._reserved_id = reserved_row[0] if reserved_row is not None else None
        return reserved_row is not None

    def record_usage(self, session: Session, user_id: int, meta: UsageMeta) -> None:
        if self._reserved_id is not None:
            record = session.get(UsageRecord, self._reserved_id)
            assert record is not None
            record.model = meta["model"]
            record.tokens = meta["tokens"]
            self._reserved_id = None
        else:
            record = UsageRecord(user_id=user_id, model=meta["model"], tokens=meta["tokens"])
            session.add(record)
        session.commit()


class UnlimitedUsageGate(UsageGate):
    """Project-owner decision 2026-08-23 (docs/backend/Billing.md
    "Deployment model"): local-host's default mode runs a single user on
    their own LLM key/CLI agent -- there is no shared budget to protect and
    nobody else's usage to police, so the daily cap is a no-op here. No
    `UsageRecord` rows are written either (`record_usage` is a no-op too) --
    counting requests nobody is being capped against is pure overhead, not
    a feature kept "for later": a future hosted tier switches back to
    `DailyCounterUsageGate` via `ai_router.get_usage_gate`, at which point
    it starts counting from that point on, not from local-host history that
    was never meaningful for it anyway.
    """

    def can_execute(self, session: Session, user_id: int) -> bool:
        return True

    def record_usage(self, session: Session, user_id: int, meta: UsageMeta) -> None:
        return None
