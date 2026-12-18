// Canonical: docs/data-model/Learning.md

/** ISO 8601 timestamp string. */
export type Timestamp = string;

/**
 * A Card's FSRS scheduling state. Exists only for review-enabled cards,
 * stored separately from the Card so knowledge stays immutable while
 * memory evolves independently.
 */
export interface CardLearningState {
  stability: number;
  difficulty: number;

  dueDate: Timestamp;
  lastReview: Timestamp;

  repetitions: number;
  lapses: number;
}
