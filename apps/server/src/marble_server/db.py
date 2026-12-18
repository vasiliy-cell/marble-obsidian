"""Database engine/session setup.

Users, subscriptions, sources, chunks, and embeddings live here -- the
Canvas never does, it stays client-side (`docs/storage/Storage.md`).
SQLite is local-host's sanctioned store (BACKEND-024, `docs/backend/
LocalHost.md`); Postgres remains valid for the manual/advanced path and the
future hosted tier. `create_engine` resolves the driver from `DATABASE_URL`'s
scheme, so this module itself is store-agnostic.
"""
from __future__ import annotations

import os
from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker


def database_url() -> str:
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL is not set")
    return url


class Base(DeclarativeBase):
    pass


def make_engine(url: str | None = None):
    return create_engine(url or database_url())


def make_session_factory(engine) -> sessionmaker:
    return sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


_engine = None
_session_factory: sessionmaker | None = None


def get_engine():
    """Return the process-wide engine, creating it on first use.

    Built lazily (not at import time) so `DATABASE_URL` can still be set
    after this module is imported (e.g. by a test fixture), and cached
    afterwards so every request shares one connection pool instead of
    opening a fresh one per call.
    """
    global _engine
    if _engine is None:
        _engine = make_engine()
    return _engine


def get_session_factory() -> sessionmaker:
    global _session_factory
    if _session_factory is None:
        _session_factory = make_session_factory(get_engine())
    return _session_factory


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a request-scoped session.

    Hands out sessions from the shared, process-wide session factory
    (`get_session_factory`) rather than building a new engine per call.
    Each session is still request-scoped and closed in `finally` — only the
    underlying engine/pool is reused.
    """
    session = get_session_factory()()
    try:
        yield session
    finally:
        session.close()
