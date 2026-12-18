# Backend

Version: MVP v1

The backend is the intelligence layer. It owns all AI-related work and never renders UI or edits a Canvas directly. It receives requests, reasons over knowledge, generates tool calls, and streams them back. This document is the backend overview; AI behavior, retrieval, tool calls, the API, and streaming each have their own document.

## Responsibilities

**Owns:** authentication, source ingestion (parse/chunk/embed), vector search, prompt construction, AI reasoning, tool-call generation and validation, streaming, billing.

**Does not own:** rendering, markdown editing, canvas layout, animation, FSRS, viewport, local persistence.

## High-level shape

```
                 Client
                   │ HTTPS / SSE
                   ▼
             REST API Server
        ┌──────────┼───────────┐
        ▼          ▼           ▼
     Auth     Source Service  AI Service
                                │
                                ▼
                         Context Builder ─► RAG ─► LLM ─► Tool Validator ─► SSE ─► Client
```

## Modules

| Module         | Responsibility                                    | Canonical doc          |
|----------------|---------------------------------------------------|------------------------|
| Auth Service   | login, registration, token validation, subscription| `backend/API.md`      |
| Source Service | ingest → parse → normalize → chunk → embed → store | `backend/RAG.md`       |
| AI Service     | build context, prompt, call LLM, validate, stream | `backend/AI.md`        |
| RAG Engine     | Source RAG + Canvas RAG retrieval                 | `backend/RAG.md`       |
| Tool Validator | validate/retry tool calls before streaming        | `backend/ToolCalls.md` |
| Billing        | subscription lookup, usage tracking, gating       | see below + `API.md`   |

The Auth Service is fully separated from AI. The Source Service never talks to the LLM — its only job is turning raw information into searchable knowledge.

## Stateless design

The backend is stateless (Principle 4). Every request carries everything needed to reason; the backend never permanently stores the user's active Canvas. Each AI request explicitly provides the relevant contexts — Canvas, Source, Learning, Local — as decided by the Context Builder (`backend/AI.md`). This makes requests deterministic and lets services scale independently.

## Billing (isolated from AI)

Billing answers exactly one question the AI Service asks before running a request: *can this request execute?* → yes / no. It handles subscription lookup, usage tracking, and request limits, and is otherwise independent of AI logic. Endpoints in `backend/API.md`.

## Logging

Every request records: request ID, model, latency, token usage, retries, failures. Sensitive user content is never logged unnecessarily.

## Security

The backend validates authentication, permissions, request size, uploaded file size, and supported file types. **Never trust client input.**

## Scalability

Because the backend is stateless, each concern scales on its own: API, AI workers, embedding workers, vector database, auth.

## Future extensions

Multiple embedding models, multiple vector databases, multiple LLM providers, image/PDF understanding, multimodal generation, collaborative projects, background indexing — all addable without redesign. See `roadmap/`.
