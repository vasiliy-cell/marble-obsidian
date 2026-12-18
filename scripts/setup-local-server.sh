#!/usr/bin/env bash
# One-time local-host setup for apps/server (BACKEND-019, docs/backend/
# LocalHost.md): generates apps/server/.env from .env.example if missing
# (auto-filling POSTGRES_PASSWORD/JWT_SECRET_KEY/DATABASE_URL -- everything
# except GEMINI_API_KEY, which only the user can supply), starts a local
# Postgres via apps/server/docker-compose.yml (postgres service only -- the
# compose file's `api` service is the VPS quick-deploy path, not this one),
# builds the server venv, and runs migrations. Safe to re-run.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_DIR="$SCRIPT_DIR/../apps/server"

cd "$SERVER_DIR"

if [ ! -f .env ]; then
  echo "Creating apps/server/.env from .env.example..."
  cp .env.example .env

  postgres_password="$(openssl rand -hex 24)"
  jwt_secret="$(openssl rand -hex 32)"

  # -i.bak for portability (macOS/BSD sed requires a backup-suffix argument;
  # GNU sed accepts it too), removed immediately after.
  sed -i.bak "s#^POSTGRES_PASSWORD=.*#POSTGRES_PASSWORD=${postgres_password}#" .env
  sed -i.bak "s#^DATABASE_URL=.*#DATABASE_URL=postgresql+psycopg://marble:${postgres_password}@localhost:5432/marble#" .env
  sed -i.bak "s#^JWT_SECRET_KEY=.*#JWT_SECRET_KEY=${jwt_secret}#" .env
  rm -f .env.bak

  echo "Generated POSTGRES_PASSWORD, DATABASE_URL and JWT_SECRET_KEY."
  echo "IMPORTANT: edit apps/server/.env and set GEMINI_API_KEY before running an AI generation."
else
  echo "apps/server/.env already exists -- leaving it untouched."
fi

echo "Starting local Postgres (docker compose)..."
docker compose up -d postgres

echo "Waiting for Postgres to accept connections..."
ready=0
for _ in $(seq 1 30); do
  if docker compose exec -T postgres pg_isready -U marble -d marble >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "Postgres did not become ready in time -- check 'docker compose logs postgres'." >&2
  exit 1
fi
echo "Postgres is ready."

echo "Building the server venv..."
bash "$SCRIPT_DIR/build-server.sh"

# build-server.sh only installs requirements.txt (store-agnostic, BACKEND-024)
# -- this path talks to the Postgres container started above, so it also
# needs the Postgres driver layered on top.
echo "Installing the Postgres driver..."
"$SERVER_DIR/.venv/bin/pip" install --quiet -r "$SERVER_DIR/requirements-postgres.txt"

echo "Running database migrations..."
set -a
# shellcheck disable=SC1091
source .env
set +a
"$SERVER_DIR/.venv/bin/alembic" upgrade head

echo
echo "Setup complete."
if grep -q '^GEMINI_API_KEY=$' .env; then
  echo "NOTE: GEMINI_API_KEY is still empty in apps/server/.env -- AI generation will fail (clean 500) until it's set."
fi
echo "Next: bash scripts/run-local-server.sh"
