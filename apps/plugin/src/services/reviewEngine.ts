// Review Engine: the only code that imports ts-fsrs and computes scheduling
// math (docs/client/Review.md: "Client (UI + feedback) -> Review Engine ->
// FSRS -> Learning State... The client never calculates scheduling itself.").
// The future grading UI (REVIEW-004/005) calls `gradeCard`; nothing else
// should reach into ts-fsrs directly or hand-roll interval math.
import { fsrs, Grades, Rating, State } from "ts-fsrs";
import type { Card as FsrsCard, CardInput, Grade } from "ts-fsrs";
import type { Card, CardLearningState } from "@marble/types";

export type { Grade };
export { Rating };

/** A zeroed tally for all four FSRS grades (REVIEW-007's session
 * `gradeCounts`), keyed off ts-fsrs's own `Grades` constant rather than
 * hardcoding Again/Hard/Good/Easy a second time here. */
export function createEmptyGradeCounts(): Record<Grade, number> {
  return Object.fromEntries(Grades.map((grade) => [grade, 0])) as Record<Grade, number>;
}

// `enable_short_term: true` (ts-fsrs's own default) keeps FSRS's
// sub-day Learning/Relearning steps active — CLIENT-096, docs/client/
// Review.md's "Review session": grading Again (and, less aggressively,
// Hard) must produce a next-due time on the order of minutes so the card
// can resurface later in the *same* sitting, exactly like Anki. With
// short-term disabled, every grade — including Again — jumped straight to
// a multi-day long-term interval, so a lapsed card could never reappear
// before the session ended.
const engine = fsrs({ enable_short_term: true });

function toFsrsCard(learning: CardLearningState): CardInput {
  const isNew = learning.repetitions === 0;
  return {
    due: new Date(learning.dueDate),
    stability: learning.stability,
    difficulty: learning.difficulty,
    elapsed_days: 0,
    scheduled_days: 0,
    // `CardLearningState` (data-model/Learning.md) has no field for FSRS's
    // own `State`/in-progress step count, so a card that's still mid-way
    // through Learning/Relearning steps across two separate grades gets
    // approximated as freshly `State.Review` here (see `state` below) once
    // it has any `repetitions` at all. This is a deliberate simplification,
    // not full step-by-step fidelity: re-grading it Again still lands back
    // in `Relearning` via `relearning_steps` (still a short, same-session
    // interval), and Good/Easy still produce a long-term interval either
    // way — the two outcomes docs/client/Review.md actually requires.
    learning_steps: 0,
    reps: learning.repetitions,
    lapses: learning.lapses,
    state: isNew ? State.New : State.Review,
    // Unused by the long-term scheduler for a New card (it hardcodes a
    // zero elapsed interval instead), so a placeholder `lastReview`
    // sentinel from REVIEW-001 (`lastReview === dueDate === now`) never
    // reaches FSRS's real elapsed-days math.
    last_review: isNew ? undefined : new Date(learning.lastReview),
  };
}

function fromFsrsCard(card: FsrsCard): CardLearningState {
  return {
    stability: card.stability,
    difficulty: card.difficulty,
    dueDate: card.due.toISOString(),
    lastReview: (card.last_review ?? card.due).toISOString(),
    repetitions: card.reps,
    lapses: card.lapses,
  };
}

/**
 * Grades a review-enabled Card and returns its next `CardLearningState`.
 * This is the only place scheduling math happens; the `dueDate`/`stability`/
 * `difficulty` all come straight out of FSRS, not recomputed here.
 */
export function gradeCard(
  learning: CardLearningState,
  grade: Grade,
  now: Date = new Date(),
): CardLearningState {
  const { card } = engine.next(toFsrsCard(learning), now, grade);
  return fromFsrsCard(card);
}

/**
 * Builds the Review Queue (docs/client/Review.md, "Review session": "The
 * Review Queue is generated dynamically from cards that are review-enabled
 * and due ... and stays dynamic through the whole session, not a fixed
 * snapshot taken once at Start."). Callers (state/actions.ts) re-run this
 * both at session start and again after every grade (CLIENT-096) — never
 * only once — so a card whose FSRS-rescheduled due time still falls within
 * the session (a same-session Again/Hard requeue) reappears on the very
 * next rebuild. Nothing here is stored back onto the Canvas or Card.
 *
 * `getLearning` looks up a Card's current `CardLearningState` by id
 * (docs/data-model/Card.md: scheduling is never embedded in the Card —
 * state/learning.ts is the caller's usual source). A card with no learning
 * state yet (review just enabled, not hydrated) is excluded rather than
 * treated as due.
 *
 * Ordered by `dueDate` ascending (most overdue first) since Review.md
 * doesn't specify an order beyond "enabled and due" — this is the only
 * ordering FSRS's own due date already gives for free.
 */
export function buildReviewQueue(
  cards: Card[],
  getLearning: (cardId: string) => CardLearningState | undefined,
  now: Date = new Date(),
): Card[] {
  return cards
    .map((card) => ({ card, learning: card.reviewEnabled ? getLearning(card.id) : undefined }))
    .filter((entry): entry is { card: Card; learning: CardLearningState } =>
      entry.learning !== undefined && new Date(entry.learning.dueDate).getTime() <= now.getTime(),
    )
    .sort((a, b) => new Date(a.learning.dueDate).getTime() - new Date(b.learning.dueDate).getTime())
    .map(({ card }) => card);
}
