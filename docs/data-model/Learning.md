# Learning

Version: MVP v1

Canonical definition of a Card's learning state — the long-term memory model that FSRS scheduling reads and writes.

## Definition

Learning represents how well the user remembers a concept. It is stored **separately** from the Card so that knowledge (the Card) stays immutable while memory evolves independently. A Card references its `CardLearningState` only by carrying a `reviewEnabled` flag; the actual state lives in a SQLite table keyed by card id (`storage/Storage.md`), never embedded in the Card and never written to `.relief`.

## Structure

```ts
CardLearningState {
  stability: number
  difficulty: number

  dueDate: Timestamp
  lastReview: Timestamp

  repetitions: number
  lapses: number
}
```

This is exactly the data FSRS needs to compute the next interval. It exists only for review-enabled cards (`data-model/Card.md`).

## Properties

- **Fully client-side.** No backend dependency; reviews work completely offline.
- **Adaptive.** Scheduling adjusts per user via FSRS.
- **Local storage.** Persisted in SQLite, never in the `.relief` file (`storage/Storage.md`).
- **Local and per-device in MVP.** `.relief` syncs with the user's Vault (via whatever tool they choose); `CardLearningState` does not — it is local application state, same as the rest of `plugin.db`. A card synced to another device arrives with its `reviewEnabled` flag but no scheduling history (fresh/due). See `storage/Storage.md` → Offline mode and Future extensions for the deferred multi-device sync design.

The scheduling behavior that consumes and updates this state is defined in `client/Review.md`. This document defines only the shape and semantics of the data.

## Disabling and re-enabling review

Disabling review on a card does **not** delete its `CardLearningState` immediately — only cards disabled for longer than a configurable grace window (`reviewGraceDays` setting, MVP default 2 days) have their state purged. This supersedes REVIEW-001's original "enabling always resets state" decision: within the grace window, re-enabling **resumes** the existing state; past the window, the state is gone and re-enabling starts fresh, exactly as if the card had never been reviewed. The rationale is storage hygiene (don't keep scheduling data for cards the user isn't using) balanced against not punishing an accidental or exploratory toggle. Enforcement is lazy — checked only when a card is re-enabled (or opportunistically swept on canvas load) — there is no background timer.

## Learning History (broader)

`CardLearningState` is the scheduling core — the *current* snapshot only. The wider **Learning History** — a bounded, append-only log of individual grading events (`review_log` in `storage/Storage.md`), plus review sessions, successful/failed recalls, streaks, difficult cards, time studied — is also stored locally and powers future analytics, the deferred multi-device sync design (replaying per-device logs in order is the only correct way to merge offline scheduling from two devices), and future AI features. FSRS scheduling is one small part of it. Its storage is covered in `storage/Storage.md`; MVP only requires the scheduling fields above plus the bounded event log.
