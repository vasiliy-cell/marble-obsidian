// Chat Session autosave (docs/storage/Storage.md, storage principle 4:
// "Everything recoverable is recoverable — a crash must never destroy review
// state, pending generations, chat history, or settings"). Mirrors
// state/autosave.ts's Canvas watcher: without this, appending a Chat message
// would only ever update Application State, and a crash before an explicit
// save would lose it the same way Canvas edits would without CLIENT-030's
// canvas autosave. No safety-net interval (unlike autosave.ts) — chat
// messages append one at a time rather than streaming continuous changes
// that could indefinitely postpone a debounce.
import type { ChatMessage } from "./types.js";
import type { AppStore } from "./appStore.js";

/** What gets persisted to a Chat Session file (docs/client/Chat.md, "Model &
 * effort selection"): conversation history plus the Composer's selected
 * model/effort, the same scope `storage/chatSession.ts`'s `ChatSessionData`
 * covers -- kept as a local mirror rather than importing that storage-layer
 * type, since this module only ever hands it to a caller-supplied `save`
 * callback and never touches storage itself. */
export interface ChatSessionSnapshot {
  messages: ChatMessage[];
  model: string | null;
  effort: string | null;
}

export interface ChatSessionAutosaveOptions {
  /** Quiet period after the last chat change before saving (default 1000ms). */
  debounceMs?: number;
  /** Called (non-throwing) whenever `save` rejects, so a storage failure
   * never crashes the app (docs/client/Client.md, "Error isolation"). */
  onError?: (error: unknown) => void;
}

export interface ChatSessionAutosaveHandle {
  /** Saves immediately if dirty, bypassing the debounce timer. Call on view
   * close / file switch, the same reason canvas autosave force-flushes. */
  flush(): Promise<void>;
  /** Stops watching the store and clears any pending timer. */
  dispose(): void;
}

const DEFAULT_DEBOUNCE_MS = 1000;

/** Watches `store` for Chat Session changes and calls `save` once they
 * settle. Attach after the initial Chat Session load so the freshly-loaded
 * messages aren't treated as a pending change. */
export function attachChatSessionAutosave(
  store: AppStore,
  save: (session: ChatSessionSnapshot) => Promise<void>,
  options: ChatSessionAutosaveOptions = {},
): ChatSessionAutosaveHandle {
  const debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;

  function snapshotOf(): ChatSessionSnapshot {
    const { chat } = store.getState();
    return { messages: chat.messages, model: chat.model, effort: chat.effort };
  }

  let lastSaved = snapshotOf();
  let dirty = false;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingSave: Promise<void> = Promise.resolve();

  async function runSave(): Promise<void> {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    if (!dirty) return;
    const snapshot = snapshotOf();
    dirty = false;
    lastSaved = snapshot;
    pendingSave = save(snapshot).catch((error: unknown) => {
      // A failed save leaves the session dirty again so the next change
      // (or the next explicit flush) retries it, instead of silently
      // losing it.
      dirty = true;
      options.onError?.(error);
    });
    await pendingSave;
  }

  const unsubscribe = store.subscribe(() => {
    const { chat } = store.getState();
    if (chat.messages === lastSaved.messages && chat.model === lastSaved.model && chat.effort === lastSaved.effort) return;
    dirty = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void runSave(), debounceMs);
  });

  return {
    async flush(): Promise<void> {
      await runSave();
      await pendingSave;
    },
    dispose(): void {
      unsubscribe();
      if (debounceTimer) clearTimeout(debounceTimer);
    },
  };
}
