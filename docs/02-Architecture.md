# Architecture

Version: MVP v1

This document defines the high-level shape of the system: the two worlds it is split into, the modules inside each, and how they layer. Concepts named here are defined in full in their canonical documents (see `00-README.md`).

## Two worlds

The system is intentionally split into two environments that share nothing but a set of type definitions.

```
                 User
                  │
           Obsidian Plugin
                  │
      ┌───────────┴───────────┐
      ▼                       ▼
  Client (local)          Backend (AI)
```

**Client** — everything the user sees and touches: UI, Canvas rendering, editing, animations, markdown, review/FSRS, local persistence, offline. **No AI reasoning happens here.**

**Backend** — everything AI-related: parsing, chunking, embeddings, vector search, prompt construction, tool-call generation, streaming. **No rendering happens here.**

The client owns the current Canvas at all times. The backend is stateless (Principle 4) and receives a Canvas snapshot per request.

## Client modules

Each module has one responsibility and knows nothing about AI.

| Module          | Responsibility                                              | Canonical doc        |
|-----------------|------------------------------------------------------------|----------------------|
| Plugin          | Obsidian integration: views, commands, ribbon, settings    | `client/Client.md`   |
| Canvas Engine   | Render nodes/edges/groups, drag, zoom, viewport, animation | `client/Canvas.md`   |
| Review Engine   | FSRS scheduling, next-card selection, review session       | `client/Review.md`   |
| Chat            | Conversation UI, streaming display, context pills          | `client/Chat.md`     |
| Pending         | Holds AI proposals before accept/reject                    | `client/Canvas.md`   |
| Source Manager  | Uploads sources to backend (never parses them)             | `client/Client.md`   |
| Storage Manager | SQLite, cache, settings, review state, chat history        | `storage/Storage.md` |
| API Client      | REST + SSE + auth. Communication only                      | `backend/API.md`     |

The Plugin layer stays tiny. Business logic lives in the engines, never in the Obsidian integration glue.

## Backend modules

| Module          | Responsibility                                     | Canonical doc          |
|-----------------|----------------------------------------------------|------------------------|
| Auth Service    | Login, registration, token validation, subscription| `backend/API.md`       |
| Source Service  | Ingest → parse → chunk → embed → store             | `backend/RAG.md`       |
| AI Service      | Build context, prompt, call LLM, validate, stream  | `backend/AI.md`        |
| RAG Engine      | Source RAG + Canvas RAG retrieval                  | `backend/RAG.md`       |
| Tool Validator  | Validate/retry tool calls before streaming         | `backend/ToolCalls.md` |
| Billing         | Subscription lookup, usage limits, gating          | `backend/API.md`       |

## Layering

Each layer talks only to adjacent layers. No shortcuts.

**Client:**
```
Obsidian → Plugin → React → Application State → Canvas Engine → Review Engine → Storage → API Client
```

**Backend:**
```
REST → Auth → Source Pipeline → RAG → LLM → Tool Validation → SSE Stream
```

## Boundaries that must hold

- The Canvas Engine renders. It knows nothing about AI, FSRS, Chat, or Sources.
- The Review Engine decides *which* card to focus; the Canvas decides *how* to move there.
- The Chat sends requests; it never mutates the Canvas — AI changes flow through Pending.
- The backend never stores or renders a Canvas; it reasons and returns tool calls.
- React never touches SQLite or the network directly; it goes through services.

## Deployment model

The backend's statelessness is also what makes it deployable two ways without touching a single module (project-owner decision 2026-08-22). **Launch:** free, self-hosted/local-host — the plugin's `apiBaseUrl` setting points at `127.0.0.1:8000` by default. **Later, additive:** a company-hosted paid tier for users who'd rather not run their own backend — same codebase, same stateless contract, just deployed centrally and scaled per the Scalability section below. Local-host is not a stripped-down mode of the hosted tier; it is the same server, just with login and the usage gate both switched off by default (`MARBLE_REQUIRE_AUTH`, `backend/Billing.md` "Deployment model") — the hosted tier switches the same flag on.

**Revised, project-owner decision 2026-08-30:** local-host no longer means "the user runs `apps/server` themselves" as a manual terminal step — the plugin manages the local backend's process lifecycle itself (spawn on plugin load, health-check, stop on unload; a Settings toggle and "Marble: Start/Stop local server" commands for manual control), using SQLite as local-host's `DATABASE_URL` (the store's tests already run against SQLite; Postgres is not required for a single local user — `storage/Storage.md`). Postgres stays the store for the future hosted tier, where multi-user concurrency and centralized ops actually need it. Details: `backend/LocalHost.md`.

## Scalability

Because the backend is stateless, each service scales independently: API, AI workers, embedding workers, vector DB, and auth. See `backend/Backend.md`. This applies to the future hosted tier; a local-host deployment is single-user and does not need to scale.

## Future expansion

The split is designed so that new capability = new module: multiple LLM providers, PDF/image understanding, AI quizzes, collaborative canvases, a standalone web version. None should require rewriting an existing module. Future items live in `roadmap/`.
