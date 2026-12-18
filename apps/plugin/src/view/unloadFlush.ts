// Flush-on-unload safety net (CLIENT-219, docs/client/Client.md "Autosave":
// "The user should almost never need to save manually" — a reload/quit
// mid-debounce must not be the one case that loses data). state/autosave.ts's
// attachCanvasAutosave (and state/chatAutosave.ts's chat-session twin) only
// ever force-flush on Obsidian's own onUnloadFile (file switch / view
// close) — a window reload (Obsidian's own Ctrl/Cmd+R, or any other
// `location.reload()`-style teardown) tears the renderer down without going
// through that lifecycle at all, so whatever's still sitting inside the
// debounce window is silently lost. `visibilitychange` -> hidden and
// `beforeunload` are both wired here since neither alone is guaranteed to
// fire before an Electron renderer reload actually tears things down, and
// firing an already-flushed save a second time is a harmless no-op
// (attachCanvasAutosave/attachChatSessionAutosave's own `dirty` flag makes
// `flush()` idempotent). Kept free of Obsidian imports — same reason
// state/autosave.ts is — so this wiring is testable without a real Vault;
// CanvasView.tsx is the only caller, passing the real `window`/`document`.
export interface UnloadFlushWindow {
  addEventListener(type: "beforeunload", listener: () => void): void;
  removeEventListener(type: "beforeunload", listener: () => void): void;
}

export interface UnloadFlushDocument {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

/**
 * Wires `flush` to fire on both signals; returns a disposer (pass to
 * Obsidian's `Component.register` so it's removed on view close, mirroring
 * every other per-view listener CanvasView.tsx registers).
 *
 * `flush` can't be awaited here — an unload event can't block on a promise
 * — so callers must pass something that starts its write immediately rather
 * than returning a pending result this function would wait on.
 * `AutosaveHandle.flush`/`ChatSessionAutosaveHandle.flush` already fit that:
 * a rejected save just leaves state dirty again instead of throwing.
 */
export function registerUnloadFlush(
  win: UnloadFlushWindow,
  doc: UnloadFlushDocument,
  flush: () => void,
): () => void {
  const onBeforeUnload = (): void => flush();
  const onVisibilityChange = (): void => {
    if (doc.hidden) flush();
  };

  win.addEventListener("beforeunload", onBeforeUnload);
  doc.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    win.removeEventListener("beforeunload", onBeforeUnload);
    doc.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
