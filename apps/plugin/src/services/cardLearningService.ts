// Storage-layer service: the only sanctioned caller of storage/
// cardLearning.ts (docs/client/Client.md: "everything goes through
// services"). Builds the `CardLearningPersistence` sink that state/
// learning.ts's `attachCardLearningPersistence` takes, plus the one-time
// legacy-`.relief`-import, full-map-hydration, and expired-tombstone-sweep
// entry points that state/actions.ts's `loadCanvasIntoStore` calls on
// Canvas load.
import type { PluginDatabase } from "../storage/pluginDb.js";
import type { CardLearningState } from "@marble/types";
import type { LegacyCardLearning } from "../storage/relief.js";
import type { CardLearningPersistence } from "../state/learning.js";
import {
  deleteCardLearning,
  ensureCardLearningTable,
  importCardLearningIfAbsent,
  loadAllCardLearning,
  loadDisabledCardLearning,
  purgeExpiredDisabledCardLearning,
  setCardLearningDisabledAt,
  upsertCardLearning,
} from "../storage/cardLearning.js";

/** One-time import of legacy embedded `.relief` learning blobs (REVIEW-008,
 * docs/data-model/Learning.md: scheduling lives only in SQLite, keyed by
 * card id). `importCardLearningIfAbsent` never overwrites an existing row,
 * so existing scheduling is never silently reset by re-opening an
 * already-migrated file. */
export function importLegacyCardLearning(db: PluginDatabase, entries: LegacyCardLearning[], canvasId: string): void {
  if (entries.length === 0) return;
  ensureCardLearningTable(db);
  for (const { cardId, learning } of entries) {
    importCardLearningIfAbsent(db, cardId, canvasId, learning);
  }
}

/** Loads every persisted card_learning row for this Canvas, for hydrating
 * the in-memory store at Canvas load (state/learning.ts). */
export function loadCardLearningMap(db: PluginDatabase, canvasId: string): Map<string, CardLearningState> {
  ensureCardLearningTable(db);
  return loadAllCardLearning(db, canvasId);
}

/** Loads every currently-tombstoned card's `disabled_at` for this Canvas,
 * for hydrating the in-memory disable-tombstone map (state/learning.ts). */
export function loadCardLearningDisabledAt(db: PluginDatabase, canvasId: string): Map<string, string> {
  ensureCardLearningTable(db);
  return loadDisabledCardLearning(db, canvasId);
}

/** The opportunistic grace-window sweep (docs/data-model/Learning.md,
 * "Disabling and re-enabling review": "opportunistically swept on canvas
 * load") — purges this Canvas's rows tombstoned longer than `graceDays`.
 * Runs before hydration so a freshly-loaded store never carries an
 * already-expired tombstone. */
export function sweepExpiredCardLearning(db: PluginDatabase, canvasId: string, now: Date, graceDays: number): void {
  ensureCardLearningTable(db);
  const cutoffIso = new Date(now.getTime() - graceDays * 24 * 60 * 60 * 1000).toISOString();
  purgeExpiredDisabledCardLearning(db, canvasId, cutoffIso);
}

/** Builds a SQLite-backed `CardLearningPersistence` sink for live grading
 * writes plus disable/resume/purge writes. Pass the result to
 * `attachCardLearningPersistence` (state/learning.ts). `canvasId` is
 * captured once since every row this sink writes belongs to the Canvas it
 * was attached to (mirrors services/undoService.ts's `createUndoPersistence`). */
export function createCardLearningPersistence(db: PluginDatabase, canvasId: string): CardLearningPersistence {
  ensureCardLearningTable(db);
  return {
    save(cardId: string, state: CardLearningState): void {
      upsertCardLearning(db, cardId, canvasId, state);
    },
    setDisabledAt(cardId: string, disabledAt: string | null): void {
      setCardLearningDisabledAt(db, cardId, disabledAt);
    },
    delete(cardId: string): void {
      deleteCardLearning(db, cardId);
    },
  };
}
