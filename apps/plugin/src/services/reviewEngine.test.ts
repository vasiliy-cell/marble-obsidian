import { describe, expect, it } from "vitest";
import type { Card, CardLearningState } from "@marble/types";
import { buildReviewQueue, gradeCard, Rating } from "./reviewEngine.js";

function newLearningState(now: string): CardLearningState {
  // Mirrors actions.ts's `createLearningState` (REVIEW-001): a freshly
  // review-enabled card is zeroed and immediately due.
  return { stability: 0, difficulty: 0, dueDate: now, lastReview: now, repetitions: 0, lapses: 0 };
}

function makeCard(overrides: Partial<Card> & { id: string }): Card {
  return {
    title: overrides.id,
    front: "",
    back: "",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** `buildReviewQueue` looks up learning state by card id (docs/data-model/
 * Card.md: never embedded on the Card) — tests build a plain id -> state map
 * standing in for state/learning.ts's live store. */
function learningLookup(entries: Record<string, CardLearningState>): (cardId: string) => CardLearningState | undefined {
  return (cardId) => entries[cardId];
}

describe("gradeCard", () => {
  it("updates dueDate, stability, and difficulty on a graded card (acceptance)", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const learning = newLearningState(now.toISOString());

    const graded = gradeCard(learning, Rating.Good, now);

    expect(new Date(graded.dueDate).getTime()).toBeGreaterThan(now.getTime());
    expect(graded.stability).toBeGreaterThan(0);
    expect(graded.difficulty).toBeGreaterThan(0);
    expect(graded.repetitions).toBe(1);
    expect(graded.lastReview).toBe(now.toISOString());
  });

  it("does not mutate the input learning state", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const learning = newLearningState(now.toISOString());
    const snapshot = { ...learning };

    gradeCard(learning, Rating.Good, now);

    expect(learning).toEqual(snapshot);
  });

  it("produces real FSRS scheduling math, not a stub (Easy schedules further out than Again)", () => {
    const now = new Date("2026-01-01T00:00:00.000Z");
    const learning = newLearningState(now.toISOString());

    const again = gradeCard(learning, Rating.Again, now);
    const easy = gradeCard(learning, Rating.Easy, now);

    expect(new Date(easy.dueDate).getTime()).toBeGreaterThan(new Date(again.dueDate).getTime());
    expect(easy.stability).toBeGreaterThan(again.stability);
  });

  it("a lapse (Again) on an already-learning card increments lapses", () => {
    const now = new Date("2026-01-10T00:00:00.000Z");
    const reviewedOnce: CardLearningState = {
      stability: 5,
      difficulty: 5,
      dueDate: "2026-01-10T00:00:00.000Z",
      lastReview: "2026-01-05T00:00:00.000Z",
      repetitions: 1,
      lapses: 0,
    };

    const graded = gradeCard(reviewedOnce, Rating.Again, now);

    expect(graded.lapses).toBe(1);
    expect(graded.repetitions).toBe(2);
    expect(graded.lastReview).toBe(now.toISOString());
  });

  it("scheduling reacts to elapsed time since lastReview, not just the grade", () => {
    const reviewedOnce: CardLearningState = {
      stability: 5,
      difficulty: 5,
      dueDate: "2026-01-10T00:00:00.000Z",
      lastReview: "2026-01-05T00:00:00.000Z",
      repetitions: 1,
      lapses: 0,
    };

    const gradedSoon = gradeCard(reviewedOnce, Rating.Good, new Date("2026-01-06T00:00:00.000Z"));
    const gradedLate = gradeCard(reviewedOnce, Rating.Good, new Date("2026-02-01T00:00:00.000Z"));

    expect(gradedSoon.stability).not.toBe(gradedLate.stability);
  });
});

describe("buildReviewQueue", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  it("contains only enabled + due cards (acceptance)", () => {
    const dueEnabled = makeCard({ id: "due-enabled", reviewEnabled: true });
    const dueDisabled = makeCard({ id: "due-disabled", reviewEnabled: false });
    const notDueEnabled = makeCard({ id: "not-due-enabled", reviewEnabled: true });
    const getLearning = learningLookup({
      "due-enabled": newLearningState("2026-01-09T00:00:00.000Z"),
      "due-disabled": newLearningState("2026-01-09T00:00:00.000Z"),
      "not-due-enabled": newLearningState("2026-01-15T00:00:00.000Z"),
    });

    const queue = buildReviewQueue([dueEnabled, dueDisabled, notDueEnabled], getLearning, now);

    expect(queue.map((c) => c.id)).toEqual(["due-enabled"]);
  });

  it("treats a card due exactly now as due", () => {
    const card = makeCard({ id: "due-now", reviewEnabled: true });
    const getLearning = learningLookup({ "due-now": newLearningState(now.toISOString()) });

    expect(buildReviewQueue([card], getLearning, now).map((c) => c.id)).toEqual(["due-now"]);
  });

  it("excludes a review-enabled card with no hydrated learning state yet", () => {
    const card = makeCard({ id: "unhydrated", reviewEnabled: true });

    expect(buildReviewQueue([card], learningLookup({}), now)).toEqual([]);
  });

  it("rebuilds dynamically from the current cards each call (acceptance)", () => {
    const card = makeCard({ id: "card-1", reviewEnabled: true });
    const getLearning = learningLookup({ "card-1": newLearningState("2026-01-09T00:00:00.000Z") });

    expect(buildReviewQueue([card], getLearning, now).map((c) => c.id)).toEqual(["card-1"]);

    // Disabling the card and rebuilding reflects the new state immediately —
    // there is no cached/stale queue to invalidate.
    const disabled = { ...card, reviewEnabled: false };
    expect(buildReviewQueue([disabled], getLearning, now)).toEqual([]);

    // Re-enabling brings it back on the very next build.
    const reEnabled = { ...disabled, reviewEnabled: true };
    expect(buildReviewQueue([reEnabled], getLearning, now).map((c) => c.id)).toEqual(["card-1"]);
  });

  it("orders the queue by dueDate ascending (most overdue first)", () => {
    const leastOverdue = makeCard({ id: "least-overdue", reviewEnabled: true });
    const mostOverdue = makeCard({ id: "most-overdue", reviewEnabled: true });
    const getLearning = learningLookup({
      "least-overdue": newLearningState("2026-01-09T00:00:00.000Z"),
      "most-overdue": newLearningState("2026-01-01T00:00:00.000Z"),
    });

    const queue = buildReviewQueue([leastOverdue, mostOverdue], getLearning, now);

    expect(queue.map((c) => c.id)).toEqual(["most-overdue", "least-overdue"]);
  });

  it("returns an empty queue when nothing is enabled or due", () => {
    const notDue = makeCard({ id: "not-due", reviewEnabled: true });
    const getLearning = learningLookup({ "not-due": newLearningState("2026-02-01T00:00:00.000Z") });

    expect(buildReviewQueue([notDue], getLearning, now)).toEqual([]);
  });
});
