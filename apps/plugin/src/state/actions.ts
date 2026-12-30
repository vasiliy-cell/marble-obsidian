// Store actions: the only code allowed to call services/ (docs/client/
// Client.md: "everything goes through services"). Components call these
// actions — via hooks or the ItemView wiring them to Obsidian events — and
// otherwise only ever read state through useAppState. Actions never touch
// SQLite, the network, or the Vault directly; that's services'/storage's job.
import type { App, Plugin, TAbstractFile, TFile } from "obsidian";
import type {
  Canvas,
  Card,
  CardLearningState,
  Edge,
  EdgeArrowStyle,
  EdgeLineStyle,
  EdgeSide,
  Group,
  NoteNode,
  Position,
  Size,
  ViewportState,
} from "@marble/types";
import { DEFAULT_EDGE_TYPE } from "@marble/types";
import { computeGroupBounds, resolveCardFootprint, type CardFootprint } from "@marble/shared";
import type { ToolCall } from "@marble/protocol";
import type { AppStore } from "./appStore.js";
import type {
  AddSourceInput,
  ChatMessage,
  ContextPill,
  PendingSourceRequest,
  PendingState,
  PillContext,
  ReviewSessionSummary,
  SelectionState,
  SourcesState,
} from "./types.js";
import type { PluginDatabase } from "../storage/pluginDb.js";
import { fetchCanvas, persistCanvas } from "../services/canvasService.js";
import { fetchChatSession, persistChatSession } from "../services/chatSessionService.js";
import { MissingAuthTokenError, streamAiRequest } from "../api/client.js";
import type { StreamEventHandlers } from "../api/sse.js";
import {
  addKnowledgeSource,
  fetchKnowledgeSources,
  removeKnowledgeSource,
  setGlobalKnowledgeEnabledInPrefs,
  setSourceEnabledInPrefs,
} from "../services/sourcesService.js";
import { buildReviewQueue, createEmptyGradeCounts, gradeCard, type Grade } from "../services/reviewEngine.js";
import { applyToolCall, startPendingCanvas } from "../services/pendingCanvas.js";
import { computeAutoLayout } from "../services/layoutEngine.js";
import {
  convertObsidianCanvas,
  parseObsidianCanvas,
  type CanvasImportOptions,
} from "../services/canvasImport.js";
import { animateCanvasTo } from "./layoutAnimation.js";
import { createUndoPersistence } from "../services/undoService.js";
import { createReviewHistoryPersistence } from "../services/reviewHistoryService.js";
import {
  createCardLearningPersistence,
  importLegacyCardLearning,
  loadCardLearningDisabledAt,
  loadCardLearningMap,
  sweepExpiredCardLearning,
} from "../services/cardLearningService.js";
import { createReviewEventsPersistence } from "../services/reviewEventsService.js";
import { createPendingPersistence, loadPersistedPending } from "../services/pendingPersistenceService.js";
import { attachUndoPersistence, recordCanvasTransaction, redoLastTransaction, undoLastTransaction } from "./undo.js";
import { attachPendingPersistence, persistPendingState } from "./pendingPersistence.js";
import { attachReviewHistoryPersistence, recordReviewSession } from "./reviewHistory.js";
import {
  attachCardLearningPersistence,
  canResumeCardLearning,
  disableCardLearning,
  getCardLearning,
  hydrateCardLearning,
  hydrateCardLearningDisabledAt,
  purgeCardLearning,
  resumeCardLearning,
  setCardLearning,
} from "./learning.js";
import { attachReviewEventPersistence, recordReviewEvent } from "./reviewEvents.js";

/** MVP default (docs/data-model/Learning.md, "Disabling and re-enabling
 * review"). Kept as a literal here rather than importing storage/settings.ts
 * — actions.ts never reads settings.json itself (docs/client/Client.md:
 * Application State talks to services, not storage); a caller wired to the
 * Settings UI (CLIENT-024) passes the user's real `reviewGraceDays`
 * (storage/settings.ts) explicitly, the same way `startPendingGeneration`
 * takes `defaultReviewMode` as a parameter instead of reading it itself. */
const DEFAULT_REVIEW_GRACE_DAYS = 2;

/**
 * Loads `file`'s Canvas into Application State. When `db` is available, also
 * runs REVIEW-008's one-time import of any legacy embedded FSRS scheduling
 * the file predates (`.relief` files written before Card.learning was
 * removed) into `card_learning`, REVIEW-009's opportunistic grace-window
 * sweep (docs/data-model/Learning.md: "opportunistically swept on canvas
 * load" — purges any disabled card whose `reviewGraceDays` already elapsed
 * before it's ever hydrated), then hydrates the in-memory learning + disable-
 * tombstone maps (state/learning.ts) from SQLite so review picks up exactly
 * where it left off. Also restores any Pending Canvas left over from a crash
 * mid-generation (docs/storage/Storage.md: "Pending changes ... so a crash
 * mid-generation can be recovered") — if `db` has a persisted row for this
 * Canvas, `pending` comes back active with the same Pending Canvas the app
 * had built up to that point, ready for Accept/Reject/Regenerate exactly
 * like a normal in-session Pending generation. A no-op for all of the above
 * when `db` is unavailable (docs/client/Client.md, "Error isolation") — the
 * Canvas itself stays usable without it.
 */
export async function loadCanvasIntoStore(
  store: AppStore,
  app: App,
  file: TFile,
  db?: PluginDatabase,
  reviewGraceDays: number = DEFAULT_REVIEW_GRACE_DAYS,
  now: Date = new Date(),
): Promise<void> {
  const { canvas, legacyLearning } = await fetchCanvas(app, file);
  store.setState({ canvas, viewport: canvas.viewport });
  if (db) {
    importLegacyCardLearning(db, legacyLearning, canvas.id);
    sweepExpiredCardLearning(db, canvas.id, now, reviewGraceDays);
    hydrateCardLearning(store, loadCardLearningMap(db, canvas.id));
    hydrateCardLearningDisabledAt(store, loadCardLearningDisabledAt(db, canvas.id));
    const recoveredPending = loadPersistedPending(db, canvas.id);
    if (recoveredPending) store.setState({ pending: recoveredPending });
  }
}

/**
 * Wires the currently-loaded Canvas's undo (CLIENT-014), review-history
 * (REVIEW-007), card-learning (REVIEW-008/009), grading-event-log
 * (REVIEW-009), and Pending-crash-recovery (CLIENT-022) sinks to `db`
 * (docs/storage/Storage.md: "Undo / redo", "FSRS / learning history",
 * "review sessions", "Review log", and "Pending changes" all live in
 * plugin.db). Call again after loading a different file — each `attach*`
 * call replaces the store's sink outright, so it must be rebound to the new
 * Canvas's id or writes recorded after the switch would be saved under the
 * old one. A no-op if no Canvas is loaded yet.
 */
export function attachCanvasPersistence(store: AppStore, db: PluginDatabase): void {
  const canvasId = store.getState().canvas?.id;
  if (!canvasId) return;
  attachUndoPersistence(store, createUndoPersistence(db, canvasId));
  attachReviewHistoryPersistence(store, createReviewHistoryPersistence(db));
  attachCardLearningPersistence(store, createCardLearningPersistence(db, canvasId));
  attachReviewEventPersistence(store, createReviewEventsPersistence(db));
  attachPendingPersistence(store, canvasId, createPendingPersistence(db));
}

export async function saveCanvasFromStore(store: AppStore, app: App, file: TFile): Promise<void> {
  const { canvas } = store.getState();
  if (!canvas) return;
  await persistCanvas(app, file, canvas);
}

/**
 * Loads `canvasId`'s isolated Chat Session into Application State
 * (docs/client/Chat.md: "Each Canvas owns exactly one Chat Session,
 * independent from Canvas data"). Call after `loadCanvasIntoStore` so the
 * chat swaps to the newly-opened Canvas's own conversation instead of
 * carrying over whatever the previously-open Canvas's messages were. Also
 * resets Context Pills — they're temporary Local Context pinned to objects
 * on whichever Canvas was open (state/types.ts's `ChatState.pills`), so
 * carrying them into a different Canvas's session would pin ids that don't
 * exist there.
 */
export async function loadChatSessionIntoStore(store: AppStore, app: App, plugin: Plugin, canvasId: string): Promise<void> {
  const session = await fetchChatSession(app, plugin, canvasId);
  store.setState({ chat: { messages: session.messages, pills: [], model: session.model, effort: session.effort } });
}

/** Persists the current Chat Session under `canvasId` (state/chatAutosave.ts
 * is what normally triggers this on a debounce; exposed directly too for an
 * explicit flush, mirroring `saveCanvasFromStore`). */
export async function saveChatSessionFromStore(store: AppStore, app: App, plugin: Plugin, canvasId: string): Promise<void> {
  const { chat } = store.getState();
  await persistChatSession(app, plugin, canvasId, { messages: chat.messages, model: chat.model, effort: chat.effort });
}

/** Appends one message to the current Chat Session (docs/client/Chat.md,
 * "Messages": "An ordered list."). Persistence is a separately-attached sink
 * (state/chatAutosave.ts) — this action only updates Application State. */
export function appendChatMessage(store: AppStore, message: ChatMessage): void {
  const { chat } = store.getState();
  store.setState({ chat: { ...chat, messages: [...chat.messages, message] } });
}

/** Removes a transient message from the ordered chat list. */
export function removeChatMessage(store: AppStore, id: string): void {
  const { chat } = store.getState();
  store.setState({ chat: { ...chat, messages: chat.messages.filter((message) => message.id !== id) } });
}

/**
 * Starts a streaming Assistant reply (docs/client/Chat.md, "Streaming":
 * "Assistant responses stream incrementally and appear as tokens arrive; the
 * UI never waits for the full response."). Appends an empty, `streaming:
 * true` message immediately so the UI can render it (and a streaming
 * indicator) before the first token lands; `appendAssistantMessageChunk`
 * fills it in as chunks arrive and `completeAssistantMessage` closes it once
 * the reply ends.
 */
export function beginAssistantMessage(store: AppStore, id: string, now: Date = new Date()): void {
  appendChatMessage(store, { id, role: "assistant", content: "", createdAt: now.toISOString(), streaming: true });
}

/** Appends one streamed chunk to the Assistant message `id` (started by
 * `beginAssistantMessage`), building up its content incrementally rather
 * than waiting for the full reply. A no-op if that message id isn't found
 * (e.g. its stream already completed, or the Chat Session was reloaded). */
export function appendAssistantMessageChunk(store: AppStore, id: string, chunk: string): void {
  const { chat } = store.getState();
  store.setState({
    chat: {
      ...chat,
      messages: chat.messages.map((message) =>
        message.id === id ? { ...message, content: message.content + chunk } : message,
      ),
    },
  });
}

/** Marks Assistant message `id` as finished streaming, so the UI stops
 * showing its streaming indicator. A no-op if that message id isn't found. */
export function completeAssistantMessage(store: AppStore, id: string): void {
  const { chat } = store.getState();
  store.setState({
    chat: {
      ...chat,
      messages: chat.messages.map((message) => (message.id === id ? { ...message, streaming: false } : message)),
    },
  });
}

/** Marks Assistant message `id` as interrupted by the user (CLIENT-217,
 * docs/client/Chat.md "Interrupting a response": Escape mid-stream). Stops
 * its streaming indicator exactly like `completeAssistantMessage`, but flags
 * it `interrupted` instead -- an interrupted turn is not an error, so this
 * never touches/appends an `error` message. A no-op if that message id isn't
 * found, mirroring `completeAssistantMessage`. */
export function interruptAssistantMessage(store: AppStore, id: string): void {
  const { chat } = store.getState();
  store.setState({
    chat: {
      ...chat,
      messages: chat.messages.map((message) =>
        message.id === id ? { ...message, streaming: false, interrupted: true } : message,
      ),
    },
  });
}

/** Sets the Composer's selected model (CLIENT-217, docs/client/Chat.md
 * "Model & effort selection"). Persisted per-Canvas via the existing Chat
 * Session autosave (state/chatAutosave.ts subscribes to `chat`, same as
 * `messages`). */
export function setChatModel(store: AppStore, model: string | null): void {
  const { chat } = store.getState();
  store.setState({ chat: { ...chat, model } });
}

/** Sets the Composer's selected effort level (CLIENT-217), same persistence
 * as `setChatModel` above. */
export function setChatEffort(store: AppStore, effort: string | null): void {
  const { chat } = store.getState();
  store.setState({ chat: { ...chat, effort } });
}

/** Context Pill label (CLIENT-092, docs/client/Chat.md, "Context Pills": "A
 * pill's own label is a plain, generic description of what kind of thing it
 * is — 'Selected Card' / 'Selected Group' / 'Selected Text' — not the
 * object's own title/content; MVP does not need to surface which specific
 * card a pill refers to, just that something is pinned and what kind of
 * thing it is"). A flat lookup by `context.type` — never resolves the pinned
 * object off the Canvas at all, so there is no stale-label case to handle if
 * that object is later deleted.
 */
function pillLabelFor(context: PillContext): string {
  if (context.type === "card") return "Selected Card";
  if (context.type === "group") return "Selected Group";
  if (context.type === "text") return "Selected Text";
  return "Selected Edge";
}

/** Whether two `PillContext`s pin the exact same thing (used by
 * `addContextPillForSelection`'s dedup guard below). Handled per-variant
 * rather than a generic `.id` comparison since "text" has no `id` field —
 * two text pills are only "the same" pin if they're the same card, side, and
 * exact substring. */
function contextsEqual(a: PillContext, b: PillContext): boolean {
  if (a.type === "card") return b.type === "card" && b.id === a.id;
  if (a.type === "edge") return b.type === "edge" && b.id === a.id;
  if (a.type === "group") return b.type === "group" && b.id === a.id;
  return b.type === "text" && b.cardId === a.cardId && b.side === a.side && b.text === a.text;
}

/**
 * "Invoking an AI action on a selection creates a removable pill" (CHAT-004,
 * docs/client/Chat.md, "Context Pills"). Reads the one active selection
 * context directly off the store (CLIENT-013) and pins it as a new pill,
 * unless: nothing is selected (Chat.md: "A bare selection with no AI action
 * sends nothing" — there's nothing to pin), or that exact object is already
 * pinned (re-invoking an AI action on the same selection shouldn't duplicate
 * its pill — "Multiple pills can be active at once" describes distinct
 * objects, not repeats of one).
 */
export function addContextPillForSelection(store: AppStore): void {
  const { chat, selection } = store.getState();
  // CLIENT-190: a NoteNode is not part of the Local Context / Context Pills
  // pipeline in v1 (NoteNode.tsx's own toolbar comment) -- excluded from
  // `PillContext` (state/types.ts) the same way "none" already is, so there
  // is nothing to pin for it either.
  if (selection.context.type === "none" || selection.context.type === "note") return;
  const context = selection.context;
  const alreadyPinned = chat.pills.some((pill) => contextsEqual(pill.context, context));
  if (alreadyPinned) return;
  const pill: ContextPill = { id: mintId(), label: pillLabelFor(context), context };
  store.setState({ chat: { ...chat, pills: [...chat.pills, pill] } });
}

/** Removes one Context Pill (docs/client/Chat.md: "Removing a pill removes
 * that object from the next request"). `chat.pills` *is* the next request's
 * Local Context (see ChatState.pills's docstring), so dropping it here is
 * the entire effect — no separate "pending request" draft to update. A
 * no-op if that pill id isn't found (e.g. already removed).
 */
export function removeContextPill(store: AppStore, pillId: string): void {
  const { chat } = store.getState();
  store.setState({ chat: { ...chat, pills: chat.pills.filter((pill) => pill.id !== pillId) } });
}

/**
 * Loads the Knowledge Panel's persistent sources (CHAT-005, docs/client/
 * Chat.md "Knowledge Panel"): the backend's vault-wide source list (API-004)
 * layered with `canvasId`'s own per-Canvas enabled/disabled + Global
 * Knowledge state (services/sourcesService.ts). Per-Canvas as of project-
 * owner decision 2026-12-24 — same "re-run on every canvas switch" need as
 * `loadChatSessionIntoStore`, not a one-time-per-view-open load anymore.
 */
export async function loadSourcesIntoStore(store: AppStore, app: App, plugin: Plugin, canvasId: string | null): Promise<void> {
  try {
    const { sources, globalKnowledgeEnabled } = await fetchKnowledgeSources(app, plugin, canvasId);
    store.setState({ sources: { items: sources, globalKnowledgeEnabled, authRequired: false } });
  } catch (err) {
    if (!isAuthFailure(err)) throw err;
    // The server rejected the request as unauthenticated (never true in
    // local-host, the only shipped mode) — surfaced via `authRequired`
    // rather than rejecting into CanvasView.tsx's silent `.catch`.
    const { sources } = store.getState();
    store.setState({ sources: { ...sources, authRequired: true } });
  }
}

/** No token at all (`MissingAuthTokenError`, api/client.ts) or the stored
 * one was rejected server-side (`listSources`'s generic "GET /sources
 * returned 401" — the backend has no dedicated 401 error class client-side,
 * docs/backend/API.md's Source API returns a bare status code). Any other
 * failure (offline, 5xx) is left to propagate/swallow as before. */
function isAuthFailure(err: unknown): boolean {
  if (err instanceof MissingAuthTokenError) return true;
  return err instanceof Error && /\b401\b/.test(err.message);
}

/**
 * Adds a new persistent source (CHAT-007, docs/client/Chat.md, "Adding a
 * source": the `+` modal's five types funnel into `AddSourceInput`,
 * services/sourcesService.ts maps each to its matching endpoint). Uploads
 * server-side first, then reloads the full list (`loadSourcesIntoStore`)
 * so the panel shows the source with its server-derived title rather than
 * the client guessing one from the upload response (which only carries
 * `id`/`status`). Returns the new source's id (CLIENT-190: `placeNoteFromVault`
 * below records it as the placed NoteNode's own `sourceId`); every
 * pre-existing caller (AddSourceModal.tsx) already discards this, so
 * returning it is additive.
 */
export async function addSource(store: AppStore, app: App, plugin: Plugin, input: AddSourceInput): Promise<string> {
  const canvasId = store.getState().canvas?.id ?? null;
  const { id } = await addKnowledgeSource(app, plugin, input, canvasId);
  await loadSourcesIntoStore(store, app, plugin, canvasId);
  return id;
}

/** Removes a source (docs/client/Chat.md: "Removed — deletes it ... never
 * touches the Canvas"). Deletes it server-side (API-004) first, so a failed
 * request leaves the panel and backend in sync instead of silently
 * diverging. */
export async function removeSource(store: AppStore, app: App, plugin: Plugin, sourceId: string): Promise<void> {
  await removeKnowledgeSource(app, plugin, sourceId);
  const { sources } = store.getState();
  store.setState({ sources: { ...sources, items: sources.items.filter((item) => item.id !== sourceId) } });
}

/** Disable/enable a source for the current Canvas (docs/client/Chat.md:
 * "disabling takes the source out of AI context but keeps it in the panel,
 * so re-enabling later is one click"). Per-Canvas, client-local only
 * (storage/sourcePrefs.ts via services/sourcesService.ts) — persisted so it
 * survives a reload, but never affects any other Canvas. No-ops with no open
 * Canvas (nothing to scope the preference to). */
export async function setSourceEnabled(store: AppStore, app: App, plugin: Plugin, sourceId: string, enabled: boolean): Promise<void> {
  const canvasId = store.getState().canvas?.id;
  if (!canvasId) return;
  await setSourceEnabledInPrefs(app, plugin, canvasId, sourceId, enabled);
  const { sources } = store.getState();
  store.setState({
    sources: { ...sources, items: sources.items.map((item) => (item.id === sourceId ? { ...item, enabled } : item)) },
  });
}

/** Global Knowledge toggle for the current Canvas (docs/client/Chat.md: "the
 * LLM's own pretrained knowledge ... toggles like any source"). Per-Canvas,
 * client-local only, same as `setSourceEnabled`. */
export async function setGlobalKnowledgeEnabled(store: AppStore, app: App, plugin: Plugin, enabled: boolean): Promise<void> {
  const canvasId = store.getState().canvas?.id;
  if (!canvasId) return;
  await setGlobalKnowledgeEnabledInPrefs(app, plugin, canvasId, enabled);
  const { sources } = store.getState();
  store.setState({ sources: { ...sources, globalKnowledgeEnabled: enabled } });
}

/** The persistent-knowledge portion of the next AI request (docs/client/
 * Chat.md, "Knowledge Panel": disabled sources are "out of AI context").
 * Mirrors `chat.pills` *being* the next request's Local Context — this is
 * the analogous "IS the next request's persistent Source context" read for
 * `sources`, for the future request-builder (API-007) and for tests to
 * assert against directly instead of re-deriving the filter themselves. */
export function activeKnowledgeSourceIds(sources: SourcesState): string[] {
  return sources.items.filter((item) => item.enabled).map((item) => item.id);
}

/**
 * Viewport state lives in the app store, not React Flow (docs/client/
 * Canvas.md: "Viewport & camera"). React Flow only reports pan/zoom changes
 * up through this action; it never owns them.
 */
export function setViewport(store: AppStore, viewport: ViewportState): void {
  store.setState({ viewport });
}

/**
 * Camera focus request (docs/client/Canvas.md, "Viewport & camera": "Review:
 * focus(cardId) -> Canvas: smooth pan + zoom + optional highlight. Review
 * decides *where*; the Canvas decides *how*."). This action only records the
 * "where" — which Card to focus; the Canvas component (view/Canvas.tsx) owns
 * turning a `focusedCardId` change into the actual animated, interruptible
 * pan/zoom (the "how"), since it's the one place that knows the container's
 * real screen size.
 */
export function focusCard(store: AppStore, cardId: string): void {
  const { viewport } = store.getState();
  store.setState({ viewport: { ...viewport, focusedCardId: cardId } });
}

/**
 * Single-click: Reading -> Selected (docs/data-model/Card.md, "Interaction
 * states"). Selecting a card is the one active selection context (docs/
 * client/Canvas.md, "Selection"), so it replaces any group/edge selection
 * and closes edit mode on whichever card was previously being edited.
 */
export function selectCard(store: AppStore, cardId: string): void {
  store.setState({
    selection: { context: { type: "card", id: cardId }, editingCardId: null, editingTitleCardId: null },
  });
}

/** Selecting an edge is the one active selection context, replacing any
 * card/group selection (docs/client/Canvas.md, "Selection"). */
export function selectEdge(store: AppStore, edgeId: string): void {
  store.setState({
    selection: { context: { type: "edge", id: edgeId }, editingCardId: null, editingTitleCardId: null },
  });
}

/** Selecting a group is the one active selection context, replacing any
 * card/edge selection (docs/client/Canvas.md, "Selection"). */
export function selectGroup(store: AppStore, groupId: string): void {
  store.setState({
    selection: { context: { type: "group", id: groupId }, editingCardId: null, editingTitleCardId: null },
  });
}

/** Deselects everything, returning to Reading (e.g. clicking empty canvas). */
export function clearSelection(store: AppStore): void {
  store.setState({ selection: { context: { type: "none" }, editingCardId: null, editingTitleCardId: null } });
}

/** Selecting a Markdown range inside a card's inline editor (CHAT-011, docs/
 * client/Chat.md: "a text selection within a card's Markdown can be pinned as
 * Local Context the same way a card/group/edge selection can"). Only reached
 * while that card is already Editing (CardNode.tsx's `CardEditor`, on the
 * textarea's `onSelect`) — `editingCardId` stays set to `cardId` so the
 * editor keeps rendering underneath the new selection context, exactly as it
 * does for the plain card-editing selection this replaces. */
export function selectText(store: AppStore, cardId: string, side: "front" | "back", text: string): void {
  store.setState({
    selection: { context: { type: "text", cardId, side, text }, editingCardId: cardId, editingTitleCardId: null },
  });
}

/** Double-click: Reading/Selected -> Editing (docs/data-model/Card.md). */
export function enterCardEditMode(store: AppStore, cardId: string): void {
  store.setState({
    selection: { context: { type: "card", id: cardId }, editingCardId: cardId, editingTitleCardId: null },
  });
}

/**
 * Leaving the editor returns to Reading, not Selected (docs/client/
 * Canvas.md: "leaving the editor returns to Reading").
 */
export function exitCardEditMode(store: AppStore): void {
  store.setState({ selection: { context: { type: "none" }, editingCardId: null, editingTitleCardId: null } });
}

/** Double-click on a Card's title area: Reading/Selected -> title Editing
 * (CLIENT-037, docs/client/Canvas.md: "A card's title is edited inline by
 * double-clicking the title area, the same interaction as editing a side's
 * Markdown"). Mutually exclusive with front/back Editing — entering one
 * closes the other. */
export function enterCardTitleEditMode(store: AppStore, cardId: string): void {
  store.setState({
    selection: { context: { type: "card", id: cardId }, editingCardId: null, editingTitleCardId: cardId },
  });
}

/** Leaving the title editor returns to Reading, not Selected — same rule as
 * `exitCardEditMode` ("leaving the editor returns to Reading"). */
export function exitCardTitleEditMode(store: AppStore): void {
  store.setState({ selection: { context: { type: "none" }, editingCardId: null, editingTitleCardId: null } });
}

/**
 * Mints a real UUID for a newly created Card/Edge/Group (docs/02-
 * Architecture.md: "the client... mints real UUIDs"). Callers building a new
 * entity (e.g. the future creation UI) use this rather than inventing their
 * own id scheme.
 */
export function mintId(): string {
  return crypto.randomUUID();
}

/**
 * Builds a fresh, empty Canvas (docs/data-model/Canvas.md, logical model)
 * for the "create new canvas" flow (CLIENT-029). Mints a real UUID rather
 * than a `tmp_` placeholder — this isn't an AI-proposed object awaiting
 * Accept/Reject, so there's nothing to resolve later.
 */
export function createEmptyCanvas(title: string, now: Date = new Date()): Canvas {
  const timestamp = now.toISOString();
  return {
    id: mintId(),
    title,
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

/**
 * Applies `mutate` to the current Canvas and records the before/after as one
 * undo transaction (docs/client/Client.md, "Undo / Redo": "Manual edits are
 * individual transactions"). The sole path every Canvas-content action below
 * goes through, so undo/redo coverage can't be forgotten on a new action.
 * Also bumps `canvas.updatedAt` to `now` (docs/data-model/Canvas.md:
 * `updatedAt: Timestamp` is a live field, not frozen at creation) — every
 * mutation routed through here is a real Canvas change, so this is the one
 * place that needs to know the current time rather than each caller
 * duplicating the bump. A no-op when no Canvas is loaded.
 */
function mutateCanvas(
  store: AppStore,
  op: string,
  mutate: (canvas: Canvas) => Canvas,
  now: Date = new Date(),
): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const nextCanvas = { ...mutate(canvas), updatedAt: now.toISOString() };
  store.setState({ canvas: nextCanvas });
  recordCanvasTransaction(store, op, canvas, nextCanvas);
}

/** Undoes the most recent Canvas-content transaction, if any (docs/client/
 * Client.md, "Undo / Redo"). A no-op (not an error) while a generation is
 * streaming or its Pending result is still being reviewed (`pending.active`
 * — CLIENT-040 acceptance: "no-ops while a generation is streaming"; the
 * Real Canvas undo/redo apply to isn't even the one on screen during that
 * window, same "locked" gate view/Canvas.tsx already reads for manual
 * edits). */
export function undo(store: AppStore): void {
  if (store.getState().pending.active) return;
  undoLastTransaction(store);
}

/** Redoes the most recently undone Canvas-content transaction, if any. Same
 * streaming/reviewing no-op as `undo` above. */
export function redo(store: AppStore): void {
  if (store.getState().pending.active) return;
  redoLastTransaction(store);
}

/** Drops any reference to `cardId` from the current selection (used by
 * `deleteCard` so selection never dangles on a deleted Card). */
function dropCardFromSelection(selection: SelectionState, cardId: string): SelectionState {
  const isSelectedCard = selection.context.type === "card" && selection.context.id === cardId;
  return {
    context: isSelectedCard ? { type: "none" } : selection.context,
    editingCardId: selection.editingCardId === cardId ? null : selection.editingCardId,
    editingTitleCardId: selection.editingTitleCardId === cardId ? null : selection.editingTitleCardId,
  };
}

/** Drops any reference to `groupId` from the current selection (used
 * wherever a Group is auto-deleted as a side effect of emptying it —
 * CLIENT-069 — so selection never dangles on a Group that no longer
 * exists, matching `deleteGroup`'s own explicit clear). */
function dropGroupFromSelection(selection: SelectionState, groupId: string): SelectionState {
  return selection.context.type === "group" && selection.context.id === groupId
    ? { ...selection, context: { type: "none" } }
    : selection;
}

/**
 * Shared by `deleteCard` and `createManualGroup` (CLIENT-069, docs/client/
 * Canvas.md, "Client-side integrity": "If deleting one or more cards empties
 * a group that had members before that same delete ... the now-empty group
 * is deleted too ... This is distinct from a group a user deliberately
 * created or emptied one card at a time, which stays"). A group only
 * qualifies for deletion here if its `cardIds` was non-empty *before*
 * `removedCardIds` is applied and becomes empty *because* of it — a group
 * that was already empty going in is returned untouched, so a deliberately
 * empty group is never swept up by an unrelated operation.
 */
function pruneEmptiedGroups(
  groups: Group[],
  removedCardIds: string[],
): { groups: Group[]; deletedGroupIds: string[] } {
  const removed = new Set(removedCardIds);
  const deletedGroupIds: string[] = [];
  const nextGroups = groups.flatMap((group) => {
    if (group.cardIds.length === 0) return [group];
    const remaining = group.cardIds.filter((id) => !removed.has(id));
    if (remaining.length === 0) {
      deletedGroupIds.push(group.id);
      return [];
    }
    return remaining.length === group.cardIds.length ? [group] : [{ ...group, cardIds: remaining }];
  });
  return { groups: nextGroups, deletedGroupIds };
}

/** Manual create: appends a fully-formed Card to the Canvas (docs/client/
 * Canvas.md, "Create/delete/move cards, edges, groups by hand"). */
export function createCard(store: AppStore, card: Card): void {
  mutateCanvas(store, "createCard", (canvas) => ({ ...canvas, cards: [...canvas.cards, card] }));
}

/**
 * Double-clicking empty canvas space (CLIENT-037, docs/client/Canvas.md,
 * "Manual creation and deletion": "Double-clicking empty canvas creates a
 * new card at that position and opens it directly in Editing"). Mints a
 * real UUID (docs/02-Architecture.md: "the client... mints real UUIDs" —
 * this is a manual object, not an AI proposal awaiting Accept/Reject) and
 * opens the new Card directly in front/back Editing to match "opens it
 * directly in Editing." `reviewEnabled` starts from the caller's own current
 * Default Review Mode setting (docs/client/Review.md, project-owner decision
 * 2026-07-25: manual cards follow the same setting AI-generated cards do,
 * rather than always starting off) — the caller reads the setting fresh
 * (same `fetchSettings` pattern Canvas.tsx already uses for
 * `doubleClickCreatesCard`) and passes it in here. A no-op if no Canvas is
 * loaded, matching every other manual Canvas-content action's guard.
 *
 * project-owner decision 2026-07-25 (live testing): a card created with
 * `reviewEnabled` true from the Default Review Mode setting still needs a
 * hydrated `CardLearningState` the instant it's created — without one it's
 * invisible to the Review Queue (`dueReviewCount`/`buildReviewQueue` only
 * count a review-enabled Card once it has a learning state) despite its own
 * toolbar showing review as already on, until the user disables and
 * re-enables it through `setCardReviewEnabled` (the only other path that
 * creates one). Mirrors `acceptPendingGeneration`'s identical seeding for a
 * generated Card that starts `reviewEnabled` the same way.
 */
export function createManualCard(
  store: AppStore,
  position: Position,
  reviewEnabled: boolean,
  now: Date = new Date(),
): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const timestamp = now.toISOString();
  const card: Card = {
    id: mintId(),
    title: "",
    front: "",
    back: "",
    tags: [],
    position,
    defaultSide: "front",
    reviewEnabled,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  createCard(store, card);
  if (reviewEnabled) {
    setCardLearning(store, card.id, createLearningState(timestamp));
  }
  enterCardEditMode(store, card.id);
}

/**
 * Whether a Card's bounding box at `position` (with real footprint
 * `size`, CLIENT-049/CLIENT-056 — falls back to the fixed assumed footprint
 * via `resolveCardFootprint` for a Card with no real size yet) sits
 * entirely inside a Group's own stored bounds (docs/client/Canvas.md,
 * "Groups have their own independent bounds"; CLIENT-050) — used by
 * `resolveDragGroupMembership` below.
 */
function isFullyInsideBounds(
  position: Position,
  size: CardFootprint,
  bounds: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    position.x >= bounds.x &&
    position.y >= bounds.y &&
    position.x + size.width <= bounds.x + bounds.width &&
    position.y + size.height <= bounds.y + bounds.height
  );
}

/** Whether a Card's bounding box at `position` (real footprint `size`) has
 * no overlap at all with a Group's own stored bounds — the complementary
 * "fully outside" test. */
function isFullyOutsideBounds(
  position: Position,
  size: CardFootprint,
  bounds: { x: number; y: number; width: number; height: number },
): boolean {
  return (
    position.x + size.width <= bounds.x ||
    position.x >= bounds.x + bounds.width ||
    position.y + size.height <= bounds.y ||
    position.y >= bounds.y + bounds.height
  );
}

/**
 * Drag-based group membership (CLIENT-039/CLIENT-050, docs/client/Canvas.md,
 * "Manual creation and deletion": "dragging a card fully inside a group's
 * bounds adds it to that group; dragging it out removes it"). Returns the
 * Card's next `groupId` — a real id to join/switch to, `undefined` to
 * explicitly clear membership, or `null` for "leave unchanged" (a
 * `null`/`undefined` three-state, since `undefined` is itself a meaningful
 * outcome here).
 *
 * Every Group now has its own independently stored `position`/`size`
 * (docs/client/Canvas.md, "Groups have their own independent bounds... not
 * merely a box recomputed from member cards every render") — this tests a
 * dragged Card straight against that stored box, not a bounds-from-members
 * recompute. That also lifts CLIENT-039's old MVP simplification: an empty
 * or lone-member Group's membership can now be changed by dragging a Card
 * into/out of it too, since its bounds no longer depend on which Cards it
 * already has. "Fully inside" is checked against every Group (so dragging
 * straight from one Group into another reassigns it in one motion, since
 * `groupId` is singular, docs/data-model/Card.md); only if that finds
 * nothing is "fully outside" checked against the Card's *current* Group to
 * decide whether to drop membership. Anything else (partial overlap, or no
 * groups at all) leaves membership unchanged — the doc only names the two
 * "fully" cases.
 */
function resolveDragGroupMembership(canvas: Canvas, cardId: string, position: Position): string | undefined | null {
  const card = canvas.cards.find((c) => c.id === cardId);
  if (!card) return null;
  const footprint = resolveCardFootprint(card.size);

  for (const group of canvas.groups) {
    const bounds = { x: group.position.x, y: group.position.y, width: group.size.width, height: group.size.height };
    if (isFullyInsideBounds(position, footprint, bounds)) return group.id;
  }

  if (card.groupId) {
    const currentGroup = canvas.groups.find((g) => g.id === card.groupId);
    if (currentGroup) {
      const bounds = {
        x: currentGroup.position.x,
        y: currentGroup.position.y,
        width: currentGroup.size.width,
        height: currentGroup.size.height,
      };
      if (isFullyOutsideBounds(position, footprint, bounds)) return undefined;
    }
  }

  return null;
}

/**
 * Grows (never shrinks) a Group's stored bounds to include a Card's full
 * footprint at `position` (docs/client/Canvas.md: "the bounds auto-grow
 * (never auto-shrink) when a card is dragged fully inside"). The union of
 * the Group's current box and the Card's — so a Card already inside never
 * causes a change, and a member Card dragged toward (but still within, per
 * `resolveDragGroupMembership`'s "fully inside"/"fully outside" gates) the
 * Group's edge grows the box just enough to keep fully containing it,
 * matching native Obsidian Canvas's own group behavior.
 */
function growGroupBoundsToInclude(
  group: Group,
  position: Position,
  size: CardFootprint,
): Pick<Group, "position" | "size"> {
  const cardRight = position.x + size.width;
  const cardBottom = position.y + size.height;
  const x = Math.min(group.position.x, position.x);
  const y = Math.min(group.position.y, position.y);
  const right = Math.max(group.position.x + group.size.width, cardRight);
  const bottom = Math.max(group.position.y + group.size.height, cardBottom);
  return { position: { x, y }, size: { width: right - x, height: bottom - y } };
}

/** Manual move: updates a Card's position in Application State, bumping its
 * `updatedAt` (docs/data-model/Card.md: `updatedAt: Timestamp` is live, not
 * frozen at creation) since moving a Card is a real mutation of it. Also
 * resolves drag-based group membership (CLIENT-039) in the same mutation —
 * one drag-stop is one undo transaction, not two. A subsequent
 * `saveCanvasFromStore` persists it — this action does not save on its own
 * (autosave is CLIENT-015's concern). A thin wrapper over `moveCards` below
 * (single-element batch) so both paths share one implementation. */
export function moveCard(store: AppStore, cardId: string, position: Position, now: Date = new Date()): void {
  moveCards(store, [{ cardId, position }], now);
}

/** Manual move for 2+ cards dragged together as one multi-selection
 * (CLIENT-051, docs/client/Canvas.md, "Input bindings": "dragging any one of
 * the currently-selected cards moves the entire selection together (single
 * card or multi-select alike), as one undo transaction — not just the card
 * under the pointer"). React Flow already moves every selected node's
 * on-screen position for free when one of them is dragged; this is the
 * persistence half, batching every moved card's new position into a single
 * `mutateCanvas` call so it's one undo transaction, not one per card (which
 * is also why `moveCard` above is defined in terms of this rather than the
 * reverse — a real multi-move must never become N separate transactions).
 * Resolves each card's drag-based group membership (CLIENT-039) the same way
 * `moveCard` always has, evaluated card-by-card against the in-progress
 * result of earlier cards in the same batch. Also auto-grows (never auto-
 * shrinks, CLIENT-050) whichever Group the Card ends up in — its newly
 * joined Group, or the Group it was already in when membership doesn't
 * change — to keep containing the Card's new position, in the same
 * transaction. A no-op if `moves` is empty. */
function applyCardMoves(canvas: Canvas, moves: { cardId: string; position: Position }[], now: Date): Canvas {
  return moves.reduce((acc, { cardId, position }) => {
    const card = acc.cards.find((c) => c.id === cardId);
    const nextGroupId = resolveDragGroupMembership(acc, cardId, position);
    const cards = acc.cards.map((c) =>
      c.id === cardId
        ? { ...c, position, updatedAt: now.toISOString(), ...(nextGroupId !== null ? { groupId: nextGroupId } : {}) }
        : c,
    );
    const groupsAfterMembership =
      nextGroupId === null
        ? acc.groups
        : acc.groups.map((group) => {
            const isTarget = group.id === nextGroupId;
            const hasCard = group.cardIds.includes(cardId);
            if (isTarget && !hasCard) return { ...group, cardIds: [...group.cardIds, cardId] };
            if (!isTarget && hasCard) return { ...group, cardIds: group.cardIds.filter((id) => id !== cardId) };
            return group;
          });
    const finalGroupId = nextGroupId !== null ? nextGroupId : card?.groupId;
    const footprint = resolveCardFootprint(card?.size);
    const groups = finalGroupId
      ? groupsAfterMembership.map((group) =>
          group.id === finalGroupId ? { ...group, ...growGroupBoundsToInclude(group, position, footprint) } : group,
        )
      : groupsAfterMembership;
    return { ...acc, cards, groups };
  }, canvas);
}

export function moveCards(
  store: AppStore,
  moves: { cardId: string; position: Position }[],
  now: Date = new Date(),
): void {
  if (moves.length === 0) return;
  mutateCanvas(store, "moveCards", (canvas) => applyCardMoves(canvas, moves, now), now);
}

function applyNoteMoves(canvas: Canvas, moves: { noteId: string; position: Position }[], now: Date): Canvas {
  if (moves.length === 0) return canvas;
  return {
    ...canvas,
    notes: canvas.notes.map((note) => {
      const move = moves.find((m) => m.noteId === note.id);
      return move ? { ...note, position: move.position, updatedAt: now.toISOString() } : note;
    }),
  };
}

/** Batched NoteNode move mirroring `moveCards`' single-undo-transaction
 * shape (CLIENT-229, docs/client/Canvas.md, "Input bindings": a rubber-band/
 * shift-click selection spanning 2+ NoteNodes moves together as one undo
 * transaction, matching a multi-card drag) -- no group-membership
 * resolution, since a NoteNode is never a Group member (`moveNote`'s own
 * comment). A no-op if `moves` is empty. */
export function moveNotes(
  store: AppStore,
  moves: { noteId: string; position: Position }[],
  now: Date = new Date(),
): void {
  if (moves.length === 0) return;
  mutateCanvas(store, "moveNotes", (canvas) => applyNoteMoves(canvas, moves, now), now);
}

/** Manual move for a multi-drag whose selection spans both Cards and
 * NoteNodes together (CLIENT-229, docs/client/Canvas.md, "Input bindings":
 * project-owner decision 2026-09-10 -- a NoteNode now joins the same
 * rubber-band/shift-click/select-all selection as Cards, and "moves ...
 * together" applies to that mixed batch too). One `mutateCanvas` call for
 * both halves, so dragging a mixed selection is still a single undo
 * transaction, never two. A no-op if both move lists are empty. */
export function moveCardsAndNotes(
  store: AppStore,
  cardMoves: { cardId: string; position: Position }[],
  noteMoves: { noteId: string; position: Position }[],
  now: Date = new Date(),
): void {
  if (cardMoves.length === 0 && noteMoves.length === 0) return;
  mutateCanvas(
    store,
    "moveCardsAndNotes",
    (canvas) => applyNoteMoves(applyCardMoves(canvas, cardMoves, now), noteMoves, now),
    now,
  );
}

/** Manual resize (CLIENT-049, docs/client/Canvas.md, "Node rendering":
 * "Resize handles are real, draggable handles on all four edges (and
 * corners) ... not deferred, not a placeholder"). Mirrors `moveCard`'s
 * shape/undo-transaction pattern via the shared `patchCard` helper below --
 * a single `mutateCanvas` call, so a resize is one undo transaction. Also
 * takes the Card's new `position`, not just `size`: React Flow's
 * `NodeResizer` (CardNode.tsx) keeps the *opposite* corner/edge fixed while
 * the user drags, so resizing from a top or left handle moves the Card's
 * top-left corner too -- both land in the same patch so one undo restores
 * both together, not just the size. */
export function resizeCard(
  store: AppStore,
  cardId: string,
  size: Size,
  position: Position,
  now: Date = new Date(),
): void {
  patchCard(store, cardId, { size, position }, "resizeCard", now);
}

function applyCardResizes(
  canvas: Canvas,
  resizes: { cardId: string; size: Size; position: Position }[],
  now: Date,
): Canvas {
  if (resizes.length === 0) return canvas;
  return {
    ...canvas,
    cards: canvas.cards.map((card) => {
      const resize = resizes.find((r) => r.cardId === card.id);
      return resize ? { ...card, size: resize.size, position: resize.position, updatedAt: now.toISOString() } : card;
    }),
  };
}

/** Batched counterpart to `resizeCard` (project-owner request 2026-12-09,
 * docs/client/Canvas.md "Input bindings"): resizing one card belonging to a
 * 2+ card multi-selection resizes every selected card together, by the same
 * size/position delta, as one undo transaction -- mirrors `moveCards`'
 * plural/batched shape exactly. A no-op if `resizes` is empty. */
export function resizeCards(
  store: AppStore,
  resizes: { cardId: string; size: Size; position: Position }[],
  now: Date = new Date(),
): void {
  if (resizes.length === 0) return;
  mutateCanvas(store, "resizeCards", (canvas) => applyCardResizes(canvas, resizes, now), now);
}

/** Updates a single Card by id via `patch`, bumping its `updatedAt` to `now`
 * (docs/data-model/Card.md), no-op if the Card or Canvas is missing. Shared
 * by the floating toolbar's per-field setters below (docs/client/Canvas.md,
 * "Selected — floating toolbar above the card"). */
function patchCard(store: AppStore, cardId: string, patch: Partial<Card>, op: string, now: Date = new Date()): void {
  mutateCanvas(
    store,
    op,
    (canvas) => ({
      ...canvas,
      cards: canvas.cards.map((card) =>
        card.id === cardId ? { ...card, ...patch, updatedAt: now.toISOString() } : card,
      ),
    }),
    now,
  );
}

/** A freshly review-enabled Card's `CardLearningState` (docs/data-model/
 * Learning.md): zeroed FSRS fields, due immediately so it surfaces in the
 * very next Review session (docs/client/Review.md, "Review session": the
 * Queue is built from cards that are review-enabled and due). */
function createLearningState(now: string): CardLearningState {
  return { stability: 0, difficulty: 0, dueDate: now, lastReview: now, repetitions: 0, lapses: 0 };
}

/**
 * Toolbar action: Enable/Disable Review (docs/client/Review.md, "Enabling
 * review": "Enabling review creates (or resumes — see below) the card's
 * CardLearningState; disabling removes the card from future sessions but
 * leaves it on the Canvas."). Disabling tombstones the existing learning
 * state (state/learning.ts's `disableCardLearning`) rather than touching it
 * — the Review Queue already excludes the card by filtering on
 * `reviewEnabled`, so nothing else has to change. Enabling checks the grace
 * window (docs/data-model/Learning.md, "Disabling and re-enabling review"):
 * within `reviewGraceDays` of disabling, it resumes the exact prior state;
 * past the window (or if the card was never enabled before), it purges
 * whatever's there and starts a fresh state, same as REVIEW-001/008's
 * always-fresh behavior. Either way this only ever touches state/learning.ts,
 * never the Card (docs/data-model/Card.md) — the flag flip below is the only
 * Card-content change, so it's the only part of this action that's an undo
 * transaction.
 */
export function setCardReviewEnabled(
  store: AppStore,
  cardId: string,
  reviewEnabled: boolean,
  reviewGraceDays: number = DEFAULT_REVIEW_GRACE_DAYS,
  now: Date = new Date(),
): void {
  if (reviewEnabled) {
    if (canResumeCardLearning(store, cardId, now, reviewGraceDays)) {
      resumeCardLearning(store, cardId);
    } else {
      purgeCardLearning(store, cardId);
      setCardLearning(store, cardId, createLearningState(now.toISOString()));
    }
  } else {
    disableCardLearning(store, cardId, now.toISOString());
  }
  patchCard(store, cardId, { reviewEnabled }, "setCardReviewEnabled", now);
}

/**
 * Bulk Enable/Disable Review for a multi-card selection (docs/client/
 * Canvas.md, "Selection toolbars": the multi-card selection's own toolbar
 * offers this alongside Group) — project-owner decision 2026-07-25: toggle
 * review for the whole selection at once, not one card at a time. Runs the
 * exact same per-card learning-state logic `setCardReviewEnabled` does
 * (resume within the grace window, else start fresh; tombstone on disable),
 * but batches every Card's flag flip into a single `mutateCanvas` call —
 * one undo transaction for the whole selection, the same "one transaction
 * per user gesture" batching `moveCards`/`pasteCards` already use for their
 * own multi-card actions, rather than `cardIds.length` separate ones. A
 * no-op for an empty selection.
 */
export function setCardsReviewEnabled(
  store: AppStore,
  cardIds: readonly string[],
  reviewEnabled: boolean,
  reviewGraceDays: number = DEFAULT_REVIEW_GRACE_DAYS,
  now: Date = new Date(),
): void {
  if (cardIds.length === 0) return;
  const nowIso = now.toISOString();
  for (const cardId of cardIds) {
    if (reviewEnabled) {
      if (canResumeCardLearning(store, cardId, now, reviewGraceDays)) {
        resumeCardLearning(store, cardId);
      } else {
        purgeCardLearning(store, cardId);
        setCardLearning(store, cardId, createLearningState(nowIso));
      }
    } else {
      disableCardLearning(store, cardId, nowIso);
    }
  }
  const idSet = new Set(cardIds);
  mutateCanvas(
    store,
    "setCardsReviewEnabled",
    (canvas) => ({
      ...canvas,
      cards: canvas.cards.map((card) => (idSet.has(card.id) ? { ...card, reviewEnabled, updatedAt: nowIso } : card)),
    }),
    now,
  );
}

/**
 * Starts a Review session (docs/client/Review.md, "Review session": "Start
 * -> select next card -> move camera -> show review side -> user thinks ->
 * flip -> user rates recall -> update FSRS -> next card -> ... -> finish").
 * Rebuilds the queue fresh from the current Canvas (REVIEW-003: "the Canvas
 * stores no separate review order" — a session never resumes a stale queue)
 * and focuses the camera (CLIENT-012's `focusCard`) on the first due card.
 * With nothing due, the session doesn't start — Review.md's "ends when no
 * due cards remain" leaves nothing to step through.
 */
export function startReviewSession(store: AppStore, now: Date = new Date()): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const queue = buildReviewQueue(canvas.cards, (cardId) => getCardLearning(store, cardId), now).map(
    (card) => card.id,
  );
  store.setState({
    review: { active: queue.length > 0, queue, completedCount: 0, gradeCounts: createEmptyGradeCounts(), summary: null },
  });
  if (queue[0]) focusCard(store, queue[0]);
}

/**
 * Due-card count for the Start Review control (REVIEW-011, docs/client/
 * Review.md, "Review session": "The control shows the number of currently
 * due cards ... with zero due cards it communicates that instead of
 * starting an empty session"). Runs the exact same `buildReviewQueue` query
 * `startReviewSession` itself uses, without touching `review` state — the
 * control needs this number to decide what to show *before* the user
 * commits to starting. `0` with no Canvas loaded, same as an empty queue.
 */
export function dueReviewCount(store: AppStore, now: Date = new Date()): number {
  const { canvas } = store.getState();
  if (!canvas) return 0;
  return buildReviewQueue(canvas.cards, (cardId) => getCardLearning(store, cardId), now).length;
}

/** The earliest `CardLearningState.dueDate` across every review-enabled Card
 * on the Canvas — "next-review info" for a session summary (docs/client/
 * Review.md, "Session completion"). Scheduling continues past the session
 * that just ended, so this reflects the whole Canvas's review-enabled set,
 * not only the cards just graded. `null` when nothing is review-enabled (or
 * has a hydrated learning state). */
function nextReviewDateFor(store: AppStore, canvas: Canvas): string | null {
  let earliest: string | null = null;
  for (const card of canvas.cards) {
    if (!card.reviewEnabled) continue;
    const dueDate = getCardLearning(store, card.id)?.dueDate;
    if (dueDate === undefined) continue;
    if (earliest === null || new Date(dueDate).getTime() < new Date(earliest).getTime()) earliest = dueDate;
  }
  return earliest;
}

/**
 * Shared summary-building + review-history record for both natural session
 * completion (`gradeCurrentReviewCard`'s `sessionDone` branch below) and
 * ending a session early (REVIEW-011's `endReviewSessionEarly`) — the same
 * `ReviewSessionSummary` shape and the same state/reviewHistory.ts record
 * either way (docs/client/Review.md's "Ending early ... shows the summary
 * for the cards completed so far" describes the identical UI, not a
 * different one), just scoped to however many cards were actually graded.
 */
function finalizeReviewSession(
  store: AppStore,
  completedCount: number,
  gradeCounts: Record<Grade, number>,
  now: Date,
): ReviewSessionSummary {
  const { canvas } = store.getState();
  const nextReviewDate = canvas ? nextReviewDateFor(store, canvas) : null;
  const summary: ReviewSessionSummary = { completedCount, gradeCounts, nextReviewDate };
  if (canvas) {
    recordReviewSession(store, canvas.id, {
      id: mintId(),
      completedAt: now.toISOString(),
      completedCount,
      gradeCounts,
      nextReviewDate,
    });
  }
  return summary;
}

/**
 * Steps the session forward (docs/client/Review.md, "Review session": "user
 * rates recall -> update FSRS -> next card"). Grades the current card
 * through the Review Engine — the only place FSRS math happens — and records
 * the resulting `CardLearningState` via state/learning.ts (never onto the
 * Card itself, docs/data-model/Card.md), then re-checks which cards are
 * currently due (CLIENT-096: "the Review Queue ... stays dynamic through the
 * whole session ... after every grade, the Engine re-checks which cards are
 * currently due rather than only consulting the list it started with") and
 * re-focuses the camera on whatever is now at the front. Rebuilding via
 * `buildReviewQueue` on every grade (rather than just slicing the just-graded
 * card off the front) is what lets a card graded Again/Hard reappear later in
 * the same session once its FSRS-rescheduled due time arrives — its new
 * `dueDate` is always strictly after `now`, so it can never reappear on this
 * same rebuild, only once a later grade's `now` has actually passed it.
 * Grading is a scheduling change, not a Canvas edit, so — unlike every other
 * action here — it does not go through `mutateCanvas`/`recordCanvasTransaction`:
 * there is nothing on the Canvas for undo/redo to revert. Also appends a
 * bounded grading event (docs/storage/Storage.md, "Review log") via
 * state/reviewEvents.ts — the "what happened" counterpart to
 * `CardLearningState`'s "what happens next". Ends the session (`active:
 * false`) once the rebuilt queue is empty ("Session completion": "ends when
 * no due cards remain"). A no-op if no session is active.
 */
export function gradeCurrentReviewCard(store: AppStore, grade: Grade, now: Date = new Date()): void {
  const { canvas, review } = store.getState();
  if (!canvas || !review.active) return;
  const [currentCardId] = review.queue;
  if (!currentCardId) return;
  const card = canvas.cards.find((c) => c.id === currentCardId);
  if (card) {
    const current = getCardLearning(store, currentCardId) ?? createLearningState(now.toISOString());
    setCardLearning(store, currentCardId, gradeCard(current, grade, now));
    recordReviewEvent(store, currentCardId, grade, now.toISOString());
  }

  const completedCount = review.completedCount + 1;
  const gradeCounts = { ...review.gradeCounts, [grade]: (review.gradeCounts[grade] ?? 0) + 1 };
  const remaining = buildReviewQueue(canvas.cards, (cardId) => getCardLearning(store, cardId), now).map(
    (c) => c.id,
  );
  const sessionDone = remaining.length === 0;

  const summary = sessionDone ? finalizeReviewSession(store, completedCount, gradeCounts, now) : null;

  store.setState({ review: { active: !sessionDone, queue: remaining, completedCount, gradeCounts, summary } });
  if (remaining[0]) focusCard(store, remaining[0]);
}

/**
 * Ends the running Review session early (REVIEW-011, docs/client/Review.md,
 * "Review session": "The user can end a session early at any time via a
 * visible End Session control ... ending early keeps all grades already
 * given, shows the summary for the cards completed so far, and returns
 * rendering to normal"). Discards the remaining queue without grading it and
 * reuses `finalizeReviewSession` — the exact same summary shape and review-
 * history record natural completion produces — scoped to whatever was
 * actually graded before the user stopped. Setting `active: false` is also
 * what CardNode.tsx's Review Mode side-flip and ReviewGradeMenu's own
 * visibility both key off, so this alone "returns rendering to normal";
 * `pending.active` (the generation editing lock, docs/client/Canvas.md,
 * "Editing lock during generation") is untouched by any of this. A no-op if
 * no session is active.
 */
export function endReviewSessionEarly(store: AppStore, now: Date = new Date()): void {
  const { review } = store.getState();
  if (!review.active) return;
  const summary = finalizeReviewSession(store, review.completedCount, review.gradeCounts, now);
  store.setState({
    review: { active: false, queue: [], completedCount: review.completedCount, gradeCounts: review.gradeCounts, summary },
  });
}

/** Dismisses a shown session summary (docs/client/Review.md, "Session
 * completion"). A no-op if none is showing. */
export function dismissReviewSummary(store: AppStore): void {
  const { review } = store.getState();
  if (!review.summary) return;
  store.setState({ review: { ...review, summary: null } });
}

/** Toolbar action: Change Color. */
export function setCardColor(store: AppStore, cardId: string, color: string | undefined, now: Date = new Date()): void {
  patchCard(store, cardId, { color }, "setCardColor", now);
}

/**
 * Editing-state action: inline Markdown editing (docs/client/Canvas.md,
 * "Editing — inline Markdown editing directly on the card"). Writes straight
 * to whichever side (`front`/`back`) is currently displayed — "Interpretation,
 * not mutation" (`data-model/Card.md`) only governs flip's *display* switch;
 * an explicit edit of the side the user is looking at is a real content
 * change, not a mode change.
 */
export function setCardSideMarkdown(
  store: AppStore,
  cardId: string,
  side: "front" | "back",
  markdown: string,
  now: Date = new Date(),
): void {
  patchCard(store, cardId, side === "front" ? { front: markdown } : { back: markdown }, "setCardSideMarkdown", now);
}

/**
 * Title-editing action (CLIENT-037, docs/data-model/Card.md's `title` field
 * — previously unreachable from the UI; only `front`/`back` had an editor
 * before this task).
 */
export function setCardTitle(store: AppStore, cardId: string, title: string, now: Date = new Date()): void {
  patchCard(store, cardId, { title }, "setCardTitle", now);
}

/**
 * Manual delete with cascade cleanup (docs/client/Canvas.md, "Client-side
 * integrity": "deleting a card removes its connected edges and updates
 * affected groups. This keeps the graph valid without requiring the AI to
 * emit cascade operations."). If this card was a Group's last member, that
 * Group is deleted too via `pruneEmptiedGroups` (CLIENT-069) — a Group
 * already empty before this delete is left alone. Also drops any dangling
 * selection reference, for the deleted Card and for any Group auto-deleted
 * alongside it.
 */
export function deleteCard(store: AppStore, cardId: string): void {
  const { canvas, selection } = store.getState();
  if (!canvas) return;
  const { groups: nextGroups, deletedGroupIds } = pruneEmptiedGroups(canvas.groups, [cardId]);
  const nextCanvas: Canvas = {
    ...canvas,
    cards: canvas.cards.filter((card) => card.id !== cardId),
    edges: canvas.edges.filter(
      (edge) => edge.fromId !== cardId && edge.toId !== cardId,
    ),
    groups: nextGroups,
  };
  const nextSelection = deletedGroupIds.reduce(
    (sel, groupId) => dropGroupFromSelection(sel, groupId),
    dropCardFromSelection(selection, cardId),
  );
  store.setState({ canvas: nextCanvas, selection: nextSelection });
  recordCanvasTransaction(store, "deleteCard", canvas, nextCanvas);
}

/** Manual create: appends a fully-formed Edge to the Canvas. */
export function createEdge(store: AppStore, edge: Edge): void {
  mutateCanvas(store, "createEdge", (canvas) => ({ ...canvas, edges: [...canvas.edges, edge] }));
}

/**
 * Drag-to-connect (CLIENT-038, docs/client/Canvas.md, "Manual creation and
 * deletion": "The user creates an edge manually by dragging from one card's
 * connection handle to another card; releasing over a valid target creates
 * the edge, attached to the exact side dragged from and the exact side
 * dropped on"). `fromId`/`toId` come straight off React Flow's
 * `onConnect` `Connection` (`source`/`target`), which only fires once a drag
 * completes over a real handle — releasing over empty canvas never calls
 * this at all. `fromSide`/`toSide` (CLIENT-064) likewise come straight off
 * that same `Connection`'s `sourceHandle`/`targetHandle` — CardNode.tsx's
 * four Handles are id'd `"top"`/`"right"`/`"bottom"`/`"left"` (CLIENT-045),
 * so these already are one of `EdgeSide`; stored on the Edge itself (rather
 * than left to `edgesToFlowEdges` to re-derive) so the side survives a
 * reload, not just the rendering session that created it. What's still
 * checked here is a *semantically* invalid target: a self-loop (dragging a
 * card's handle back onto itself) or a stale id no longer on the Canvas —
 * either creates nothing rather than a silently broken Edge (Edge.md:
 * "`fromId` and `toId` must each reference an existing Card or Note node").
 * Mints a real UUID (docs/02-Architecture.md) and leaves `type` at the
 * canonical default — edge type/label editing is deferred past MVP.
 */
export function createManualEdge(
  store: AppStore,
  fromId: string,
  toId: string,
  fromSide?: EdgeSide,
  toSide?: EdgeSide,
  now: Date = new Date(),
): void {
  if (fromId === toId) return;
  const { canvas } = store.getState();
  if (!canvas) return;
  // INFRA-016 (docs/data-model/Edge.md): a connectable endpoint is any Card
  // or Note id on the Canvas, not Card-only.
  const validEndpointIds = new Set([...canvas.cards.map((card) => card.id), ...canvas.notes.map((note) => note.id)]);
  if (!validEndpointIds.has(fromId) || !validEndpointIds.has(toId)) return;
  createEdge(store, {
    id: mintId(),
    fromId,
    toId,
    ...(fromSide !== undefined ? { fromSide } : {}),
    ...(toSide !== undefined ? { toSide } : {}),
    type: DEFAULT_EDGE_TYPE,
    createdAt: now.toISOString(),
  });
}

/** Manual delete: removes a single Edge; does not touch its Cards. Also
 * drops the edge from selection if it was the active context, so selection
 * never dangles on a deleted Edge. */
export function deleteEdge(store: AppStore, edgeId: string): void {
  const { canvas, selection } = store.getState();
  if (!canvas) return;
  const isSelectedEdge = selection.context.type === "edge" && selection.context.id === edgeId;
  const nextCanvas: Canvas = { ...canvas, edges: canvas.edges.filter((edge) => edge.id !== edgeId) };
  store.setState({
    canvas: nextCanvas,
    selection: isSelectedEdge ? { ...selection, context: { type: "none" } } : selection,
  });
  recordCanvasTransaction(store, "deleteEdge", canvas, nextCanvas);
}

/** Updates a single Edge by id via `patch`, no-op if the Edge or Canvas is
 * missing. Shared by the floating toolbar's per-field setters below
 * (docs/client/Canvas.md, "Edges": "Every edge carries a user-assignable
 * color ... and a lineStyle"). Edge has no `updatedAt` field (docs/data-model/
 * Edge.md), so unlike `patchCard` there's nothing to bump here — same
 * reasoning `patchGroup` already documents for the same omission. */
function patchEdge(store: AppStore, edgeId: string, patch: Partial<Edge>, op: string, now: Date = new Date()): void {
  mutateCanvas(
    store,
    op,
    (canvas) => ({
      ...canvas,
      edges: canvas.edges.map((edge) => (edge.id === edgeId ? { ...edge, ...patch } : edge)),
    }),
    now,
  );
}

/** Toolbar action: Change Color (docs/client/Canvas.md, "Edges": "a handful
 * of ready-made preset swatches ... plus a full picker"), mirroring
 * `setCardColor`. */
export function setEdgeColor(store: AppStore, edgeId: string, color: string | undefined, now: Date = new Date()): void {
  patchEdge(store, edgeId, { color }, "setEdgeColor", now);
}

/** Toolbar action: Line Style (docs/client/Canvas.md, "Edges": "default
 * bezier curve / straight / step ... / dashed"). */
export function setEdgeLineStyle(store: AppStore, edgeId: string, lineStyle: EdgeLineStyle, now: Date = new Date()): void {
  patchEdge(store, edgeId, { lineStyle }, "setEdgeLineStyle", now);
}

/** Toolbar action: Arrow Style (docs/data-model/Edge.md: "none" / "forward"
 * / "both"), mirroring `setEdgeLineStyle`. Presentation-only — never touches
 * `fromId`/`toId`/`type`. */
export function setEdgeArrowStyle(store: AppStore, edgeId: string, arrowStyle: EdgeArrowStyle, now: Date = new Date()): void {
  patchEdge(store, edgeId, { arrowStyle }, "setEdgeArrowStyle", now);
}

/** An edge's label is user-editable directly on the Canvas, the same way a
 * card's title is (docs/client/Canvas.md, "Edges": "click into it, type,
 * done") — a blank label renders no text, it does not need one. */
export function setEdgeLabel(store: AppStore, edgeId: string, label: string, now: Date = new Date()): void {
  patchEdge(store, edgeId, { label }, "setEdgeLabel", now);
}

/**
 * Toolbar/context-menu action: "Go to target" (CLIENT-196, docs/client/
 * Canvas.md). Reuses `focusCard`/camera.ts unchanged -- the same animated
 * pan/zoom path Review's `startReviewSession` above already drives, this is
 * a third caller, not a new implementation. Direction is read from the
 * edge's canonical `toId`, never `arrowStyle` (docs/data-model/Edge.md:
 * "arrowStyle never alters fromId/toId ... for ... edge navigation") --
 * works for either endpoint kind `focusCard` is handed, Card or Note. No-op
 * if the Edge or Canvas is missing.
 */
export function goToEdgeTarget(store: AppStore, edgeId: string): void {
  const { canvas } = store.getState();
  const edge = canvas?.edges.find((e) => e.id === edgeId);
  if (!edge) return;
  focusCard(store, edge.toId);
}

/** Toolbar/context-menu action: "Go to source" -- mirrors `goToEdgeTarget`,
 * focusing `fromId` instead. */
export function goToEdgeSource(store: AppStore, edgeId: string): void {
  const { canvas } = store.getState();
  const edge = canvas?.edges.find((e) => e.id === edgeId);
  if (!edge) return;
  focusCard(store, edge.fromId);
}

/** Manual create: appends a fully-formed Group to the Canvas. */
export function createGroup(store: AppStore, group: Group): void {
  mutateCanvas(store, "createGroup", (canvas) => ({ ...canvas, groups: [...canvas.groups, group] }));
}

// Placeholder MVP color for a manually created Group — Canvas.md/Group.md
// name no default (AI-generated groups get their color from the model), and
// no color-picker exists yet for a manual Group the way CardNode's toolbar
// has one for Cards.
export const DEFAULT_MANUAL_GROUP_COLOR = "#94a3b8";

/**
 * Manual create from the current multi-card selection (CLIENT-039, docs/
 * client/Canvas.md, "Manual creation and deletion": "The user creates a
 * group from the current selection via a Group action"). Mints a real UUID
 * (docs/02-Architecture.md) and sets the new Group as every valid Card's
 * `groupId` — the Card's own back-reference is the source of truth
 * (docs/data-model/Card.md), `Group.cardIds` the mirrored forward list, kept
 * in sync here the same way `applyUpdateCard`'s cascade does for AI-driven
 * group assignment (services/pendingCanvas.ts). Any of `cardIds` already
 * belonging to another Group is moved into this new one (a Card can only
 * ever be in one Group at a time — not documented explicitly for this
 * exact scenario, but follows directly from `groupId` being singular). If
 * that reassignment leaves an old Group with zero members, that Group is
 * deleted too (CLIENT-069, `pruneEmptiedGroups`, docs/client/Canvas.md,
 * "Client-side integrity") — otherwise it's an orphaned empty Group stuck
 * rendering its stale bounds.
 * `position`/`size` are seeded to fit the selection (docs/client/Canvas.md:
 * "creating a group from a selection seeds its bounds to fit that
 * selection") via `@marble/shared`'s `computeGroupBounds`, which reads each
 * member Card's real footprint (CLIENT-049's `size`, CLIENT-056) rather than
 * a fixed assumed one — the Group has its own independent bounds from the
 * moment it's created (CLIENT-050), not a placeholder recomputed on the next
 * render. Requires at
 * least 2 still-valid Cards (Canvas.md: the Group action is "available when
 * 2+ cards are selected"); a no-op otherwise, or if no Canvas is loaded.
 */
export function createManualGroup(store: AppStore, cardIds: string[], now: Date = new Date()): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const validCardIds = cardIds.filter((id) => canvas.cards.some((card) => card.id === id));
  if (validCardIds.length < 2) return;

  const memberPositions = canvas.cards
    .filter((card) => validCardIds.includes(card.id))
    .map((card) => ({ x: card.position.x, y: card.position.y, size: card.size }));
  // `validCardIds.length >= 2` guarantees `computeGroupBounds` never returns
  // `null` here (it only does with zero positions) — the fallback exists
  // purely to satisfy the return type.
  const bounds = computeGroupBounds(memberPositions) ?? { x: 0, y: 0, width: 320, height: 240 };

  const group: Group = {
    id: mintId(),
    title: "",
    color: DEFAULT_MANUAL_GROUP_COLOR,
    position: { x: bounds.x, y: bounds.y },
    size: { width: bounds.width, height: bounds.height },
    cardIds: validCardIds,
    createdAt: now.toISOString(),
  };

  const { groups: prunedGroups, deletedGroupIds } = pruneEmptiedGroups(canvas.groups, validCardIds);

  mutateCanvas(
    store,
    "createManualGroup",
    (c) => ({
      ...c,
      groups: [...prunedGroups, group],
      cards: c.cards.map((card) =>
        validCardIds.includes(card.id) ? { ...card, groupId: group.id, updatedAt: now.toISOString() } : card,
      ),
    }),
    now,
  );

  if (deletedGroupIds.length > 0) {
    const nextSelection = deletedGroupIds.reduce(
      (sel, groupId) => dropGroupFromSelection(sel, groupId),
      store.getState().selection,
    );
    store.setState({ selection: nextSelection });
  }
}

/**
 * Manual create from 2+ currently-selected Groups (CLIENT-247, docs/client/
 * Canvas.md, "Groups"). Live-testing correction 2026-09-11, project-owner:
 * "он не должен их превращать в одну большую, а должен объединять несколько
 * групп ещё одной группой" — the first implementation flattened every
 * selected Group's Cards into one Group and deleted the originals (reusing
 * `createManualGroup` unchanged, which is exactly `native Obsidian Canvas`'s
 * own "group a selection" behavior for Cards, but wrong for *Groups*).
 * Corrected to actually nest: every selected Group keeps its own identity —
 * `cardIds`, color, bounds — completely untouched; this only creates one
 * new parent Group whose `childGroupIds` lists them. `position`/`size` are
 * seeded to fit the union of the child Groups' own bounds, the same
 * `computeGroupBounds` `createManualGroup` already uses for Cards — it reads
 * `{x, y, size}`, and a Group's own `position`/`size` fields are exactly
 * that shape, so no new bounds math is needed for the Group-shaped input
 * either. Requires at least 2 still-valid Groups; a no-op otherwise, or if
 * no Canvas is loaded.
 */
export function mergeGroupsIntoParent(store: AppStore, groupIds: string[], now: Date = new Date()): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const validGroupIds = groupIds.filter((id) => canvas.groups.some((group) => group.id === id));
  if (validGroupIds.length < 2) return;

  const childGroups = canvas.groups.filter((group) => validGroupIds.includes(group.id));
  const memberPositions = childGroups.map((group) => ({ x: group.position.x, y: group.position.y, size: group.size }));
  // `validGroupIds.length >= 2` guarantees `computeGroupBounds` never
  // returns `null` here (it only does with zero positions) — the fallback
  // exists purely to satisfy the return type.
  const bounds = computeGroupBounds(memberPositions) ?? { x: 0, y: 0, width: 320, height: 240 };

  const parentGroup: Group = {
    id: mintId(),
    title: "",
    color: DEFAULT_MANUAL_GROUP_COLOR,
    position: { x: bounds.x, y: bounds.y },
    size: { width: bounds.width, height: bounds.height },
    cardIds: [],
    childGroupIds: validGroupIds,
    createdAt: now.toISOString(),
  };

  mutateCanvas(store, "mergeGroupsIntoParent", (c) => ({ ...c, groups: [...c.groups, parentGroup] }), now);
}

/** Updates a single Group by id via `patch` — the Group counterpart of
 * `patchCard`. Group has no `updatedAt` field (docs/data-model/Group.md), so
 * unlike `patchCard` there's nothing to bump here. */
function patchGroup(store: AppStore, groupId: string, patch: Partial<Group>, op: string, now: Date = new Date()): void {
  mutateCanvas(
    store,
    op,
    (canvas) => ({
      ...canvas,
      groups: canvas.groups.map((group) => (group.id === groupId ? { ...group, ...patch } : group)),
    }),
    now,
  );
}

/** Manual resize (CLIENT-050, docs/client/Canvas.md, "Groups": "dragging the
 * border resizes the group (grow or shrink; shrinking below the current
 * members' bounding box is allowed — it does not evict members, since
 * membership is decided by the drag-in/drag-out gesture ..., not
 * continuously by containment)"). Mirrors `resizeCard`'s shape via
 * `patchGroup` — a single `mutateCanvas` call, so a resize is one undo
 * transaction. Deliberately never touches `cardIds`: shrinking a Group below
 * its members' positions is an explicit allowed outcome of this gesture, not
 * a membership change. */
export function resizeGroup(
  store: AppStore,
  groupId: string,
  size: Size,
  position: Position,
  now: Date = new Date(),
): void {
  patchGroup(store, groupId, { size, position }, "resizeGroup", now);
}

/** Toolbar action: Change Color (CLIENT-089, docs/client/Canvas.md,
 * "Groups": "A group's `color` ... is user-assignable the same way a
 * card's is"), mirroring `setCardColor`/`setEdgeColor` via `patchGroup`.
 * Unlike those, `color` is required on `Group` (docs/data-model/Group.md),
 * so this never accepts `undefined`. */
export function setGroupColor(store: AppStore, groupId: string, color: string, now: Date = new Date()): void {
  patchGroup(store, groupId, { color }, "setGroupColor", now);
}

/**
 * Manual move: dragging a Group's body — not the border (`resizeGroup`
 * above), not a Card — moves the Group and every one of its current member
 * Cards together, as a single undo transaction (docs/client/Canvas.md,
 * "Groups": "dragging the group's body ... moves the group and all its
 * current member cards together, as a single undo transaction — matching
 * native Obsidian Canvas"). Every member Card is shifted by the same delta
 * the Group itself moved by, so each Card's position relative to the
 * Group's own bounds — and to each other — never changes. Works for empty
 * Groups too (moves the Group alone, docs/client/Canvas.md: "Empty groups
 * are movable and resizable the same way"). A no-op if the Group or Canvas
 * doesn't exist.
 */
export function moveGroupWithMembers(
  store: AppStore,
  groupId: string,
  position: Position,
  now: Date = new Date(),
): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const group = canvas.groups.find((g) => g.id === groupId);
  if (!group) return;
  const dx = position.x - group.position.x;
  const dy = position.y - group.position.y;
  mutateCanvas(
    store,
    "moveGroupWithMembers",
    (c) => ({
      ...c,
      groups: c.groups.map((g) => (g.id === groupId ? { ...g, position } : g)),
      cards: c.cards.map((card) =>
        group.cardIds.includes(card.id)
          ? { ...card, position: { x: card.position.x + dx, y: card.position.y + dy }, updatedAt: now.toISOString() }
          : card,
      ),
    }),
    now,
  );
}

/**
 * CLIENT-247 (nested Groups, `mergeGroupsIntoParent`): strips `removedId`
 * from every remaining Group's `childGroupIds`, then — mirroring
 * `pruneEmptiedGroups`'s own Card-side cascade — deletes any parent that
 * *becomes* empty (zero `cardIds` and zero `childGroupIds`) as a result,
 * never one that was already deliberately empty going in. Loops until
 * stable so a chain of nested parents (a parent whose only child was itself
 * a now-emptied parent) cascades correctly rather than leaving a
 * one-level-stale orphan — in practice nesting is expected to stay shallow,
 * but this doesn't hard-code that assumption.
 */
function pruneEmptiedParentGroups(groups: Group[], removedId: string): { groups: Group[]; deletedGroupIds: string[] } {
  let current = groups;
  let removed = removedId;
  const deletedGroupIds: string[] = [];
  for (;;) {
    let emptiedId: string | null = null;
    const next = current.flatMap((group) => {
      if (!group.childGroupIds?.includes(removed)) return [group];
      const remainingChildren = group.childGroupIds.filter((id) => id !== removed);
      if (remainingChildren.length === 0 && group.cardIds.length === 0) {
        emptiedId = group.id;
        return [];
      }
      return [{ ...group, childGroupIds: remainingChildren }];
    });
    current = next;
    if (emptiedId === null) return { groups: current, deletedGroupIds };
    deletedGroupIds.push(emptiedId);
    removed = emptiedId;
  }
}

/**
 * Manual delete: removes only the grouping (docs/data-model/Group.md:
 * "Deleting a Group removes only the grouping; its Cards remain on the
 * Canvas"). Member Cards are untouched apart from clearing their now-stale
 * `groupId` back-reference. Also drops the group from selection if it was
 * the active context, so selection never dangles on a deleted Group.
 * CLIENT-247: if `groupId` was itself nested inside a parent Group
 * (`childGroupIds`), that reference is cleaned up too, cascading via
 * `pruneEmptiedParentGroups` if doing so leaves the parent empty — the
 * Group-side counterpart of `pruneEmptiedGroups`'s own Card-side cascade.
 */
export function deleteGroup(store: AppStore, groupId: string): void {
  const { canvas, selection } = store.getState();
  if (!canvas) return;
  const isSelectedGroup = selection.context.type === "group" && selection.context.id === groupId;
  const { groups: prunedGroups, deletedGroupIds } = pruneEmptiedParentGroups(
    canvas.groups.filter((group) => group.id !== groupId),
    groupId,
  );
  const nextCanvas: Canvas = {
    ...canvas,
    groups: prunedGroups,
    cards: canvas.cards.map((card) =>
      card.groupId === groupId ? { ...card, groupId: undefined } : card,
    ),
  };
  const allDeletedGroupIds = [groupId, ...deletedGroupIds];
  const nextSelection = allDeletedGroupIds.reduce(
    (sel, id) => dropGroupFromSelection(sel, id),
    isSelectedGroup ? { ...selection, context: { type: "none" as const } } : selection,
  );
  store.setState({ canvas: nextCanvas, selection: nextSelection });
  recordCanvasTransaction(store, "deleteGroup", canvas, nextCanvas);
}

/** Selecting a NoteNode is the one active selection context, replacing any
 * card/edge/group/text selection (docs/client/Canvas.md, "Selection": "One
 * selection context at a time"). */
export function selectNote(store: AppStore, noteId: string): void {
  store.setState({
    selection: { context: { type: "note", id: noteId }, editingCardId: null, editingTitleCardId: null },
  });
}

/**
 * CLIENT-208 (docs/data-model/NoteNode.md, "Editing", project-owner decision
 * 2026-08-30): enters a NoteNode's Editing state, mirroring `enterCardEditMode`
 * -- Canvas.tsx's double-click handling calls this the same way it already
 * calls `enterCardEditMode` for a Card.
 */
export function enterNoteEditMode(store: AppStore, noteId: string): void {
  store.setState({
    selection: { context: { type: "note", id: noteId }, editingCardId: null, editingTitleCardId: null, editingNoteId: noteId },
  });
}

/** Leaving a NoteNode's editor returns to Reading (mirroring `exitCardEditMode`
 * -- NoteNode.tsx's editor calls this on blur/Escape, after writing the new
 * content back to the vault file). */
export function exitNoteEditMode(store: AppStore): void {
  store.setState({ selection: { context: { type: "none" }, editingCardId: null, editingTitleCardId: null } });
}

/** Updates a single NoteNode by id via `patch`, bumping its `updatedAt`
 * (docs/data-model/NoteNode.md: `updatedAt: Timestamp`) — the NoteNode
 * counterpart of `patchCard`/`patchGroup`. No-op if the NoteNode or Canvas
 * is missing. */
function patchNote(store: AppStore, noteId: string, patch: Partial<NoteNode>, op: string, now: Date = new Date()): void {
  mutateCanvas(
    store,
    op,
    (canvas) => ({
      ...canvas,
      notes: canvas.notes.map((note) =>
        note.id === noteId ? { ...note, ...patch, updatedAt: now.toISOString() } : note,
      ),
    }),
    now,
  );
}

/** Manual move: updates a NoteNode's position, mirroring `moveCard`
 * (docs/client/Canvas.md, "Node rendering": "movable ... like other
 * nodes"). Unlike a Card, a NoteNode is never a Group member (Card.md's
 * `groupId` has no NoteNode equivalent, docs/data-model/NoteNode.md), so
 * there is no drag-based group-membership resolution to run here. */
export function moveNote(store: AppStore, noteId: string, position: Position, now: Date = new Date()): void {
  patchNote(store, noteId, { position }, "moveNote", now);
}

/** Manual resize (docs/client/Canvas.md, "Node rendering": "Resize handles
 * are real, draggable handles on all four edges"), mirroring `resizeCard`
 * via `patchNote`. */
export function resizeNote(store: AppStore, noteId: string, size: Size, position: Position, now: Date = new Date()): void {
  patchNote(store, noteId, { size, position }, "resizeNote", now);
}

/** Toolbar action: Change Color, mirroring `setCardColor`/`setGroupColor`
 * via `patchNote`. */
export function setNoteColor(store: AppStore, noteId: string, color: string | undefined, now: Date = new Date()): void {
  patchNote(store, noteId, { color }, "setNoteColor", now);
}

/**
 * Manual delete (docs/data-model/NoteNode.md, "What a NoteNode does not do
 * (v1)": "No delete cascade. Deleting a NoteNode removes it from the Canvas
 * only; its registered Source is left in the Knowledge Panel untouched").
 * Cascades connected Edges (mirroring `deleteCard`'s identical edge cascade
 * — a NoteNode is as valid an Edge endpoint as a Card, docs/data-model/
 * Edge.md), but deliberately never touches `sources`/`sourceId` or any
 * Group — a NoteNode is never a Group member (see `moveNote`'s own
 * comment). Also drops the note from selection if it was the active
 * context, so selection never dangles on a deleted NoteNode.
 */
export function deleteNote(store: AppStore, noteId: string): void {
  const { canvas, selection } = store.getState();
  if (!canvas) return;
  const isSelectedNote = selection.context.type === "note" && selection.context.id === noteId;
  const nextCanvas: Canvas = {
    ...canvas,
    notes: canvas.notes.filter((note) => note.id !== noteId),
    edges: canvas.edges.filter((edge) => edge.fromId !== noteId && edge.toId !== noteId),
  };
  store.setState({
    canvas: nextCanvas,
    selection: isSelectedNote ? { ...selection, context: { type: "none" } } : selection,
  });
  recordCanvasTransaction(store, "deleteNote", canvas, nextCanvas);
}

/** Structural `TFile` check, not `instanceof` — the "obsidian" package ships
 * zero runtime JS under vitest (ObsidianMarkdown.tsx's own doc comment),
 * mirroring view/canvasFileEvents.ts's own `isReliefFile` convention (a
 * `TFile` is the only `TAbstractFile` subtype with an `extension` field). */
function isTFile(file: TAbstractFile | null): file is TFile {
  return !!file && "extension" in file;
}

/**
 * Placement entry point (CLIENT-190, docs/data-model/NoteNode.md,
 * "Placement registers a Source": "Placing a vault note on the Canvas does
 * two things in one gesture: (1) creates the NoteNode, and (2) registers the
 * note as a MARKDOWN-type Source"). The NoteNode is created and placed
 * first, unconditionally — placement must work offline (`01-Principles.md`,
 * Principle 2) and never blocks on the network. Source registration is then
 * attempted best-effort: on success the new Source's id is recorded as the
 * NoteNode's own `sourceId`; on an auth failure it surfaces the existing
 * `sources.authRequired` login/offline-retry path (mirroring
 * `loadSourcesIntoStore`'s own `isAuthFailure` handling); on any other
 * failure (offline, 5xx) it's silently left unregistered — either way the
 * already-placed NoteNode is never rolled back or blocked on this.
 */
export async function placeNoteFromVault(
  store: AppStore,
  app: App,
  plugin: Plugin,
  filePath: string,
  position: Position,
  now: Date = new Date(),
): Promise<void> {
  const { canvas } = store.getState();
  if (!canvas) return;
  const timestamp = now.toISOString();
  const note: NoteNode = { id: mintId(), filePath, position, createdAt: timestamp, updatedAt: timestamp };
  mutateCanvas(store, "placeNoteFromVault", (c) => ({ ...c, notes: [...c.notes, note] }), now);
  selectNote(store, note.id);

  const file = app.vault.getAbstractFileByPath(filePath);
  if (!isTFile(file)) return;
  try {
    const content = await app.vault.cachedRead(file);
    const sourceId = await addSource(store, app, plugin, { kind: "markdown", content });
    patchNote(store, note.id, { sourceId }, "placeNoteFromVault:registerSource", now);
  } catch (err) {
    if (isAuthFailure(err)) {
      const { sources } = store.getState();
      store.setState({ sources: { ...sources, authRequired: true } });
    }
    // Any other failure (offline, 5xx) — the NoteNode above is already
    // placed and stays that way; it simply has no `sourceId` yet.
  }
}

/**
 * Imports an Obsidian `.canvas` file's content into the current Canvas
 * (CLIENT-256, docs/client/Canvas.md "Importing an Obsidian Canvas"):
 * parses + converts it (services/canvasImport.ts), then appends the result
 * to this Canvas's own cards/groups/notes/edges. A no-op (never throws) on
 * a missing Canvas, same guard every other Canvas mutation here uses.
 *
 * Deliberately **additive**, never a replace — this is a one-way import,
 * not a sync, and running it again (or on an already-populated Canvas)
 * should add a second copy rather than silently discarding the first one's
 * own edits.
 *
 * No auto-layout pass runs over the result (unlike AI generation) — every
 * imported position/size is the source file's own, by design.
 */
export function importObsidianCanvas(
  store: AppStore,
  rawCanvasFile: string,
  colorOptions: Pick<CanvasImportOptions, "resolveColor">,
  now: Date = new Date(),
): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  const parsed = parseObsidianCanvas(rawCanvasFile);
  const imported = convertObsidianCanvas(parsed, { mintId, now, ...colorOptions });
  mutateCanvas(
    store,
    "importObsidianCanvas",
    (c) => ({
      ...c,
      cards: [...c.cards, ...imported.cards],
      groups: [...c.groups, ...imported.groups],
      notes: [...c.notes, ...imported.notes],
      edges: [...c.edges, ...imported.edges],
    }),
    now,
  );
}

/** Vault rename-follow (docs/data-model/NoteNode.md, "File lifecycle":
 * "Renamed: the NoteNode follows the rename (Obsidian's rename vault event
 * updates filePath), the same handling main.ts already applies elsewhere").
 * Called from CanvasView.tsx's own `Vault.on("rename", ...)` listener
 * (registered per-view, like view/canvasFileEvents.ts's `.relief`-file
 * counterpart) for every open Canvas — a no-op unless this Canvas actually
 * has a NoteNode referencing `oldPath`. Deliberately bypasses
 * `mutateCanvas`/`recordCanvasTransaction`: this is automatic bookkeeping
 * that keeps a reference valid after an external vault action, not a user
 * edit the Undo/Redo stack should offer to reverse back into a dangling
 * reference (docs/client/Client.md, "Undo / Redo": "Manual edits are
 * individual transactions").
 */
export function renameNoteFilePath(store: AppStore, oldPath: string, newPath: string, now: Date = new Date()): void {
  const { canvas } = store.getState();
  if (!canvas) return;
  if (!canvas.notes.some((note) => note.filePath === oldPath)) return;
  const timestamp = now.toISOString();
  store.setState({
    canvas: {
      ...canvas,
      notes: canvas.notes.map((note) =>
        note.filePath === oldPath ? { ...note, filePath: newPath, updatedAt: timestamp } : note,
      ),
      updatedAt: timestamp,
    },
  });
}

// Ctrl/Cmd+V's default offset from the original position (CLIENT-059, docs/
// client/Canvas.md: "pastes a duplicate ... offset from the original
// position") — large enough that a pasted duplicate is never fully hidden
// directly underneath its source card, small enough that pasting several
// times in a row keeps the duplicates near where the user is looking.
export const PASTE_OFFSET: Position = { x: 32, y: 32 };

/**
 * Ctrl/Cmd+V: creates duplicates of a previously copied/cut card selection
 * (CLIENT-059, docs/client/Canvas.md, "Manual creation and deletion":
 * "Ctrl/Cmd+V pastes a duplicate of whatever was last copied/cut, offset
 * from the original position, minting fresh ids — matching native Obsidian
 * Canvas's own copy/cut/paste-as-duplicate behavior for selected nodes").
 * Mints a real UUID per card (docs/02-Architecture.md: "the client... mints
 * real UUIDs" — these are manual objects, not AI proposals). Drops
 * `reviewEnabled` on every duplicate regardless of the Default Review Mode
 * setting `createManualCard` now follows (docs/client/Review.md,
 * project-owner decision 2026-07-25) — leaving it copied-through could
 * produce a review-enabled Card with no `CardLearningState`, silently
 * invisible to the
 * Review Queue (`dueReviewCount`/`nextReviewDateFor` above only count a
 * review-enabled Card once it has a hydrated learning state). Also drops
 * `groupId`: no drag gesture happened here for `resolveDragGroupMembership`
 * to resolve the way a real move would, so a duplicate lands ungrouped
 * rather than silently joining the original's Group (and, unlike
 * `moveCards`, this never grows that Group's bounds to include the new
 * position either). One `mutateCanvas` call for the whole paste, so pasting
 * a multi-card copy is a single undo transaction, not one per card — same
 * rationale as `moveCards`' own batching. Returns the new Cards' ids, in the
 * same order as `cards`, so the caller can make them "the [new] selection"
 * per Canvas.md; a no-op returning `[]` if `cards` is empty or no Canvas is
 * loaded.
 */
export function pasteCards(
  store: AppStore,
  cards: Card[],
  offset: Position = PASTE_OFFSET,
  now: Date = new Date(),
): string[] {
  const { canvas } = store.getState();
  if (!canvas || cards.length === 0) return [];
  const timestamp = now.toISOString();
  const duplicates: Card[] = cards.map((card) => ({
    ...card,
    id: mintId(),
    position: { x: card.position.x + offset.x, y: card.position.y + offset.y },
    groupId: undefined,
    reviewEnabled: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  mutateCanvas(store, "pasteCards", (c) => ({ ...c, cards: [...c.cards, ...duplicates] }), now);
  return duplicates.map((card) => card.id);
}

/**
 * Alt+drag on a Card (CLIENT-192, docs/client/Canvas.md, "Manual creation
 * and deletion" -- project-owner decision 2026-08-22, native-Canvas
 * parity: "holding Alt while starting a drag on a card ... duplicates it
 * and drags the copy, leaving the original in place"). Reuses the exact
 * clone rules `pasteCards` above already established (fresh id, cleared
 * learning state via `reviewEnabled: false`, dropped `groupId` -- an
 * Alt-dragged duplicate never silently joins a Group even if dropped over
 * one, matching `pasteCards`' own "no drag gesture happened ... to resolve
 * group membership" reasoning, since `resolveDragGroupMembership` never
 * ran for the duplicate either). Unlike `pasteCards`, which offsets from
 * the original, `position` here is the *drop* point the live drag gesture
 * actually ended at -- creation and final placement happen in this single
 * `mutateCanvas` call so the whole gesture is one undo transaction (a
 * separate follow-up `moveCards` call to reposition after creating at the
 * start point would be a second transaction, and one undo would then only
 * revert the move, leaving the duplicate behind instead of removing it
 * entirely). The original Card is never touched. Returns the duplicate's
 * id, or `undefined` if the source Card or Canvas doesn't exist.
 */
export function altDragDuplicateCard(
  store: AppStore,
  cardId: string,
  position: Position,
  now: Date = new Date(),
): string | undefined {
  const { canvas } = store.getState();
  if (!canvas) return undefined;
  const original = canvas.cards.find((card) => card.id === cardId);
  if (!original) return undefined;
  const timestamp = now.toISOString();
  const duplicate: Card = {
    ...original,
    id: mintId(),
    position,
    groupId: undefined,
    reviewEnabled: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  mutateCanvas(store, "altDragDuplicateCard", (c) => ({ ...c, cards: [...c.cards, duplicate] }), now);
  return duplicate.id;
}

/**
 * Alt+drag on a Group's border/label (CLIENT-192, docs/client/Canvas.md):
 * "Alt+drag on a group's border/label duplicates the group and its member
 * cards as one unit." Duplicates the Group and every one of its current
 * member Cards together in the single `mutateCanvas` call below -- same
 * "create at the final drop position, not create-then-move" reasoning as
 * `altDragDuplicateCard` above, so the whole gesture (Group plus every
 * duplicated member Card) is one undo transaction. Each duplicate member
 * Card is shifted by the same delta the Group itself moved by (`position`
 * vs the original Group's pre-drag position), mirroring
 * `moveGroupWithMembers`' "every member Card is shifted by the same delta"
 * rule, so relative offsets within the duplicated Group are preserved
 * exactly. Same per-Card clone rules as `altDragDuplicateCard` (fresh id,
 * cleared learning state, `reviewEnabled: false`) except `groupId`, which
 * points at the *duplicate* Group rather than being dropped -- an
 * Alt-dragged Group's members stay grouped with their own duplicated Group,
 * unlike a lone Card duplicate, which has no Group of its own to land in.
 * The original Group and its Cards are never touched. Returns the
 * duplicate Group's id and its member Cards' ids, or `undefined` if the
 * source Group or Canvas doesn't exist.
 */
export function altDragDuplicateGroup(
  store: AppStore,
  groupId: string,
  position: Position,
  now: Date = new Date(),
): { groupId: string; cardIds: string[] } | undefined {
  const { canvas } = store.getState();
  if (!canvas) return undefined;
  const original = canvas.groups.find((group) => group.id === groupId);
  if (!original) return undefined;
  const dx = position.x - original.position.x;
  const dy = position.y - original.position.y;
  const timestamp = now.toISOString();
  const newGroupId = mintId();
  const members = canvas.cards.filter((card) => original.cardIds.includes(card.id));
  const duplicateMembers: Card[] = members.map((card) => ({
    ...card,
    id: mintId(),
    position: { x: card.position.x + dx, y: card.position.y + dy },
    groupId: newGroupId,
    reviewEnabled: false,
    createdAt: timestamp,
    updatedAt: timestamp,
  }));
  const duplicateGroup: Group = {
    ...original,
    id: newGroupId,
    position,
    cardIds: duplicateMembers.map((card) => card.id),
    createdAt: timestamp,
  };
  mutateCanvas(
    store,
    "altDragDuplicateGroup",
    (c) => ({ ...c, groups: [...c.groups, duplicateGroup], cards: [...c.cards, ...duplicateMembers] }),
    now,
  );
  return { groupId: newGroupId, cardIds: duplicateGroup.cardIds };
}

/**
 * Starts an AI generation: clones the real Canvas into a fresh Pending
 * Canvas (docs/client/Canvas.md, "Pending Canvas (rendering)"). The real
 * Canvas is untouched from this point on — every subsequent tool call in
 * the stream goes through `applyPendingToolCall` below, never `mutateCanvas`.
 * `defaultReviewMode` is captured once here (docs/client/Review.md,
 * "Default Review Mode") so it doesn't need to be re-read per event. Also
 * exits any Card the user happened to be mid-edit on, front/back or title
 * (docs/client/Canvas.md, "Editing lock during generation": editing is
 * locked for the whole generation, so it can't still be open the instant
 * the lock engages) —
 * view/Canvas.tsx reads `pending.active` to block *starting* a new edit, but
 * an edit already in progress needs this explicit close. A no-op if no
 * Canvas is loaded.
 *
 * `sourceRequest`, when given, is stored on the resulting Pending so
 * Regenerate (CLIENT-036) can later reissue exactly this request — omitted
 * (`null`) by direct/manual callers (this file's own `regeneratePending
 * Generation` passes it explicitly; recovered-from-crash Pendings never get
 * one at all, see `PendingState.sourceRequest`'s docstring).
 */
export function startPendingGeneration(
  store: AppStore,
  defaultReviewMode: boolean,
  sourceRequest: PendingSourceRequest | null = null,
): void {
  const { canvas, selection } = store.getState();
  if (!canvas) return;
  const context = startPendingCanvas(canvas);
  const pending: PendingState = {
    active: true,
    canvas: context.canvas,
    refMap: context.refMap,
    layoutOriginX: context.layoutOriginX,
    nextTempCardIndex: context.nextTempCardIndex,
    defaultReviewMode,
    partial: false,
    sourceRequest,
  };
  store.setState({
    pending,
    selection:
      selection.editingCardId || selection.editingTitleCardId
        ? { ...selection, editingCardId: null, editingTitleCardId: null }
        : selection,
  });
  persistPendingState(store, pending);
}

/**
 * Applies one streamed `ToolCall` to the running Pending Canvas (docs/
 * backend/ToolCalls.md, "Streaming & Pending"): mints a real UUID for any
 * `tmp_` object, resolves every reference through the running ref map, and
 * appends/updates/removes the affected Card/Edge/Group — see
 * `services/pendingCanvas.ts` for the per-tool-type logic. Also persists the
 * updated Pending Canvas to SQLite (`persistPendingState`, CLIENT-022) so a
 * crash at any point mid-stream loses at most the one tool call in flight
 * when it happened (docs/storage/Storage.md, "Pending changes"). A no-op if
 * no generation is active (`startPendingGeneration` wasn't called, or the
 * generation already ended).
 */
export function applyPendingToolCall(store: AppStore, toolCall: ToolCall, now: Date = new Date()): void {
  const { pending } = store.getState();
  if (!pending.active || !pending.canvas) return;
  const next = applyToolCall(
    {
      canvas: pending.canvas,
      refMap: pending.refMap,
      layoutOriginX: pending.layoutOriginX,
      nextTempCardIndex: pending.nextTempCardIndex,
    },
    toolCall,
    { defaultReviewMode: pending.defaultReviewMode, now },
  );
  const nextPending: PendingState = {
    ...pending,
    canvas: next.canvas,
    refMap: next.refMap,
    layoutOriginX: next.layoutOriginX,
    nextTempCardIndex: next.nextTempCardIndex,
  };
  store.setState({ pending: nextPending });
  persistPendingState(store, nextPending);
}

const TOOL_SUMMARY_TEXT_LIMIT = 72;

function truncateToolSummaryText(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > TOOL_SUMMARY_TEXT_LIMIT ? `${text.slice(0, TOOL_SUMMARY_TEXT_LIMIT).trimEnd()}…` : text;
}

/** Converts the provider-neutral ToolCall contract into a short transcript
 * note; payload details stay in Pending, while the chat shows only a useful
 * label (docs/client/Chat.md, "AI modifications"). */
export function summarizeToolCall(toolCall: ToolCall): string {
  switch (toolCall.type) {
    case "create_card":
      return `Created card: ${truncateToolSummaryText(toolCall.payload.front || toolCall.payload.title)}`.trimEnd();
    case "update_card":
      return `Updated card: ${truncateToolSummaryText(toolCall.payload.changes.front || toolCall.payload.changes.title || toolCall.payload.changes.back)}`.trimEnd();
    case "move_card":
      return "Moved card";
    case "delete_card":
      return "Deleted card";
    case "create_edge":
      return `Created edge: ${truncateToolSummaryText(toolCall.payload.label || toolCall.payload.description || toolCall.payload.type)}`.trimEnd();
    case "update_edge":
      return `Updated edge: ${truncateToolSummaryText(toolCall.payload.changes.label || toolCall.payload.changes.description || toolCall.payload.changes.type)}`.trimEnd();
    case "delete_edge":
      return "Deleted edge";
    case "create_group":
      return `Created group: ${truncateToolSummaryText(toolCall.payload.title)}`.trimEnd();
    case "update_group":
      return `Updated group: ${truncateToolSummaryText(toolCall.payload.changes.title)}`.trimEnd();
    case "delete_group":
      return "Deleted group";
  }
}

/**
 * Marks the running generation's terminal state from the stream's `done`
 * event (docs/backend/Streaming.md: "done — terminal event. `partial`
 * reflects whether every requested operation succeeded."). CHAT-006's review
 * banner reads `pending.partial` to label a generation that stopped early
 * (docs/client/Chat.md, "Error handling"); the Pending Canvas itself needs no
 * other change here — every completed operation already landed in it via
 * `applyPendingToolCall`, and it stays reviewable either way. A no-op if no
 * generation is active, matching every other Pending action's no-op-if-
 * inactive behavior.
 */
export function finishPendingGeneration(store: AppStore, partial: boolean): void {
  const { pending } = store.getState();
  if (!pending.active) return;
  const nextPending: PendingState = { ...pending, partial };
  store.setState({ pending: nextPending });
  persistPendingState(store, nextPending);
}

/** Resets `pending` back to its inactive default (docs/client/Canvas.md,
 * Pending Canvas table: Accept/Reject/Regenerate all end by clearing
 * Pending), and clears its persisted SQLite row (CLIENT-022) — otherwise a
 * resolved generation would reappear as "recovered" after every future
 * crash. Shared by `acceptPendingGeneration` here; Reject/Regenerate
 * (CLIENT-021) can reuse it too. */
function clearPending(store: AppStore): void {
  const pending: PendingState = {
    active: false,
    canvas: null,
    refMap: {},
    layoutOriginX: 0,
    nextTempCardIndex: 0,
    defaultReviewMode: false,
    partial: false,
    sourceRequest: null,
  };
  store.setState({ pending });
  persistPendingState(store, pending);
}

/**
 * Accept (docs/client/Canvas.md, Pending Canvas table: "Accept | Pending
 * replaces Real Canvas, then saves, then clears Pending"). The Pending
 * Canvas becomes the new Real Canvas, the whole generation — every
 * create/update/delete the AI streamed in — is recorded as a **single** undo
 * transaction (Canvas.md: "An accepted generation is committed as a single
 * undo transaction"), diffed straight from the pre-generation Real Canvas to
 * the accepted one via the same `recordCanvasTransaction` helper manual edits
 * use, then the accepted Canvas is persisted to the Vault, and finally
 * Pending is cleared. A generated Card that started `reviewEnabled` (Default
 * Review Mode) has no learning state yet — `services/pendingCanvas.ts`'s
 * `applyCreateCard` only sets the flag, never scheduling data
 * (docs/data-model/Card.md) — so this seeds a fresh one for each such Card
 * before it becomes real, the same state Accept would have produced by
 * calling `setCardReviewEnabled` on a manually-created Card. A no-op if no
 * generation is active.
 */
export async function acceptPendingGeneration(store: AppStore, app: App, file: TFile): Promise<void> {
  const { canvas, pending } = store.getState();
  if (!pending.active || !pending.canvas || !canvas) return;
  const acceptedCanvas = pending.canvas;
  const now = new Date().toISOString();
  for (const card of acceptedCanvas.cards) {
    if (card.reviewEnabled && !getCardLearning(store, card.id)) {
      setCardLearning(store, card.id, createLearningState(now));
    }
  }

  store.setState({ canvas: acceptedCanvas });
  recordCanvasTransaction(store, "acceptGeneration", canvas, acceptedCanvas);

  await persistCanvas(app, file, acceptedCanvas);

  clearPending(store);
}

/**
 * Reject (docs/client/Canvas.md, Pending Canvas table: "Reject | Discard
 * Pending; Real Canvas unchanged"). Pending is only ever a clone the real
 * Canvas is never written through (`startPendingGeneration`/
 * `applyPendingToolCall` above only ever touch `pending.canvas`), so
 * discarding it back to the inactive default via `clearPending` is the
 * entire action — there's no Real-side state to revert.
 */
export function rejectPendingGeneration(store: AppStore): void {
  clearPending(store);
}

/**
 * Regenerate (docs/client/Canvas.md, Pending Canvas table: "Regenerate |
 * Discard Pending, issue a new AI request, build new Pending"). Reissues
 * exactly the stored request that produced the current Pending
 * (`pending.sourceRequest`, captured by `runPendingGeneration`/`runChatTurn`
 * below at generation start) via `runPendingGeneration` — whose own
 * `startPendingGeneration` call discards the old Pending Canvas and clones a
 * fresh one from the (untouched) Real Canvas in the same tick the new
 * request starts streaming, so `pending.active` never drops in between
 * (Canvas.md, "Editing lock during generation": "The lock lifts only on
 * Accept, Reject, or Regenerate"). `pending.defaultReviewMode` is replayed
 * too — it's this Pending's own settings snapshot, not read fresh, so
 * Regenerate reproduces exactly the request that made the Pending being
 * regenerated, not whatever the user's settings happen to be now. A no-op
 * if no request can be reissued (`sourceRequest` is `null` — e.g. a Pending
 * recovered from a crash); `view/ReviewBanner.tsx` doesn't offer the
 * Regenerate control at all in that case, so this only guards a stale call.
 */
export async function regeneratePendingGeneration(store: AppStore): Promise<void> {
  const { sourceRequest, defaultReviewMode } = store.getState().pending;
  if (!sourceRequest) return;
  await runPendingGeneration(
    store,
    sourceRequest.path,
    sourceRequest.token,
    sourceRequest.body,
    defaultReviewMode,
    sourceRequest.baseUrl,
    sourceRequest.provider,
    sourceRequest.model,
    sourceRequest.effort,
  );
}

/**
 * Auto-layout (docs/client/Canvas.md, "Auto-layout (AI-generated cards)":
 * "On generation done (and on an 'Auto-arrange' action) — a full elkjs pass
 * tidies the Pending Canvas... An 'Auto-arrange' button lets the user
 * re-run layout on demand at any time."). Runs a full `computeAutoLayout`
 * pass over "the current canvas" (acceptance): the Pending Canvas while a
 * generation is active/being reviewed (`pending.active`), otherwise the
 * Real Canvas. This single action backs both call sites the doc describes —
 * `runPendingGeneration` below calls this once streaming ends (Pending is
 * still active at that point, so it hits the Pending branch), and the
 * on-demand "Auto-arrange" button calls the same action whether or not a
 * generation is being reviewed. A no-op if neither a Pending generation nor
 * a Real Canvas is active — matches every other action's no-Canvas no-op
 * above.
 *
 * CLIENT-127 (same doc section: "affected objects animate smoothly from
 * their old position/size to the new one... never an instant snap"): the
 * computed layout is applied via `animateCanvasTo` (state/layoutAnimation.ts)
 * rather than a single `setState`, so every frame in between is visible to
 * React Flow, not just the final one. `recordCanvasTransaction`/
 * `persistPendingState` only fire once the animation actually lands on
 * `laidOut` (by reference) — if something else changed the Canvas mid-
 * animation, `animateCanvasTo` stops early and this action leaves undo/
 * persistence alone rather than recording a transaction that doesn't match
 * what's actually on screen.
 *
 * CLIENT-211: repeated live reports that on-demand Auto-arrange "sometimes
 * does nothing" traced to no static regression in this chain (AutoArrange
 * Button.tsx -> here -> computeAutoLayout -> animateCanvasTo) — the working
 * theory is a runtime-only throw (e.g. elkjs inside real Obsidian's Electron
 * sandbox) that vitest's mocked environment never exercises, silently
 * rejecting this function and leaving the button's `busy` state the only
 * user-visible (non-)effect. The whole computation/animation body is now
 * wrapped in try/catch: any throw is logged to the console for devtools
 * inspection and surfaces a `Notice` (`view/notice.ts`, the same always-
 * on-screen surface CLIENT-202 established for Generate Map's own
 * transport failures) instead of resolving as if nothing happened. Returns
 * `false` on failure / `true` on success-or-no-op so a caller can react
 * further if it wants to, though the Notice above already covers "surface
 * something visible" on its own — including the two automatic call sites
 * below (`runPendingGeneration`/`runChatTurn`'s `onDone`), not only the
 * on-demand button, since they all funnel through this one function.
 */
export async function autoArrangeCanvas(store: AppStore): Promise<boolean> {
  const { canvas, pending } = store.getState();
  try {
    if (pending.active && pending.canvas) {
      const before = pending.canvas;
      const laidOut = await computeAutoLayout(before);
      await animateCanvasTo(
        () => store.getState().pending.canvas!,
        (next) => store.setState((state) => ({ pending: { ...state.pending, canvas: next } })),
        laidOut,
      );
      if (store.getState().pending.canvas === laidOut) {
        persistPendingState(store, store.getState().pending);
      }
      return true;
    }
    if (!canvas) return true;
    const laidOut = await computeAutoLayout(canvas);
    await animateCanvasTo(
      () => store.getState().canvas!,
      (next) => store.setState({ canvas: next }),
      laidOut,
    );
    if (store.getState().canvas === laidOut) {
      recordCanvasTransaction(store, "autoArrangeCanvas", canvas, laidOut);
    }
    return true;
  } catch (error) {
    console.error("[marble] Auto-arrange failed — the map was not rearranged.", error);
    const { showErrorNotice } = await import("../view/notice.js");
    showErrorNotice("Marble: Auto-arrange failed. The map was not rearranged.");
    return false;
  }
}

// BACKEND-026: whether this session has already shown the "using basic
// keyword search" Notice. Module-level (not store state) so it resets on
// plugin reload exactly like CLIENT-215's `notifyIfGeminiKeyMissing`
// precedent this mirrors, and stays a pure in-memory flag since the backend
// is stateless (Principle 4) and re-signals the same degraded response on
// every request regardless of whether this client already knows.
let retrievalDegradedNoticeShown = false;

/** Shared by `runPendingGeneration`/`runChatTurn`'s `onRetrievalDegraded`
 * handler (`api/sse.ts`): shows the degraded-retrieval Notice at most once
 * per session, dynamically importing `view/notice.ts` for the same
 * jsdom-unresolvable-"obsidian"-import reason `autoArrangeCanvas` above
 * does. Returns its promise (rather than firing-and-forgetting like the
 * `void import(...)` pattern elsewhere) so `api/client.ts`'s `streamAiRequest`
 * can await it -- deterministic ordering matters here since a caller
 * awaiting `runChatTurn`/`runPendingGeneration` should see the Notice call
 * having already happened, not still in flight. */
async function notifyRetrievalDegradedOnce(): Promise<void> {
  if (retrievalDegradedNoticeShown) return;
  retrievalDegradedNoticeShown = true;
  const { showNotice } = await import("../view/notice.js");
  showNotice(
    "Marble: using basic keyword search (no Gemini/OpenAI key configured) -- add one in Settings → Marble for smarter results.",
  );
}

/**
 * The generation trigger: the one live call site that wires the SSE stream
 * consumer (`api/client.ts`'s `streamAiRequest`, CLIENT-017) to the Pending
 * actions above (CLIENT-018) and to auto-layout (CLIENT-026). Nothing else
 * calls `streamAiRequest` against `pending.canvas` — this is the whole
 * "generation request -> Pending Canvas" path docs/client/Canvas.md and
 * docs/backend/Streaming.md describe.
 *
 * `path` is the `/ai/*` endpoint under `/api/v1/ai` (e.g. `"generate"`,
 * `"chat"`, `"explain"`, docs/backend/API.md); `body` is that
 * endpoint's own request shape, built entirely by the caller (this action
 * has no opinion on it). Sequencing, per docs/backend/Streaming.md's event
 * sequence:
 *
 * - `startPendingGeneration` clones Real into a fresh Pending Canvas before
 *   the request is even sent, so the first `tool_call` has somewhere to land.
 *   A no-op (never calls `streamAiRequest`) if no Canvas is loaded, matching
 *   `startPendingGeneration`'s own no-op-if-no-Canvas behavior.
 * - Every `tool_call` applies to Pending live, as it streams in (Canvas.md,
 *   "Pending Canvas (rendering)": "The user sees new/updated/deleted cards
 *   live as tool calls stream in").
 * - `warning`/`error` surface as Chat messages (Chat.md's `Warning`/`Error`
 *   message types) without stopping already-applied progress — this handler
 *   only appends a message, it never touches `pending`, so whatever the
 *   stream already applied stays applied and the stream keeps running.
 * - `done` marks `pending.partial` (`finishPendingGeneration`) and then, per
 *   the architect finding on this task: runs a full `autoArrangeCanvas` pass
 *   on the now-complete Pending Canvas — required before the user can Accept,
 *   since streamed tool calls only ever get simple temporary placement
 *   (Canvas.md, "Auto-layout (AI-generated cards)": "During streaming — new
 *   cards get simple non-overlapping temporary placement... On generation
 *   done — a full elkjs pass tidies the Pending Canvas"). `streamAiRequest`'s
 *   own `onDone` handler type is fire-and-forget (`api/sse.ts`'s
 *   `consumeSseStream` never awaits it), so the auto-arrange pass it kicks
 *   off is captured in `doneLayout` and awaited here after `streamAiRequest`
 *   resolves — otherwise this action could return, and the Pending Canvas
 *   become "eligible for Accept," before the elkjs pass actually finished.
 *   (CLIENT-126) If `done` arrives having never applied a single `tool_call`
 *   this generation (`hadToolCall` stays `false`), the Pending Canvas is
 *   still an exact, untouched clone of Real (`startPendingGeneration`) — Chat.md's
 *   own review-banner rule ("Whenever pending changes exist, the Canvas shows
 *   a review banner") doesn't apply, since none do. Rather than leave that
 *   empty clone active and reviewable — an Accept/Reject/Regenerate banner
 *   over a Canvas that visibly didn't change, indistinguishable from a
 *   silent failure — this clears Pending the same way Reject does and
 *   surfaces a Chat message instead, so the user gets an explicit "nothing
 *   changed" signal rather than a misleading empty review.
 * - A transport-level `onStreamError` (network drop, dead backend, non-2xx
 *   response, malformed event — never a per-operation failure, that's
 *   `onError` above) surfaces a Chat error message, same as `onError`, but
 *   (CLIENT-202) also resolves the now-provably-false optimistic Pending
 *   state the same way `onDone`'s zero-tool-call branch does: if nothing had
 *   streamed in yet (`hadToolCall` still `false` — e.g. the backend was
 *   unreachable and the request never even connected), Pending is rejected
 *   outright rather than left showing an Accept/Reject/Regenerate banner over
 *   a Canvas that never actually changed. If some tool calls *did* land
 *   before the connection dropped, that partial progress is kept reviewable
 *   (same as a `done(partial: true)`) rather than discarded, and is marked
 *   `partial` so the banner's own "Partial generation" label reflects the
 *   failure instead of looking identical to a clean success. Either way this
 *   action returns `false` so a caller (CLIENT-202 acceptance: "a visible
 *   Notice ... fires on generate/improve network failure") can surface
 *   something more prominent than the Chat panel, which defaults collapsed.
 *
 * `baseUrl` (CLIENT-024) is an optional caller-supplied override of the
 * backend endpoint, same as `token`/`defaultReviewMode` above — this action
 * never reads settings.json itself (see this file's header comment); a
 * caller wired to the Settings tab's `apiBaseUrl` passes it through here.
 *
 * Returns `true` if the request completed without a transport-level failure
 * (including the "no Canvas loaded" no-op — nothing was even attempted), and
 * `false` on `onStreamError`, for exactly this Notice-surfacing purpose.
 */
export async function runPendingGeneration(
  store: AppStore,
  path: string,
  token: string | null,
  body: unknown,
  defaultReviewMode: boolean,
  baseUrl?: string,
  provider?: string | null,
  model?: string | null,
  effort?: string | null,
): Promise<boolean> {
  startPendingGeneration(store, defaultReviewMode, { path, token, body, baseUrl, provider, model, effort });
  if (!store.getState().pending.active) return true; // no Canvas loaded — matches startPendingGeneration's own no-op

  const surface = (role: "warning" | "error", message: string): void => {
    appendChatMessage(store, { id: mintId(), role, content: message, createdAt: new Date().toISOString() });
  };

  let hadToolCall = false;
  let streamError = false;
  let doneLayout: Promise<boolean> = Promise.resolve(true);
  const handlers: StreamEventHandlers = {
    onRetrievalDegraded: () => notifyRetrievalDegradedOnce(),
    onToolCall: (event) => {
      hadToolCall = true;
      applyPendingToolCall(store, event.payload);
    },
    onWarning: (event) => surface("warning", event.payload.message),
    onError: (event) => surface("error", event.payload.message),
    onDone: (event) => {
      if (!hadToolCall) {
        rejectPendingGeneration(store);
        surface("warning", "The AI made no changes to the map.");
        return;
      }
      finishPendingGeneration(store, event.payload.partial);
      doneLayout = autoArrangeCanvas(store);
    },
    onStreamError: (error) => {
      streamError = true;
      if (hadToolCall) {
        finishPendingGeneration(store, true);
      } else {
        rejectPendingGeneration(store);
      }
      surface("error", error instanceof Error ? error.message : String(error));
    },
  };

  await streamAiRequest(path, token, body, handlers, baseUrl, provider, model, effort);
  await doneLayout;
  return !streamError;
}

/**
 * The chat-turn trigger: wires the SSE stream consumer to a streamed
 * Assistant message (CHAT-003) instead of eagerly building a Pending Canvas
 * (docs/backend/Streaming.md, "A typical chat turn": text and tool calls
 * interleave in whatever order the model produces them). Unlike
 * `runPendingGeneration` — a generation always proposes Canvas changes, so it
 * clones Pending before the request is even sent — a chat turn (`/ai/chat`,
 * `/ai/explain`) usually doesn't touch the Canvas at all (docs/client/
 * Chat.md, "Chat": "usually does not modify the Canvas, but may emit tool
 * calls if requested"), so Pending is only cloned lazily on the first
 * `tool_call` this turn actually streams. A pure-conversation turn (`text_
 * delta` only) therefore never creates a Pending Canvas.
 *
 * `beginAssistantMessage` fires immediately, before the request is even sent,
 * so the streaming bubble appears right away; every `text_delta` appends to
 * it in emission order via `appendAssistantMessageChunk`, so the message's
 * final `content` is exactly the in-order concatenation of the turn's `text_
 * delta` payloads (docs/backend/Streaming.md) — the same value chat autosave
 * (state/chatAutosave.ts) persists to the Chat Session. `completeAssistant
 * Message` on `done` stops the streaming indicator regardless of whether any
 * tool calls arrived.
 *
 * If a `tool_call` did arrive, `done` also runs the same post-stream auto-
 * arrange pass `runPendingGeneration` runs (API-007's acceptance): the
 * Pending Canvas becomes eligible for Accept/Reject/Regenerate exactly like a
 * `/ai/generate` result, reviewed through the same banner
 * (docs/client/Chat.md, "AI modifications").
 */
export async function runChatTurn(
  store: AppStore,
  path: string,
  token: string | null,
  body: unknown,
  defaultReviewMode: boolean,
  baseUrl?: string,
  provider?: string | null,
  model?: string | null,
  effort?: string | null,
  signal?: AbortSignal,
  thinkingMessageId?: string,
): Promise<void> {
  const messageId = mintId();
  const thinkingId = thinkingMessageId ?? mintId();
  if (!thinkingMessageId) {
    appendChatMessage(store, { id: thinkingId, role: "thinking", content: "", createdAt: new Date().toISOString() });
  }
  beginAssistantMessage(store, messageId);
  let hasContent = false;
  const clearThinking = (): void => {
    if (hasContent) return;
    hasContent = true;
    removeChatMessage(store, thinkingId);
  };

  const surface = (role: "warning" | "error", message: string): void => {
    appendChatMessage(store, { id: mintId(), role, content: message, createdAt: new Date().toISOString() });
  };

  let doneLayout: Promise<boolean> = Promise.resolve(true);
  const handlers: StreamEventHandlers = {
    onRetrievalDegraded: () => notifyRetrievalDegradedOnce(),
    onTextDelta: (event) => {
      clearThinking();
      appendAssistantMessageChunk(store, messageId, event.payload.text);
    },
    onToolCall: (event) => {
      clearThinking();
      if (!store.getState().pending.active) {
        startPendingGeneration(store, defaultReviewMode, { path, token, body, baseUrl, provider, model, effort });
      }
      applyPendingToolCall(store, event.payload);
      appendChatMessage(store, {
        id: mintId(),
        role: "assistant",
        content: summarizeToolCall(event.payload),
        createdAt: new Date().toISOString(),
        toolCallSummary: true,
      });
    },
    onWarning: (event) => surface("warning", event.payload.message),
    onError: (event) => surface("error", event.payload.message),
    onDone: (event) => {
      clearThinking();
      completeAssistantMessage(store, messageId);
      if (store.getState().pending.active) {
        finishPendingGeneration(store, event.payload.partial);
        doneLayout = autoArrangeCanvas(store);
      }
    },
    // Live-testing report 2026-09-08 (project-owner: after some AI turns,
    // "nothing works anymore" -- Card's Change Color button, NoteNode
    // editing, group drag, all simultaneously inert): root-caused to
    // Canvas.tsx's `locked = pending.active` gating every one of those
    // mutation surfaces at once, combined with this handler being the one
    // path into `pending.active` becoming `true` (`onToolCall` below) that
    // had no matching path back out of it. `onDone`/`onAborted` both call
    // `finishPendingGeneration` when a generation was active; a genuine
    // mid-stream failure -- after at least one tool call already landed --
    // previously fell through this handler alone, surfacing the error
    // message but leaving `pending.active` stuck `true` forever, silently
    // locking the whole Canvas with no visible explanation. Mirrors
    // `onAborted`'s own handling exactly (`partial: true`, since whatever
    // already landed is real and reviewable) -- a no-op via
    // `finishPendingGeneration`'s own guard when nothing had started yet
    // (the far more common case: a request failing before its first tool
    // call, e.g. this same session's own `EmbeddingError` -> 503 fix).
    onStreamError: (error) => {
      clearThinking();
      completeAssistantMessage(store, messageId);
      surface("error", error instanceof Error ? error.message : String(error));
      if (store.getState().pending.active) {
        finishPendingGeneration(store, true);
        doneLayout = autoArrangeCanvas(store);
      }
    },
    // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): Escape
    // mid-stream. Mirrors `onDone` above -- stop the streaming indicator,
    // and if a tool call already landed, keep the Pending Canvas reviewable
    // marked partial exactly like a naturally-partial generation -- but
    // never surfaces an `error` message; an interrupted turn isn't a failure.
    onAborted: () => {
      clearThinking();
      interruptAssistantMessage(store, messageId);
      if (store.getState().pending.active) {
        finishPendingGeneration(store, true);
        doneLayout = autoArrangeCanvas(store);
      }
    },
  };

  await streamAiRequest(path, token, body, handlers, baseUrl, provider, model, effort, signal);
  await doneLayout;
}
