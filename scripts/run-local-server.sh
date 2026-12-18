#!/usr/bin/env bash
# Runs apps/server locally against the config in apps/server/.env (BACKEND-019,
# docs/backend/LocalHost.md). Assumes scripts/setup-local-server.sh has
# already been run at least once (venv built, Postgres started, migrations
# applied) -- this script only starts the API process itself, so day-to-day
# restarts don't redo setup work.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_DIR="$SCRIPT_DIR/../apps/server"

cd "$SERVER_DIR"

if [ ! -f .env ]; then
  echo "apps/server/.env not found -- run scripts/setup-local-server.sh first." >&2
  exit 1
fi
if [ ! -x .venv/bin/uvicorn ]; then
  echo "apps/server/.venv not found -- run scripts/setup-local-server.sh first." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

if [ -z "${GEMINI_API_KEY:-}" ]; then
  echo "WARNING: GEMINI_API_KEY is empty -- everything except AI generation will still work (docs/01-Principles.md)."
fi

# No pyproject.toml/setup.py makes `marble_server` pip-installable (see
# Dockerfile) -- every entry point into this codebase sets PYTHONPATH=src
# itself instead (pytest.ini's `pythonpath = src`, migrations/env.py's own
# sys.path insert, the Dockerfile's ENV PYTHONPATH=/app/src).
export PYTHONPATH="src"
exec .venv/bin/uvicorn marble_server.app:app --host 127.0.0.1 --port 8000
