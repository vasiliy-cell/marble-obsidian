// Pending Canvas apply engine (docs/client/Canvas.md, "Pending Canvas
// (rendering)": "Real Canvas -> clone -> Pending Canvas -> apply tool calls
// (streamed)"; docs/backend/ToolCalls.md, "ID scheme"). This is where every
// streamed `ToolCall` from an AI generation actually mutates the *clone*,
// never the real Canvas — the real Canvas is only ever touched later, by
// Accept (CLIENT-020).
//
// Pure and framework-agnostic, mirroring services/reviewEngine.ts's shape:
// no Obsidian, no store — state/actions.ts wraps this for the app store.
import type { Canvas, Card, Edge, Group, Position } from "@marble/types";
import { isTmpId, type ToolCall } from "@marble/protocol";
import {
  ASSUMED_CARD_WIDTH as TEMP_CARD_WIDTH,
  ASSUMED_CARD_HEIGHT as TEMP_CARD_HEIGHT,
  resolveCardFootprint,
  estimateGeneratedCardSize,
} from "@marble/shared";

/**
 * Running state threaded through a single generation's ops, one `applyToolCall`
 * call per streamed tool call, in arrival order (docs/backend/ToolCalls.md:
 * "Ordered... execution order matters").
 */
export interface PendingApplyContext {
  canvas: Canvas;
  /** `{ tmp_id -> real_uuid }` (docs/backend/ToolCalls.md, "ID scheme"). */
  refMap: Record<string, string>;
  /** Fixed once at generation start, past every existing Card (see
   * `computeTemporaryPosition`). */
  layoutOriginX: number;
  /** Advances by one per `create_card` that has no explicit `position`. */
  nextTempCardIndex: number;
}

export interface ApplyToolCallOptions {
  /** Initial `reviewEnabled` for AI-created Cards (docs/client/Review.md,
   * "Default Review Mode"). Manually created Cards always start off — this
   * option only applies to `create_card`. */
  defaultReviewMode: boolean;
  now?: Date;
  /** Injectable for tests; defaults to `crypto.randomUUID` — the same
   * minting mechanism `state/actions.ts`'s `mintId` uses. */
  mintId?: () => string;
}

const TEMP_GRID_GAP = 40;
const TEMP_GRID_COLUMNS = 4;

// A freshly created Group's stored position/size (CLIENT-050, docs/client/
// Canvas.md: "Groups have their own independent bounds", rendered as-is by
// view/canvasAdapter.ts, not recomputed from member Cards). This default
// placement is only ever transient mid-stream — `computeAutoLayout`
// (services/layoutEngine.ts), run on generation `done` and on "Auto-
// arrange" (docs/client/Canvas.md, "Auto-layout"), replaces it with real
// bounds fit to whatever Cards the Group ends up with by the time the user
// actually reviews the Pending Canvas.
const DEFAULT_GROUP_POSITION: Position = { x: 0, y: 0 };
const DEFAULT_GROUP_SIZE = { width: 320, height: 240 };

/** Real IDs pass through unchanged; `tmp_` IDs resolve through the ref map
 * (docs/backend/ToolCalls.md, "ID scheme"). Throws if a `tmp_` ID hasn't
 * been minted yet — the backend validates ordering before streaming
 * (`docs/backend/ToolCalls.md`, "Validation"), so this only fires on a
 * genuine protocol violation. */
function resolveId(id: string, refMap: Record<string, string>): string {
  if (!isTmpId(id)) return id;
  const resolved = refMap[id];
  if (!resolved) {
    throw new Error(`Unresolved tmp id "${id}" — referenced before it was created`);
  }
  return resolved;
}

/** Simple non-overlapping grid placement for streaming Cards with no
 * explicit position (docs/client/Canvas.md, "Auto-layout": "During
 * streaming — new cards get simple non-overlapping temporary placement so
 * the map reads while it builds"). The real elkjs pass (CLIENT-026) tidies
 * this up once generation finishes. */
function computeTemporaryPosition(originX: number, index: number): Position {
  const col = index % TEMP_GRID_COLUMNS;
  const row = Math.floor(index / TEMP_GRID_COLUMNS);
  return {
    x: originX + col * (TEMP_CARD_WIDTH + TEMP_GRID_GAP),
    y: row * (TEMP_CARD_HEIGHT + TEMP_GRID_GAP),
  };
}

/**
 * Clones the real Canvas into a fresh Pending Canvas (docs/client/Canvas.md:
 * "Real Canvas -> clone -> Pending Canvas"). The real Canvas is never
 * touched again during generation — every `applyToolCall` call below
 * operates only on the returned clone.
 */
export function startPendingCanvas(canvas: Canvas): PendingApplyContext {
  return {
    canvas: structuredClone(canvas),
    refMap: {},
    // Clears every existing Card's real right edge (CLIENT-049's `size`,
    // CLIENT-056 — falls back to the fixed assumed footprint via
    // `resolveCardFootprint` for a Card with no real size yet), not just its
    // `position.x` plus the fixed assumed width: a resized Card wider than
    // that assumption would otherwise overlap the new temp grid's column.
    layoutOriginX:
      canvas.cards.length > 0
        ? Math.max(...canvas.cards.map((card) => card.position.x + resolveCardFootprint(card.size).width)) + TEMP_GRID_GAP
        : 0,
    nextTempCardIndex: 0,
  };
}

function applyCreateCard(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "create_card" }>["payload"],
  options: Required<Pick<ApplyToolCallOptions, "defaultReviewMode">> & { nowIso: string; mintId: () => string },
): PendingApplyContext {
  const realId = options.mintId();
  const hasPosition = payload.position !== undefined;
  const position = payload.position ?? computeTemporaryPosition(context.layoutOriginX, context.nextTempCardIndex);
  const card: Card = {
    id: realId,
    title: payload.title,
    front: payload.front,
    back: payload.back,
    tags: [],
    position,
    // CLIENT-156 (docs/client/Canvas.md, "Auto-layout (AI-generated
    // cards)"): AI-generated Cards get a content-fit `size` right away,
    // instead of staying undefined (which would always fall back to the
    // fixed assumed footprint via `resolveCardFootprint`). Manually created
    // Cards (`state/actions.ts`'s `createManualCard`) never go through this
    // path, so they're unaffected.
    size: estimateGeneratedCardSize(payload.front, payload.back),
    defaultSide: "front",
    reviewEnabled: options.defaultReviewMode,
    createdAt: options.nowIso,
    updatedAt: options.nowIso,
  };
  return {
    canvas: { ...context.canvas, cards: [...context.canvas.cards, card] },
    refMap: { ...context.refMap, [payload.id]: realId },
    layoutOriginX: context.layoutOriginX,
    nextTempCardIndex: hasPosition ? context.nextTempCardIndex : context.nextTempCardIndex + 1,
  };
}

/** update_card's `changes.groupId` is the only way a tool call assigns a
 * Card to a Group (docs/backend/ToolCalls.md: "create_group — cards are
 * usually attached afterwards"). The protocol gives the AI no direct
 * "add card to group" op, so keeping `Group.cardIds` in sync here is the
 * same "client-side integrity" cascade Canvas.md already assumes for
 * deletes — without it, a Group's rendered membership would never reflect
 * an AI-assigned Card. */
function applyUpdateCard(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "update_card" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  const card = context.canvas.cards.find((c) => c.id === id);
  if (!card) return context;

  const changes = { ...payload.changes };
  if (changes.groupId !== undefined && isTmpId(changes.groupId)) {
    changes.groupId = resolveId(changes.groupId, context.refMap);
  }
  const nextCard = { ...card, ...changes };

  const groupIdChanged = "groupId" in changes && changes.groupId !== card.groupId;
  const groups = groupIdChanged
    ? context.canvas.groups.map((group) => {
        if (group.id === card.groupId) {
          return { ...group, cardIds: group.cardIds.filter((cardId) => cardId !== id) };
        }
        if (group.id === changes.groupId) {
          return group.cardIds.includes(id) ? group : { ...group, cardIds: [...group.cardIds, id] };
        }
        return group;
      })
    : context.canvas.groups;

  return {
    ...context,
    canvas: {
      ...context.canvas,
      cards: context.canvas.cards.map((c) => (c.id === id ? nextCard : c)),
      groups,
    },
  };
}

/** Mirrors state/actions.ts's `deleteCard` cascade (docs/client/Canvas.md,
 * "Client-side integrity"): removes connected edges and drops the Card from
 * any Group's membership. */
function applyDeleteCard(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "delete_card" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  return {
    ...context,
    canvas: {
      ...context.canvas,
      cards: context.canvas.cards.filter((card) => card.id !== id),
      edges: context.canvas.edges.filter((edge) => edge.fromId !== id && edge.toId !== id),
      groups: context.canvas.groups.map((group) =>
        group.cardIds.includes(id) ? { ...group, cardIds: group.cardIds.filter((cardId) => cardId !== id) } : group,
      ),
    },
  };
}

function applyMoveCard(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "move_card" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  return {
    ...context,
    canvas: {
      ...context.canvas,
      cards: context.canvas.cards.map((card) => (card.id === id ? { ...card, position: payload.position } : card)),
    },
  };
}

function applyCreateEdge(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "create_edge" }>["payload"],
  options: { nowIso: string; mintId: () => string },
): PendingApplyContext {
  const realId = options.mintId();
  const edge: Edge = {
    id: realId,
    fromId: resolveId(payload.from, context.refMap),
    toId: resolveId(payload.to, context.refMap),
    type: payload.type,
    label: payload.label,
    weight: payload.weight,
    description: payload.description,
    // AI-generated edges default to orthogonal routing (docs/client/
    // Canvas.md, "Auto-layout (AI-generated cards)") -- live-testing report
    // 2026-12-14: a generated conspectus's bezier-curve edges routinely cut
    // diagonally across unrelated cards, reading as visual noise with no
    // clear "which card connects to which" story. A manually drawn edge
    // still starts at the real default (`undefined` -> "default" bezier,
    // MarbleEdge.tsx) and is purely the user's own choice to change.
    lineStyle: "step",
    createdAt: options.nowIso,
  };
  return {
    ...context,
    canvas: { ...context.canvas, edges: [...context.canvas.edges, edge] },
    refMap: { ...context.refMap, [payload.id]: realId },
  };
}

function applyUpdateEdge(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "update_edge" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  return {
    ...context,
    canvas: {
      ...context.canvas,
      edges: context.canvas.edges.map((edge) => (edge.id === id ? { ...edge, ...payload.changes } : edge)),
    },
  };
}

function applyDeleteEdge(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "delete_edge" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  return {
    ...context,
    canvas: { ...context.canvas, edges: context.canvas.edges.filter((edge) => edge.id !== id) },
  };
}

function applyCreateGroup(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "create_group" }>["payload"],
  options: { nowIso: string; mintId: () => string },
): PendingApplyContext {
  const realId = options.mintId();
  const group: Group = {
    id: realId,
    title: payload.title,
    color: payload.color,
    position: DEFAULT_GROUP_POSITION,
    size: DEFAULT_GROUP_SIZE,
    cardIds: [],
    createdAt: options.nowIso,
  };
  return {
    ...context,
    canvas: { ...context.canvas, groups: [...context.canvas.groups, group] },
    refMap: { ...context.refMap, [payload.id]: realId },
  };
}

function applyUpdateGroup(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "update_group" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  return {
    ...context,
    canvas: {
      ...context.canvas,
      groups: context.canvas.groups.map((group) => (group.id === id ? { ...group, ...payload.changes } : group)),
    },
  };
}

/** Mirrors state/actions.ts's `deleteGroup` (docs/data-model/Group.md:
 * "Deleting a Group removes only the grouping; its Cards remain"): clears
 * the now-stale `groupId` back-reference on member Cards. */
function applyDeleteGroup(
  context: PendingApplyContext,
  payload: Extract<ToolCall, { type: "delete_group" }>["payload"],
): PendingApplyContext {
  const id = resolveId(payload.id, context.refMap);
  return {
    ...context,
    canvas: {
      ...context.canvas,
      groups: context.canvas.groups.filter((group) => group.id !== id),
      cards: context.canvas.cards.map((card) => (card.groupId === id ? { ...card, groupId: undefined } : card)),
    },
  };
}

/**
 * Applies one streamed `ToolCall` to the Pending Canvas (docs/backend/
 * ToolCalls.md, "Streaming & Pending": "Each valid tool call is streamed and
 * applied to the Pending Canvas immediately"). Never touches the real
 * Canvas — callers only ever pass in a `PendingApplyContext` produced by
 * `startPendingCanvas`.
 */
export function applyToolCall(
  context: PendingApplyContext,
  toolCall: ToolCall,
  options: ApplyToolCallOptions,
): PendingApplyContext {
  const nowIso = (options.now ?? new Date()).toISOString();
  const mintId = options.mintId ?? (() => crypto.randomUUID());

  switch (toolCall.type) {
    case "create_card":
      return applyCreateCard(context, toolCall.payload, { defaultReviewMode: options.defaultReviewMode, nowIso, mintId });
    case "update_card":
      return applyUpdateCard(context, toolCall.payload);
    case "delete_card":
      return applyDeleteCard(context, toolCall.payload);
    case "move_card":
      return applyMoveCard(context, toolCall.payload);
    case "create_edge":
      return applyCreateEdge(context, toolCall.payload, { nowIso, mintId });
    case "update_edge":
      return applyUpdateEdge(context, toolCall.payload);
    case "delete_edge":
      return applyDeleteEdge(context, toolCall.payload);
    case "create_group":
      return applyCreateGroup(context, toolCall.payload, { nowIso, mintId });
    case "update_group":
      return applyUpdateGroup(context, toolCall.payload);
    case "delete_group":
      return applyDeleteGroup(context, toolCall.payload);
    default: {
      const exhaustive: never = toolCall;
      throw new Error(`Unknown tool call type: ${(exhaustive as ToolCall).type}`);
    }
  }
}
