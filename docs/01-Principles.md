# Principles

Version: MVP v1

These principles constrain every subsystem. If a design decision violates one of them, the decision is wrong — not the principle. Each is defined here once; other documents reference it by name rather than restating it.

## 1. AI assists, it never owns

The knowledge map always belongs to the user. Everything AI produces is a **proposal** until the user accepts it. AI never mutates the real Canvas directly — it emits tool calls that land in a Pending Canvas.

```
User request → AI → Tool Calls → Pending Canvas → Accept / Reject / Regenerate → Real Canvas
```

This is the **Pending workflow**. It is referenced throughout the docs; it is defined in detail in `backend/ToolCalls.md` and rendered in `client/Canvas.md`.

## 2. Local-first UX

The plugin must feel local. Everything except AI generation happens with zero network dependency: zoom, pan, drag, node editing, markdown editing, animations, undo, and the entire review/FSRS loop.

Only AI generation requires internet. See `storage/Storage.md` for what this implies about data placement, and `client/Client.md` for the offline capability list.

## 3. The Canvas is the primary workspace

The product must never feel like *chat → generated notes → done*. The user spends nearly all their time inside the Canvas; everything returns to it.

```
Canvas → Learning → Canvas → Review → Canvas → Improvement → Canvas
```

## 4. AI is stateless

The backend never permanently understands a project. Every AI request explicitly carries the context it needs (see the Context Model in `backend/AI.md`). This keeps requests deterministic and reproducible, and lets the backend scale horizontally. The client always owns the current Canvas; the backend only borrows a snapshot per request.

## 5. Event-driven, no cross-module reaching

Modules communicate through explicit actions/events, never by directly manipulating each other's internals.

```
Card created → Canvas updated → SQLite updated → React re-render
```

No module reaches into another module's state. This keeps failures isolated (see error handling in `client/Client.md`).

## 6. Separation of responsibilities

Every subsystem answers exactly one question:

| Subsystem       | The one question it answers        |
|-----------------|------------------------------------|
| Canvas          | How should knowledge be displayed? |
| Review          | What should the user study next?   |
| AI              | What should be generated?          |
| RAG / Sources   | How should information be indexed? |
| Storage         | What should persist, and where?    |

If a subsystem starts answering a second question, split it.

## 7. Everything recoverable is recoverable

A crash must never destroy review state, pending generations, chat history, or settings. Recoverability requirements are defined per data type in `storage/Storage.md`.

## Design goals these principles serve

Maintainability, offline-first responsiveness, deterministic AI behavior, clear module boundaries, and future expansion. New features (mind maps, web version, multiple AI providers, PDF understanding, AI quizzes, shared canvases) should arrive as **new modules**, not rewrites of existing ones.
