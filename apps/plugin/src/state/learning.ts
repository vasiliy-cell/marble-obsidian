// Live FSRS scheduling state, kept off the Card (docs/data-model/Card.md:
// "The Card carries only the reviewEnabled flag — no scheduling data. A
// card's CardLearningState is looked up by card id from SQLite; it is never
// embedded in the Card"). Mirrors state/undo.ts's WeakMap-keyed-by-AppStore
// + optional attached SQLite sink shape: an in-memory card-id -> state map
// works with no sink attached (docs/client/Client.md, "Error isolation"),
// and services/cardLearningService.ts supplies the real sink plus the
// hydration data loaded at Canvas open.
//
// REVIEW-009 adds a second, separate in-memory map for each tombstoned
// card's `disabledAt` (docs/data-model/Learning.md, "Disabling and
// re-enabling review"). It's tracked apart from `states` rather than folded
// into `CardLearningState` itself, since `disabledAt` is storage-layer
// bookkeeping, not FSRS-facing data (data-model/Learning.md's `structure`
// section has no such field) — keeping it separate also means
// `hydrateCardLearning`/`getCardLearning`/`setCardLearning`'s existing
// signatures (and every caller of them) are untouched by this addition.
import type { CardLearningState } from "@marble/types";
import type { AppStore } from "./appStore.js";

export interface CardLearningPersistence {
  save(cardId: string, state: CardLearningState): void;
  setDisabledAt(cardId: string, disabledAt: string | null): void;
  delete(cardId: string): void;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

class LearningManager {
  private readonly states = new Map<string, CardLearningState>();
  private readonly disabledAt = new Map<string, string>();
  private persistence: CardLearningPersistence | undefined;

  attachPersistence(persistence: CardLearningPersistence): void {
    this.persistence = persistence;
  }

  /** Bulk-loads already-persisted state (Canvas open) without re-triggering
   * a write back to the same row. */
  hydrate(entries: Map<string, CardLearningState>): void {
    for (const [cardId, state] of entries) this.states.set(cardId, state);
  }

  /** Bulk-loads already-persisted disable tombstones (Canvas open) — same
   * no-write-back contract as `hydrate`. */
  hydrateDisabledAt(entries: Map<string, string>): void {
    for (const [cardId, timestamp] of entries) this.disabledAt.set(cardId, timestamp);
  }

  get(cardId: string): CardLearningState | undefined {
    return this.states.get(cardId);
  }

  set(cardId: string, state: CardLearningState): void {
    this.states.set(cardId, state);
    this.persistence?.save(cardId, state);
  }

  /** Tombstones a card's state without deleting it (docs/client/Review.md,
   * "Enabling review": "disabling removes the card from future sessions but
   * leaves it on the Canvas" — the learning state stays right there with
   * it). A no-op if the card has no state to tombstone. */
  disable(cardId: string, timestamp: string): void {
    if (!this.states.has(cardId)) return;
    this.disabledAt.set(cardId, timestamp);
    this.persistence?.setDisabledAt(cardId, timestamp);
  }

  /** Whether re-enabling `cardId` right now should resume its prior state
   * rather than start fresh: it must actually be tombstoned, and still
   * within the grace window. */
  canResume(cardId: string, now: Date, graceDays: number): boolean {
    const timestamp = this.disabledAt.get(cardId);
    if (timestamp === undefined || !this.states.has(cardId)) return false;
    return now.getTime() - new Date(timestamp).getTime() <= graceDays * MS_PER_DAY;
  }

  /** Clears the tombstone, resuming the existing (untouched) state. */
  resume(cardId: string): void {
    this.disabledAt.delete(cardId);
    this.persistence?.setDisabledAt(cardId, null);
  }

  /** Drops a card's state outright — the past-grace-window re-enable path,
   * which must start fresh rather than resume. */
  purge(cardId: string): void {
    this.states.delete(cardId);
    this.disabledAt.delete(cardId);
    this.persistence?.delete(cardId);
  }
}

const managers = new WeakMap<AppStore, LearningManager>();

function getLearningManager(store: AppStore): LearningManager {
  let manager = managers.get(store);
  if (!manager) {
    manager = new LearningManager();
    managers.set(store, manager);
  }
  return manager;
}

/** Attaches a SQLite-backed sink (services/cardLearningService.ts) so grading
 * writes persist; without this, scheduling still works purely in memory for
 * this store's lifetime. */
export function attachCardLearningPersistence(store: AppStore, persistence: CardLearningPersistence): void {
  getLearningManager(store).attachPersistence(persistence);
}

/** Loads already-persisted card_learning rows into memory (Canvas open) —
 * does not call back into the persistence sink, since this data already
 * came from it. */
export function hydrateCardLearning(store: AppStore, entries: Map<string, CardLearningState>): void {
  getLearningManager(store).hydrate(entries);
}

/** Loads already-persisted disable tombstones into memory (Canvas open) —
 * same no-write-back contract as `hydrateCardLearning`. */
export function hydrateCardLearningDisabledAt(store: AppStore, entries: Map<string, string>): void {
  getLearningManager(store).hydrateDisabledAt(entries);
}

/** A Card's current `CardLearningState`, if any (`undefined` for a card
 * that's never been review-enabled, or whose state hasn't loaded yet). */
export function getCardLearning(store: AppStore, cardId: string): CardLearningState | undefined {
  return getLearningManager(store).get(cardId);
}

/** Records a Card's new `CardLearningState` (enabling review, or grading)
 * and persists it if a sink is attached. */
export function setCardLearning(store: AppStore, cardId: string, state: CardLearningState): void {
  getLearningManager(store).set(cardId, state);
}

/** Tombstones a card's learning state (docs/data-model/Learning.md,
 * "Disabling and re-enabling review") — disabling review, not deleting it. */
export function disableCardLearning(store: AppStore, cardId: string, timestamp: string): void {
  getLearningManager(store).disable(cardId, timestamp);
}

/** Whether re-enabling `cardId` right now should resume its tombstoned
 * state rather than start fresh (docs/data-model/Learning.md, "within the
 * grace window, re-enabling resumes the existing state; past the window,
 * the state is gone and re-enabling starts fresh"). */
export function canResumeCardLearning(store: AppStore, cardId: string, now: Date, graceDays: number): boolean {
  return getLearningManager(store).canResume(cardId, now, graceDays);
}

/** Resumes a tombstoned card's prior state unchanged, clearing the
 * tombstone. */
export function resumeCardLearning(store: AppStore, cardId: string): void {
  getLearningManager(store).resume(cardId);
}

/** Purges a card's learning state outright (past-grace-window re-enable, or
 * any other case that must start fresh rather than resume). */
export function purgeCardLearning(store: AppStore, cardId: string): void {
  getLearningManager(store).purge(cardId);
}
