// Live-testing report 2026-09-07: Marble's own Canvas-level context menu
// (ContextMenu.tsx, Canvas.tsx's `contextMenu` state) and its own Modal
// subclasses (AddSourceModal.tsx) are two
// entirely separate systems -- the menu is React state, a Modal is a plain
// Obsidian object that appends its own `containerEl` straight to
// `document.body`, outside React's tree entirely. Opening a Modal while the
// context menu happened to be open left the menu mounted and visible
// (mirrored, once removed, by the `locked` effect already closing it below)
// showing through the modal's own translucent scrim. A plain DOM
// `CustomEvent` is the simplest bridge between the two systems that needs no
// prop-drilling or a shared store field just for this one signal -- every
// Marble-owned `Modal.onOpen()` calls `notifyMarbleModalOpened()`, and
// Canvas.tsx listens for it the same way it already listens for `locked`
// turning true.
const MARBLE_MODAL_OPENED_EVENT = "marble:modal-opened";

/** Call from every Marble-owned `Modal.onOpen()` (never from a React
 * component -- those close the context menu via their own state instead). */
export function notifyMarbleModalOpened(): void {
  document.dispatchEvent(new CustomEvent(MARBLE_MODAL_OPENED_EVENT));
}

/** Subscribes to every `notifyMarbleModalOpened()` call; returns the
 * matching cleanup function for a `useEffect`. */
export function onMarbleModalOpened(listener: () => void): () => void {
  document.addEventListener(MARBLE_MODAL_OPENED_EVENT, listener);
  return () => document.removeEventListener(MARBLE_MODAL_OPENED_EVENT, listener);
}
