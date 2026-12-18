"""chunks + embeddings tables

Revision ID: 0003
Revises: 0002
Create Date: 2026-07-16

"""
from collections.abc import Sequence
from typing import Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0003"
down_revision: Union[str, None] = "0002"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "chunks",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column(
            "source_id",
            sa.Integer,
            sa.ForeignKey("sources.id"),
            nullable=False,
        ),
        sa.Column("index", sa.Integer, nullable=False),
        sa.Column("text", sa.String, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_chunks_source_id", "chunks", ["source_id"])

    # Embeddings live in their own table, separate from chunks, so they can be
    # regenerated (e.g. new model) without touching source/chunk text
    # (`docs/storage/Storage.md`). `vector` is JSON (a plain float array) since
    # no vector-search extension (e.g. pgvector) is provisioned yet for this
    # MVP; see vector_store.py for the in-process cosine-similarity search
    # this enables.
    op.create_table(
        "embeddings",
        sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
        sa.Column(
            "chunk_id",
            sa.Integer,
            sa.ForeignKey("chunks.id"),
            nullable=False,
            unique=True,
        ),
        sa.Column("model", sa.String, nullable=False),
        sa.Column("vector", sa.JSON, nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_embeddings_chunk_id", "embeddings", ["chunk_id"])


def downgrade() -> None:
    op.drop_index("ix_embeddings_chunk_id", table_name="embeddings")
    op.drop_table("embeddings")
    op.drop_index("ix_chunks_source_id", table_name="chunks")
    op.drop_table("chunks")
