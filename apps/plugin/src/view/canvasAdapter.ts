// Pure conversion between Marble's canonical entities (packages/types) and
// React Flow's node/edge/viewport shapes. React Flow is a rendering engine
// only (docs/client/Client.md: "not the app's state manager"); this module
// is the one place that translation happens, so no component needs to know
// both shapes at once.
//
// Nodes use the "card" custom node type (CardNode.tsx), which owns Markdown
// rendering; colors are a later task (CLIENT-009/010/011) and not handled
// here. Groups use the "group" custom node type (GroupNode.tsx).
import { MarkerType, Position as HandleSide, type Edge as FlowEdge, type Viewport as FlowViewport } from "@xyflow/react";
import type { Canvas, Card, Edge, EdgeArrowStyle, Group, NoteNode, Position, ViewportState } from "@marble/types";
import { ASSUMED_CARD_WIDTH, ASSUMED_CARD_HEIGHT } from "@marble/shared";
import type { SelectionContext, SelectionState } from "../state/types.js";
import type { CardFlowNode } from "./CardNode.js";
import type { GroupFlowNode } from "./GroupNode.js";
import type { NoteFlowNode } from "./NoteNode.js";

const EMPTY_SELECTION: SelectionState = {
  context: { type: "none" },
  editingCardId: null,
  editingTitleCardId: null,
};

/** Shared empty-Set fallback so callers that pass no pending-id set don't
 * force a fresh memo dependency every render (docs/client/Canvas.md,
 * "Pending Canvas (rendering)"). */
const EMPTY_ID_SET: ReadonlySet<string> = new Set();

// `selection` drives React Flow's own `selected` flag (CardNode.tsx renders
// off it) plus custom `editing`/`editingTitle` flags (docs/data-model/
// Card.md: Reading -> Selected -> Editing; CLIENT-037 splits Editing into
// front/back content vs. title, two independent regions of the same node)
// — Application State stays the source of truth, React Flow just reflects
// it (docs/client/Canvas.md). `locked` and
// `pendingCardIds` back the Pending Canvas rendering + editing lock
// (docs/client/Canvas.md, "Pending Canvas (rendering)" / "Editing lock
// during generation"): `locked` disables React Flow's own drag handling
// (`draggable`) so a locked Card can't be dragged even before CardNode's own
// lock-aware controls render, and `pendingCardIds` flags which Cards differ
// from the Real Canvas so CardNode can mark them visually distinct.
export function cardsToFlowNodes(
  cards: Card[],
  selection: SelectionState = EMPTY_SELECTION,
  locked: boolean = false,
  pendingCardIds: ReadonlySet<string> = EMPTY_ID_SET,
  // CLIENT-085: threaded straight into every card node's `data.onAskAi`
  // (CardNode.tsx) — Canvas.tsx is the only real caller that supplies one
  // (its own `onAskAi` prop, ultimately AppLayout's chat-panel-expand
  // callback); left `undefined` here so every existing test/caller that
  // doesn't pass one keeps getting exactly the same node shape as before
  // (`toEqual`, used throughout canvasAdapter.test.ts, treats an
  // `undefined`-valued key as equivalent to an absent one).
  onAskAi?: () => void,
): CardFlowNode[] {
  return cards.map((card) => ({
    id: card.id,
    type: "card",
    position: card.position,
    // CLIENT-063: React Flow's own node wrapper needs an authoritative
    // `width`/`height` from the first render, not just whatever CardNode's
    // own content happens to measure to — without it, `NodeResizer`'s
    // `ResizeControl` (which live-updates *this same* node's `width`/
    // `height`/`position` in React Flow's own internal store on every drag
    // frame, via its own `onChange` -> `triggerNodeChanges`, independent of
    // anything CardNode.tsx itself does) has no baseline to grow from, and
    // CardNode.tsx's own root div — which now simply fills this node's box
    // at `100%` rather than tracking a second, locally-duplicated position/
    // size (see CardNode.tsx's own comment on why that duplication was
    // itself the resize-flip bug) — would have nothing to fill until the
    // first resize.
    width: card.size?.width ?? ASSUMED_CARD_WIDTH,
    height: card.size?.height ?? ASSUMED_CARD_HEIGHT,
    // CLIENT-167 (project-owner report 2026-08-02, live testing: "edges
    // disappear while I'm dragging a card"). `measured` is a distinct field
    // from `width`/`height` above -- @xyflow/system's own `adoptUserNodes`
    // (installed source, traced directly) rebuilds a node's internal
    // representation from scratch, INCLUDING its handleBounds (reset via
    // `parseHandles`), on every render where this returned object is a new
    // reference -- which is every render, since this function always
    // `.map()`s fresh objects. `parseHandles` only *preserves* the previous
    // handleBounds (`internalNode?.internals.handleBounds`) when the
    // incoming node already carries a `measured` field; left unset (as
    // before this task), it resets to `undefined` instead, and `EdgeWrapper`
    // (`@xyflow/react`'s own source) returns `null` -- unmounting the edge
    // entirely -- for any edge whose source/target handle position can't yet
    // be computed, until React Flow's own ResizeObserver remeasures the node
    // and repopulates handleBounds on a later render. `liveNodeOverrides`
    // (Canvas.tsx) re-triggers this every single animation frame during a
    // drag/resize, so the remeasure race became visible as edges
    // flickering in and out rather than a one-frame blip. Setting `measured`
    // to the same authoritative size `width`/`height` already declare (this
    // app always knows a card's exact box, never waits on the DOM to report
    // it) tells `parseHandles` this node is already measured, so it carries
    // the previous handleBounds forward untouched instead of nulling them.
    measured: { width: card.size?.width ?? ASSUMED_CARD_WIDTH, height: card.size?.height ?? ASSUMED_CARD_HEIGHT },
    selected: selection.context.type === "card" && selection.context.id === card.id,
    draggable: !locked,
    data: {
      card,
      editing: selection.editingCardId === card.id,
      editingTitle: selection.editingTitleCardId === card.id,
      locked,
      pending: pendingCardIds.has(card.id),
      onAskAi,
    },
  }));
}

// A NoteNode renders through the "note" custom node type (NoteNode.tsx) --
// one-sided, no `defaultSide`/`pending` flags at all (docs/data-model/
// NoteNode.md: "No front/back, no defaultSide, no reviewEnabled -- a
// one-sided node has no meaning under any of these"; "Not AI-writable" rules
// out a Pending-canvas concept for it). Mirrors `cardsToFlowNodes`' own
// `width`/`height`/`measured` CLIENT-063/CLIENT-167 reasoning verbatim --
// same fixed `ASSUMED_CARD_WIDTH`/`HEIGHT` fallback footprint, same
// authoritative baseline React Flow's `NodeResizer`/handleBounds need.
// `editing` (CLIENT-208, docs/data-model/NoteNode.md's "Editing") mirrors
// `cardsToFlowNodes`' own `editing` flag, off `selection.editingNoteId`
// instead of `editingCardId`.
export function notesToFlowNodes(
  notes: NoteNode[],
  selection: SelectionState = EMPTY_SELECTION,
  locked: boolean = false,
  // CLIENT-225: threaded straight into every note node's `data.onAskAi`
  // (NoteNode.tsx), the same `cardsToFlowNodes`/`groupsToFlowNodes` pattern
  // above -- left `undefined` here so every existing test/caller that
  // doesn't pass one keeps getting exactly the same node shape as before.
  onAskAi?: () => void,
): NoteFlowNode[] {
  return notes.map((note) => ({
    id: note.id,
    type: "note",
    position: note.position,
    width: note.size?.width ?? ASSUMED_CARD_WIDTH,
    height: note.size?.height ?? ASSUMED_CARD_HEIGHT,
    measured: { width: note.size?.width ?? ASSUMED_CARD_WIDTH, height: note.size?.height ?? ASSUMED_CARD_HEIGHT },
    selected: selection.context.type === "note" && selection.context.id === note.id,
    selectable: true,
    draggable: !locked,
    data: { note, locked, editing: selection.editingNoteId === note.id, onAskAi },
  }));
}

// Edge is a directional assertion (fromId -> toId, docs/data-model/
// Edge.md); React Flow's default edge type renders as an undirected line
// unless given a marker, so an arrowhead is added on every edge to convey
// direction (docs/client/Canvas.md: "default React Flow edges (color,
// thickness, direction)"). `selected` drives React Flow's own `selected`
// flag the same way `cardsToFlowNodes` does for Cards (docs/client/
// Canvas.md, "Selection": one context at a time) — it's what makes a
// selected Edge appear in `deleteElements`'s `edges.filter(selected)` so
// Delete/Backspace reaches it via `onEdgesDelete` (CLIENT-038).
// `sourceHandle`/`targetHandle` (CLIENT-064, docs/client/Canvas.md, "Manual
// creation and deletion": "attached to the exact side dragged from and the
// exact side dropped on") come straight from the Edge's own `fromSide`/
// `toSide` when present. An AI-generated edge never sets them -- CLIENT-224
// (this function's own comment further below) computes a geometrically
// sensible side instead of leaving both `undefined`, which used to make
// React Flow fall back to the same hardcoded side on every node regardless
// of where the other end actually was.
//
// CLIENT-088: every edge now renders through the "relationship" custom edge
// type (MarbleEdge.tsx) rather than React Flow's own bundled default — that
// component is the one place `edge.lineStyle` picks a path shape (bezier/
// straight/step/dashed) and hosts the Selected-state toolbar (Change Color,
// Line Style, Delete) plus the inline-editable label, so `type` is always
// set here rather than left conditional. `style.stroke` only carries
// `edge.color` when the user actually set one — an unstyled edge (`color`
// unset) gets no inline `stroke` at all, leaving the theme's own default
// edge color (styles.ts) to read through unchanged, matching this task's own
// "no behavior change for existing canvases" acceptance item. The
// `markerEnd` arrowhead is bumped from React Flow's own 12.5px default
// (`@xyflow/react`'s bundled `Marker` component) to 10px on every edge,
// independent of any per-edge line style choice, per the project owner's
// "the arrowhead triangle [is] too small" (docs/client/Canvas.md, "Edges").
// CLIENT-104: CLIENT-088's original 20px bump read as far too large once
// live (React Flow's `Marker` defaults to `markerUnits="strokeWidth"`, so
// the rendered triangle scales with the path's own 2.5px `strokeWidth`
// (MarbleEdge.tsx) rather than staying a flat 20px -- the *effective* size
// was roughly 20 * 2.5 = 50 "stroke-width units" against a bare-default
// edge's roughly 12.5 * 1 = 12.5, a ~4x jump, not the modest bump the doc
// calls for). Halved to 10px per this task's acceptance ("roughly half the
// size CLIENT-088 shipped") -- at that same strokeWidth scaling, 10 * 2.5 =
// 25 stroke-width units is still ~2x the bare-default's ~12.5, so "visibly
// larger than React Flow's own bare default" still holds. `color` now
// carries `edge.color` (falling back to `undefined`, which
// `@xyflow/system`'s own `createMarkerIds` (`marker.color || defaultColor`)
// resolves to React Flow's own themed default marker color, matching an
// unstyled edge's identical `style.stroke` fallback below) -- previously
// the marker's `color` was never set at all, so `@xyflow/react`'s
// `MarkerDefinitions` always fell back to that same shared default
// regardless of the edge's own `color`, meaning every colored edge's line
// recolored but its arrowhead silently stayed the default color: the two
// were never actually "one visual unit" as the doc requires them to be.
//
// CLIENT-166 fix (project-owner report 2026-08-02, live testing: "arrows
// have no triangle at the end anymore"): `color: edge.color` alone
// reintroduced a worse regression for every edge that has *no* custom
// color (the common case) -- `@xyflow/react`'s own `ArrowClosedSymbol`
// (installed source, traced directly) destructures its `color` prop with
// `color = 'none'`, a default that fires whenever the incoming value is
// `undefined`. `'none'` is a non-empty string, so its own
// `...(color && { stroke: color, fill: color })` spread is truthy and
// inline-styles the marker `fill: none; stroke: none` -- invisible,
// unconditionally, regardless of the CSS fallback
// (`.react-flow__arrowhead polyline.arrowclosed`'s own `var(--xy-edge-
// stroke, var(--xy-edge-stroke-default))` rule, style.css) that inline
// style always wins over. Passing that exact same CSS variable chain as a
// literal string instead of leaving `color` `undefined` sidesteps the
// library's default-param footgun entirely -- the browser resolves the
// `var(...)` reference itself, so an uncolored edge's arrowhead still
// tracks the theme/selection-state fallback color live (light/dark, same
// as the path's own `style.stroke` fallback below) rather than being
// hardcoded to one fixed value.
const DEFAULT_EDGE_STROKE = "var(--xy-edge-stroke, var(--xy-edge-stroke-default))";

// CLIENT-224 (live-testing report: edges "bend badly"/"cut diagonally
// across unrelated cards"). Root cause, confirmed by direct inspection of a
// live-rendered map rather than guessed: CardNode.tsx/NoteNode.tsx each
// declare four same-type (`type="source"`, loose `connectionMode`, see that
// file's own comment) Handles, and `@xyflow/system`'s `getEdgePosition`
// unconditionally reads a rendered edge's terminus from a node's own
// `source`-typed handle bounds *regardless of which end of the edge it is*.
// When `sourceHandle`/`targetHandle` are left `undefined` (true for every
// AI-generated edge -- `fromSide`/`toSide` are a manually-drawn-edge-only
// concept, see this function's own comment below), React Flow has no
// signal to pick among the four and falls back to the first one registered
// on each node -- "top" (CardNode.tsx's declaration order) on *both* ends,
// independent of where the other node actually is. Two edges leaving the
// same card toward two different directions therefore visually converge on
// the exact same point before arcing out to each target, the "loop" shape
// the project owner's screenshots showed. Rather than special-casing the
// bezier curvature formula (which was never the actual defect -- CLIENT-140
// already covered the ordinary straight-ish case), this computes which of
// the four sides the two nodes' real relative position actually calls for.
type EdgeEndpointRect = { x: number; y: number; width: number; height: number };

function footprintRect(position: Position, size: { width: number; height: number } | undefined): EdgeEndpointRect {
  return { x: position.x, y: position.y, width: size?.width ?? ASSUMED_CARD_WIDTH, height: size?.height ?? ASSUMED_CARD_HEIGHT };
}

/** Every Card/NoteNode's rect, keyed by id -- the only two node types that
 * actually declare connectable Handles (GroupNode.tsx has none; an edge
 * dangling on a Group id is a documented AI-misuse case already dropped
 * elsewhere, `services/layoutEngine.ts`'s own `memberIdsByGroup`/dangling-
 * edge handling). A card/note with no live entry here (a stale reference)
 * simply has no lookup result, so its edge falls back to the previous
 * undefined-handle behavior rather than crashing. */
function buildEndpointRects(cards: Card[], notes: NoteNode[]): Map<string, EdgeEndpointRect> {
  const rects = new Map<string, EdgeEndpointRect>();
  for (const card of cards) rects.set(card.id, footprintRect(card.position, card.size));
  for (const note of notes) rects.set(note.id, footprintRect(note.position, note.size));
  return rects;
}

function rectCenter(rect: EdgeEndpointRect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** The side of `from` that actually faces `to`'s center, picking whichever
 * axis (horizontal/vertical) has the larger gap between the two centers --
 * the same "dominant direction" heuristic most flow-chart tools use to pick
 * a default connection side when the user hasn't chosen one explicitly. */
function sideFacing(from: EdgeEndpointRect, to: EdgeEndpointRect): HandleSide {
  const a = rectCenter(from);
  const b = rectCenter(to);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? HandleSide.Right : HandleSide.Left;
  return dy >= 0 ? HandleSide.Bottom : HandleSide.Top;
}

const OPPOSITE_SIDE: Record<HandleSide, HandleSide> = {
  [HandleSide.Top]: HandleSide.Bottom,
  [HandleSide.Bottom]: HandleSide.Top,
  [HandleSide.Left]: HandleSide.Right,
  [HandleSide.Right]: HandleSide.Left,
};

/** The source/target handle ids an edge with no user-chosen `fromSide`/
 * `toSide` should resolve to -- `undefined` (today's fallback-to-"top"
 * behavior) when either endpoint isn't a Card/NoteNode with a known rect. */
function autoHandleSides(
  fromId: string,
  toId: string,
  rects: Map<string, EdgeEndpointRect>,
): { source: HandleSide | undefined; target: HandleSide | undefined } {
  const fromRect = rects.get(fromId);
  const toRect = rects.get(toId);
  if (!fromRect || !toRect) return { source: undefined, target: undefined };
  const source = sideFacing(fromRect, toRect);
  return { source, target: OPPOSITE_SIDE[source] };
}

export function edgesToFlowEdges(
  edges: Edge[],
  pendingEdgeIds: ReadonlySet<string> = EMPTY_ID_SET,
  selection: SelectionState = EMPTY_SELECTION,
  locked: boolean = false,
  // CLIENT-085's own reasoning for `cardsToFlowNodes`' identical trailing
  // `onAskAi` param applies unchanged here: optional, and left `undefined`
  // for every existing caller/test that predates this task.
  onAskAi?: () => void,
  // CLIENT-224: optional and defaulted to empty so every existing caller/
  // test that predates this task (no geometry available/relevant) keeps
  // the previous undefined-handle behavior byte-for-byte.
  cards: Card[] = [],
  notes: NoteNode[] = [],
): FlowEdge[] {
  const autoSideRects = buildEndpointRects(cards, notes);
  return edges.map((edge) => {
    // Only consulted for whichever side the Edge itself didn't record --
    // a manually-drawn edge's own `fromSide`/`toSide` (the exact side the
    // user actually dragged from/dropped on) always wins over the
    // geometric guess below.
    const auto = edge.fromSide && edge.toSide ? null : autoHandleSides(edge.fromId, edge.toId, autoSideRects);
    // CLIENT-195 (docs/data-model/Edge.md): `arrowStyle` picks which ends
    // get the same arrowhead marker built above -- "none" strips it off
    // both ends, "both" adds a mirrored `markerStart`, and unset/"forward"
    // keeps the original CLIENT-088/104 single-`markerEnd` behavior
    // byte-for-byte, so an existing .relief file with no `arrowStyle` at
    // all renders exactly as before this task.
    const arrowStyle: EdgeArrowStyle = edge.arrowStyle ?? "forward";
    const arrowMarker = { type: MarkerType.ArrowClosed, width: 10, height: 10, color: edge.color ?? DEFAULT_EDGE_STROKE };
    return {
      id: edge.id,
      type: "relationship",
      source: edge.fromId,
      target: edge.toId,
      sourceHandle: edge.fromSide ?? auto?.source,
      targetHandle: edge.toSide ?? auto?.target,
      label: edge.label,
      selected: selection.context.type === "edge" && selection.context.id === edge.id,
      style: edge.color ? { stroke: edge.color } : undefined,
      markerStart: arrowStyle === "both" ? arrowMarker : undefined,
      markerEnd: arrowStyle === "none" ? undefined : arrowMarker,
      className: pendingEdgeIds.has(edge.id) ? "marble-edge--pending" : undefined,
      data: { edge, locked, onAskAi },
    };
  });
}

// A Group renders from its own independently stored `position`/`size`
// (docs/client/Canvas.md, "Groups have their own independent bounds
// (position + size), not merely a box recomputed from member cards every
// render"; CLIENT-050) — never recomputed from member Cards here. Growing
// those bounds when a Card is dragged fully inside (auto-grow, never auto-
// shrink) is state/actions.ts's `moveCards`' job, not this pure rendering
// conversion's; `computeAutoLayout` (services/layoutEngine.ts) is what seeds
// real bounds for an AI-generated Group in the first place. No `width`/
// `height`/`style` at the flow-node level (unlike the pre-CLIENT-050
// version) — GroupNode.tsx now sizes its own inner div from local component
// state the same way CardNode.tsx already does for cards (CLIENT-049), so a
// live border-drag resize can grow/shrink the box every frame before
// `resizeGroup` commits the final size on drop.
//
// `selection` drives React Flow's own `selected` flag the same way
// `cardsToFlowNodes`/`edgesToFlowEdges` do (docs/client/Canvas.md,
// "Selection") — needed so a selected Group appears in `deleteElements`'s
// `nodes.filter(selected)` and reaches `onNodesDelete` (CLIENT-039, mirrors
// CLIENT-038's edge-selection wiring). `selectable: true` (previously
// `false`, back when Groups were AI-output only with no manual selection
// interaction) is what makes React Flow honor that flag at all.
// `draggable: !locked` (previously always `false`) is CLIENT-050's body-drag
// gesture (Canvas.md: "dragging the group's body... moves the group and all
// its current member cards together") — mirrors `cardsToFlowNodes`' own
// lock gate for the same "cannot mutate the Canvas" reason (docs/client/
// Canvas.md, "Editing lock during generation"). `data.locked` similarly lets
// GroupNode gate its own `NodeResizer` (border-drag resize) the same way
// CardNode already gates its own.
export function groupsToFlowNodes(
  groups: Group[],
  selection: SelectionState = EMPTY_SELECTION,
  locked: boolean = false,
  pendingGroupIds: ReadonlySet<string> = EMPTY_ID_SET,
  // CLIENT-089: a Group's own toolbar now hosts Ask AI as its shared shell's
  // leftmost action (docs/client/Canvas.md, "Selection toolbars"), migrating
  // it off of AskAiTrigger.tsx's fixed-position trigger the same way
  // CLIENT-088 already did for edges — see `edgesToFlowEdges`'s identical
  // trailing `onAskAi` param for the same optional/defaults-undefined
  // reasoning.
  onAskAi?: () => void,
): GroupFlowNode[] {
  return groups.map((group) => ({
    id: group.id,
    type: "group",
    position: group.position,
    // CLIENT-063: same reasoning as `cardsToFlowNodes`' own `width`/`height`
    // above — gives React Flow's own node wrapper (and `NodeResizer`'s
    // internal live-resize store updates) an authoritative baseline size
    // from the first render, so GroupNode.tsx's own root div can simply fill
    // it at `100%` instead of duplicating position/size in local state.
    width: group.size.width,
    height: group.size.height,
    // CLIENT-167: same `measured` reasoning as `cardsToFlowNodes` above --
    // without it, every Group node's edges suffer the identical handleBounds-
    // reset-on-every-render flicker during a live drag/resize.
    measured: { width: group.size.width, height: group.size.height },
    selected: selection.context.type === "group" && selection.context.id === group.id,
    selectable: true,
    draggable: !locked,
    // CLIENT-077 (docs/client/Canvas.md, "Groups": "A group's only
    // interactive surface is a border band ... plus its title label; the
    // rest of its interior is inert"). Without this, React Flow lets a
    // press-and-drag start anywhere in the node's box; restricting it to
    // GroupNode.tsx's own always-present border bands + title (the only
    // elements `styles.ts` re-enables `pointer-events` on — the node's own
    // wrapper is `pointer-events: none`) is what makes an empty patch of a
    // group's interior, or a card sitting inside it, reachable at all.
    dragHandle: ".marble-group-node__drag-handle",
    // CLIENT-247 (nested Groups, "группа групп"): a parent Group's own box
    // necessarily overlaps every Group it contains (that's the whole point
    // of "wraps them," not "flattens them") -- without an explicit
    // z-index, React Flow's default paint order (array order) would be
    // arbitrary relative to its own children, sometimes drawing the bigger
    // parent fill *over* a smaller child Group. A parent (has
    // `childGroupIds`) always sits one layer behind every plain/child
    // Group, so a child's own fill/border/toolbar is never obscured by the
    // parent it's nested inside.
    zIndex: group.childGroupIds && group.childGroupIds.length > 0 ? 0 : 1,
    data: { group, pending: pendingGroupIds.has(group.id), locked, onAskAi },
  }));
}

/**
 * Which Cards/Edges/Groups in the Pending Canvas differ from the Real
 * Canvas — new (id absent from Real) or changed (id present but content
 * differs) — so the renderer can mark exactly those "changed objects"
 * pending (docs/client/Canvas.md, "Pending Canvas (rendering)": "changed
 * objects are highlighted, animated, and visually marked as pending").
 * Deleted objects need no entry here: `services/pendingCanvas.ts`'s
 * `applyDeleteCard`/`applyDeleteEdge`/`applyDeleteGroup` already remove them
 * from the Pending Canvas outright, so they simply stop rendering — their
 * own form of "visibly evolving."  Comparison is by value (`JSON.stringify`)
 * rather than reference, since `services/pendingCanvas.ts` never mutates a
 * Card/Edge/Group in place.
 */
export interface PendingChanges {
  cardIds: ReadonlySet<string>;
  edgeIds: ReadonlySet<string>;
  groupIds: ReadonlySet<string>;
}

export const EMPTY_PENDING_CHANGES: PendingChanges = {
  cardIds: EMPTY_ID_SET,
  edgeIds: EMPTY_ID_SET,
  groupIds: EMPTY_ID_SET,
};

function changedIds<T extends { id: string }>(pendingItems: T[], realItems: T[]): Set<string> {
  const realById = new Map(realItems.map((item) => [item.id, item]));
  const ids = new Set<string>();
  for (const item of pendingItems) {
    const real = realById.get(item.id);
    if (!real || JSON.stringify(item) !== JSON.stringify(real)) ids.add(item.id);
  }
  return ids;
}

export function computePendingChanges(pendingCanvas: Canvas, realCanvas: Canvas | null): PendingChanges {
  return {
    cardIds: changedIds(pendingCanvas.cards, realCanvas?.cards ?? []),
    edgeIds: changedIds(pendingCanvas.edges, realCanvas?.edges ?? []),
    groupIds: changedIds(pendingCanvas.groups, realCanvas?.groups ?? []),
  };
}

export function toFlowViewport(viewport: ViewportState): FlowViewport {
  return { x: viewport.pan.x, y: viewport.pan.y, zoom: viewport.zoom };
}

/** Preserves `focusedCardId` — React Flow's Viewport has no concept of it. */
export function fromFlowViewport(
  flowViewport: FlowViewport,
  previous: ViewportState,
): ViewportState {
  return {
    ...previous,
    zoom: flowViewport.zoom,
    pan: { x: flowViewport.x, y: flowViewport.y },
  };
}

/**
 * CLIENT-193 (docs/client/Canvas.md, "Node rendering" -- project-owner
 * decision 2026-08-22, native parity: "holding Shift during a card/group
 * drag locks movement to the dominant axis (horizontal or vertical, chosen
 * from the drag's initial direction ... verify the exact axis-choice rule
 * against real native Obsidian Canvas live before implementing"). No live
 * Obsidian session was available to this non-interactive loop cycle to
 * confirm the exact rule (flagged in progress.txt for a human pass), so this
 * implements the conventional axis-lock rule shared by every mainstream
 * shift-constrained-drag tool (Figma, Illustrator, PowerPoint, etc.):
 * whichever of the two axes has accumulated the larger absolute displacement
 * from the drag's own start position, decided once total displacement first
 * clears the same jitter threshold this file's own click-vs-drag distinction
 * already uses (`NODE_DRAG_CLICK_THRESHOLD_PX`, Canvas.tsx) -- reused here
 * rather than inventing a second magic number for "how much movement counts
 * as intentional." `currentAxis` makes the lock sticky for the remainder of
 * a single continuous Shift-hold (recomputing fresh every frame from the
 * *raw* displacement would let the axis flip-flop near the diagonal,
 * visibly jittering) while still supporting a mid-drag Shift toggle
 * (Canvas.tsx passes `null` back in whenever `shiftHeld` goes false, so
 * releasing Shift frees movement again, and re-pressing it re-locks fresh
 * from the current position -- the description's own "also verify whether
 * native supports toggling Shift mid-drag" left unresolved the same way).
 */
export type AxisLock = "x" | "y" | null;

export function computeShiftAxisLock(
  startPosition: Position,
  rawPosition: Position,
  currentAxis: AxisLock,
  shiftHeld: boolean,
  thresholdPx: number,
): AxisLock {
  if (!shiftHeld) return null;
  if (currentAxis) return currentAxis;
  const dx = rawPosition.x - startPosition.x;
  const dy = rawPosition.y - startPosition.y;
  if (Math.hypot(dx, dy) < thresholdPx) return null;
  return Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
}

/** Zeroes out the locked axis's own displacement from the drag's start
 * position -- applied "inside the library's own per-frame gesture handling"
 * (docs/client/Canvas.md, "Node rendering": the same live-echo mechanism
 * `liveNodeOverrides` already uses), never as a post-hoc snap on release, and
 * again at the gesture's real commit (Canvas.tsx's `onNodeDragStop`) since
 * React Flow's own final `node.position` there is computed independently of
 * whatever got echoed back mid-gesture (CLIENT-161/CLIENT-192's own
 * established finding) -- both call sites share this one function so the
 * live-rendered position and the committed position can never disagree. */
export function applyAxisLock(rawPosition: Position, startPosition: Position, axis: AxisLock): Position {
  if (!axis) return rawPosition;
  return axis === "x" ? { x: rawPosition.x, y: startPosition.y } : { x: startPosition.x, y: rawPosition.y };
}

/**
 * Screen-space (container-local) anchor point for the multi-select Group
 * toolbar (CLIENT-052, docs/client/Canvas.md, "Selection": a multi-card
 * selection's floating toolbar is "anchored to the on-screen bounding box
 * of the current selection", not a fixed screen coordinate) — the top-left
 * corner of the bounding box of `cardIds`' current positions, the same
 * corner CardNode's own single-card CardToolbar anchors to (`left: 0`
 * relative to its card). Pan/zoom applied by hand from `viewport` state
 * rather than a DOM measurement or React Flow's own screen-projection
 * helpers — same jsdom-zero-rect gap camera.ts's `computeFocusTarget`
 * already works around, and it keeps this a pure, deterministic function of
 * store state instead of one that only resolves correctly once mounted in
 * a real browser. `null` when no id in `cardIds` resolves to a real Card
 * (nothing to anchor to).
 */
export function computeSelectionToolbarPosition(
  cards: Card[],
  cardIds: ReadonlySet<string>,
  viewport: ViewportState,
): Position | null {
  const selected = cards.filter((card) => cardIds.has(card.id));
  if (selected.length === 0) return null;
  const minX = Math.min(...selected.map((card) => card.position.x));
  const minY = Math.min(...selected.map((card) => card.position.y));
  return {
    x: minX * viewport.zoom + viewport.pan.x,
    y: minY * viewport.zoom + viewport.pan.y,
  };
}

/**
 * CLIENT-247 (docs/client/Canvas.md, "Groups" -- project-owner decision
 * 2026-09-11, new feature request: "при выделении нескольких групп их
 * можно будет объединить в группу", let 2+ marquee-selected Groups be
 * merged into one): the Group counterpart of `computeSelectionToolbarPosition`
 * above, for the batch toolbar's own anchor once `multiSelectedGroupIds`
 * (Canvas.tsx, CLIENT-238) holds 2+ Groups. Reads each Group's own
 * independently stored `position` directly (docs/client/Canvas.md: "Groups
 * have their own independent bounds") rather than deriving one from member
 * Cards, unlike the Card version above.
 */
export function computeGroupSelectionToolbarPosition(
  groups: Group[],
  groupIds: ReadonlySet<string>,
  viewport: ViewportState,
): Position | null {
  const selected = groups.filter((group) => groupIds.has(group.id));
  if (selected.length === 0) return null;
  const minX = Math.min(...selected.map((group) => group.position.x));
  const minY = Math.min(...selected.map((group) => group.position.y));
  return {
    x: minX * viewport.zoom + viewport.pan.x,
    y: minY * viewport.zoom + viewport.pan.y,
  };
}

/**
 * Screen-space anchor for the "Ask AI" trigger (CLIENT-060, docs/client/
 * Chat.md, "Context Pills": the trigger "is anchored to the current
 * selection itself (positioned right above/over whatever is selected on the
 * Canvas), not a fixed position elsewhere in the view"). Mirrors
 * `computeSelectionToolbarPosition`'s hand-applied pan/zoom projection
 * (top-left corner of the selected object's bounding box, in screen space)
 * rather than a fixed `{top,left}` — same jsdom-zero-rect rationale as that
 * function, and the same corner CardToolbar/the Group toolbar already
 * anchor to, so a caller can position "above" it with the same
 * `transform: translateY(-100%)` convention.
 *
 * Each `SelectionContext` variant resolves to a different object's top-left
 * corner: a `card`/`text` selection uses that Card's own `position`; a
 * `group` selection uses the Group's own independently stored `position`
 * (docs/client/Canvas.md: "Groups have their own independent bounds"); an
 * `edge` selection has no position of its own, so it uses the top-left
 * corner of the bounding box spanning both connected Cards' positions — the
 * same multi-card bounding-box shape `computeSelectionToolbarPosition`
 * already computes for a Group-toolbar multi-select (only the corner is
 * needed, same as that function, so neither reads Card `size`). `null` when
 * the selected object no longer resolves to a real entity (e.g. deleted
 * between selection and render) — nothing to anchor to.
 */
/**
 * Screen-space anchor for a `SelectionToolbar` portal (CLIENT-100,
 * docs/client/Canvas.md, "Selection toolbars": "horizontally centered on it"
 * and "renders at the highest z-index in the view"). Once the toolbar is
 * portaled out to a sibling of `<ReactFlow>` (`SelectionToolbarPortal.tsx`)
 * to escape React Flow's own stacking context, it can no longer rely on the
 * selected object's own DOM box for CSS-relative positioning (`left: 50%`,
 * `bottom: 100%`) -- it needs the object's actual on-screen rect, hand-
 * projected the same way `computeAskAiTriggerPosition` already does.
 * `centerX` is the object's horizontal screen-space center (for the
 * `translate(-50%, ...)` centering `SelectionToolbar.tsx` already applies);
 * `topY`/`bottomY` are its top/bottom edges, letting a "above"-placed toolbar
 * anchor to `topY` and a "below"-placed one (ReviewGradeMenu) anchor to
 * `bottomY`, mirroring the pre-portal `bottom: 100%`/`top: 100%` split.
 */
export interface ScreenAnchor {
  centerX: number;
  topY: number;
  bottomY: number;
}

function screenAnchorFromRect(
  x: number,
  y: number,
  width: number,
  height: number,
  viewport: ViewportState,
): ScreenAnchor {
  const topY = y * viewport.zoom + viewport.pan.y;
  return {
    centerX: (x + width / 2) * viewport.zoom + viewport.pan.x,
    topY,
    bottomY: topY + height * viewport.zoom,
  };
}

/** A Card's own toolbar (CardToolbar, CardNode.tsx) and the Review Engine's
 * grade menu (ReviewGradeMenu.tsx, "likewise horizontally centered on the
 * card being reviewed") both anchor to the same Card's rect. */
export function computeCardToolbarAnchor(card: Card, viewport: ViewportState): ScreenAnchor {
  return screenAnchorFromRect(
    card.position.x,
    card.position.y,
    card.size?.width ?? ASSUMED_CARD_WIDTH,
    card.size?.height ?? ASSUMED_CARD_HEIGHT,
    viewport,
  );
}

/** A Group's own toolbar (GroupToolbar, GroupNode.tsx) anchors to the
 * Group's own independently stored rect (docs/client/Canvas.md, "Groups have
 * their own independent bounds"). */
export function computeGroupToolbarAnchor(group: Group, viewport: ViewportState): ScreenAnchor {
  return screenAnchorFromRect(group.position.x, group.position.y, group.size.width, group.size.height, viewport);
}

/** A NoteNode's own toolbar (NoteToolbar, NoteNode.tsx) anchors to its rect
 * the same way a Card's does -- falling back to the same assumed footprint
 * for a NoteNode with no real `size` yet (a fresh placement). */
export function computeNoteToolbarAnchor(note: NoteNode, viewport: ViewportState): ScreenAnchor {
  return screenAnchorFromRect(
    note.position.x,
    note.position.y,
    note.size?.width ?? ASSUMED_CARD_WIDTH,
    note.size?.height ?? ASSUMED_CARD_HEIGHT,
    viewport,
  );
}

// An edge's label sits at a single point (`labelX`/`labelY`, already
// computed in flow coordinates by MarbleEdge.tsx's own path function) rather
// than a rect with a real width/height. This half-height is a flow-unit
// approximation of half the label's own rendered height, purely so the
// toolbar's bottom edge clears the label text instead of sitting flush on
// top of it -- the pre-portal version got that gap for free from being a DOM
// sibling of the label, inside a wrapper sized to the label's real height.
const EDGE_LABEL_HALF_HEIGHT = 12;

/** An Edge's own toolbar (EdgeToolbar, MarbleEdge.tsx) anchors to its
 * rendered label midpoint, already computed by the edge's own path function
 * -- more precise than re-deriving a bounding box from the two endpoint
 * Cards the way `computeAskAiTriggerPosition` below does. */
export function computeEdgeToolbarAnchor(
  labelX: number,
  labelY: number,
  viewport: ViewportState,
): ScreenAnchor {
  return screenAnchorFromRect(labelX, labelY - EDGE_LABEL_HALF_HEIGHT, 0, EDGE_LABEL_HALF_HEIGHT * 2, viewport);
}

export function computeAskAiTriggerPosition(
  cards: Card[],
  groups: Group[],
  edges: Edge[],
  context: SelectionContext,
  viewport: ViewportState,
  // INFRA-016 (docs/data-model/Edge.md, endpoint identity is node-kind-
  // agnostic): an edge endpoint may now be a Note, not just a Card. Optional
  // + defaulted so every pre-existing caller/test that predates NoteNode
  // keeps resolving purely against `cards`, unchanged.
  notes: NoteNode[] = [],
): Position | null {
  const toScreen = (x: number, y: number): Position => ({
    x: x * viewport.zoom + viewport.pan.x,
    y: y * viewport.zoom + viewport.pan.y,
  });

  if (context.type === "card" || context.type === "text") {
    const cardId = context.type === "card" ? context.id : context.cardId;
    const card = cards.find((candidate) => candidate.id === cardId);
    if (!card) return null;
    return toScreen(card.position.x, card.position.y);
  }

  if (context.type === "group") {
    const group = groups.find((candidate) => candidate.id === context.id);
    if (!group) return null;
    return toScreen(group.position.x, group.position.y);
  }

  if (context.type === "edge") {
    const edge = edges.find((candidate) => candidate.id === context.id);
    if (!edge) return null;
    const endpoints = [edge.fromId, edge.toId]
      .map((id) => cards.find((candidate) => candidate.id === id) ?? notes.find((candidate) => candidate.id === id))
      .filter((node): node is Card | NoteNode => node !== undefined);
    if (endpoints.length === 0) return null;
    const minX = Math.min(...endpoints.map((node) => node.position.x));
    const minY = Math.min(...endpoints.map((node) => node.position.y));
    return toScreen(minX, minY);
  }

  return null;
}
