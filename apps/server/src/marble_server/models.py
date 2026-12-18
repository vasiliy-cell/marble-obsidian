"""Backend storage models: users, subscriptions, and sources.

Per `docs/storage/Storage.md`, backend storage is AI infrastructure and
account/billing data. The Canvas is never stored here.
"""
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import JSON, DateTime, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from marble_server.db import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String, unique=True, nullable=False, index=True)
    password_hash: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    subscription: Mapped["Subscription"] = relationship(back_populates="user", uselist=False)
    sources: Mapped[list["Source"]] = relationship(back_populates="owner")


class Subscription(Base):
    __tablename__ = "subscriptions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id"), unique=True, nullable=False
    )
    tier: Mapped[str] = mapped_column(String, nullable=False, default="free")
    status: Mapped[str] = mapped_column(String, nullable=False, default="active")
    remaining_quota: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    provider_customer_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    provider_subscription_id: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    user: Mapped["User"] = relationship(back_populates="subscription")


class Source(Base):
    """Backend-only input data for AI generation (`docs/data-model/Source.md`).

    Never part of the Canvas. Chunks/embeddings are a separate concern
    (`docs/backend/RAG.md`) and out of scope here.
    """

    __tablename__ = "sources"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    type: Mapped[str] = mapped_column(String, nullable=False)
    # "metadata" collides with SQLAlchemy's reserved Base.metadata attribute,
    # so the Python attribute is named source_metadata; the column itself is
    # still named "metadata" to match `docs/data-model/Source.md`.
    source_metadata: Mapped[Optional[dict[str, Any]]] = mapped_column("metadata", JSON, nullable=True)
    status: Mapped[str] = mapped_column(String, nullable=False, default="pending")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, onupdate=_utcnow, nullable=False
    )

    owner: Mapped["User"] = relationship(back_populates="sources")
    chunks: Mapped[list["Chunk"]] = relationship(back_populates="source")


class Chunk(Base):
    """A source chunk (`docs/data-model/Source.md`), backend-only.

    Ordering is preserved via `index`. Embeddings are stored separately
    (see `Embedding` below) so they can be regenerated without touching
    chunk text (`docs/storage/Storage.md`).
    """

    __tablename__ = "chunks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    source_id: Mapped[int] = mapped_column(ForeignKey("sources.id"), nullable=False, index=True)
    index: Mapped[int] = mapped_column(Integer, nullable=False)
    text: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)

    source: Mapped["Source"] = relationship(back_populates="chunks")
    embedding: Mapped[Optional["Embedding"]] = relationship(back_populates="chunk", uselist=False)


class Embedding(Base):
    """A chunk's vector, stored server-only and never serialized to the
    client (`docs/backend/RAG.md`, `docs/storage/Storage.md`). Nothing in
    this codebase reads `Embedding.vector` except `vector_store.py`'s
    search, which returns text + score, never the vector itself.
    """

    __tablename__ = "embeddings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    chunk_id: Mapped[int] = mapped_column(ForeignKey("chunks.id"), unique=True, nullable=False, index=True)
    model: Mapped[str] = mapped_column(String, nullable=False)
    vector: Mapped[list[float]] = mapped_column(JSON, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)

    chunk: Mapped["Chunk"] = relationship(back_populates="embedding")


class UsageRecord(Base):
    """One recorded AI request, for the `UsageGate` daily cap (`docs/backend/Billing.md`).

    This is the usage-gate stub's own bookkeeping, not `Subscription` — MVP
    billing is a flat daily counter, not tied to any subscription/quota
    concept yet (`docs/backend/Billing.md`: "not billing — it's a counter").
    """

    __tablename__ = "usage_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), nullable=False, index=True)
    model: Mapped[str] = mapped_column(String, nullable=False)
    tokens: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=_utcnow, nullable=False, index=True
    )
