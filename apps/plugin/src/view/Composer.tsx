// Chat composer: message input + send (CHAT-008, docs/client/Chat.md,
// "Sending a request"). Fills in the last empty slot AppLayout (CHAT-001)
// leaves in `.marble-chat-panel` — ContextPills (CHAT-004) and ChatMessages
// (CHAT-003) render the pill row/message list above it, this renders the
// input the user actually sends from. The one live call site for CLIENT-034's
// `runChatTurn` (state/actions.ts): every message the user types funnels
// through it, exactly like the future Ask-AI/generate flows funnel through
// `runPendingGeneration`.
import { useEffect, useRef, useState } from "react";
import { useAppState, useAppStore, useObsidian } from "../state/context.js";
import type { AppState, ChatMessage, PillContext } from "../state/types.js";
import { activeKnowledgeSourceIds, appendChatMessage, mintId, removeChatMessage, runChatTurn, setChatEffort, setChatModel } from "../state/actions.js";
import { fetchSettings } from "../services/settingsService.js";
import { fetchSystemPromptOverride, SYSTEM_PROMPT_OVERRIDE_FIELD } from "../services/systemPromptService.js";
import { fetchProviderOptions, type ProviderInfo } from "../services/providersService.js";
import { SendIcon } from "./icons.js";

/** The user-selected contexts for the next `/ai/chat` call (docs/backend/
 * API.md, "Context transmission": "The client picks which contexts to send
 * from { Canvas, Source, Learning, Local }"). `chat.pills` IS the next
 * request's Local Context and `sources`/`globalKnowledgeEnabled` IS the next
 * request's Source context (state/actions.ts's own docstrings on both) — this
 * just maps that existing state onto the wire vocabulary. "canvas" is always
 * included: the whole point of Chat is answering about the current map, and
 * the request body always carries a `canvas` snapshot alongside it. No
 * "learning" context exists yet — SelectionState/ChatState have no Learning
 * selection to read (CLIENT-013 tracks card/edge/group only).
 */
function contextsFor(state: AppState): string[] {
  const contexts = ["canvas"];
  if (state.chat.pills.length > 0) contexts.push("local");
  const sourceContextActive =
    state.sources.globalKnowledgeEnabled || activeKnowledgeSourceIds(state.sources).length > 0;
  if (sourceContextActive) contexts.push("source");
  return contexts;
}

/** The pinned objects themselves for every active Context Pill (docs/client/
 * Chat.md, "Context Pills": "the request carries the pinned objects
 * themselves (each pill's type and id, resolved to the referenced card/
 * group/edge/text from the current Canvas), not merely a flag that local
 * context exists"). `pill.context` (state/types.ts's `PillContext`) already
 * *is* that resolved type+id (or, for a text selection, the pinned substring
 * itself) — the backend re-resolves ids against the full `canvas` snapshot
 * this same body carries, so nothing here re-fetches the objects. Removing a
 * pill drops it from `chat.pills`, so it's simply absent from this array on
 * the next send — no separate "pending removal" to reconcile. */
function localContextFor(state: AppState): PillContext[] {
  return state.chat.pills.map((pill) => pill.context);
}

/** The bounded recent-history window the client sends as `history` on every
 * `/ai/chat` call (docs/client/Chat.md, "History window": "the client sends
 * the last ~8-10 messages... as `history`... No automatic summarization/
 * compaction... once a conversation exceeds the window, earlier turns simply
 * drop out"). `messages` is read straight off `state.chat.messages` *after*
 * this turn's own User message has already been appended to it (`send`,
 * below) — that message is sent separately as `message`, so it must be
 * dropped here to avoid sending it twice. Only `user`/`assistant` turns are
 * conversation the model should see; `thinking`/`warning`/`error` messages
 * are UI-only (Chat.md, "Messages") and never round-trip to the backend --
 * filtered *before* dropping this turn's own message (CHAT-014: `send`
 * below also appends a `thinking` placeholder right after the User message,
 * so a plain positional `.slice(0, -1)` would drop the *placeholder*
 * instead and leak this turn's own message into history; filtering first
 * means the last *remaining* user/assistant entry is reliably this turn's
 * own message, regardless of how many non-conversation entries follow it).
 *
 * `toolCallSummary` entries ("Created card: ...", "Updated card: ...", one
 * per Canvas operation the last generation made) are excluded too — live-
 * testing report 2026-12-24: a large generation can produce 20-30+ of
 * these, which used to crowd out *every* real user/assistant turn in the
 * window (burning the whole 10-message budget on an operation log a later
 * turn gains nothing from re-reading) and inflate every subsequent
 * request's token cost for no benefit. They're never useful conversational
 * context on their own -- what they describe is already visible as real
 * Canvas state in Canvas Context, the same request's own context channel. */
const HISTORY_WINDOW_SIZE = 10;

function historyFor(messages: ChatMessage[]): { role: "user" | "assistant"; content: string }[] {
  return messages
    .filter((entry): entry is ChatMessage & { role: "user" | "assistant" } => {
      return (entry.role === "user" || entry.role === "assistant") && !entry.toolCallSummary;
    })
    .slice(0, -1)
    .slice(-HISTORY_WINDOW_SIZE)
    .map((entry) => ({ role: entry.role, content: entry.content }));
}

/** The Composer's Model/Effort selector data (CLIENT-217, docs/client/
 * Chat.md "Model & effort selection"): "the currently-selected provider" is
 * whatever Settings has configured (CLIENT-206's `fetchProviderOptions`,
 * reused here rather than a second fetch), resolved to its effective name
 * the same way `send` below already resolves `provider` for the request
 * itself -- an unset preference (`""`) means the server's own `default`. */
type ProviderSelectionState =
  | { status: "loading" }
  | { status: "loaded"; provider: ProviderInfo | undefined };

/** Resolves `storedProvider` (settings.json's `provider`, `""` = unset)
 * against a live `GET /providers` result to find which provider's
 * `models`/`effort_levels` the Composer's selectors should reflect right
 * now -- `undefined` if the effective name matches nothing in the list (e.g.
 * offline fallback with a stale stored preference), in which case both
 * selectors just stay hidden. */
function currentProviderInfo(providersResult: { providers: ProviderInfo[]; default: string }, storedProvider: string): ProviderInfo | undefined {
  const effectiveName = storedProvider || providersResult.default;
  return providersResult.providers.find((p) => p.name === effectiveName);
}

export function Composer(): React.JSX.Element {
  const store = useAppStore();
  const { app, plugin } = useObsidian();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [providerSelection, setProviderSelection] = useState<ProviderSelectionState>({ status: "loading" });
  const chatModel = useAppState((state) => state.chat.model);
  const chatEffort = useAppState((state) => state.chat.effort);

  // Populates the Model/Effort selectors from the same `GET /providers` fetch
  // CLIENT-206's Settings dropdown already uses (`fetchProviderOptions`) --
  // once on mount, matching Settings' own one-fetch-per-open behavior rather
  // than adding a live-reactive subscription neither surface has today.
  //
  // Live-testing report 2026-12-28: a Composer that mounts (chat panel
  // opened) while the local server is still auto-starting (`autoStartLocal
  // ServerOnLaunch`, `localServerBootstrap.ts`) got `fetchProviderOptions`'s
  // `live: false` static fallback (always `models: []`/`effort_levels:
  // null` for a CLI-agent provider) -- and since collapsing/expanding the
  // chat panel never unmounts Composer (CSS-only, `--collapsed`), nothing
  // the user did afterward ever refetched, even once the server finished
  // starting. A first fix tried a few short-delay retries, but a real
  // from-scratch bootstrap (venv + pip install + migrations, not just a
  // process start) can take well past any fixed timeout -- guessing a
  // longer one just moves the same race further out. `ensureLocalServerRunning`
  // (`send`'s own call below uses the identical pattern) is the actual
  // "wait until the server is really ready" signal already built for exactly
  // this -- health-checks first (a no-op once it's already up, so repeat
  // mounts don't redo any of this), bootstraps/starts and only resolves once
  // that's done or has definitively failed. Awaiting it before the fetch
  // removes the race outright instead of out-guessing its timing.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const settings = await fetchSettings(app, plugin);
      const { showNotice } = await import("./notice.js");
      await plugin.ensureLocalServerRunning?.(showNotice);
      if (cancelled) return;
      const result = await fetchProviderOptions(null, settings.apiBaseUrl);
      if (cancelled) return;
      setProviderSelection({ status: "loaded", provider: currentProviderInfo(result, settings.provider) });
    })();
    return () => {
      cancelled = true;
    };
  }, [app, plugin]);

  const providerInfo = providerSelection.status === "loaded" ? providerSelection.provider : undefined;
  const modelOptions = providerInfo?.models ?? [];
  const effortOptions = providerInfo?.effort_levels && providerInfo.effort_levels.length > 0 ? providerInfo.effort_levels : null;
  const resolvedModel = modelOptions.length > 0 ? (chatModel ?? providerInfo?.default_model ?? null) : null;
  const resolvedEffort = effortOptions ? (chatEffort ?? effortOptions[0]) : null;

  // Escape aborts an in-flight streamed response (CLIENT-217, docs/client/
  // Chat.md "Interrupting a response") -- `abortControllerRef` is only set
  // while a request is actually streaming (`send` below), so this never
  // intercepts Escape (no `preventDefault`/`stopPropagation`) when nothing
  // is in flight, leaving every other Escape handler in the view (e.g. a
  // modal's own close-on-Escape) completely unaffected.
  const abortControllerRef = useRef<AbortController | null>(null);
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape" || !abortControllerRef.current) return;
      event.preventDefault();
      abortControllerRef.current.abort();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  async function send(): Promise<void> {
    const message = text.trim();
    if (!message || sending) return;

    setSending(true);
    setText("");
    appendChatMessage(store, {
      id: mintId(),
      role: "user",
      content: message,
      createdAt: new Date().toISOString(),
    });
    const thinkingId = mintId();
    appendChatMessage(store, { id: thinkingId, role: "thinking", content: "", createdAt: new Date().toISOString() });

    const { showNotice } = await import("./notice.js");
    const ready = (await plugin.ensureLocalServerRunning?.(showNotice)) ?? true;
    if (!ready) {
      removeChatMessage(store, thinkingId);
      appendChatMessage(store, {
        id: mintId(),
        role: "error",
        content: "Marble: could not start the local server. Check the local server log (Settings → Marble) for details.",
        createdAt: new Date().toISOString(),
      });
      setSending(false);
      return;
    }

    const state = store.getState();
    const [{ apiBaseUrl, defaultReviewMode, provider }, systemPromptOverride] = await Promise.all([
      fetchSettings(app, plugin),
      fetchSystemPromptOverride(app, plugin),
    ]);
    const body = {
      canvasId: state.canvas?.id ?? "",
      message,
      contexts: contextsFor(state),
      localContext: localContextFor(state),
      canvas: state.canvas ?? {},
      history: historyFor(state.chat.messages),
      [SYSTEM_PROMPT_OVERRIDE_FIELD]: systemPromptOverride,
    };

    const controller = new AbortController();
    abortControllerRef.current = controller;
    try {
      // runChatTurn (CLIENT-034) never throws — transport/stream failures
      // route to an Error chat message via its own onStreamError handler —
      // the try/finally here only exists to always clear `sending` even if a
      // future change to it ever did.
      await runChatTurn(
        store,
        "chat",
        null,
        body,
        defaultReviewMode,
        apiBaseUrl,
        provider,
        resolvedModel,
        resolvedEffort,
        controller.signal,
        thinkingId,
      );
    } finally {
      abortControllerRef.current = null;
      setSending(false);
    }
  }

  return (
    <div className="marble-composer">
      {/* CLIENT-226 (docs/client/Chat.md, "Composer" + "Model & effort
       * selection", reference screenshot 2026-09-10): one rounded, bordered
       * shell owns the whole input area -- textarea and control row alike --
       * matching the project owner's own Claude.ai composer reference (a
       * tall input on top, a control row pinned to the bottom carrying the
       * Model/Effort selectors and Send). Not a literal copy of that
       * reference: no attachment ("+") button or mode toggle (Chat/Cowork)
       * exists here, since Marble has no equivalent features to put behind
       * them, and Model/Effort options are never hardcoded -- both selectors
       * (below) render only whatever `GET /providers` actually reports for
       * the resolved provider, exactly as CLIENT-217/"Model & effort
       * selection" already established. Same shell pattern already built for
       * the Add Source modal / Improve Instruction modal fields. */}
      <div className="marble-composer__shell">
        <textarea
          className="marble-composer__input"
          value={text}
          disabled={sending}
          placeholder="Ask AI..."
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        {/* Reverses CLIENT-142's 2026-07-23 "no dedicated button at all"
         * decision (project-owner decision 2026-09-10, matching the Claude
         * composer reference) -- Enter-to-send stays exactly as-is
         * alongside it (most chat composers, including Claude's own
         * reference, offer both), so none of CLIENT-142's own keyboard
         * acceptance criteria change. */}
        <div className="marble-composer__footer">
          {(modelOptions.length > 0 || effortOptions) && (
            <div className="marble-composer__footer-controls">
              {modelOptions.length > 0 && (
                <select
                  className="marble-composer__model-select marble-composer__pill-select"
                  value={resolvedModel ?? ""}
                  onChange={(event) => setChatModel(store, event.target.value)}
                >
                  {modelOptions.map((model) => (
                    <option key={model.name} value={model.name}>
                      {model.label}
                    </option>
                  ))}
                </select>
              )}
              {effortOptions && (
                <select
                  className="marble-composer__effort-select marble-composer__pill-select"
                  value={resolvedEffort ?? ""}
                  onChange={(event) => setChatEffort(store, event.target.value)}
                  aria-label="Effort"
                >
                  {effortOptions.map((level) => (
                    <option key={level} value={level}>
                      {`Effort: ${level}`}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          <button
            type="button"
            className="marble-composer__send"
            aria-label="Send"
            disabled={sending || !text.trim()}
            onClick={() => void send()}
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </div>
  );
}
