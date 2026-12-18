from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config

SERVER_ROOT = Path(__file__).resolve().parents[1]


def _alembic_config(db_url: str, monkeypatch) -> Config:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    return config


def test_migrations_run(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'migrations_test.db'}"
    config = _alembic_config(db_url, monkeypatch)

    command.upgrade(config, "head")

    engine = sa.create_engine(db_url)
    inspector = sa.inspect(engine)
    tables = set(inspector.get_table_names())

    assert {"users", "subscriptions", "sources", "chunks", "embeddings", "usage_records"} <= tables


def test_no_canvas_data_stored_server_side(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'migrations_test_2.db'}"
    config = _alembic_config(db_url, monkeypatch)

    command.upgrade(config, "head")

    engine = sa.create_engine(db_url)
    inspector = sa.inspect(engine)
    tables = {t for t in inspector.get_table_names() if t != "alembic_version"}

    assert tables == {"users", "subscriptions", "sources", "chunks", "embeddings", "usage_records"}
    for table in tables:
        columns = {c["name"] for c in inspector.get_columns(table)}
        assert not columns & {"canvas", "card", "edge", "group", "relief"}
