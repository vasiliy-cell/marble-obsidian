#!/usr/bin/env bash
# Lints apps/server with ruff. Wired to the root `pnpm lint` script.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

bash scripts/build-server.sh

cd apps/server
./.venv/bin/pip install --quiet -r requirements-dev.txt
./.venv/bin/ruff check .
