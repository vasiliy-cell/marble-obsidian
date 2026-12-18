# Runtime image for the FastAPI backend (docs/roadmap "quick direct deploy"
# to the VPS -- Coolify/CI provisioning per CLAUDE.md is a later, separate
# concern; this is what runs today). No system Python/pip/venv is assumed on
# the host -- this image is self-contained, matching how docker-compose.yml
# already runs Postgres the same way.
FROM python:3.11-slim

WORKDIR /app

# This image backs docker-compose.yml's `api` service, which talks to the
# `postgres` service -- needs the Postgres driver (BACKEND-024's
# requirements-postgres.txt), unlike the plugin-managed SQLite default.
COPY requirements.txt requirements-postgres.txt .
RUN pip install --no-cache-dir -r requirements-postgres.txt

COPY . .

# Mirrors pytest.ini's own `pythonpath = src` and migrations/env.py's own
# sys.path insert -- there is no pyproject.toml/setup.py making
# `marble_server` pip-installable as a package, so every entry point into
# this codebase sets this the same way.
ENV PYTHONPATH=/app/src

EXPOSE 8000

CMD ["uvicorn", "marble_server.app:app", "--host", "0.0.0.0", "--port", "8000"]
