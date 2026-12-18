# Card

Version: MVP v1

Canonical definition of the Card. Nothing else in the documentation may redefine it.

## Definition

A Card is the fundamental unit of knowledge — a single atomic concept in the graph. It is **not** a note and **not** a flashcard. It is a **bidirectional knowledge object**: it stores two equally important Markdown representations of the same concept.

Neither side is inherently primary. What `front` and `back` *mean* depends on the current interaction mode, not on the data.

## Structure

```ts
Card {
  id: string
  title: string

  front: Markdown        // one semantic projection of the concept
  back: Markdown         // the other projection

  groupId?: string
  tags: string[]
  color?: string

  position: Position     // see Canvas.md
  defaultSide: "front" | "back"   // MVP default: "front"

  reviewEnabled: boolean          // MVP: opt-in per card, default false

  createdAt: Timestamp
  updatedAt: Timestamp
}
```

`front` and `back` are full Markdown documents rendered on the client (see `client/Canvas.md`). The Card carries **only** the `reviewEnabled` flag — no scheduling data. A card's `CardLearningState` (`Learning.md`) is looked up by card id from SQLite; it is never embedded in the Card and never written to `.relief`. This is a hard boundary, not an implementation detail: scheduling changes on every review, and the Card must stay a stable, portable knowledge object.

> **Interpretation, not mutation.** Changing mode never rewrites Card data. The renderer only changes which side it shows and how it labels it.

## The two sides across modes

| Mode        | `front` means        | `back` means           |
|-------------|----------------------|------------------------|
| Study       | concept entry point  | explanation / expansion|
| Review (FSRS)| prompt / stimulus   | revealed reference     |
| AI Quiz *(future)* | question       | hidden answer          |

This one design gives FSRS compatibility, active recall, AI-generated quizzes, and graph reasoning without ever storing mode-specific state on the Card.

## Spatial nature

A Card lives at a `Position` in 2D space. Position is part of the *learning* model, not just presentation — moving a Card reorganizes knowledge. See `Canvas.md` for `Position`.

For **AI-generated** cards, position is not chosen by the LLM — the client computes layout with an auto-layout pass (elkjs) and the model's coordinates, if any, are ignored (`client/Canvas.md`, auto-layout). For **manually** created cards, position is wherever the user places them.

## Interaction states (client)

A Card has three interaction states. These describe UI behavior; the canonical rendering rules live in `client/Canvas.md`.

- **Reading (default)** — read-only content. Single-click selects; double-click edits.
- **Selected** — a floating toolbar appears. MVP actions: Enable/Disable Review, Default Side (Front/Back), Change Color.
- **Editing** — double-click edits Markdown inline; leaving the editor returns to Reading.

## Review rendering

`reviewEnabled` marks a Card as reviewable and creates its `CardLearningState`. It does **not** change Card content. Manually created cards start with review off; AI-generated cards inherit the user's **Default Review Mode** setting (`client/Review.md`). In normal Canvas mode a Card shows its `defaultSide`. In Review Mode, review-enabled cards flip to reveal the other side; non-review cards are unchanged. Leaving Review Mode restores normal rendering. Full behavior: `client/Review.md`.

## What the Card does *not* contain

No chat history, no embeddings, no review logs, no rendering flags beyond `defaultSide`/`color`, and no scheduling data — that lives in SQLite (`Learning.md`), keyed by card id, not on the Card itself.
