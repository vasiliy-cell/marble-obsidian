# Review (client)

Version: MVP v1

Review is the learning mode that reinforces knowledge with spaced repetition. It combines Canvas visualization, the Card's two-sided model, FSRS scheduling, and user feedback. This document covers both the Review UI and the Review Engine — they are one client-side subsystem.

Review is fully client-side and works completely offline (Principle 2). It never modifies Card content — it only changes how review-enabled cards are presented and updates their learning state (`data-model/Learning.md`).

## Enabling review

Cards are **not** added to review automatically. Each card has an independent `reviewEnabled` flag (`data-model/Card.md`). The user toggles it from the card's floating toolbar. Enabling review creates (or resumes — see below) the card's `CardLearningState`; disabling removes the card from future sessions but leaves it on the Canvas. Disabling does not immediately delete the card's learning state — re-enabling within the configurable grace window resumes prior progress; past the window, state is purged and the card starts fresh (`data-model/Learning.md` → Disabling and re-enabling review).

```
Card + Learning State → Reviewable Card
```

### Default Review Mode (user setting)

A user setting, **Default Review Mode**, controls the initial `reviewEnabled` value for **AI-generated** cards, so the user isn't stuck toggling 30 fresh cards one by one before the "generate → review" loop works:

- **Review on** — generated cards arrive with `reviewEnabled: true` (ready to study immediately) (default, project-owner decision 2026-07-24: found more convenient in practice than opting each freshly generated card in one by one).
- **Review off** — generated cards arrive with `reviewEnabled: false`; the user opts cards in individually.

The client applies this setting when it materializes an AI generation (`backend/AI.md`, `storage/Storage.md`) — and, as of project-owner decision 2026-07-25, to every manually created card too (double-click-to-create and the right-click "Create Card" menu entry, `client/Canvas.md`): both read the setting fresh at creation time, the same way AI generation does, rather than manual cards always starting review-off regardless of the setting. Either path must hydrate that card's own `CardLearningState` the same instant it sets `reviewEnabled: true` — setting the flag alone (with no learning state behind it yet) leaves the card invisible to the Review Queue despite its own toolbar reading "enabled" (live testing, project-owner decision 2026-07-25: exactly this gap surfaced as a card only becoming reviewable after the user manually disabled and re-enabled it, since only the disable/re-enable toggle's own action was creating the learning state).

## Default side

Each card has a `defaultSide` (MVP default: `front`). Normal Canvas mode always respects it. Review Mode changes only the rendering layer — it flips review-enabled cards to reveal **the side opposite `defaultSide`** (showing `back` when `defaultSide` is `front`, the common case — never a side hardcoded regardless of what `defaultSide` actually is), leaves non-review cards untouched, and restores normal rendering on exit. Card data is never modified.

## Scheduling: FSRS

MVP uses **FSRS (Free Spaced Repetition Scheduler)** via the official model — no custom algorithm. Rationale: modern, open source, materially better than SM-2, widely adopted, future-proof. The plugin owns the UX around FSRS; FSRS owns the interval math.

```
Client (UI + feedback)  →  Review Engine  →  FSRS  →  Learning State
```

The client displays the card, collects feedback, and shows results. The Review Engine selects the next card, updates learning state, and computes the next review date. The client never calculates scheduling itself.

## Review session

A session is a sequence of due cards selected by the scheduler:

```
Start → select next card → move camera → show review side → user thinks → flip →
user rates recall → update FSRS → next card → … → finish
```

The **Review Queue** is generated dynamically from cards that are review-enabled and due — and stays dynamic through the whole session, not a fixed snapshot taken once at Start. Concretely: after every grade, the Engine re-checks which cards are currently due rather than only consulting the list it started with. This matters specifically for **Again** (and, less aggressively, **Hard**): FSRS's own short-term/relearning scheduling for a low grade normally produces a next-due time on the order of minutes, not the next calendar day — short enough to fall back within the same sitting — so a card graded Again should reasonably reappear later in the *same* session once its rescheduled due time arrives, exactly like Anki, rather than only resurfacing in some future session. The Canvas stores no separate review order.

The user starts a session from a visible Start Review control in the Marble view (also exposed as an Obsidian command). The control shows the number of currently due cards; with zero due cards it communicates that instead of starting an empty session. The user can end a session early at any time via a visible End Session control, occupying that same fixed position Start Review held before the session began (the top of the view) — swapping in place for it rather than appearing somewhere new; ending early keeps all grades already given, shows the summary for the cards completed so far, and returns rendering to normal (`client/Canvas.md`'s editing lock does not apply to Review — the Canvas stays editable throughout, per "AI independence" below). End Session is a distinct grading action's opposite, not a fifth option alongside the four grade buttons below — it must be structurally separated from them (its own position at the top, not merely a fifth item in the grade menu below), so a user scanning the view has a clear cue that it stops the session rather than grading the current card.

## Rating

MVP exposes the full **four FSRS grades**:

```
Again      Hard      Good      Easy
```

Each maps directly to the corresponding FSRS rating — no translation layer. This gives FSRS the signal it's designed for and produces better scheduling than a binary Know/Don't-Know split.

Visually, the four grade buttons attach directly to the current review card as one unified menu (the same "Selection toolbars" treatment `client/Canvas.md` describes for a selected card/edge/group's own action menu) rather than four separate buttons — sitting neatly below the card, not loose elsewhere in the view. The card currently being reviewed is itself visually highlighted (its own shadow/border rendered in the theme's accent color) so it's unambiguous which card the grade buttons apply to.

## Spatial navigation

Reviews happen inside the Canvas, never in a separate flashcard list. The viewport animates smoothly to the next card — navigation, not teleportation. The user keeps full control throughout: zoom, pan, and inspect nearby cards. The only automatic behavior is focusing the current review card. The Canvas performs the movement (`client/Canvas.md`); Review only requests it.

## Session completion

The session ends when no due cards remain. The user gets: completed-card count, a performance summary, and next-review info — shown as a single, prominent, centered summary panel (not a small inline strip tucked to one side), matching the weight of finishing a whole study session. The Canvas stays fully editable before, during, and after a session.

## AI independence

The Review Engine requires no AI and no backend. Manually created and AI-generated cards behave identically — the scheduler treats every card the same.

## Future review modes (out of MVP)

FSRS stays the scheduler; future modes add *how* recall is tested, not *when*:

- AI-generated quizzes, open-ended questions, relationship questions, reasoning questions, mental-model questions.

Optional future levels of understanding: **Recall** (facts) → **Relationship** (connections) → **Reasoning** (apply to new situations) → **Mental Model** (explain whole systems). All out of MVP; see `roadmap/`.

## UX principles

- **Non-destructive** — review never changes card content.
- **Spatial learning** — the user learns inside the graph.
- **User control** — review guides navigation but never seizes the Canvas.
- **Separation** — Card stores knowledge, Review manages repetition, FSRS manages scheduling, Canvas manages spatial layout.
