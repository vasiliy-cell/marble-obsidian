// Canonical: docs/client/Client.md — "Application State — a single source
// of truth: { canvas, chat, selection, review, pending, sources, viewport }.
// Components subscribe; they never own important data themselves."
//
// `canvas`, `viewport`, `selection`, and `pending` are given real substance
// here (derivable from packages/types entities already canonical, or — for
// `pending` — from docs/client/Canvas.md's Pending Canvas + docs/backend/
// ToolCalls.md's ID scheme, both CLIENT-018's job). `chat` and `sources`
// have their own docs (client/Chat.md) and dedicated future tasks (a Source
// Manager task per that doc's "Source Manager" section) — deliberately left
// as minimal placeholders so this task doesn't invent business logic those
// tasks own.

import type { Canvas, SourceType, ViewportState } from "@marble/types";
import type { Grade } from "../services/reviewEngine.js";
import { createEmptyGradeCounts } from "../services/reviewEngine.js";

// One Chat Session message (docs/client/Chat.md, "Chat Session" + "Messages":
// "An ordered list. Message types: User, Assistant, Thinking, Warning,
// Error."). Streamed content, source references, and tool-call summaries are
// CHAT-003/CHAT-004's rendering concern, not this storage shape's — kept
// minimal here the same way docs/storage/Storage.md's own chat history
// example is just `{ role, content }`.
export type ChatMessageRole = "user" | "assistant" | "thinking" | "warning" | "error";

export interface ChatMessage {
  id: string;
  role: ChatMessageRole;
  content: string;
  createdAt: string;
  // Set while an Assistant reply is still streaming in (CHAT-003, state/
  // actions.ts's beginAssistantMessage/completeAssistantMessage); omitted
  // (rather than always `false`) for every other message so a loaded/
  // persisted session's ordinary messages don't all carry a meaningless
  // `streaming: false`.
  streaming?: boolean;
  // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): set once,
  // when Escape aborts this Assistant message mid-stream
  // (state/actions.ts's interruptAssistantMessage) -- an interrupted turn is
  // not a failure, so this is a distinct flag from the `error` role, not a
  // reuse of it. Omitted for every other message, same reasoning as
  // `streaming` above.
  interrupted?: boolean;
  /** Marks a compact, one-line assistant note for a streamed Canvas tool call. */
  toolCallSummary?: boolean;
}

// A Context Pill's underlying selection (docs/client/Chat.md, "Context
// Pills": "created automatically when the user invokes an AI action on a
// selected object (card, group, edge, or a text selection)"). Reuses
// SelectionContext's card/edge/group/text variants rather than inventing a
// parallel id shape — a pill is just a *pinned* selection — but excludes
// "none": there is nothing to pin when nothing is selected (see
// addContextPillForSelection's no-op guard). Also excludes "note" — a
// NoteNode is not part of the Local Context / Context Pills pipeline in v1
// (docs/data-model/NoteNode.md names no Ask-AI behavior for it, unlike
// Card/Edge/Group/text; see NoteNode.tsx's own comment on its toolbar).
export type PillContext = Exclude<SelectionContext, { type: "none" } | { type: "note" }>;

// One active Context Pill (CLIENT-092, docs/client/Chat.md, "Context
// Pills": a pill's label is a generic description of its kind — "Selected
// Card" / "Selected Group" / "Selected Text" — never the pinned object's own
// title/content). `label` is derived purely from `context.type`
// (state/actions.ts's pillLabelFor), so it never goes stale even if the
// pinned object is later deleted from the Canvas.
export interface ContextPill {
  id: string;
  label: string;
  context: PillContext;
}

export interface ChatState {
  messages: ChatMessage[];
  // Temporary Local Context attached to the next request (docs/client/
  // Chat.md, "Context Pills" + "Sending a request": "the client sends: the
  // message, active Context Pills..."). Never persisted with the Chat
  // Session (storage/chatSessionService.ts only round-trips `messages`) —
  // pills are session-local UI state, not conversation history.
  pills: ContextPill[];
  // The Composer's selected model/effort (CLIENT-217, docs/client/Chat.md
  // "Model & effort selection"): `null` means no explicit choice yet -- the
  // selector displays the current provider's own `default_model` (model) or
  // its first `effort_levels` entry (effort) without that choice being
  // written here until the user actually picks something. Persisted per-
  // Canvas in the same Chat Session file as `messages` above (state/
  // actions.ts's loadChatSessionIntoStore/saveChatSessionFromStore), unlike
  // `pills`.
  model: string | null;
  effort: string | null;
}

// One selection context at a time (docs/client/Canvas.md, "Selection": "One
// selection context at a time: card, edge, or group."). A discriminated
// union — rather than three parallel id arrays — makes "exactly one" a type-
// level guarantee instead of a convention every action has to uphold by
// hand; CHAT-004 (Context Pills from selection) reads this directly off the
// store to know what to attach as Local Context. The "text" variant (CHAT-011,
// docs/client/Chat.md: "a text selection within a card's Markdown can be
// pinned as Local Context the same way a card/group/edge selection can") only
// ever arises while that card is already Editing (state/actions.ts's
// `selectText`, called from CardNode.tsx's inline editor) — it carries the
// selected substring itself, not offsets, since the request payload needs
// exactly that text and nothing else re-derives it later.
export type SelectionContext =
  | { type: "card"; id: string }
  | { type: "edge"; id: string }
  | { type: "group"; id: string }
  | { type: "note"; id: string }
  | { type: "text"; cardId: string; side: "front" | "back"; text: string }
  | { type: "none" };

export interface SelectionState {
  context: SelectionContext;
  // Card interaction states (docs/data-model/Card.md: Reading -> Selected ->
  // Editing). Editing is tracked alongside the selection context rather than
  // as its own top-level Application State bucket, since Client.md's
  // canonical state shape lists exactly `{ canvas, chat, selection, review,
  // pending, sources, viewport }`. Only cards have an Editing state, so this
  // stays a plain id rather than folding into `context`.
  editingCardId: string | null;
  // Title editing (CLIENT-037, docs/client/Canvas.md: "A card's title is
  // edited inline by double-clicking the title area, the same interaction as
  // editing a side's Markdown") — a distinct field from `editingCardId`
  // rather than a third value crammed into it, since a Card's title and its
  // front/back Markdown are independently editable regions of the same node
  // (CardNode.tsx renders one or the other, never both). Mutually exclusive
  // with `editingCardId` in practice: every action that sets one clears the
  // other.
  editingTitleCardId: string | null;
  // CLIENT-208 (docs/data-model/NoteNode.md, "Editing"): a NoteNode's own
  // Editing state, mirroring `editingCardId` above -- a plain id rather than
  // a third value crammed into `editingCardId` itself, since a NoteNode is a
  // distinct entity from Card (no front/back/title to disambiguate, just one
  // editable body). Optional (unlike `editingCardId`/`editingTitleCardId`,
  // which every selection action already sets explicitly) so this task
  // doesn't have to touch every one of those existing card/edge/group/none
  // selection literals across actions.ts/its tests just to add an explicit
  // `null` — omitted is exactly equivalent to `null` everywhere this is read
  // (`selection.editingNoteId === note.id`), and replacing the whole
  // `selection` object (as every action already does) already clears it the
  // same way switching selection context already clears editing state today.
  editingNoteId?: string | null;
}

// Session completion (docs/client/Review.md, "Session completion": "The
// user gets: completed-card count, a performance summary, and next-review
// info."). Set once by `gradeCurrentReviewCard` (state/actions.ts) the
// moment the queue empties; cleared back to `null` by the next
// `startReviewSession`. `nextReviewDate` is the earliest `learning.dueDate`
// across every review-enabled Card left on the Canvas after the session —
// scheduling continues past this session, so it doubles as "come back at
// this time" rather than only describing the cards just reviewed.
export interface ReviewSessionSummary {
  completedCount: number;
  gradeCounts: Record<Grade, number>;
  nextReviewDate: string | null;
}

export interface ReviewState {
  active: boolean;
  // Remaining review-queue card ids for the running session (docs/client/
  // Review.md, "Review session"); `queue[0]` is the card currently being
  // reviewed. Rebuilt fresh at session start (REVIEW-003: "the Canvas stores
  // no separate review order") — never persisted to the Canvas.
  queue: string[];
  completedCount: number;
  // Tally of grades given so far this session, keyed by FSRS `Grade`
  // (Again/Hard/Good/Easy) — accumulates as `gradeCurrentReviewCard` steps
  // through the queue, and becomes the `summary`'s `gradeCounts` once the
  // session ends.
  gradeCounts: Record<Grade, number>;
  summary: ReviewSessionSummary | null;
}

/**
 * The exact live AI request that produced the current Pending (docs/client/
 * Canvas.md, "Pending Canvas (rendering)": "the client keeps the request
 * that produced the current Pending (endpoint, message/instruction,
 * contexts, and settings snapshot) for the lifetime of that Pending;
 * Regenerate reissues exactly that stored request"). `path`/`token`/`body`/
 * `baseUrl` mirror `runPendingGeneration`'s/`runChatTurn`'s own parameters
 * exactly — `regeneratePendingGeneration` (state/actions.ts) replays them
 * verbatim rather than re-deriving a new request, since re-deriving could
 * silently drift from what actually produced this Pending (e.g. the Canvas
 * or Knowledge Panel changed while the Pending awaited review).
 */
export interface PendingSourceRequest {
  path: string;
  token: string | null;
  body: unknown;
  baseUrl?: string;
  /** Preferred provider (docs/storage/Storage.md's settings.json "preferred
   * model/provider"; CLIENT-200), replayed verbatim on Regenerate so it
   * reissues the exact request that produced this Pending, not whatever the
   * user's settings happen to be now (same reasoning as `baseUrl` above). */
  provider?: string | null;
  /** The Composer's selected model/effort at generation start (CLIENT-217),
   * replayed verbatim on Regenerate for the same reason `provider` above is:
   * without this, Regenerate would silently drop the user's model/effort
   * choice back to the provider's bare default. */
  model?: string | null;
  effort?: string | null;
}

/**
 * The Pending Canvas (docs/client/Canvas.md, "Pending Canvas (rendering)":
 * "Real Canvas -> clone -> Pending Canvas -> apply tool calls (streamed)").
 * `canvas` is `null` whenever no generation is active/in-flight; `refMap`
 * and the layout fields are the running state `services/pendingCanvas.ts`'s
 * `applyToolCall` threads across the ordered stream (docs/backend/
 * ToolCalls.md, "ID scheme"). Accept (CLIENT-020) reads `canvas` to replace
 * Real; Reject/Regenerate (CLIENT-021) just reset this back to inactive.
 */
export interface PendingState {
  active: boolean;
  canvas: Canvas | null;
  refMap: Record<string, string>;
  layoutOriginX: number;
  nextTempCardIndex: number;
  /** Captured once at generation start (docs/client/Review.md, "Default
   * Review Mode") so every `create_card` in the stream applies the same
   * value without re-reading settings per event. */
  defaultReviewMode: boolean;
  /** Set from the stream's terminal `done(partial)` event (docs/backend/
   * Streaming.md, "Partial completion") via `finishPendingGeneration`
   * (state/actions.ts). CHAT-006's review banner reads this to clearly mark
   * a generation that stopped early (docs/client/Chat.md, "Error handling":
   * "the UI clearly marks it as partial") — the Pending Canvas itself stays
   * reviewable (accept/reject/regenerate) exactly as a full generation would. */
  partial: boolean;
  /** `null` whenever this Pending can't be regenerated (CLIENT-036): no
   * generation has started this Pending's request yet, or this Pending was
   * recovered from a crash (`services/pendingPersistenceService.ts`'s
   * `loadPersistedPending` never restores this — the token/body that
   * produced it belonged to the session that crashed, "a source no longer
   * available"). `view/ReviewBanner.tsx` only offers Regenerate when this is
   * set, never as a silent no-op. */
  sourceRequest: PendingSourceRequest | null;
}

// One persistent source as shown in the Knowledge Panel (docs/client/
// Chat.md, "Knowledge Panel (source panel)"). A lighter list-view shape than
// packages/types' `Source` (which carries full `content`/`chunks` — backend-
// only data never sent to the client, docs/data-model/Source.md), matching
// what `GET /sources` (API-004) actually returns plus `enabled`: client-
// local UI state with no backend counterpart, since no PATCH endpoint exists
// (docs/backend/API.md's Source API lists only upload/list/delete).
export interface KnowledgeSource {
  id: string;
  title: string;
  type: SourceType;
  enabled: boolean;
}

export interface SourcesState {
  items: KnowledgeSource[];
  // Global Knowledge toggle (docs/client/Chat.md: "the LLM's own pretrained
  // knowledge. When on, the AI may use it in addition to the sources; when
  // off, responses rely only on project sources."). Client-local only, same
  // as each source's `enabled` flag above.
  globalKnowledgeEnabled: boolean;
  // Set by `loadSourcesIntoStore` (state/actions.ts) when the last load
  // attempt failed because the server rejected the request as unauthenticated
  // (`isAuthFailure`, state/actions.ts) -- never true in local-host, the only
  // shipped mode (docs/client/Client.md, "Login / logout"), which requires no
  // token at all.
  authRequired: boolean;
}

// What the Add-source modal (CHAT-007, docs/client/Chat.md "Adding a
// source") collects before handing off to services/sourcesService.ts. The
// modal offers four type choices (Vault Notes, URL, Plain Text,
// Local Files) but the backend only has two ingestion shapes
// (docs/backend/API.md's Source API: /sources/upload text|markdown,
// /sources/url) — Vault Notes and Local Files both read
// their content client-side and upload it as "markdown"/"text" through
// /sources/upload, same as Plain Text.
export type AddSourceInput =
  | { kind: "text"; content: string }
  | { kind: "markdown"; content: string }
  | { kind: "url"; url: string };

export interface AppState {
  canvas: Canvas | null;
  chat: ChatState;
  selection: SelectionState;
  review: ReviewState;
  pending: PendingState;
  sources: SourcesState;
  viewport: ViewportState;
}

export function createInitialAppState(): AppState {
  return {
    canvas: null,
    chat: { messages: [], pills: [], model: null, effort: null },
    selection: { context: { type: "none" }, editingCardId: null, editingTitleCardId: null },
    review: { active: false, queue: [], completedCount: 0, gradeCounts: createEmptyGradeCounts(), summary: null },
    pending: {
      active: false,
      canvas: null,
      refMap: {},
      layoutOriginX: 0,
      nextTempCardIndex: 0,
      defaultReviewMode: false,
      partial: false,
      sourceRequest: null,
    },
    sources: { items: [], globalKnowledgeEnabled: true, authRequired: false },
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
  };
}
