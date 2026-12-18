# Project Structure

Version: MVP v1

The project is a monorepo. Client (TypeScript Obsidian plugin) and backend (Python FastAPI) share a large vocabulary — Card, Edge, Group, Canvas, Source, ToolCall — and duplicating those definitions is a reliable source of bugs. The monorepo keeps one canonical TypeScript source of truth for both sides to work from: `apps/plugin` imports it directly, and `apps/server` hand-mirrors it in Python (see "Why a monorepo" below), guarded by parity tests instead of a shared import.

## Layout

```
root/
  apps/
    plugin/        # Obsidian plugin (TypeScript + React + React Flow)
    server/        # FastAPI backend (Python)
  packages/
    shared/        # cross-cutting helpers usable by both sides
    protocol/      # tool-call + streaming event contracts
    types/         # canonical entity types — the single source of truth
  docs/            # this documentation
  scripts/         # dev/build/release tooling
```

## Why a monorepo

`packages/types` is the one place Card, Edge, Group, Canvas, Source, and ToolCall are defined, and `packages/protocol` is the one place the tool-call payloads (`backend/ToolCalls.md`) and the SSE event shapes (`backend/Streaming.md`) are defined. `apps/plugin` (TypeScript) imports both directly. `apps/server` (Python) cannot import a TypeScript package, so it hand-mirrors the same shapes as native Python (`apps/server/src/marble_server/tool_calls.py`, `streaming.py`) instead — each mirrored shape is locked to its TS source by a parity test (e.g. `test_updatable_card_fields_matches_typescript_source`) that fails loudly if one side changes without the other. The formal semantics of those types live in `data-model/`; `packages/types` is their machine-readable expression.

## Client / server boundary

The plugin runs inside Obsidian's Electron environment and must be TypeScript. The AI backend is Python (FastAPI) — richer ecosystem for parsing, embeddings, and LLM SDKs. During local development the two communicate over localhost HTTP; in production the plugin talks to the hosted backend. The boundary is always the HTTP/SSE API defined in `backend/API.md`.

## Vault vs project files

The user's knowledge maps are ordinary files in their Obsidian Vault, **not** inside this repo. Repo code never writes into the Vault except through Obsidian's plugin storage APIs. See `storage/Storage.md` for the Vault layout and plugin storage location.
