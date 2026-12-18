import os
import sys
from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from marble_server import models  # noqa: E402,F401
from marble_server.db import Base, database_url  # noqa: E402

config = context.config

if config.config_file_name is not None:
    # `disable_existing_loggers=False` (fileConfig's default is True): the
    # default silently disables every logger created before this call --
    # including `marble_server.ai` (BACKEND-013), already registered by the
    # time migrations run in-process (every test's `_migrate` fixture, and
    # any real deployment that runs migrations at app startup) -- which
    # would make every AI request logger.info() call a silent no-op.
    fileConfig(config.config_file_name, disable_existing_loggers=False)

target_metadata = Base.metadata


def get_url() -> str:
    return os.environ.get("DATABASE_URL") or database_url()


def run_migrations_offline() -> None:
    context.configure(
        url=get_url(),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    configuration = config.get_section(config.config_ini_section, {})
    configuration["sqlalchemy.url"] = get_url()
    connectable = engine_from_config(
        configuration,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    with connectable.connect() as connection:
        context.configure(connection=connection, target_metadata=target_metadata)

        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
