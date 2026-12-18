#!/usr/bin/env bash
# Builds apps/server: creates a local venv and installs its dependencies.
# Wired to the root `pnpm build` script (INFRA-001).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../apps/server"

python3 -m venv .venv
./.venv/bin/pip install --quiet --upgrade pip
./.venv/bin/pip install --quiet -r requirements.txt
