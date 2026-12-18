// Undo / redo transaction system (docs/client/Client.md, "Undo / Redo":
// "Every user action is a transaction recording operation, timestamp,
// affected objects, and previous/new values. Manual edits are individual
// transactions... Undo history is local (SQLite)."). AI generation as a
// single transaction is explicitly "added later" — out of scope here.
//
// The stack lives in a WeakMap keyed by AppStore, not a new AppState field:
// Client.md's canonical state shape lists exactly `{ canvas, chat,
// selection, review, pending, sources, viewport }`, so an `undo` bucket has
// no place there (the same reasoning CLIENT-013 applied to editingCardId).
// SQLite persistence is an optional attached sink (services/undoService.ts)
// — undo/redo work entirely in-memory with no sink attached, so a storage
// failure never disables undo itself (docs/client/Client.md, "Error
// isolation").
import type { Canvas, Card, Edge, Group, NoteNode } from "@marble/types";
import type { AppStore } from "./appStore.js";

// CLIENT-190: "note" joins card/edge/group as a full undoable entity kind
// (docs/data-model/NoteNode.md: "movable/resizable/colorable like other
// nodes"; docs/client/Client.md, "Undo / Redo": "Every user action is a
// transaction" — nothing carves NoteNode out of that). Without this,
// `record()`'s own `if (changes.length === 0) return` below would silently
// drop every NoteNode transaction (`diffCanvas` never seeing a `notes`
// change at all), so moving/resizing/coloring/deleting a NoteNode would be
// unrecoverable via Undo/Redo, unlike every other node type.
export type EntityKind = "card" | "edge" | "group" | "note";
type Entity = Card | Edge | Group | NoteNode;

/** One Card/Edge/Group's previous and next value within a transaction.
 * `prev: null` means the entity was created; `next: null` means it was
 * deleted; both non-null means it was updated in place. */
export interface EntityChange {
  kind: EntityKind;
  id: string;
  prev: Entity | null;
  next: Entity | null;
}

export interface Transaction {
  id: string;
  op: string;
  timestamp: string;
  changes: EntityChange[];
}

export interface TransactionPersistence {
  save(transaction: Transaction): void;
  setUndone(transactionId: string, undone: boolean): void;
}

function diffList<T extends Entity>(kind: EntityKind, prev: T[], next: T[]): EntityChange[] {
  const changes: EntityChange[] = [];
  const prevById = new Map(prev.map((item) => [item.id, item]));
  const seen = new Set<string>();
  for (const nextItem of next) {
    seen.add(nextItem.id);
    const prevItem = prevById.get(nextItem.id);
    if (!prevItem) {
      changes.push({ kind, id: nextItem.id, prev: null, next: nextItem });
    } else if (prevItem !== nextItem) {
      changes.push({ kind, id: nextItem.id, prev: prevItem, next: nextItem });
    }
  }
  for (const prevItem of prev) {
    if (!seen.has(prevItem.id)) {
      changes.push({ kind, id: prevItem.id, prev: prevItem, next: null });
    }
  }
  return changes;
}

/** Diffs two Canvas snapshots into the Card/Edge/Group changes between them
 * (docs/client/Client.md: "affected objects, and previous/new values"). */
export function diffCanvas(prev: Canvas, next: Canvas): EntityChange[] {
  return [
    ...diffList("card", prev.cards, next.cards),
    ...diffList("edge", prev.edges, next.edges),
    ...diffList("group", prev.groups, next.groups),
    ...diffList("note", prev.notes, next.notes),
  ];
}

function applyEntityChanges<T extends { id: string }>(
  list: T[],
  changes: EntityChange[],
  kind: EntityKind,
  direction: "prev" | "next",
): T[] {
  const relevant = changes.filter((change) => change.kind === kind);
  if (relevant.length === 0) return list;
  const byId = new Map(relevant.map((change) => [change.id, change]));
  const result: T[] = [];
  for (const item of list) {
    const change = byId.get(item.id);
    if (!change) {
      result.push(item);
      continue;
    }
    const value = change[direction] as T | null;
    if (value) result.push(value);
  }
  const present = new Set(list.map((item) => item.id));
  for (const change of relevant) {
    if (present.has(change.id)) continue;
    const value = change[direction] as T | null;
    if (value) result.push(value);
  }
  return result;
}

/** Rewinds (`direction: "prev"`) or replays (`direction: "next"`) a set of
 * entity changes onto a Canvas. */
export function applyCanvasChanges(canvas: Canvas, changes: EntityChange[], direction: "prev" | "next"): Canvas {
  return {
    ...canvas,
    cards: applyEntityChanges(canvas.cards, changes, "card", direction),
    edges: applyEntityChanges(canvas.edges, changes, "edge", direction),
    groups: applyEntityChanges(canvas.groups, changes, "group", direction),
    notes: applyEntityChanges(canvas.notes, changes, "note", direction),
  };
}

interface StackEntry {
  canvasId: string;
  transaction: Transaction;
}

class UndoManager {
  private undoStack: StackEntry[] = [];
  private redoStack: StackEntry[] = [];
  private persistence: TransactionPersistence | undefined;

  attachPersistence(persistence: TransactionPersistence): void {
    this.persistence = persistence;
  }

  record(canvasId: string, op: string, changes: EntityChange[]): void {
    if (changes.length === 0) return;
    const transaction: Transaction = {
      id: crypto.randomUUID(),
      op,
      timestamp: new Date().toISOString(),
      changes,
    };
    this.undoStack.push({ canvasId, transaction });
    this.redoStack = [];
    this.persistence?.save(transaction);
  }

  undo(store: AppStore): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;
    const { canvas } = store.getState();
    if (!canvas || canvas.id !== entry.canvasId) return false;
    store.setState({ canvas: applyCanvasChanges(canvas, entry.transaction.changes, "prev") });
    this.redoStack.push(entry);
    this.persistence?.setUndone(entry.transaction.id, true);
    return true;
  }

  redo(store: AppStore): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;
    const { canvas } = store.getState();
    if (!canvas || canvas.id !== entry.canvasId) return false;
    store.setState({ canvas: applyCanvasChanges(canvas, entry.transaction.changes, "next") });
    this.undoStack.push(entry);
    this.persistence?.setUndone(entry.transaction.id, false);
    return true;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }
}

const managers = new WeakMap<AppStore, UndoManager>();

function getUndoManager(store: AppStore): UndoManager {
  let manager = managers.get(store);
  if (!manager) {
    manager = new UndoManager();
    managers.set(store, manager);
  }
  return manager;
}

/** Attaches a SQLite-backed sink (services/undoService.ts) so recorded
 * transactions persist; without this, undo/redo still work purely in
 * memory for this store's lifetime. */
export function attachUndoPersistence(store: AppStore, persistence: TransactionPersistence): void {
  getUndoManager(store).attachPersistence(persistence);
}

/** Diffs `prevCanvas` -> `nextCanvas` and records the result as one
 * transaction, so manual edits undo as the single action they were
 * performed as (docs/client/Client.md: "Manual edits are individual
 * transactions"). A no-op if nothing actually changed. */
export function recordCanvasTransaction(store: AppStore, op: string, prevCanvas: Canvas, nextCanvas: Canvas): void {
  getUndoManager(store).record(nextCanvas.id, op, diffCanvas(prevCanvas, nextCanvas));
}

/** Reverts the most recent transaction (acceptance: "Undo reverts the
 * previous transaction"). Returns whether a transaction was reverted. */
export function undoLastTransaction(store: AppStore): boolean {
  return getUndoManager(store).undo(store);
}

/** Re-applies the most recently undone transaction. Returns whether a
 * transaction was replayed. */
export function redoLastTransaction(store: AppStore): boolean {
  return getUndoManager(store).redo(store);
}

export function canUndo(store: AppStore): boolean {
  return getUndoManager(store).canUndo();
}

export function canRedo(store: AppStore): boolean {
  return getUndoManager(store).canRedo();
}
