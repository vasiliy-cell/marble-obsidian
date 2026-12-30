// Extracted from main.ts so the "Marble: Undo"/"Marble: Redo" commands
// (CLIENT-040, docs/client/Client.md "Undo / Redo") are testable without
// instantiating a real Obsidian Plugin/Workspace/ItemView at runtime — same
// rationale as activateCanvasView.ts, and the same `getViewType()` match
// (rather than `instanceof CanvasView`) so this module needs no value-import
// of CanvasView.tsx's own React/ItemView wiring (viewTypes.ts's own comment:
// obsidian's package has no runtime build outside the Obsidian app itself).
import type { App } from "obsidian";
import { dueReviewCount, redo, startReviewSession, undo } from "../state/actions.js";
import type { AppStore } from "../state/appStore.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/** The one thing this module needs from the focused view — matches
 * CanvasView.tsx's public `getStore()`. */
interface CanvasLeafView {
  getViewType(): string;
  getStore(): AppStore;
}

/** The focused Canvas view's store, or `null` when the active leaf isn't a
 * Marble view (docs/client/Client.md, "Undo / Redo": commands act "whenever
 * the Marble view has focus"). Exported for "Marble: Import Obsidian
 * Canvas" (main.ts, CLIENT-256) — the command-palette counterpart to
 * ImportCanvasButton.tsx's own empty-Canvas call-to-action, which instead
 * reads its store from React context since it's always rendered inside a
 * focused Marble view already. */
export function getFocusedCanvasStore(app: App): AppStore | null {
  const view = app.workspace.activeLeaf?.view as CanvasLeafView | undefined;
  if (!view || view.getViewType() !== VIEW_TYPE_CANVAS) return null;
  return view.getStore();
}

/** "Marble: Undo" command body (main.ts). A no-op, not an error, when no
 * Marble view is focused (acceptance: "without hijacking the shortcut in
 * other Obsidian views") — `undo` itself (state/actions.ts) separately
 * no-ops mid-generation or with an empty undo stack. */
export function undoFocusedCanvas(app: App): void {
  const store = getFocusedCanvasStore(app);
  if (store) undo(store);
}

/** "Marble: Redo" command body (main.ts). Same no-op guarantees as
 * `undoFocusedCanvas` above. */
export function redoFocusedCanvas(app: App): void {
  const store = getFocusedCanvasStore(app);
  if (store) redo(store);
}

/** Outcome of `startReviewFocusedCanvas`, for main.ts to turn into a Notice
 * (REVIEW-011) — this module stays Notice-free so its logic is testable
 * under vitest without instantiating obsidian's real (runtime-less) classes. */
export type StartReviewOutcome = "started" | "nothing-due" | "no-canvas-focused";

/** "Marble: Start review" command body (REVIEW-011, docs/client/Review.md,
 * "Review session": "also exposed as an Obsidian command"). Same
 * nothing-due guard as the visible Start Review control
 * (view/StartReviewButton.tsx) — a zero due-card count must not start an
 * empty session here either. */
export function startReviewFocusedCanvas(app: App, now: Date = new Date()): StartReviewOutcome {
  const store = getFocusedCanvasStore(app);
  if (!store) return "no-canvas-focused";
  if (dueReviewCount(store, now) === 0) return "nothing-due";
  startReviewSession(store, now);
  return "started";
}

/**
 * Whether `evt` originated from a text-editing field (CanvasView.tsx's
 * Cmd/Ctrl+Z `scope` handler checks this before touching Canvas-content
 * undo/redo). A Card's title/front/back editors (CLIENT-037,
 * view/CardNode.tsx) are real `<input>`/`<textarea>` elements the user can
 * be typing into at any time undo/redo isn't otherwise locked — without this
 * check, our view-level Cmd/Ctrl+Z would steal the keystroke from that
 * field's own native undo (docs/client/Client.md's "whenever the Marble
 * view has focus" is about not hijacking *other Obsidian views*, but the
 * same "don't hijack a shortcut the user expects elsewhere" reasoning
 * applies one level down, to a focused text field within this one).
 */
export function isEditableTarget(evt: KeyboardEvent): boolean {
  const target = evt.target;
  if (!(target instanceof HTMLElement)) return false;
  return target.tagName === "INPUT" || target.tagName === "TEXTAREA" || Boolean(target.isContentEditable);
}
