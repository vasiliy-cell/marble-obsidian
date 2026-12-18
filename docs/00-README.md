# Marble AI — Documentation

Version: MVP v1

> **Naming.** The product is **Marble AI** (referred to as **Marble** in running text). Knowledge-map files use the **`.relief`** extension (as in bas-relief — carved marble). "Canvas" throughout these docs refers to the internal knowledge-map concept, not the product name.

This documentation is the single source of truth for Marble: its architecture, data models, APIs, and implementation rules. It is written for both humans and AI coding agents. Every implementation decision must follow it unless the docs are explicitly changed first.

## What Marble is

Marble is an AI-powered knowledge-mapping plugin for Obsidian. It turns learning sources (text, articles) into interactive knowledge maps, and the user studies **inside** those maps using spatial memory, active recall, and spaced repetition.

The Canvas is the primary learning environment. AI assists in building and improving the map but never owns the user's knowledge — every AI change is a proposal until the user accepts it.

The full loop:

```
Source → AI analysis → Knowledge Map → Understanding → Review (FSRS) → Improved Map → Deeper Understanding
```

The generated map is the **start** of learning, not the output.

## How this documentation is organized

```
docs/
  00-README.md            ← you are here
  PRD.md                  ← product vision (the *what/why*; source for tickets)
  01-Principles.md        ← the rules every subsystem obeys
  02-Architecture.md      ← high-level system shape, client/server split, modules
  03-Project-Structure.md ← monorepo layout

  data-model/             ← the shared ontology (one file per entity)
    Card.md  Edge.md  Group.md  Canvas.md  Source.md  Learning.md

  client/                 ← everything the user sees and touches
    Client.md  Canvas.md  Chat.md  Review.md

  backend/                ← the intelligence layer (no rendering)
    Backend.md  AI.md  RAG.md  ToolCalls.md  API.md  Streaming.md  Billing.md
    LocalHost.md          ← self-hosted setup guide
    AgentGuide.md          ← external/agent API usage walkthrough

  storage/
    Storage.md            ← where every piece of data lives

  roadmap/
    MVP.md  tasks.md
```

## Documentation principles

1. **Single source of truth.** Every concept has exactly one canonical definition. Other documents *reference* it, never *redefine* it.
2. **One responsibility per document.** `Card.md` defines the Card. `Storage.md` defines storage. `AI.md` defines AI behavior.
3. **Architecture before implementation.** Higher-level docs explain *why*; lower-level docs explain *how*. Implementation detail never precedes the concept it implements.
4. **Optimized for AI agents.** Deterministic terminology, no duplicated definitions, no contradictions, modular files an agent can load one at a time.

## Canonical documents

Each concept lives in exactly one place. Nothing else may redefine these.

| Concept              | Canonical document                    |
|----------------------|---------------------------------------|
| Architecture         | `02-Architecture.md`                  |
| Principles           | `01-Principles.md`                    |
| Card / Edge / Group  | `data-model/{Card,Edge,Group}.md`     |
| NoteNode             | `data-model/NoteNode.md`              |
| Canvas               | `data-model/Canvas.md`                |
| Source               | `data-model/Source.md`                |
| Learning (FSRS)      | `data-model/Learning.md`              |
| AI pipeline          | `backend/AI.md`                       |
| Retrieval (RAG)      | `backend/RAG.md`                      |
| Tool calls           | `backend/ToolCalls.md`                |
| HTTP API             | `backend/API.md`                      |
| Streaming (SSE)      | `backend/Streaming.md`                |
| Storage              | `storage/Storage.md`                  |
| Review / scheduling  | `client/Review.md`                    |
| Usage gate / billing | `backend/Billing.md`                  |
| Local-host setup     | `backend/LocalHost.md`                |
| Agent/external API usage | `backend/AgentGuide.md`           |
| Product vision       | `PRD.md`                              |

## Reading order

**For humans:** README → PRD → Principles → Architecture → Project Structure → data-model → backend → client → storage.

**For AI coding agents:** read only the documents required for the current task. Do not load unrelated modules into context. When two documents appear to conflict, the more specific one wins (e.g. `Card.md` overrides `Storage.md` on Card structure).

## Rules for AI coding agents

When generating code:

- Follow the canonical definitions exactly.
- Never invent undocumented fields.
- Never duplicate a data model.
- Never violate a documented module boundary.
- If the docs are wrong or incomplete, say so and stop — do not silently improvise architecture.

## Scope

This describes the **MVP**. Future ideas live in `roadmap/` and are intentionally excluded from implementation docs.
