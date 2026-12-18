#!/usr/bin/env bash
# Runs apps/server's pytest suite. Wired to the root `pnpm test` script.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

bash scripts/build-server.sh

cd apps/server
./.venv/bin/pip install --quiet -r requirements-dev.txt
./.venv/bin/pytest
