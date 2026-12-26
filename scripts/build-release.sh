#!/usr/bin/env bash
# Builds the Marble Obsidian plugin's GitHub Release assets (BACKEND-032,
# docs/backend/LocalHost.md "Automatic (default)"). Obsidian's own Community
# Plugins installer downloads exactly three files -- main.js, manifest.json,
# styles.css -- and nothing else; it never fetches the sibling sql-wasm.wasm
# or server/ folder a dev/manual install gets from esbuild.config.mjs's own
# build-time copy step. services/serverAssetsDownloader.ts and
# storage/sqlWasmDownloader.ts are the first-run fallbacks that fetch those
# from this exact Release instead -- this script is what produces the extra
# assets they fetch (server-assets.zip, sql-wasm.wasm) plus a release copy of
# manifest.json carrying both assets' checksums, computed from this exact
# build's own bytes (impossible to know ahead of time, so never committed to
# the source-controlled manifest.json).
#
# Output lands in apps/plugin/dist/ (gitignored, matches this repo's existing
# blanket `dist/` rule) -- never committed. Attach every file in dist/ to a
# GitHub Release whose tag exactly matches the printed version.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

# `...` pulls in every workspace package @marble/plugin depends on
# (packages/shared, types, protocol) in dependency order first -- the root
# `pnpm build` also tries to build apps/server's own venv (scripts/
# build-server.sh), which this script doesn't need (only apps/server's
# *source*, already on disk, which esbuild.config.mjs copies as-is).
pnpm --filter "@marble/plugin..." run build

cd apps/plugin
rm -rf dist
mkdir -p dist

cp main.js dist/main.js
cp styles.css dist/styles.css

# A plain zip of the exact server/ folder esbuild.config.mjs already staged
# from apps/server (requirements.txt/alembic.ini/migrations/src) -- one
# downloadable Release asset, not a bare folder (GitHub Releases only accept
# file assets).
(cd server && zip -qr ../dist/server-assets.zip .)

# Checksums + the release copy of manifest.json, computed together so
# nothing can drift between what's hashed and what's shipped.
python3 - <<'PY'
import hashlib
import json

def sha256_of(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()

with open("manifest.json") as f:
    manifest = json.load(f)
manifest["serverAssetsSha256"] = sha256_of("dist/server-assets.zip")
manifest["sqlWasmSha256"] = sha256_of("sql-wasm.wasm")

with open("dist/manifest.json", "w") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")

print(f"version: {manifest['version']}")
PY

cp sql-wasm.wasm dist/sql-wasm.wasm

echo
echo "Release assets ready in apps/plugin/dist/:"
ls -la dist/
echo
echo "Create a GitHub Release tagged with the version printed above and attach every file in dist/ (main.js, manifest.json, styles.css, sql-wasm.wasm, server-assets.zip)."

# Obsidian's Community Plugins directory validates against manifest.json at
# the *repository root* of the default branch (docs.obsidian.md, "Submit
# your plugin") -- it never looks inside apps/plugin/, so this monorepo
# needs its own root-level copy kept in sync on every version bump, distinct
# from dist/manifest.json above (which carries build-specific checksum
# fields this one must never have -- it's read directly from source
# control, not downloaded from a Release).
cd ../..
cp apps/plugin/manifest.json manifest.json
echo "Synced the repo-root manifest.json copy Obsidian's directory reads -- remember to commit it."
