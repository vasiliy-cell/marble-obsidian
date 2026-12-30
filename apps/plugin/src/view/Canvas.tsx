// Mounts React Flow as a rendering engine (docs/client/Client.md: "React
// Flow renders nodes/edges/viewport; it is not the app's state manager").
// This component only translates Application State into React Flow's
// props and reports viewport changes back into the store — it owns no
// business logic and no data of its own (docs/client/Canvas.md, "Viewport
// & camera": viewport state is entirely local to the app, never React Flow).
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  Controls,
  ConnectionMode,
  SelectionMode,
  useReactFlow,
  type Connection,
  type Edge as FlowEdge,
  type Node,
  type NodeChange,
} from "@xyflow/react";
import type { Card, Edge, EdgeSide, Group, NoteNode as NoteNodeEntity, Position } from "@marble/types";
import { ASSUMED_CARD_HEIGHT, ASSUMED_CARD_WIDTH, resolveCardFootprint } from "@marble/shared";
import { computeAlignmentSnap, type AlignmentBox, type GuideLine } from "./alignmentGuides.js";
import { computeUniformGroupResize, computeUniformScaleFromHandleDrag, type GroupResizeHandle } from "./resizeFrame.js";
import { useAppState, useAppStore, useOptionalObsidian } from "../state/context.js";
import { fetchSettings } from "../services/settingsService.js";
import {
  setViewport,
  selectCard,
  selectEdge,
  selectGroup,
  selectNote,
  enterCardEditMode,
  enterNoteEditMode,
  clearSelection,
  moveCards,
  moveNotes,
  moveCardsAndNotes,
  moveGroupWithMembers,
  createManualCard,
  deleteCard,
  deleteNote,
  createManualEdge,
  deleteEdge,
  createManualGroup,
  mergeGroupsIntoParent,
  deleteGroup,
  pasteCards,
  altDragDuplicateCard,
  altDragDuplicateGroup,
  mintId,
  setCardsReviewEnabled,
  resizeCards,
} from "../state/actions.js";
import {
  cardsToFlowNodes,
  edgesToFlowEdges,
  groupsToFlowNodes,
  notesToFlowNodes,
  toFlowViewport,
  fromFlowViewport,
  computePendingChanges,
  computeSelectionToolbarPosition,
  computeGroupSelectionToolbarPosition,
  computeShiftAxisLock,
  applyAxisLock,
  type AxisLock,
  EMPTY_PENDING_CHANGES,
} from "./canvasAdapter.js";
import { animateViewportTo, computeFocusTarget } from "./camera.js";
import { CardNode } from "./CardNode.js";
import { isEditableTarget } from "./canvasCommands.js";
import { ContextMenu, type ContextMenuTarget } from "./ContextMenu.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { GroupNode } from "./GroupNode.js";
import { MarbleEdge } from "./MarbleEdge.js";
import { onMarbleModalOpened } from "./modalEvents.js";
import { NoteNode } from "./NoteNode.js";
import { ReviewBanner } from "./ReviewBanner.js";
import { SelectionToolbarPortalContext } from "./SelectionToolbarPortal.js";

const EMPTY_CARDS: Card[] = [];
const EMPTY_EDGES: Edge[] = [];
const EMPTY_GROUPS: Group[] = [];
const EMPTY_NOTES: NoteNodeEntity[] = [];

// Stable reference: React Flow reads `nodeTypes` on every render, and a
// freshly-created object here would make it re-register node types
// constantly.
const NODE_TYPES = { card: CardNode, group: GroupNode, note: NoteNode };

// CLIENT-088: same "stable reference" reasoning as `NODE_TYPES` above, for
// React Flow's own `edgeTypes` prop -- every Edge now renders through this
// one custom "relationship" type (canvasAdapter.ts's `edgesToFlowEdges`
// always sets it), which owns Line Style-aware path rendering, the Selected-
// state toolbar, and inline label editing (MarbleEdge.tsx).
const EDGE_TYPES = { relationship: MarbleEdge };

// Obsidian-Canvas-parity viewport input bindings (CLIENT-047, docs/client/
// Canvas.md, "Viewport & camera" -> "Input bindings"): Ctrl (Windows/Linux)
// or Cmd (macOS) held while scrolling zooms — an array means either key
// satisfies it, rather than relying on React Flow's own OS-sniffed default
// (Meta on macOS xor Control elsewhere), which would only ever recognize
// one of the two. Hoisted so the array's identity is stable across renders,
// matching NODE_TYPES above (an inline literal would make React Flow's
// internal useKeyPress think this prop changed every render).
const ZOOM_ACTIVATION_KEY_CODE = ["Control", "Meta"];

// CLIENT-125: same "stable reference" reasoning as ZOOM_ACTIVATION_KEY_CODE
// above, applied to the two other array-valued React Flow props this file
// sets (`panOnDrag`/`deleteKeyCode` below) — both were previously passed as
// fresh inline array literals, unlike this file's own established pattern.
// This is defense-in-depth hygiene (React Flow's own `update()`/`useKeyPress`
// effects tolerate a fresh-but-equal array every render without incorrectly
// falling back to defaults — traced directly in @xyflow/system's
// `XYPanZoom.update` and @xyflow/react's `useKeyPress`), not itself the fix
// for CLIENT-125's reported bug (see `panActivationKeyCode={null}` below for
// that) — but it removes a real, avoidable source of extra re-binding work
// on every Canvas render and keeps every array-valued binding prop in this
// file identically hoisted rather than only some of them.
const PAN_ON_DRAG = [1];
const DELETE_KEY_CODE = ["Delete", "Backspace"];

// CLIENT-054/CLIENT-067: the pointer must move at least this many pixels
// (in either the node's own drag-start check or d3-drag's underlying
// click-vs-drag classification, see `nodeDragThreshold`/`nodeClickDistance`
// below) before a press-and-move counts as a drag rather than a click —
// giving a double-click's inherent hand jitter room to stay a double-click.
const NODE_DRAG_CLICK_THRESHOLD_PX = 5;

// Alignment/snap guides (project-owner request 2026-12-09): how close (in
// *screen* pixels, divided by the current zoom to get a flow-space
// threshold that feels consistent regardless of zoom level) an edge/center
// has to land to another object's edge/center before it snaps -- a modest
// value, matching the kind of tolerance native Canvas/Figma-style guides
// use (large enough to actually catch a real drag, small enough it never
// snaps when the user isn't genuinely trying to line things up).
const ALIGNMENT_SNAP_THRESHOLD_PX = 8;

// CLIENT-097 (docs/client/Canvas.md, "Viewport & camera"): matches
// AppLayout.tsx's own PANEL_GAP -- the same CLIENT-072 token-system spacing
// value already used for "margin from the view's edges" everywhere else in
// the plugin, applied here to React Flow's own built-in <Controls />.
const CONTROLS_MARGIN = 16;

// Live-testing report 2026-09-08: a Card/Group/Note's own selection toolbar
// (CardToolbar/GroupToolbar/NoteToolbar) "freezes, then teleports" during a
// drag of that same object -- `computeCardToolbarAnchor`/
// `computeGroupToolbarAnchor`/`computeNoteToolbarAnchor` (canvasAdapter.ts)
// all project their screen anchor from the entity's own *stored* `position`/
// `size` (`node.data.card`/`.group`/`.note`), which `liveNodeOverrides`
// (CLIENT-161, this component's own state above) never touched -- that map
// only ever patched the flow node's own top-level `position`/`width`/
// `height`, the fields React Flow itself reads to paint the node's on-canvas
// CSS transform, leaving the *entity* frozen at its last-committed Store
// position for the gesture's whole duration. Same root cause, and the same
// fix shape, as the "Group's member Cards teleport" bug this session already
// fixed for `onNodesChange` above -- this is the toolbar-anchor half of the
// identical problem. Patches whichever of `card`/`group`/`note` is present
// in `node.data` in place; a no-op passthrough for a node with no live
// override at all (the overwhelming common case, checked by the caller
// before this is ever invoked).
function withLiveEntityPosition(
  node: Node,
  override: { position?: Position; width?: number; height?: number },
): Node {
  if (!override.position && override.width === undefined && override.height === undefined) return node;
  const data = node.data as Record<string, unknown>;
  for (const key of ["card", "group", "note"] as const) {
    const entity = data[key] as { position: Position; size?: { width: number; height: number } } | undefined;
    if (!entity) continue;
    return {
      ...node,
      data: {
        ...data,
        [key]: {
          ...entity,
          position: override.position ?? entity.position,
          ...(entity.size && (override.width !== undefined || override.height !== undefined)
            ? { size: { width: override.width ?? entity.size.width, height: override.height ?? entity.size.height } }
            : {}),
        },
      },
    };
  }
  return node;
}

function CanvasInner({ onAskAi }: { onAskAi?: () => void }): React.JSX.Element {
  const store = useAppStore();
  const obsidian = useOptionalObsidian();
  const { screenToFlowPosition, fitView, getNodes } = useReactFlow();
  const realCanvas = useAppState((state) => state.canvas);
  const pending = useAppState((state) => state.pending);
  const viewport = useAppState((state) => state.viewport);
  const selection = useAppState((state) => state.selection);

  // Pending Canvas rendering + editing lock (docs/client/Canvas.md, "Pending
  // Canvas (rendering)" / "Editing lock during generation"): while a
  // generation is active, the Canvas renders the Pending Canvas — the live
  // clone `applyPendingToolCall` (state/actions.ts) mutates as tool calls
  // stream in — instead of the Real one, so "the map visibly evolves as
  // events arrive" falls out of the normal render subscription (every
  // `pending.canvas` update is a store change like any other). `locked`
  // gates every mutating interaction below; pan/zoom (`onViewportChange`)
  // deliberately never checks it — "the user can still pan, zoom, and
  // inspect."
  const locked = pending.active;
  const activeCanvas = pending.active && pending.canvas ? pending.canvas : realCanvas;
  const cards = activeCanvas?.cards ?? EMPTY_CARDS;
  const edges = activeCanvas?.edges ?? EMPTY_EDGES;
  const groups = activeCanvas?.groups ?? EMPTY_GROUPS;
  const notes = activeCanvas?.notes ?? EMPTY_NOTES;

  // Ad hoc multi-card selection for the Group action (CLIENT-039, docs/
  // client/Canvas.md, "Manual creation and deletion": "creates a group from
  // the current selection"). Deliberately *not* Application State's
  // `selection.context` — that stays the single card/edge/group/text
  // context "Selection" documents ("One selection context at a time"),
  // used for the floating toolbar and AI Local Context. This is a separate,
  // local-only accumulator a shift-click adds/removes a card from, purely
  // to gate/feed the Group action below; it never touches Local Context.
  const [multiSelectedCardIds, setMultiSelectedCardIds] = useState<ReadonlySet<string>>(new Set());

  // CLIENT-229 (docs/client/Canvas.md, "Input bindings" -- project-owner
  // decision 2026-09-10, live-testing report: a rubber-band drag over a
  // NoteNode silently failed to select it): the NoteNode counterpart of
  // `multiSelectedCardIds` above -- a separate accumulator, not merged into
  // it, since a NoteNode never joins the Group/Review batch action that
  // accumulator exists to feed (`multiSelectedCardIds`'s own comment).
  // Rubber-band/shift-click/select-all populate both accumulators from the
  // same gesture; movement/deletion read from both together, but the Group
  // action, Enable/Disable Review, and clipboard (Ctrl/Cmd+C/X/V) read only
  // `multiSelectedCardIds` -- a NoteNode has no clipboard-duplicate, Group-
  // membership, or Review concept (`data-model/NoteNode.md`).
  const [multiSelectedNoteIds, setMultiSelectedNoteIds] = useState<ReadonlySet<string>>(new Set());

  // CLIENT-238 (docs/client/Canvas.md, "Input bindings" -- project-owner
  // decision 2026-09-10, reiterated live: a rubber-band drag over a Group's
  // bounds should add it to the selection). The Group counterpart of
  // `multiSelectedNoteIds` above -- a Group never joins the Group-creation/
  // Review/clipboard batch `multiSelectedCardIds` feeds either (a Group
  // can't itself be grouped, reviewed, or clipboard-copied), so this stays
  // its own separate accumulator, populated only by a marquee drawn from
  // empty canvas (`onSelectionChange` below) -- unlike Card/NoteNode, a
  // Group never joins via shift-click or Ctrl/Cmd+A (docs/client/Canvas.md:
  // native Obsidian Canvas parity stops at the marquee gesture specifically
  // for Groups; CLIENT-077's own inert-interior model, unaffected by this,
  // still governs a marquee/click *started inside* a Group's interior).
  const [multiSelectedGroupIds, setMultiSelectedGroupIds] = useState<ReadonlySet<string>>(new Set());

  // CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- project-owner
  // decision 2026-07-25, live testing + a live MutationObserver trace: a
  // real move/resize drag changed this node's DOM `style` exactly once, at
  // the very end, never mid-gesture -- confirming @xyflow/react's own
  // per-frame internal position/size update never reaches the screen
  // without an `onNodesChange` handler wired up, exactly what the library's
  // own `error015` warns about ("dragging a node that is not initialized.
  // Please use onNodesChange"). This is the officially-supported fix, not
  // another CSS-timing workaround: `onNodesChange` below echoes each live
  // `position`/`dimensions` change (`dragging`/`resizing: true`) into this
  // map, merged into `flowNodes` purely for rendering -- Application State
  // stays the single source of truth, committed only once by the existing
  // `onNodeDragStop`/`onResizeEnd` handlers; this map's entry for a node is
  // cleared the instant its own `dragging`/`resizing` flag turns `false`
  // (the gesture's last change event), so a stale echo can never linger
  // past the point the real commit lands.
  const [liveNodeOverrides, setLiveNodeOverrides] = useState<
    ReadonlyMap<string, { position?: Position; width?: number; height?: number }>
  >(new Map());

  // Group-resize bounding-box overlay (docs/client/Canvas.md, "Resize a
  // multi-selection", rewritten 2026-12-11 to match native Obsidian Canvas:
  // a reference recording showed a 2+ card selection gets exactly one
  // resize handle set, on the selection's own bounding box, not one per
  // card). `multiSelectionBounds` is the live bounding box in flow
  // coordinates -- derived from `liveNodeOverrides` above so it tracks an
  // in-progress drag frame-by-frame, same as everything else that reads
  // that map. `groupResizeDragRef` holds the one-time snapshot a drag needs
  // (which handle, the bounding box and every selected card's own
  // position/size *before* this gesture) -- a ref, not state, since
  // `handleGroupResizePointerMove` below mutates nothing React needs to
  // re-render on; it only ever calls `setLiveNodeOverrides`.
  const multiSelectionBounds = useMemo(() => {
    if (multiSelectedCardIds.size < 2) return null;
    const selected = cards.filter((card) => multiSelectedCardIds.has(card.id));
    if (selected.length === 0) return null;
    const boxes = selected.map((card) => {
      const override = liveNodeOverrides.get(card.id);
      const footprint = resolveCardFootprint(card.size);
      return {
        x: override?.position?.x ?? card.position.x,
        y: override?.position?.y ?? card.position.y,
        width: override?.width ?? footprint.width,
        height: override?.height ?? footprint.height,
      };
    });
    const minX = Math.min(...boxes.map((b) => b.x));
    const minY = Math.min(...boxes.map((b) => b.y));
    const maxX = Math.max(...boxes.map((b) => b.x + b.width));
    const maxY = Math.max(...boxes.map((b) => b.y + b.height));
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }, [cards, multiSelectedCardIds, liveNodeOverrides]);

  const groupResizeDragRef = useRef<{
    handle: GroupResizeHandle;
    startClientX: number;
    startClientY: number;
    startBounds: { x: number; y: number; width: number; height: number };
    startCards: { id: string; position: Position; size: { width: number; height: number } }[];
    selectedCardIds: ReadonlySet<string>;
  } | null>(null);

  // `onMove`/`onUp` are created fresh *inside* this one function call, not
  // as component-body function declarations -- `setLiveNodeOverrides`
  // (below) re-renders this component on every drag frame, which would
  // otherwise recreate `handleGroupResizePointerDown`'s own sibling
  // function declarations each time and break the add/remove symmetry a
  // `window` listener needs (removing a *different* function reference
  // than whatever's actually still attached leaks the old listener
  // forever). Defining them here means the exact same two closures are
  // used for both `addEventListener` and `removeEventListener`, for the
  // entire duration of one gesture, regardless of how many re-renders
  // happen in between.
  function handleGroupResizePointerDown(handle: GroupResizeHandle, event: React.PointerEvent): void {
    if (!multiSelectionBounds || locked) return;
    event.stopPropagation();
    event.preventDefault();
    const startCards = cards
      .filter((card) => multiSelectedCardIds.has(card.id))
      .map((card) => ({ id: card.id, position: card.position, size: resolveCardFootprint(card.size) }));
    groupResizeDragRef.current = {
      handle,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startBounds: multiSelectionBounds,
      startCards,
      selectedCardIds: multiSelectedCardIds,
    };

    function resolveResizes(e: PointerEvent): { cardId: string; size: { width: number; height: number }; position: Position }[] {
      const drag = groupResizeDragRef.current;
      if (!drag) return [];
      const deltaX = (e.clientX - drag.startClientX) / viewport.zoom;
      const deltaY = (e.clientY - drag.startClientY) / viewport.zoom;
      const { anchor, scaleX, scaleY } = computeUniformScaleFromHandleDrag(drag.handle, drag.startBounds, deltaX, deltaY);
      return computeUniformGroupResize({
        cards: drag.startCards,
        selectedCardIds: drag.selectedCardIds,
        anchor,
        scaleX,
        scaleY,
        minSize: { width: ASSUMED_CARD_WIDTH, height: ASSUMED_CARD_HEIGHT },
      });
    }

    function onMove(e: PointerEvent): void {
      const resizes = resolveResizes(e);
      setLiveNodeOverrides((prev) => {
        const next = new Map(prev);
        for (const resize of resizes) {
          next.set(resize.cardId, { position: resize.position, width: resize.size.width, height: resize.size.height });
        }
        return next;
      });
    }

    function onUp(e: PointerEvent): void {
      const resizes = resolveResizes(e);
      resizeCards(store, resizes);
      setLiveNodeOverrides((prev) => {
        const next = new Map(prev);
        for (const resize of resizes) next.delete(resize.cardId);
        return next;
      });
      groupResizeDragRef.current = null;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    }

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // Alignment/snap guides (project-owner request 2026-12-09, matching
  // native Obsidian Canvas: dragging a Card/Group/NoteNode snaps its edges/
  // center to the edges/center of nearby objects, showing a guide line for
  // what it lined up with). `alignmentGuideLines` is purely presentational
  // (rendered below, screen-projected the same hand-applied `zoom`/`pan`
  // way `computeSelectionToolbarPosition` already does) -- the actual snap
  // *offset* lives in `lastAlignmentDeltaRef`, read back once at
  // `onNodeDragStop` so the committed position matches exactly what the
  // live preview last showed (not the raw, un-snapped drop point React
  // Flow itself reports), and reset to zero the instant a gesture ends so
  // a stale delta from the last drag can never leak into the next one.
  const [alignmentGuideLines, setAlignmentGuideLines] = useState<readonly GuideLine[]>([]);
  const lastAlignmentDeltaRef = useRef<Position>({ x: 0, y: 0 });

  // CLIENT-192 (docs/client/Canvas.md, "Manual creation and deletion" --
  // project-owner decision 2026-08-22: "holding Alt while starting a drag
  // on a card (or a group's border/label) duplicates it and drags the
  // copy, leaving the original in place"). The live drag gesture stays
  // physically bound to the *original* Card/Group's own DOM node -- that's
  // what the mousedown actually grabbed -- so rather than inventing a
  // second drag implementation, an active Alt-drag redirects every
  // position update `onNodesChange` reports for the original's node id to
  // this preview's `duplicateId` instead (see `onNodesChange` below): the
  // original's own rendered position is never echoed, so it visually stays
  // put, while this preview node (injected into `flowNodes` below, built
  // from a store-uncommitted clone of the original) visually follows the
  // cursor in its place. Nothing is written to Application State until the
  // gesture actually ends (`onNodeDragStop`), which mints the real
  // duplicate at its final dropped position in one `mutateCanvas` call
  // (state/actions.ts's `altDragDuplicateCard`/`altDragDuplicateGroup`) --
  // matching this file's own established "echo during the gesture, commit
  // once at the end" rule (`liveNodeOverrides`' own comment above) and
  // keeping the whole duplication a single undo transaction.
  const [altDragPreview, setAltDragPreview] = useState<
    | { kind: "card"; originalId: string; duplicateId: string; card: Card }
    | { kind: "group"; originalId: string; duplicateId: string; group: Group }
    | null
  >(null);
  const altDragRef = useRef<{ kind: "card" | "group"; originalId: string; duplicateId: string } | null>(null);

  // CLIENT-193 (docs/client/Canvas.md, "Node rendering" -- "holding Shift
  // during a card/group drag locks movement to the dominant axis"). Tracks
  // raw Shift-key state independent of any single gesture (a plain
  // `window`-level listener, mirroring how a real OS reports a held
  // modifier) so a Shift press/release mid-drag is observed the instant it
  // happens, not just at `onNodeDragStart` -- required for the description's
  // own "verify whether native supports toggling Shift mid-drag" to be
  // supportable at all; see `computeShiftAxisLock`'s own comment
  // (canvasAdapter.ts) for why toggling resets the lock rather than ending
  // the whole gesture's constraint outright.
  const shiftHeldRef = useRef(false);
  useEffect(() => {
    function handleShiftDown(event: KeyboardEvent): void {
      if (event.key === "Shift") shiftHeldRef.current = true;
    }
    function handleShiftUp(event: KeyboardEvent): void {
      if (event.key === "Shift") shiftHeldRef.current = false;
    }
    window.addEventListener("keydown", handleShiftDown);
    window.addEventListener("keyup", handleShiftUp);
    return () => {
      window.removeEventListener("keydown", handleShiftDown);
      window.removeEventListener("keyup", handleShiftUp);
    };
  }, []);

  // CLIENT-193: every node moving together in the current drag gesture
  // (single Card, a co-selected multi-card batch, or a lone Group node --
  // the same `nodes` `onNodeDragStart` already receives for exactly this
  // purpose), keyed to its own pre-drag position so the axis lock can be
  // computed and re-applied relative to *that* node's own start, not a
  // single shared one -- a multi-card drag keeps each card's own relative
  // offset intact the same way an unconstrained drag already does. `axis`
  // is resolved once per continuous Shift-hold (`computeShiftAxisLock`) and
  // reused for the rest of that hold so the two mid-gesture call sites below
  // (`onNodesChange`'s live echo, `onNodeDragStop`'s real commit) can never
  // disagree about which axis is locked.
  const axisDragRef = useRef<{ starts: Map<string, Position>; axis: AxisLock } | null>(null);

  // Rubber-band box selection (CLIENT-047, docs/client/Canvas.md, "Input
  // bindings": "dragging with the left mouse button over empty canvas draws
  // a selection box; every card it touches is added to the selection...
  // 2+ cards selected this way ... can be turned into a Group"). React
  // Flow's `onSelectionChange` fires for *any* change to its internal
  // selection — including the ordinary single-card/group clicks `onNodeClick`
  // below already handles via Application State, since the controlled `nodes`
  // prop re-syncs React Flow's internal `selected` flags on every render.
  // This ref scopes the accumulator update to only the span between an
  // actual pane drag starting (`onSelectionStart`) and ending
  // (`onSelectionEnd`), so a plain click elsewhere never clobbers or
  // populates the Group batch through this path.
  const isBoxSelectingRef = useRef(false);

  // CLIENT-083 (project owner, real-Obsidian testing + DevTools): double-
  // click-to-edit still reliably failed to enter Editing specifically when
  // landing on a card's actual rendered text (not its padding/background),
  // confirmed via element-inspector to be a plain, correctly-targeted,
  // pointer-events: all element — ruling out every CSS/exception theory
  // tried across CLIENT-054/067/076/078/081. The remaining, still-
  // unconfirmed but consistent explanation: cards have no `dragHandle`
  // restriction (unlike Groups, CLIENT-077) — a mousedown anywhere on a
  // card, including its rendered text, legitimately starts React Flow's own
  // node-drag tracking (`@xyflow/system`'s `XYDrag`), which — per CLIENT-079's
  // own confirmed trace through the same library — calls `nodrag()` on every
  // such mousedown, installing a capture-phase, document-wide `selectstart`
  // suppressor for the gesture's duration. Over a card's *padding* this is a
  // no-op (nothing selectable is under the pointer). Over real text, the
  // browser's own native text-selection machinery genuinely engages, and
  // suppressing `selectstart` mid-flight for that same pointer sequence
  // appears to also disrupt Chromium's own click/dblclick dispatch for that
  // specific gesture — never reproducible in jsdom, which has no real
  // text-selection/click-completion pipeline to exhibit this in the first
  // place. Rather than attempt a fifth variation on "make the native
  // dblclick more reliable" (four attempts already), this sidesteps the
  // native `dblclick` event for cards entirely: `onNodeClick` below already
  // fires reliably regardless of where on a card the click lands (confirmed
  // by the project owner — only entering Editing was broken, not selection),
  // so double-click-to-edit is instead detected manually from two `onNodeClick`
  // calls on the same card within this window — never depending on the
  // browser's own `dblclick` event, and therefore immune to whatever native
  // interaction breaks it specifically over text.
  const lastCardClickRef = useRef<{ id: string; time: number } | null>(null);
  const MANUAL_DOUBLE_CLICK_WINDOW_MS = 400;

  // CLIENT-235 (docs/client/Canvas.md, "Viewport & camera" -- project-owner
  // decision 2026-09-08, new feature request): "double-clicking a card while
  // the canvas is zoomed out ... should instead zoom the camera in and
  // center it on that card" rather than enter Editing, since CLIENT-083's
  // edit-mode entry only makes sense once the card is actually readable.
  // The task's own description left the exact trigger threshold as an open
  // decision -- 0.5 is chosen here because it's the point a Card's own
  // ASSUMED_CARD_WIDTH/HEIGHT (240x120) renders at 120x60 screen px or
  // smaller, i.e. small enough that its own text becomes genuinely hard to
  // read, not merely "a bit zoomed out". Below this, a double-click camera-
  // focuses (camera.ts's existing Review-focus tween, reused directly rather
  // than through `focusCard`'s `focusedCardId` plumbing -- that mechanism
  // dedupes on "did the target card id change", which would silently no-op
  // a second double-click-to-focus on the *same* card after a manual pan/
  // zoom away from it) instead of calling `enterCardEditMode`.
  const DOUBLE_CLICK_FOCUS_ZOOM_THRESHOLD = 0.5;

  // Copy/cut/paste clipboard (CLIENT-059, docs/client/Canvas.md, "Manual
  // creation and deletion": "Ctrl/Cmd+C copies the current card selection
  // (single or multi); Ctrl/Cmd+X cuts it ...; Ctrl/Cmd+V pastes a duplicate
  // of whatever was last copied/cut"). Deliberately a plain ref, not
  // Application State — it's in-memory-only UI state for this session (never
  // saved, never an undo/redo transaction of its own), matching the task's
  // "record ... in local/in-memory state" plan. Holds a snapshot of the
  // copied Card *objects* rather than just ids: every action in this file
  // replaces (never mutates in place) a Card object it changes, so a
  // previously captured reference stays exactly what it was at copy time
  // even if the original is edited or deleted afterward.
  const clipboardRef = useRef<Card[]>([]);

  // Right-click context menu, per target (CLIENT-046/CLIENT-191, docs/client/
  // Canvas.md, "Input bindings": "Right-clicking a Card, Edge, or Group ...
  // opens a dedicated context menu for that target ... Right-clicking a
  // target also selects it"). `screenPosition` is CSS pixels relative to the
  // container div (for placing the menu itself, ContextMenu.tsx); `target`
  // carries the specific empty-canvas/card/edge/group payload each of that
  // target's own menu items needs (ContextMenu.tsx's own `ContextMenuTarget`).
  // Declared ahead of the keyboard-shortcuts effect just below since its own
  // Escape handling (that effect's own `handleKeyDown`) reads this state.
  const [contextMenu, setContextMenu] = useState<{
    screenPosition: Position;
    target: ContextMenuTarget;
  } | null>(null);

  // Native-parity keyboard shortcuts (CLIENT-053/CLIENT-059, docs/client/
  // Canvas.md, "Input bindings": "Ctrl/Cmd+A selects every card" / "Shift+1
  // fits the whole Canvas in view; Shift+2 fits the current selection";
  // "Manual creation and deletion": "Ctrl/Cmd+C copies the current card
  // selection (single or multi); Ctrl/Cmd+X cuts it ...; Ctrl/Cmd+V pastes a
  // duplicate of whatever was last copied/cut"). Unlike undo/redo
  // (CLIENT-040), which live on the ItemView's Obsidian `Scope` because they
  // only ever touch the store, these need `fitView`/`clipboardRef` and
  // `cards`/`multiSelectedCardIds`/`selection` — state that lives only here,
  // inside the `ReactFlowProvider` — so they're wired as a plain
  // document-level keydown listener instead, the same document-scoped
  // mechanism this file's own `deleteKeyCode` (React Flow's built-in, below)
  // already relies on. `isEditableTarget` mirrors CanvasView.tsx's Cmd/Ctrl+Z
  // guard so none of these steal a keystroke from a Card's title/front/back
  // editor mid-edit. `event.code` (not `event.key`) is what identifies
  // Shift+1/Shift+2 — a held Shift changes a digit key's `.key` to its
  // shifted symbol (e.g. "!"), but leaves `.code` ("Digit1") alone.
  useEffect(() => {
    // "the current card selection (single or multi)", Canvas.md — the
    // multi-select batch when one is active (2+ shift-clicked/box-selected
    // cards, or even a single one mid-batch), otherwise the single Local
    // Context card selection. Never both: `onNodeClick` above always clears
    // `multiSelectedCardIds` on a plain (non-shift) click, so the two never
    // disagree about which card(s) the user means.
    function currentSelectedCardIds(): string[] {
      if (multiSelectedCardIds.size > 0) return [...multiSelectedCardIds];
      if (selection.context.type === "card") return [selection.context.id];
      return [];
    }
    function handleKeyDown(event: KeyboardEvent): void {
      // CLIENT-191 (docs/client/Canvas.md, "Right-clicking a Card, Edge, or
      // Group ... opens a dedicated context menu"; this task's own
      // acceptance: "Keyboard/Escape ... dismissal"). Runs ahead of
      // `isEditableTarget` below -- the Change Color submenu's own native
      // `<input type="color">` counts as an editable target, and Escape must
      // still dismiss the whole menu from inside it, the same way Escape
      // already dismisses a card's inline editor regardless of focus.
      if (event.key === "Escape" && contextMenu) {
        event.preventDefault();
        setContextMenu(null);
        return;
      }
      if (isEditableTarget(event)) return;
      const noOtherModifiers = !event.altKey;
      if (noOtherModifiers && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setMultiSelectedCardIds(new Set(cards.map((card) => card.id)));
        // CLIENT-229 (project-owner decision 2026-09-10): select-all joins
        // the same NoteNode accumulator the widened rubber-band/shift-click
        // gestures below populate.
        setMultiSelectedNoteIds(new Set(notes.map((note) => note.id)));
        return;
      }
      // Ctrl/Cmd+C: records the current selection's Card data for a later
      // paste (Canvas.md: "no visible side effect beyond making paste
      // available"). Never a Canvas mutation, so unlike X/V below it doesn't
      // need to check `locked` — "the user can still ... inspect" while
      // locked, and copying is read-only. A no-op (including leaving any
      // earlier clipboard contents untouched) with nothing selected.
      if (noOtherModifiers && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
        const ids = currentSelectedCardIds();
        if (ids.length === 0) return;
        event.preventDefault();
        clipboardRef.current = cards.filter((card) => ids.includes(card.id));
        return;
      }
      // Ctrl/Cmd+X: copy, then delete via the same per-card `deleteCard`
      // integrity cascade the Delete/Backspace key already uses
      // (`onNodesDelete` below) — not a new deletion path. A mutation, so
      // blocked outright while `locked`, same as every other mutating
      // shortcut/gesture in this file.
      if (noOtherModifiers && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "x") {
        if (locked) return;
        const ids = currentSelectedCardIds();
        if (ids.length === 0) return;
        event.preventDefault();
        clipboardRef.current = cards.filter((card) => ids.includes(card.id));
        for (const id of ids) deleteCard(store, id);
        setMultiSelectedCardIds(new Set());
        return;
      }
      // Ctrl/Cmd+V: pastes a duplicate of whatever's currently on the
      // clipboard (`pasteCards`, state/actions.ts — fresh ids, offset
      // position, one undo transaction). "selecting the new cards" (Canvas.md)
      // mirrors how the selection got there in the first place: a single
      // duplicate becomes the ordinary single Local Context selection (its
      // own floating toolbar), 2+ become the multi-select batch (the Group
      // action's toolbar) — the same split `onNodeClick` above already makes
      // between a plain click and a shift-click.
      if (noOtherModifiers && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v") {
        if (locked) return;
        if (clipboardRef.current.length === 0) return;
        event.preventDefault();
        const newCardIds = pasteCards(store, clipboardRef.current);
        if (newCardIds.length === 1) {
          setMultiSelectedCardIds(new Set());
          selectCard(store, newCardIds[0]!);
        } else if (newCardIds.length > 1) {
          clearSelection(store);
          setMultiSelectedCardIds(new Set(newCardIds));
        }
        return;
      }
      if (noOtherModifiers && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === "Digit1") {
        event.preventDefault();
        void fitView();
        return;
      }
      if (noOtherModifiers && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === "Digit2") {
        event.preventDefault();
        // "fits the current selection" reads React Flow's own live
        // `selected` flag (`cardsToFlowNodes`/`groupsToFlowNodes` above,
        // driven by either the single Local Context selection or the
        // multi-select batch) rather than re-deriving it from
        // `multiSelectedCardIds` alone, so a lone Local-Context-selected
        // card (no multi-select batch active) is still "the current
        // selection" here. Nothing selected fits the whole Canvas instead
        // of no-oping, matching this task's own "pick one and cover it with
        // a test" acceptance note.
        const selectedNodeIds = getNodes()
          .filter((node) => node.selected)
          .map((node) => ({ id: node.id }));
        void fitView(selectedNodeIds.length > 0 ? { nodes: selectedNodeIds } : undefined);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [cards, notes, contextMenu, fitView, getNodes, locked, multiSelectedCardIds, selection, store]);

  // If a generation starts while the menu happens to be open, close it
  // outright rather than merely hiding it -- otherwise it would reappear at
  // its stale click position the moment the lock lifts.
  useEffect(() => {
    if (locked) setContextMenu(null);
  }, [locked]);

  // Live-testing report 2026-09-07: opening a Marble Modal (Add Source,
  // Improve Map) while the context menu happened to be open left the menu
  // mounted underneath the modal's own translucent scrim, showing through
  // it -- the two are separate systems with no other bridge between them
  // (modalEvents.ts's own comment). Same fix shape as the `locked` effect
  // above, just triggered by a DOM event instead of a state change.
  useEffect(() => onMarbleModalOpened(() => setContextMenu(null)), []);

  // Which Cards/Edges/Groups actually differ from the Real Canvas, so only
  // *those* render as "pending" (Canvas.md: "changed objects are
  // highlighted... marked as pending", not the whole Pending Canvas
  // wholesale — most of it is usually an untouched copy of Real).
  const pendingChanges = useMemo(
    () => (pending.active && pending.canvas ? computePendingChanges(pending.canvas, realCanvas) : EMPTY_PENDING_CHANGES),
    [pending.active, pending.canvas, realCanvas],
  );

  // React Flow's controlled `viewport`/`nodes`/`edges` props are compared by
  // reference; memoizing them so identity is stable unless the underlying
  // Application State actually changed avoids feeding a fresh object back
  // into React Flow every render (which otherwise reads as an external
  // viewport change on every render and loops forever).
  //
  // Group nodes are placed before card nodes so cards paint on top of their
  // group's background (`docs/client/Canvas.md`, groups "contain their
  // cards visually") without needing React Flow's `parentId` nesting, which
  // would require re-expressing each Card's absolute Position relative to
  // its group.
  const flowNodes = useMemo(() => {
    // CLIENT-238: same `multiSelectedNoteIds` overlay pattern as `noteNodes`
    // below, off the separate `multiSelectedGroupIds` accumulator.
    // CLIENT-247 (2+ marquee-selected Groups can now be merged into one):
    // once the batch reaches 2+, `data.multiSelected` suppresses each
    // Group's own individual toolbar (GroupNode.tsx) the same way Card's
    // CLIENT-118 flag does -- the new "Merge groups" batch toolbar below
    // takes over instead, matching the multi-card toolbar's own "batch
    // toolbar replaces N individual toolbars" precedent.
    const isMultiGroupSelection = multiSelectedGroupIds.size >= 2;
    const groupNodes: Node[] = groupsToFlowNodes(
      groups,
      selection,
      locked,
      pendingChanges.groupIds,
      onAskAi,
    ).map((node) =>
      multiSelectedGroupIds.has(node.id)
        ? { ...node, selected: true, data: { ...node.data, multiSelected: isMultiGroupSelection } }
        : node,
    );
    // Layered on top of the single-context `selected` flag `cardsToFlowNodes`
    // already computes — a card can be visually selected via either
    // mechanism at once (e.g. shift-clicked into the Group batch while a
    // different card is still the Local Context selection). `selected: true`
    // keeps every one of these cards showing its usual Selected-state
    // highlight border. `data.multiSelected` (CLIENT-118, CardNode.tsx) is
    // the separate flag that stops each of them from *also* rendering its
    // own full CardToolbar — but only once the batch actually reaches 2+
    // (docs/client/Canvas.md: "A multi-card selection (rubber-band or
    // shift-click, 2+ cards) gets the same kind of floating toolbar" —
    // offered instead by the Group toolbar below, itself gated on the same
    // 2+ threshold). A single shift-clicked card (batch size 1, before a
    // second card joins it) isn't a multi-card selection yet and keeps its
    // own ordinary CardToolbar, same as before this task.
    const isMultiSelection = multiSelectedCardIds.size >= 2;
    const cardNodes: Node[] = cardsToFlowNodes(
      cards,
      selection,
      locked,
      pendingChanges.cardIds,
      onAskAi,
    ).map((node) =>
      multiSelectedCardIds.has(node.id)
        ? {
            ...node,
            selected: true,
            data: {
              ...node.data,
              multiSelected: isMultiSelection,
            },
          }
        : node,
    );
    // CLIENT-190: NoteNode is not AI-writable (docs/data-model/NoteNode.md,
    // "Not AI-writable" -- placement is manual-only), so unlike cards/groups
    // there is no `pendingChanges.noteIds`/Pending-canvas concept to thread
    // through here -- `notesToFlowNodes` only ever needs the Real Canvas's
    // own `notes` (identical whether or not a generation is active, since
    // `activeCanvas` above already resolves to Pending's clone when one
    // exists, and Pending never carries a different `notes` array).
    // CLIENT-229: same `multiSelectedCardIds` overlay as `cardNodes` above,
    // off the separate `multiSelectedNoteIds` accumulator -- a NoteNode has
    // no Group/Review batch action to gate a `multiSelected`-suppression
    // flag on (`multiSelectedNoteIds`'s own comment), so unlike `cardNodes`
    // this never touches `data`, only the plain `selected` flag.
    const noteNodes: Node[] = notesToFlowNodes(notes, selection, locked, onAskAi).map((node) =>
      multiSelectedNoteIds.has(node.id) ? { ...node, selected: true } : node,
    );
    const allNodes = [...groupNodes, ...cardNodes, ...noteNodes];
    // CLIENT-192: an active Alt-drag renders one extra, store-uncommitted
    // preview node for the duplicate that's about to be created -- built
    // via the exact same groupsToFlowNodes/cardsToFlowNodes projection as
    // every real node above so it looks identical, but never selectable/
    // draggable itself (it isn't a real Canvas object yet; the live drag
    // gesture stays bound to the *original* node, per `altDragPreview`'s
    // own comment above).
    const previewNodes: Node[] =
      altDragPreview?.kind === "card"
        ? cardsToFlowNodes([altDragPreview.card], selection, locked, undefined, onAskAi).map((node) => ({
            ...node,
            selected: false,
            selectable: false,
            draggable: false,
          }))
        : altDragPreview?.kind === "group"
          ? groupsToFlowNodes([altDragPreview.group], selection, locked, undefined, onAskAi).map((node) => ({
              ...node,
              selected: false,
              selectable: false,
              draggable: false,
            }))
          : [];
    const nodesWithPreview = previewNodes.length > 0 ? [...allNodes, ...previewNodes] : allNodes;
    // CLIENT-161: overlays the in-progress position/size a live drag or
    // resize gesture has reached so far (see this component's own
    // `liveNodeOverrides` comment above) -- a no-op map lookup for every
    // node not currently mid-gesture.
    if (liveNodeOverrides.size === 0) return nodesWithPreview;
    return nodesWithPreview.map((node) => {
      const override = liveNodeOverrides.get(node.id);
      if (!override) return node;
      return {
        ...withLiveEntityPosition(node, override),
        position: override.position ?? node.position,
        ...(override.width !== undefined ? { width: override.width } : {}),
        ...(override.height !== undefined ? { height: override.height } : {}),
        // CLIENT-167: keep `measured` (canvasAdapter.ts's own comment on
        // why it exists) in lockstep with a live resize's own width/height
        // override -- left stale here, an edge attached to the resizing
        // node would keep computing its terminus against the *pre-resize*
        // handleBounds for the gesture's duration, only correcting once the
        // resize ends and canvasAdapter.ts's own next `measured` catches up.
        ...(override.width !== undefined || override.height !== undefined
          ? { measured: { width: override.width ?? node.width, height: override.height ?? node.height } }
          : {}),
      };
    });
  }, [
    groups,
    cards,
    notes,
    selection,
    locked,
    pendingChanges,
    multiSelectedCardIds,
    multiSelectedNoteIds,
    multiSelectedGroupIds,
    onAskAi,
    liveNodeOverrides,
    altDragPreview,
  ]);
  const flowEdges = useMemo(
    () => edgesToFlowEdges(edges, pendingChanges.edgeIds, selection, locked, onAskAi, cards, notes),
    [edges, pendingChanges, selection, locked, onAskAi, cards, notes],
  );
  const flowViewport = useMemo(
    () => toFlowViewport(viewport),
    [viewport.zoom, viewport.pan.x, viewport.pan.y],
  );

  // Group toolbar anchor (CLIENT-052, docs/client/Canvas.md, "Selection":
  // the multi-select floating toolbar is "anchored to the on-screen
  // bounding box of the current selection", tracking pan/zoom, and "must
  // never overlap an unrelated fixed-position control (e.g. Start
  // Review)") -- replaces the previous hardcoded `{top:48,left:8}`, which
  // was pixel-identical to StartReviewButton.tsx's own fixed position.
  const groupToolbarPosition = useMemo(
    () => computeSelectionToolbarPosition(cards, multiSelectedCardIds, viewport),
    [cards, multiSelectedCardIds, viewport],
  );

  // CLIENT-247 (docs/client/Canvas.md, "Groups" -- project-owner decision
  // 2026-09-11, new feature request: merge 2+ marquee-selected Groups into
  // one): the Group counterpart of `groupToolbarPosition` above, anchoring
  // the "Merge groups" batch toolbar to the bounding box of the currently
  // multi-selected Groups (`multiSelectedGroupIds`, CLIENT-238).
  const mergeGroupsToolbarPosition = useMemo(
    () => computeGroupSelectionToolbarPosition(groups, multiSelectedGroupIds, viewport),
    [groups, multiSelectedGroupIds, viewport],
  );

  // CLIENT-118/multi-select review toggle (project-owner decision
  // 2026-07-25): "Disable Review" only once every card in the batch is
  // already review-enabled, mirroring a single Card's own Enable/Disable
  // Review label -- otherwise "Enable Review", the more useful default for
  // a mixed or all-off batch (it turns every not-yet-enabled card on, not
  // just a token first one).
  const multiSelectionAllReviewEnabled = useMemo(
    () =>
      multiSelectedCardIds.size > 0 &&
      [...multiSelectedCardIds].every((id) => cards.find((c) => c.id === id)?.reviewEnabled),
    [cards, multiSelectedCardIds],
  );

  // Container size for centering a camera focus (camera.ts). Tracked via
  // ResizeObserver rather than read once, since an Obsidian pane can resize
  // after mount; kept in a ref (not state) because it's only read at the
  // moment a focus animation starts, not something the render output uses.
  const containerRef = useRef<HTMLDivElement>(null);
  const containerSizeRef = useRef({ width: 0, height: 0 });
  // CLIENT-100 (SelectionToolbarPortal.tsx): the actual DOM node every
  // SelectionToolbar consumer portals into, a plain sibling of `<ReactFlow>`
  // below (same escape-hatch level as this component's own `contextMenu`/
  // multi-select Group button) so it flattens into one shared stacking
  // context with AppLayout.tsx's Chat/Sources panels and overlay buttons,
  // instead of being trapped inside `.react-flow__viewport`'s own transform-
  // created one. State (not a plain ref) because `SelectionToolbar.tsx`
  // needs to re-render once this mounts -- a ref write alone wouldn't
  // trigger that.
  const [toolbarPortalNode, setToolbarPortalNode] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        containerSizeRef.current = { width: entry.contentRect.width, height: entry.contentRect.height };
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Camera focus (docs/client/Canvas.md, "Viewport & camera": "Review:
  // focus(cardId) -> Canvas: smooth pan + zoom + optional highlight ...
  // Review decides *where*; the Canvas decides *how*."). `focusCard`
  // (state/actions.ts) only records *which* card to focus — the "where";
  // this effect is the "how", turning a `focusedCardId` change into an
  // animated pan/zoom (camera.ts). `hasHandledInitialFocus` skips the very
  // first run so restoring a persisted `focusedCardId` on load snaps
  // straight to it, like the rest of the loaded viewport, instead of
  // animating away from it the instant the Canvas mounts.
  const lastHandledFocusedCardId = useRef<string | undefined>(undefined);
  const hasHandledInitialFocus = useRef(false);
  useEffect(() => {
    // CLIENT-237 (live-testing report: the restored camera position doesn't
    // stick after a reload -- lands somewhere else entirely): Canvas.tsx
    // mounts and runs this effect once against the store's placeholder
    // initial state (no Canvas loaded yet, `viewport` has no
    // `focusedCardId`) before `loadCanvasIntoStore`'s async fetch resolves
    // -- "skip the first run" used to treat THAT premature run as the
    // baseline, so the later render where the real persisted
    // `focusedCardId` actually arrives looked like a brand-new focus
    // change, animating the camera away from the just-restored pan/zoom
    // onto whichever card the file's (often stale, left over from a much
    // earlier review session) `focusedCardId` pointed to. Waiting for
    // `realCanvas` itself (null until `loadCanvasIntoStore` resolves)
    // rather than "the first render, whichever one that is" fixes the race
    // at its source.
    if (!realCanvas) return;
    const focusedCardId = viewport.focusedCardId;
    if (!hasHandledInitialFocus.current) {
      hasHandledInitialFocus.current = true;
      lastHandledFocusedCardId.current = focusedCardId;
      return;
    }
    if (focusedCardId && focusedCardId !== lastHandledFocusedCardId.current) {
      const card = cards.find((c) => c.id === focusedCardId);
      if (card) {
        animateViewportTo(store, computeFocusTarget(card, containerSizeRef.current));
      }
    }
    lastHandledFocusedCardId.current = focusedCardId;
  }, [viewport.focusedCardId, cards, store, realCanvas]);

  return (
    <SelectionToolbarPortalContext.Provider value={toolbarPortalNode}>
    <div ref={containerRef} style={{ width: "100%", height: "100%", position: "relative" }}>
      <ReactFlow
        nodes={flowNodes}
        // CLIENT-161 (see `liveNodeOverrides`'s own comment above): the one
        // channel React Flow's own live per-frame drag/resize update
        // actually flows through -- required for that update to ever reach
        // the screen at all, per the library's own `error015`. Only
        // `position`/`dimensions` changes are handled; `select`/`remove`/
        // `add`/`replace` changes are deliberately ignored here -- selection
        // and deletion already flow through their own existing, unrelated
        // handlers (`onNodeClick`, `onNodesDelete`) below, and this must not
        // duplicate or race either.
        //
        // A `position` change's `dragging` flag is `false` only at the very
        // end of a genuine move-drag; a top/left-handle *resize* also emits
        // its own `position` change alongside the `dimensions` one (to keep
        // the opposite corner fixed), with `dragging` left `undefined`, not
        // `true` -- project-owner decision 2026-07-25 (live testing): only
        // reacting to `dragging === true` missed that case entirely, so
        // resizing from the top/left edge grew the card in the wrong visual
        // direction (the width/height echo landed live, the accompanying
        // position shift didn't, until the final commit corrected it).
        // Treating anything other than the explicit end signal
        // (`dragging === false`) as "still live" covers both gestures.
        onNodesChange={(changes: NodeChange[]) => {
          // Alignment/snap guides (project-owner request 2026-12-09):
          // collected during the loop below (never altering its own
          // existing logic), applied as a uniform correction *after* it --
          // `touchedIds` are excluded as snap targets (an object never
          // snaps to itself or to whatever's cascading along with it, e.g.
          // a dragged Group's own members), `draggedBoxesById` is this
          // frame's actual moving geometry (one box per *primary* drag --
          // a Group's cascaded member Cards don't get their own entry, the
          // Group's own box already represents the whole rigid unit, same
          // as `computeGroupSelectionToolbarPosition`'s existing treatment
          // of a Group's bounds as independent from its members).
          const touchedIds = new Set<string>();
          const draggedBoxesById = new Map<string, AlignmentBox>();
          let computedGuides: readonly GuideLine[] = [];
          // A top/left-handle *resize* also emits a "position" change this
          // same frame (this file's own CLIENT-161 comment above) -- without
          // this, alignment/snap guides (which key off any live "position"
          // change, move or resize alike) would also try to snap-align a
          // resize gesture, which is out of scope for now (docs/client/
          // Canvas.md, "Alignment/snap guides": "scoped to moving an object
          // for now"). Pre-scanned so the position branch below can check it
          // regardless of which change type happens to come first in this
          // frame's array.
          const resizingIds = new Set<string>();
          for (const c of changes) {
            if (c.type === "dimensions" && c.resizing === true) resizingIds.add(c.id);
          }
          setLiveNodeOverrides((prev) => {
            let next: Map<string, { position?: Position; width?: number; height?: number }> | null = null;
            for (const change of changes) {
              if (change.type === "position" && change.dragging !== false && change.position) {
                // CLIENT-193: applied to the raw per-frame position *before*
                // the CLIENT-192 Alt-drag id redirect just below, using the
                // moved node's own id (`change.id` is always the real node
                // React Flow is dragging -- the *original's* id even mid an
                // Alt-drag, since the duplicate isn't a real draggable node)
                // to look up its start/lock state -- this is "the library's
                // own per-frame gesture handling," never a post-hoc snap
                // (docs/client/Canvas.md), and composes with Alt-drag for
                // free: an Alt+Shift-drag constrains the axis the *preview*
                // renders along, satisfying this task's own "Alt+Shift+drag
                // should duplicate AND constrain."
                const axisDrag = axisDragRef.current;
                const startPosition = axisDrag?.starts.get(change.id);
                let effectivePosition = change.position;
                if (axisDrag && startPosition) {
                  axisDrag.axis = computeShiftAxisLock(
                    startPosition,
                    change.position,
                    axisDrag.axis,
                    shiftHeldRef.current,
                    NODE_DRAG_CLICK_THRESHOLD_PX,
                  );
                  effectivePosition = applyAxisLock(change.position, startPosition, axisDrag.axis);
                }
                // CLIENT-192 (see `altDragPreview`'s own comment above): a
                // `position` change reported for the *original* node during
                // an active Alt-drag is redirected to the preview
                // duplicate's own live-override entry instead -- the
                // original's id never gets an entry written for it here, so
                // it visually stays put while the preview node (added to
                // `flowNodes` above) tracks the gesture in its place.
                const altDrag = altDragRef.current;
                const overrideId = altDrag && change.id === altDrag.originalId ? altDrag.duplicateId : change.id;
                next ??= new Map(prev);
                next.set(overrideId, { ...next.get(overrideId), position: effectivePosition });
                // Alignment/snap guides are move-only for now (this file's
                // own `resizingIds` comment above) -- a resize's own
                // *position* companion change (top/left-handle) still needs
                // its position written into `next` just above, but must not
                // feed alignment-snap's "what's being dragged" bookkeeping.
                if (!resizingIds.has(change.id)) {
                  touchedIds.add(overrideId);
                  // Size resolved via the *original* id (`change.id`), which
                  // always exists in the canonical arrays, even for an
                  // Alt-drag preview duplicate (`overrideId`) that doesn't
                  // exist as a real Card/Group/NoteNode yet.
                  const draggedAsCard = cards.find((c) => c.id === change.id);
                  const draggedAsGroup = groups.find((g) => g.id === change.id);
                  const draggedAsNote = notes.find((n) => n.id === change.id);
                  const draggedSize = draggedAsGroup
                    ? draggedAsGroup.size
                    : draggedAsNote
                      ? resolveCardFootprint(draggedAsNote.size)
                      : resolveCardFootprint(draggedAsCard?.size);
                  if (draggedAsCard || draggedAsGroup || draggedAsNote) {
                    draggedBoxesById.set(overrideId, { id: overrideId, position: effectivePosition, size: draggedSize });
                  }
                }
                // Live-testing report (2026-09-08): a Group's member Cards
                // "teleported" to their new spot only once the drag ended
                // instead of following the Group live -- `moveGroupWithMembers`
                // (onNodeDragStop below) is the only place that ever moved
                // them, and it only runs once, at drop. React Flow has no
                // `parentId` nesting between a Group and its members
                // (Canvas.tsx's own CLIENT-050 comment above), so nothing
                // else was ever going to carry them along frame-by-frame --
                // this mirrors that same commit's own math (start position
                // plus total pointer delta) as a live per-frame preview here
                // instead, using each member Card's own stored position
                // (never itself part of this single-node Group drag's
                // `axisDragRef.current.starts`) as its individual baseline.
                const draggedGroup = groups.find((candidate) => candidate.id === change.id);
                if (draggedGroup) {
                  const groupStart = axisDragRef.current?.starts.get(change.id);
                  if (groupStart) {
                    const dx = effectivePosition.x - groupStart.x;
                    const dy = effectivePosition.y - groupStart.y;
                    for (const cardId of draggedGroup.cardIds) {
                      const card = cards.find((candidate) => candidate.id === cardId);
                      if (!card) continue;
                      touchedIds.add(cardId);
                      next.set(cardId, {
                        ...next.get(cardId),
                        position: { x: card.position.x + dx, y: card.position.y + dy },
                      });
                    }
                  }
                }
              } else if (change.type === "position" && change.dragging === false) {
                const altDrag = altDragRef.current;
                const overrideId = altDrag && change.id === altDrag.originalId ? altDrag.duplicateId : change.id;
                if (prev.has(overrideId)) {
                  next ??= new Map(prev);
                  next.delete(overrideId);
                }
                const draggedGroup = groups.find((candidate) => candidate.id === change.id);
                if (draggedGroup) {
                  next ??= new Map(prev);
                  for (const cardId of draggedGroup.cardIds) next.delete(cardId);
                }
              } else if (change.type === "dimensions" && change.resizing === true && change.dimensions) {
                next ??= new Map(prev);
                next.set(change.id, {
                  ...next.get(change.id),
                  width: change.dimensions.width,
                  height: change.dimensions.height,
                });
              } else if (change.type === "dimensions" && change.resizing === false) {
                if (prev.has(change.id)) {
                  next ??= new Map(prev);
                  next.delete(change.id);
                }
              }
            }
            if (next && draggedBoxesById.size > 0) {
              const draggedBoxes = [...draggedBoxesById.values()];
              const minX = Math.min(...draggedBoxes.map((b) => b.position.x));
              const minY = Math.min(...draggedBoxes.map((b) => b.position.y));
              const maxX = Math.max(...draggedBoxes.map((b) => b.position.x + b.size.width));
              const maxY = Math.max(...draggedBoxes.map((b) => b.position.y + b.size.height));
              const unionBox: AlignmentBox = {
                id: "__dragged-selection-union__",
                position: { x: minX, y: minY },
                size: { width: maxX - minX, height: maxY - minY },
              };
              const others: AlignmentBox[] = [
                ...cards.filter((c) => !touchedIds.has(c.id)).map((c) => ({ id: c.id, position: c.position, size: resolveCardFootprint(c.size) })),
                ...groups.filter((g) => !touchedIds.has(g.id)).map((g) => ({ id: g.id, position: g.position, size: g.size })),
                ...notes.filter((n) => !touchedIds.has(n.id)).map((n) => ({ id: n.id, position: n.position, size: resolveCardFootprint(n.size) })),
              ];
              const snap = computeAlignmentSnap({
                dragged: unionBox,
                others,
                thresholdFlowUnits: ALIGNMENT_SNAP_THRESHOLD_PX / viewport.zoom,
              });
              if (snap.delta.x !== 0 || snap.delta.y !== 0) {
                for (const id of touchedIds) {
                  const entry = next.get(id);
                  if (entry?.position) {
                    next.set(id, { ...entry, position: { x: entry.position.x + snap.delta.x, y: entry.position.y + snap.delta.y } });
                  }
                }
              }
              lastAlignmentDeltaRef.current = snap.delta;
              computedGuides = snap.guides;
            }
            return next ?? prev;
          });
          setAlignmentGuideLines(computedGuides);
        }}
        edges={flowEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        viewport={flowViewport}
        onViewportChange={(nextViewport) => {
          const current = store.getState().viewport;
          // React Flow echoes the controlled `viewport` prop back through
          // this callback whenever it re-syncs its internal d3-zoom
          // transform to a prop change — including a change this app itself
          // just wrote (e.g. each frame of camera.ts's focus animation).
          // Re-writing an unchanged viewport isn't just wasted work: it
          // clobbers the object reference camera.ts's tween compares
          // against to detect a real interruption, so a numerically no-op
          // echo must not turn into a store write.
          if (
            current.zoom === nextViewport.zoom &&
            current.pan.x === nextViewport.x &&
            current.pan.y === nextViewport.y
          ) {
            return;
          }
          setViewport(store, fromFlowViewport(nextViewport, current));
        }}
        // Both card and group nodes flow through the same `nodes` array
        // (canvasAdapter.ts), so this dispatches on `node.type` to land each
        // click in its own selection context (docs/client/Canvas.md,
        // "Selection": "One selection context at a time: card, edge, or
        // group.") rather than always recording a card selection.
        // Shift-click on a Card toggles it into/out of the Group batch above
        // instead of touching the single Local Context selection — every
        // other click (plain, or on a group) clears the batch and falls
        // back to the normal single-select behavior.
        onNodeClick={(event, node: Node) => {
          setContextMenu(null);
          if (event.shiftKey && node.type === "card") {
            setMultiSelectedCardIds((current) => {
              const next = new Set(current);
              if (next.has(node.id)) next.delete(node.id);
              else next.add(node.id);
              return next;
            });
            return;
          }
          // CLIENT-229 (project-owner decision 2026-09-10): the NoteNode
          // counterpart of the Card shift-click toggle just above, into the
          // separate `multiSelectedNoteIds` accumulator.
          if (event.shiftKey && node.type === "note") {
            setMultiSelectedNoteIds((current) => {
              const next = new Set(current);
              if (next.has(node.id)) next.delete(node.id);
              else next.add(node.id);
              return next;
            });
            return;
          }
          // CLIENT-068: only replace the batch when it actually held
          // something — `new Set()` is a fresh reference even when the
          // current batch is already empty (the common case: an ordinary,
          // non-shift single-card click), and that fresh-but-equal reference
          // was invalidating `flowNodes`' memo (Canvas.tsx above) on every
          // plain click, forcing every Card node's data object to be
          // recreated for no observable reason — one of the render-thrash
          // contributors this task's own description named.
          setMultiSelectedCardIds((current) => (current.size === 0 ? current : new Set()));
          setMultiSelectedNoteIds((current) => (current.size === 0 ? current : new Set()));
          // CLIENT-238: a Group never joins this batch via shift-click (its
          // own accumulator's comment above), but an ordinary click still
          // needs to clear it here for the same CLIENT-068 reason the two
          // batches above do -- otherwise a rubber-band-selected Group would
          // stay stuck rendering as selected after the user clicks past it
          // onto something else.
          setMultiSelectedGroupIds((current) => (current.size === 0 ? current : new Set()));
          if (node.type === "group") {
            // A double-click sequence can't span a Group in between (one
            // selection context at a time) — clearing this keeps a stray
            // Group click from later being misread as the second half of a
            // card double-click.
            lastCardClickRef.current = null;
            selectGroup(store, node.id);
            return;
          }
          // CLIENT-208: a NoteNode now has an Editing state of its own
          // (docs/data-model/NoteNode.md, "Editing", superseding CLIENT-190's
          // original "no Editing state at all" note) -- selects, then runs
          // through the exact same manual double-click detection below as a
          // Card, just landing on `enterNoteEditMode` instead of
          // `enterCardEditMode`.
          if (node.type === "note") {
            selectNote(store, node.id);
            if (!locked) {
              const now = Date.now();
              const last = lastCardClickRef.current;
              if (last && last.id === node.id && now - last.time <= MANUAL_DOUBLE_CLICK_WINDOW_MS) {
                lastCardClickRef.current = null;
                // CLIENT-235: same zoom-focus-instead-of-edit threshold as
                // the Card path below -- a NoteNode has the identical
                // id/position/size shape `computeFocusTarget` needs
                // (camera.ts's own `FocusableEntity`).
                if (viewport.zoom < DOUBLE_CLICK_FOCUS_ZOOM_THRESHOLD) {
                  const note = notes.find((n) => n.id === node.id);
                  if (note) animateViewportTo(store, computeFocusTarget(note, containerSizeRef.current));
                } else {
                  enterNoteEditMode(store, node.id);
                }
              } else {
                lastCardClickRef.current = { id: node.id, time: now };
              }
            }
            return;
          }
          selectCard(store, node.id);

          // CLIENT-083: manual double-click detection, entirely independent
          // of the native `dblclick` event — see this file's own
          // `lastCardClickRef` comment for the full reasoning (React Flow's
          // own click/drag disambiguation breaks specifically when the
          // mousedown lands on a card's actual rendered text, not its
          // padding, and four prior attempts at fixing the native path
          // haven't held up in real use). `onNodeClick` itself was confirmed
          // reliable everywhere on a card, text included — this only
          // consumes that already-working signal.
          if (!locked) {
            const now = Date.now();
            const last = lastCardClickRef.current;
            if (last && last.id === node.id && now - last.time <= MANUAL_DOUBLE_CLICK_WINDOW_MS) {
              lastCardClickRef.current = null;
              // CLIENT-235: zoomed out far enough that Editing wouldn't be
              // usable anyway -- focus the camera on this card instead.
              if (viewport.zoom < DOUBLE_CLICK_FOCUS_ZOOM_THRESHOLD) {
                const card = cards.find((c) => c.id === node.id);
                if (card) animateViewportTo(store, computeFocusTarget(card, containerSizeRef.current));
              } else {
                enterCardEditMode(store, node.id);
              }
            } else {
              lastCardClickRef.current = { id: node.id, time: now };
            }
          }
        }}
        // Entering Editing is a mutation-in-waiting (docs/client/Canvas.md,
        // "Editing lock during generation"), so it's blocked outright while
        // locked — `cardsToFlowNodes` also marks locked Card nodes
        // `draggable: false`, but double-click has no analogous React Flow
        // prop to gate on, so the check lives here. Kept alongside the
        // manual `lastCardClickRef` detection above (CLIENT-083) rather than
        // replaced by it — harmless if both fire for the same gesture
        // (`enterCardEditMode` is idempotent), and this still reliably
        // covers a double-click landing on a card's padding.
        onNodeDoubleClick={(_event, node: Node) => {
          if (locked) return;
          // CLIENT-208: a NoteNode now also has an Editing state (see
          // `onNodeClick`'s identical addition above) -- Group is still the
          // only node type excluded here.
          if (node.type === "card") {
            // CLIENT-235: same zoom-focus-instead-of-edit threshold as the
            // manual double-click path above (`lastCardClickRef`'s own
            // comment) -- this native-`dblclick` fallback only ever covers a
            // double-click landing on a card's padding, but the same "not
            // usably readable at this zoom" reasoning applies either way.
            if (viewport.zoom < DOUBLE_CLICK_FOCUS_ZOOM_THRESHOLD) {
              const card = cards.find((c) => c.id === node.id);
              if (card) animateViewportTo(store, computeFocusTarget(card, containerSizeRef.current));
            } else {
              enterCardEditMode(store, node.id);
            }
          } else if (node.type === "note") {
            // CLIENT-235: same zoom-focus-instead-of-edit threshold as the
            // Card branch above -- this native-`dblclick` fallback only ever
            // covers a double-click landing on a note's padding.
            if (viewport.zoom < DOUBLE_CLICK_FOCUS_ZOOM_THRESHOLD) {
              const note = notes.find((n) => n.id === node.id);
              if (note) animateViewportTo(store, computeFocusTarget(note, containerSizeRef.current));
              return;
            }
            enterNoteEditMode(store, node.id);
          }
        }}
        // Group nodes are `draggable: false` (canvasAdapter.ts), so this only
        // ever fires for card nodes — manual move (docs/client/Canvas.md,
        // "Client-side integrity"). Saving the result is a separate concern
        // (`saveCanvasFromStore`, triggered by autosave/CLIENT-015 or an
        // explicit save action), not this handler's job. `locked` Cards are
        // already `draggable: false` (canvasAdapter.ts), so React Flow
        // itself won't fire a drag in the first place; this guard is
        // defense-in-depth against relying on that alone.
        //
        // CLIENT-051 (docs/client/Canvas.md, "Input bindings": "dragging any
        // one of the currently-selected cards moves the entire selection
        // together ... as one undo transaction"): React Flow's third
        // callback argument is every node that moved together in this drag,
        // not just the one under the pointer (`node`, the second argument) —
        // with 2+ cards selected it's the whole selection; with none
        // selected it's just `node` itself. Persisting all of them through
        // one `moveCards` call keeps this a single undo transaction either
        // way, instead of only ever saving the dragged card and letting the
        // rest of the selection snap back on the next render.
        //
        // CLIENT-050 (docs/client/Canvas.md, "Groups": "dragging the group's
        // body ... moves the group and all its current member cards
        // together, as a single undo transaction"): a Group node is never
        // part of a multi-card selection (Groups aren't selectable alongside
        // Cards, docs/client/Canvas.md "Selection": "one context at a
        // time"), so dragging one is always its own single-node drag —
        // `moveGroupWithMembers` reads the Group's current `cardIds`
        // straight off the store rather than relying on `nodes`, since the
        // member Cards' own React Flow nodes don't move together with the
        // Group node during the drag (no `parentId` nesting, canvasAdapter.ts).
        //
        // CLIENT-192 (docs/client/Canvas.md, "Manual creation and
        // deletion": "holding Alt while starting a drag on a card (or a
        // group's border/label) duplicates it and drags the copy, leaving
        // the original in place"). Mints the preview's `duplicateId` up
        // front and points `altDragRef`/`altDragPreview` at it (see their
        // own comments above) so the rest of the gesture -- `onNodesChange`
        // echoing live positions, `onNodeDragStop` below committing the
        // final one -- can treat the duplicate exactly like any other
        // dragged node, with zero second drag implementation. Deliberately
        // scoped to a genuine single-Card drag or a Group's own
        // (never-multi-selectable) drag: an Alt-drag starting from inside a
        // 2+ multi-card selection falls back to an ordinary, non-duplicating
        // move instead of guessing whether native Canvas would duplicate
        // the whole batch (this task's own description only ever says "a
        // card", singular, or "a group") -- flagged in progress.txt for a
        // human to confirm live.
        onNodeDragStart={(event, node: Node, nodes: Node[]) => {
          altDragRef.current = null;
          setAltDragPreview(null);
          // CLIENT-193: captures every moving node's own pre-drag position
          // up front -- `nodes` is already "every node moved together in
          // this drag" (CLIENT-051/CLIENT-050's own comments below), so this
          // covers a single Card, a multi-card selection, and a lone Group
          // node alike with the same map. `axis: null` starts each fresh
          // gesture unlocked; `onNodesChange`/`onNodeDragStop` below resolve
          // it lazily the first time Shift is held and enough displacement
          // has accumulated (`computeShiftAxisLock`, canvasAdapter.ts).
          axisDragRef.current = locked ? null : { starts: new Map(nodes.map((n) => [n.id, n.position])), axis: null };
          if (locked || !event.altKey) return;
          if (node.type === "group") {
            const group = groups.find((candidate) => candidate.id === node.id);
            if (!group) return;
            const duplicateId = mintId();
            altDragRef.current = { kind: "group", originalId: node.id, duplicateId };
            setAltDragPreview({ kind: "group", originalId: node.id, duplicateId, group: { ...group, id: duplicateId } });
            return;
          }
          if (node.type === "card") {
            // CLIENT-229: `nodes` can now also include co-selected NoteNodes
            // (a NoteNode joins the same multi-select batch as Cards) --
            // `nodes.length > 1`, not just the Card-only count, is the real
            // "is this a genuine solo drag" check, so a card Alt-dragged out
            // of a mixed card+note batch falls back to the same ordinary,
            // non-duplicating move as a 2+-card batch already does, instead
            // of duplicating just the one card while a note silently rides
            // along uncommitted.
            if (nodes.length > 1) return;
            const card = cards.find((candidate) => candidate.id === node.id);
            if (!card) return;
            const duplicateId = mintId();
            altDragRef.current = { kind: "card", originalId: node.id, duplicateId };
            setAltDragPreview({ kind: "card", originalId: node.id, duplicateId, card: { ...card, id: duplicateId } });
          }
        }}
        onNodeDragStop={(_event, node: Node, nodes: Node[]) => {
          if (locked) return;
          // CLIENT-193: the actual value *committed* to Application State
          // must itself reflect the constrained coordinates (this task's own
          // acceptance), not merely what got echoed to the screen mid-drag --
          // React Flow's own `node`/`nodes` positions here are its internal
          // final computed drop point, independent of whatever `onNodesChange`
          // echoed back (same CLIENT-161/CLIENT-192 finding this file's own
          // `onNodeDragStop` comment below already documents), so this
          // recomputes the lock one last time from each node's own captured
          // start rather than trusting the raw drop position is already
          // constrained. Reusing `computeShiftAxisLock`/`applyAxisLock`
          // (canvasAdapter.ts) keeps this in lockstep with the exact same
          // math `onNodesChange` used for the live echo.
          const axisDrag = axisDragRef.current;
          function constrainedPosition(id: string, rawPosition: Position): Position {
            const startPosition = axisDrag?.starts.get(id);
            if (!axisDrag || !startPosition) return rawPosition;
            axisDrag.axis = computeShiftAxisLock(
              startPosition,
              rawPosition,
              axisDrag.axis,
              shiftHeldRef.current,
              NODE_DRAG_CLICK_THRESHOLD_PX,
            );
            return applyAxisLock(rawPosition, startPosition, axisDrag.axis);
          }
          // Alignment/snap guides (project-owner request 2026-12-09):
          // React Flow's own `node`/`nodes` positions here are the *raw*,
          // un-snapped drop point (same reasoning as `constrainedPosition`'s
          // own comment above) -- `lastAlignmentDeltaRef` holds exactly the
          // offset `onNodesChange`'s live preview last applied, so the
          // committed position matches what was actually shown on screen
          // the instant before release, not an un-snapped jump away from it.
          function snappedPosition(id: string, rawPosition: Position): Position {
            const pos = constrainedPosition(id, rawPosition);
            const delta = lastAlignmentDeltaRef.current;
            return { x: pos.x + delta.x, y: pos.y + delta.y };
          }
          axisDragRef.current = null;
          // CLIENT-192: the Alt-drag gesture started on this file's own
          // `onNodeDragStart` above ends here -- `node.position` is the
          // drop point React Flow's drag machinery computed from the
          // original's start position plus the gesture's total pointer
          // movement (tracked independently of whatever `onNodesChange`
          // echoed back mid-gesture), so it's already the exact position
          // the duplicate needs. `altDragDuplicateCard`/
          // `altDragDuplicateGroup` (state/actions.ts) mint and place the
          // real duplicate in that one call -- the original is never
          // touched, so the ordinary move logic below must not also run
          // for it.
          const altDrag = altDragRef.current;
          if (altDrag && node.id === altDrag.originalId) {
            const dropPosition = constrainedPosition(node.id, node.position);
            if (altDrag.kind === "group") {
              altDragDuplicateGroup(store, altDrag.originalId, dropPosition);
            } else {
              altDragDuplicateCard(store, altDrag.originalId, dropPosition);
            }
            altDragRef.current = null;
            setAltDragPreview(null);
            return;
          }
          // CLIENT-238 (docs/client/Canvas.md, "Input bindings" -- project-
          // owner decision 2026-09-10): a Group can now be part of a mixed
          // multi-select batch alongside Cards/NoteNodes (a marquee drawn
          // from empty canvas that also touches a Group's bounds), so this
          // no longer early-returns just because the node the user actually
          // grabbed happens to be a Group -- every Group present in `nodes`
          // commits via `moveGroupWithMembers` (which cascades its own
          // member Cards by the same delta the Group itself moved). Those
          // member Cards are excluded from `cardMoves` below so a rigid
          // multi-drag never computes the identical resulting position
          // twice through two different code paths for the same card.
          const groupMoves = nodes.filter((n) => n.type === "group");
          const movedGroupMemberCardIds = new Set(
            groupMoves.flatMap((groupNode) => groups.find((g) => g.id === groupNode.id)?.cardIds ?? []),
          );
          for (const groupNode of groupMoves) {
            moveGroupWithMembers(store, groupNode.id, snappedPosition(groupNode.id, groupNode.position));
          }
          // CLIENT-229 (docs/client/Canvas.md, "Input bindings" -- project-
          // owner decision 2026-09-10): a NoteNode now can be part of the
          // same multi-select batch as Cards (`onSelectionChange`/shift-click
          // above), so `nodes` here may hold a mix of both -- routed through
          // whichever of `moveCards`/`moveNotes`/`moveCardsAndNotes` matches
          // what's actually present, so a mixed drag still commits as one
          // undo transaction rather than two.
          const cardMoves = nodes
            .filter((n) => n.type === "card" && !movedGroupMemberCardIds.has(n.id))
            .map((n) => ({ cardId: n.id, position: snappedPosition(n.id, n.position) }));
          const noteMoves = nodes
            .filter((n) => n.type === "note")
            .map((n) => ({ noteId: n.id, position: snappedPosition(n.id, n.position) }));
          if (cardMoves.length > 0 && noteMoves.length > 0) {
            moveCardsAndNotes(store, cardMoves, noteMoves);
          } else if (noteMoves.length > 0) {
            moveNotes(store, noteMoves);
          } else {
            moveCards(store, cardMoves);
          }
          lastAlignmentDeltaRef.current = { x: 0, y: 0 };
          setAlignmentGuideLines([]);
        }}
        onEdgeClick={(_event, edge: FlowEdge) => {
          setContextMenu(null);
          selectEdge(store, edge.id);
        }}
        // Right-click on an Edge suppresses the native OS/Electron context
        // menu the same way empty-canvas right-click already does (CLIENT-046
        // / docs/client/Canvas.md, "Right-clicking a Card, Edge, or Group")
        // and opens this Edge's own dedicated menu (CLIENT-191) -- its item
        // set is the identical Change Color/Line Style/Delete set the Edge's
        // own Selected-state toolbar already offers (ContextMenu.tsx). Right-
        // clicking also selects the edge, matching the doc's own "Right-
        // clicking a target also selects it." `preventDefault` always runs
        // first, suppressing the native menu regardless of lock state, same
        // as `onPaneContextMenu` below.
        onEdgeContextMenu={(event, edge: FlowEdge) => {
          event.preventDefault();
          if (locked) return;
          const domainEdge = edges.find((candidate) => candidate.id === edge.id);
          if (!domainEdge) return;
          selectEdge(store, edge.id);
          const containerRect = containerRef.current?.getBoundingClientRect();
          if (!containerRect) return;
          const { clientX, clientY } = event;
          setContextMenu({
            screenPosition: { x: clientX - containerRect.left, y: clientY - containerRect.top },
            target: { kind: "edge", edge: domainEdge },
          });
        }}
        // Four-side connections (CLIENT-045, docs/client/Canvas.md,
        // "Edges": connections from any of a card's four connection points
        // to any of a target's four connection points, matching Obsidian's
        // native Canvas). React Flow's default `connectionMode` ("strict")
        // only allows a drag to land on a handle of the opposite
        // source/target type; CardNode.tsx gives every side a `type=
        // "source"` Handle (see its own comment for why), so "loose" is
        // required for a drag to land on any of them regardless of side.
        connectionMode={ConnectionMode.Loose}
        // Manual edge creation (CLIENT-038, docs/client/Canvas.md, "Manual
        // creation and deletion": "dragging from one card's connection
        // handle to another card; releasing over a valid target creates the
        // edge, attached to the exact side dragged from and the exact side
        // dropped on"). React Flow only calls `onConnect` once a drag
        // genuinely completes over a handle — releasing over empty canvas or
        // any other invalid target calls this with nothing at all, so "no
        // silent partial state" falls out of never being invoked;
        // `createManualEdge` (state/actions.ts) is the second, semantic
        // layer of validation (rejects a self-loop or a stale card id).
        // `sourceHandle`/`targetHandle` (CLIENT-064) are the real handle ids
        // React Flow resolved the drag's start/end to — CardNode.tsx's four
        // Handles are id'd `"top"`/`"right"`/`"bottom"`/`"left"` (CLIENT-045)
        // so these are always one of `EdgeSide` whenever they're non-null.
        onConnect={(connection: Connection) => {
          if (locked) return;
          createManualEdge(
            store,
            connection.source,
            connection.target,
            (connection.sourceHandle ?? undefined) as EdgeSide | undefined,
            (connection.targetHandle ?? undefined) as EdgeSide | undefined,
          );
        }}
        // Right-click on a Card or Group node suppresses the native
        // OS/Electron context menu the same way (CLIENT-046 / docs/client/
        // Canvas.md, "Right-clicking a Card, Edge, or Group") and opens that
        // node's own dedicated menu (CLIENT-191) for a Group only -- a Card
        // deliberately gets no context menu here (product decision,
        // 2026-08-23 live-vault pass): its floating Selected-state toolbar
        // already surfaces the identical action set (Enable/Disable Review,
        // Default Side, Change Color, Delete) the moment it's selected, so a
        // right-click menu duplicating those same buttons is a redundant
        // second surface, not a new capability -- unlike a Group, whose own
        // toolbar deliberately omits Delete (see GroupMenuItems' comment in
        // ContextMenu.tsx), where the context menu is the only discoverable
        // non-keyboard way to reach it. Right-clicking a Card still just
        // suppresses the native browser menu and selects it, matching
        // `onNodeClick`'s own selection dispatch just above (one selection
        // context at a time, docs/client/Canvas.md "Selection") -- a multi-
        // select batch is cleared the same way a plain click already clears
        // it, since a right-click on a single node is never itself a multi-
        // select gesture.
        onNodeContextMenu={(event, node: Node) => {
          event.preventDefault();
          if (locked) return;
          setMultiSelectedCardIds((current) => (current.size === 0 ? current : new Set()));
          setMultiSelectedNoteIds((current) => (current.size === 0 ? current : new Set()));
          setMultiSelectedGroupIds((current) => (current.size === 0 ? current : new Set()));
          if (node.type === "group") {
            const containerRect = containerRef.current?.getBoundingClientRect();
            if (!containerRect) return;
            const { clientX, clientY } = event;
            const screenPosition = { x: clientX - containerRect.left, y: clientY - containerRect.top };
            const group = groups.find((candidate) => candidate.id === node.id);
            if (!group) return;
            selectGroup(store, node.id);
            setContextMenu({ screenPosition, target: { kind: "group", group } });
            return;
          }
          // CLIENT-190: a NoteNode gets no dedicated context menu either
          // (no owner decision established one, unlike Group -- this file's
          // own top comment), just the same "suppress native menu, select
          // it" treatment as a Card right-click.
          if (node.type === "note") {
            const note = notes.find((candidate) => candidate.id === node.id);
            if (!note) return;
            selectNote(store, node.id);
            return;
          }
          const card = cards.find((candidate) => candidate.id === node.id);
          if (!card) return;
          selectCard(store, node.id);
        }}
        onPaneClick={() => {
          setMultiSelectedCardIds(new Set());
          setMultiSelectedNoteIds(new Set());
          setMultiSelectedGroupIds(new Set());
          clearSelection(store);
          setContextMenu(null);
        }}
        // Right-click context menu on empty canvas (CLIENT-046, docs/client/
        // Canvas.md, "Manual creation and deletion"). Unlike `onDoubleClick`
        // below, React Flow's `onPaneContextMenu` already only fires for a
        // genuine pane target (its internal wrapper does the same
        // target-identity check `onPaneClick` does), so no manual pane-vs-
        // child check is needed here. `preventDefault` always runs first --
        // suppressing the native browser menu over the canvas regardless of
        // lock state -- then `locked` gates opening *this* app's menu, same
        // as double-click creation is blocked outright while locked.
        onPaneContextMenu={(event) => {
          event.preventDefault();
          if (locked) return;
          const containerRect = containerRef.current?.getBoundingClientRect();
          if (!containerRect) return;
          const { clientX, clientY } = event;
          setContextMenu({
            screenPosition: { x: clientX - containerRect.left, y: clientY - containerRect.top },
            target: { kind: "empty", flowPosition: screenToFlowPosition({ x: clientX, y: clientY }) },
          });
        }}
        // Input bindings matching Obsidian's native Canvas core plugin
        // (docs/client/Canvas.md, "Viewport & camera" -> "Input bindings"),
        // replacing React Flow's own defaults (left-drag pans, plain wheel
        // zooms, no rubber-band select):
        // - `panOnDrag={[1]}` restricts panning to the middle mouse button
        //   (button index 1) only — left-button drag never pans.
        // - `selectionOnDrag` + `selectionMode={Partial}` makes a left-button
        //   drag over empty canvas draw a selection box instead, selecting
        //   every card it *touches* (partial overlap), not just cards fully
        //   enclosed. `selectionKeyCode={null}` turns off React Flow's
        //   default Shift-held drag-to-select trigger — Shift is already this
        //   app's click-to-toggle multi-select gesture (below); leaving both
        //   wired would let a Shift+drag start a second, redundant selection
        //   mechanism.
        // - `panOnScroll` + `zoomOnScroll={false}` makes a plain scroll/
        //   trackpad gesture pan (never zoom).
        // - `zoomActivationKeyCode={ZOOM_ACTIVATION_KEY_CODE}` makes
        //   Ctrl/Cmd+scroll zoom instead of pan (React Flow's own wheel
        //   handler switches from panning to its default d3-zoom wheel
        //   behavior whenever this key is held, regardless of `zoomOnScroll`).
        //   A real trackpad pinch gesture reaches the same path — browsers
        //   report it as a wheel event with `ctrlKey: true`, indistinguishable
        //   from a held Ctrl key at the DOM level — so `zoomOnPinch` (kept at
        //   its default `true`, spelled out here for clarity) covers both.
        // - `panActivationKeyCode={null}` (CLIENT-125): React Flow's own
        //   default `panActivationKeyCode` is `'Space'` and was never
        //   overridden here — holding Space silently turns `panOnDrag` into
        //   literal `true` internally (`FlowRendererComponent`:
        //   `panOnDrag = panActivationKeyPressed || _panOnDrag`), which does
        //   two things at once: left-drag starts panning (contradicting
        //   "Left-drag never pans — that is the middle button's job" below)
        //   and, as a direct side effect of that same internal OR
        //   (`_selectionOnDrag = selectionOnDrag && panOnDrag !== true`),
        //   `selectionOnDrag`'s rubber-band select silently stops working —
        //   i.e. exactly "reverts to React Flow's own default control
        //   scheme," matching this task's live-testing report. `null`
        //   (matching `selectionKeyCode={null}` two lines below, this file's
        //   own established way to fully disable a React Flow activation
        //   key) removes the Space trigger outright rather than rebinding it
        //   to some other key Marble doesn't document.
        panOnDrag={PAN_ON_DRAG}
        panActivationKeyCode={null}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        selectionKeyCode={null}
        panOnScroll
        zoomOnScroll={false}
        zoomOnPinch
        zoomActivationKeyCode={ZOOM_ACTIVATION_KEY_CODE}
        // CLIENT-054: double-click-to-edit reliability regression. React
        // Flow's own default `nodeDragThreshold` is 1px — close enough to
        // zero that ordinary hand jitter between a double-click's two clicks
        // can register as a genuine node drag (firing `onNodeDragStop`
        // above) instead of a clean `onNodeDoubleClick`, especially against
        // a card's small/collapsed hit-box. An explicit, deliberately-larger
        // threshold (the pointer must move at least this many pixels before
        // a press-and-move becomes a drag rather than a click) gives a
        // double-click's inherent jitter room to stay a click, while still
        // being small enough that a real drag-to-move gesture starts
        // immediately and doesn't feel laggy.
        nodeDragThreshold={NODE_DRAG_CLICK_THRESHOLD_PX}
        // CLIENT-067: `nodeDragThreshold` above only gates React Flow's own
        // "did this become a node-repositioning drag" check
        // (`onNodeDragStart`/`onNodeDrag`/`onNodeDragStop`) — it does *not*
        // touch the separate, lower-level threshold React Flow forwards
        // straight to d3-drag's own `clickDistance` (`nodeClickDistance`,
        // undocumented-but-real default `0`), which independently decides
        // whether the browser's own `click` event following a press-and-
        // release gets suppressed. Left at its zero default, any sub-pixel
        // mouse movement during either half of a double-click — routine hand
        // jitter, more noticeable over a card's rendered Markdown content
        // than over its empty padding, since inline elements' differing
        // line-heights/hit-boxes make the pointer's exact path less uniform
        // — puts d3-drag into its own "this was a drag, not a click"
        // classification independently of React Flow's, which is one
        // concrete, fixable contributor to double-click-to-edit reliability
        // besides `nodeDragThreshold` alone. Matching the two thresholds
        // closes that gap; jsdom's synthetic `MouseEvent`s can't reproduce
        // d3-drag's real pointer-distance tracking any more than
        // `nodeDragThreshold`'s own jitter could be simulated (this file's
        // "node drag threshold (CLIENT-054)" test below documents the same
        // limitation), so this is a source-level regression guard, not a
        // reproduced-and-fixed jsdom case.
        nodeClickDistance={NODE_DRAG_CLICK_THRESHOLD_PX}
        // Wires a rubber-band box selection into the same
        // `multiSelectedCardIds` accumulator shift-click populates above
        // (`onNodeClick`) — see `isBoxSelectingRef`'s own comment for why the
        // ref-gate is necessary. Only Card nodes feed the Group action's own
        // batch -- a box that also grazes a Group node adds it to the
        // selection (CLIENT-238, its own separate `multiSelectedGroupIds`
        // accumulator below), but never to *this* one, since a Group isn't
        // itself group-able/reviewable/clipboard-copyable. The content-
        // equality check before calling
        // `setMultiSelectedCardIds` is load-bearing, not an optimization:
        // React Flow's `onSelectionChange` array is a fresh reference on
        // every store update, including the one *this* handler's own state
        // update causes (a new `multiSelectedCardIds` -> new `flowNodes` ->
        // new controlled `nodes` prop -> React Flow re-syncs its internal
        // selection -> fires `onSelectionChange` again) — without bailing out
        // on unchanged content, that feedback loops forever ("Maximum update
        // depth exceeded").
        onSelectionStart={() => {
          isBoxSelectingRef.current = true;
        }}
        onSelectionEnd={() => {
          isBoxSelectingRef.current = false;
        }}
        // CLIENT-068 (selection-triggered flicker): React Flow's own `Pane`
        // (the bundled @xyflow/react source, traced directly — not
        // documented in its public API) deselects whatever it currently
        // holds selected, in its *own* internal store, the instant a
        // rubber-band drag crosses `paneClickDistance` — independent of and
        // without telling Marble's own `selection.context`. Before this fix,
        // a Card/Edge/Group that was the current Local Context selection
        // (docs/client/Canvas.md, "Selection": "This context is what gets
        // attached to an AI request as Local Context") stayed the recorded
        // selection for the whole box-select gesture even though React
        // Flow's own rendering had already dropped its selected styling the
        // moment the drag began — a real state/render desync (Local Context
        // could still point at an object the user can see is no longer
        // selected). The `context.type !== "none"` guard here mirrors the
        // one `setMultiSelectedCardIds` below already needs and for the same
        // reason: `clearSelection` writes a fresh `selection` object every
        // call, and `onSelectionChange` itself fires repeatedly through a
        // single drag, so calling it unconditionally on every firing would
        // re-invalidate `flowNodes`' memo (and this handler's own read of
        // `store`) on every one of those firings — a self-feeding loop, the
        // same "Maximum update depth exceeded" class of bug this file's
        // pre-existing comment above already documents for
        // `setMultiSelectedCardIds`. Doing this in `onSelectionEnd` instead
        // (semantically closer to "the gesture is over") was tried first, but
        // this repo's own synthetic `PointerEvent`-based test harness (below)
        // never observes `onSelectionEnd` firing at all, across every
        // existing box-select test in this file, not just this task's own —
        // confirmed by instrumenting all three handlers directly, not just
        // this new one. `onSelectionChange` is the one hook of the three
        // React Flow's box-select machinery reliably fires against this
        // harness, so that's where this lives.
        onSelectionChange={({ nodes }) => {
          if (!isBoxSelectingRef.current) return;
          if (store.getState().selection.context.type !== "none") clearSelection(store);
          const nextIds = nodes.filter((node) => node.type === "card").map((node) => node.id);
          setMultiSelectedCardIds((current) => {
            if (nextIds.length === current.size && nextIds.every((id) => current.has(id))) return current;
            return new Set(nextIds);
          });
          // CLIENT-229 (project-owner decision 2026-09-10, live-testing
          // report: a rubber-band drag over a NoteNode didn't select it) --
          // the NoteNode counterpart of the Card accumulator just above, kept
          // separate for the same reason `multiSelectedNoteIds` is (its own
          // comment).
          const nextNoteIds = nodes.filter((node) => node.type === "note").map((node) => node.id);
          setMultiSelectedNoteIds((current) => {
            if (nextNoteIds.length === current.size && nextNoteIds.every((id) => current.has(id))) return current;
            return new Set(nextNoteIds);
          });
          // CLIENT-238 (project-owner decision 2026-09-10, reiterated live:
          // a rubber-band drag over a Group's bounds didn't select it) --
          // the Group counterpart of the two accumulators above. A marquee
          // *started inside* a Group's own interior never reaches here as a
          // Group touch in the first place -- CLIENT-077's own inert-interior
          // model (`onSelectionStart` isn't involved either way) means React
          // Flow's own box-select never treats the interior as "touching"
          // the Group node the way it does the empty pane, so this can only
          // ever populate from a marquee drawn starting on empty canvas.
          const nextGroupIds = nodes.filter((node) => node.type === "group").map((node) => node.id);
          setMultiSelectedGroupIds((current) => {
            if (nextGroupIds.length === current.size && nextGroupIds.every((id) => current.has(id))) return current;
            return new Set(nextGroupIds);
          });
        }}
        // Manual card creation (CLIENT-037, docs/client/Canvas.md, "Manual
        // creation and deletion": "Double-clicking empty canvas creates a new
        // card at that position and opens it directly in Editing"). React
        // Flow has no `onPaneDoubleClick` prop, so this listens on the
        // wrapper div's native bubbled `dblclick` instead — exactly the
        // library's own convention for "was the pane itself the target, not
        // a bubbled child" (its internal `onPaneClick` wrapper does the same
        // `event.target !== pane` check). `zoomOnDoubleClick={false}` below
        // stops React Flow's default double-click-to-zoom from also firing
        // on the same interaction.
        onDoubleClick={(event) => {
          if (locked) return;
          const target = event.target as HTMLElement;
          if (!target.classList.contains("react-flow__pane")) return;
          const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
          // Settings tab toggle (docs/client/Canvas.md, "Manual creation and
          // deletion"; docs/client/Client.md, "Settings"; CLIENT-094): off
          // doesn't remove the capability, just this shortcut -- right-click
          // -> Create Card (below) is unaffected either way. Read fresh from
          // settings.json at the moment of the click (same pattern as
          // view/canvasFileEvents.ts's `removeChatSessionOnCanvasDelete`
          // check) rather than caching it, so a change made in the Settings
          // tab takes effect on an already-open Canvas without a reload.
          // No Obsidian env at all (e.g. this component's own test fixtures)
          // falls back to the pre-existing "always creates" behavior.
          if (!obsidian) {
            createManualCard(store, position, false);
            return;
          }
          void fetchSettings(obsidian.app, obsidian.plugin).then(({ doubleClickCreatesCard, defaultReviewMode }) => {
            if (doubleClickCreatesCard) createManualCard(store, position, defaultReviewMode);
          });
        }}
        zoomOnDoubleClick={false}
        // Manual card deletion (CLIENT-037, docs/client/Canvas.md: "A
        // selected card is deleted via the Delete/Backspace key"). React
        // Flow's global key handler already ignores keydowns while an
        // input/textarea/contenteditable is focused (`isInputDOMNode`), so
        // Backspace typed inside CardEditor's/CardTitleEditor's own fields
        // never reaches this — only an actually-selected, non-editing Card
        // node does. Manual group deletion (CLIENT-039, docs/client/
        // Canvas.md: "deletes a selected group via the Delete/Backspace
        // key (removing only the grouping — its cards remain)") is the
        // same handler — `groupsToFlowNodes` now sets `selectable`/
        // `selected` the same way Cards do, so a selected group appears in
        // `deletedNodes` here too.
        deleteKeyCode={DELETE_KEY_CODE}
        onNodesDelete={(deletedNodes) => {
          if (locked) return;
          for (const node of deletedNodes) {
            if (node.type === "card") deleteCard(store, node.id);
            else if (node.type === "group") deleteGroup(store, node.id);
            else if (node.type === "note") deleteNote(store, node.id);
          }
        }}
        // Manual edge deletion (CLIENT-038, docs/client/Canvas.md: "A
        // selected edge is deleted via the Delete/Backspace key"). React
        // Flow's global key handler calls `onNodesDelete` and `onEdgesDelete`
        // separately for whatever's currently `selected` (`edgesToFlowEdges`
        // now sets that flag) — this is the Edge counterpart to
        // `onNodesDelete` above, not a duplicate of it.
        onEdgesDelete={(deletedEdges) => {
          if (locked) return;
          for (const edge of deletedEdges) deleteEdge(store, edge.id);
        }}
        minZoom={0.1}
        maxZoom={4}
      >
        <Background />
        {/* CLIENT-097 (docs/client/Canvas.md, "Viewport & camera"): React
            Flow's own built-in viewport controls (zoom in/out, fit view,
            fullscreen) sit with a small margin from the view's edges,
            matching every other floating control's spacing (CONTROLS_MARGIN
            reuses AppLayout.tsx's own PANEL_GAP token) rather than touching
            the corner; `showInteractive={false}` drops the default
            "interactivity lock" toggle entirely, since it's unwired to
            anything in Marble and did nothing when clicked. */}
        <Controls showInteractive={false} style={{ margin: CONTROLS_MARGIN }} />
      </ReactFlow>
      {/* Alignment/snap guide lines (project-owner request 2026-12-09,
          matching native Obsidian Canvas): screen-projected by hand from
          flow coordinates (same `x * zoom + pan.x` convention
          `computeSelectionToolbarPosition`, canvasAdapter.ts, already
          uses) rather than rendered inside React Flow's own transformed
          viewport, since these are driven by plain component state here,
          not a React Flow node. Purely presentational -- `onNodesChange`/
          `onNodeDragStop` above own the actual snap offset; this never
          intercepts a pointer event of its own. */}
      {alignmentGuideLines.map((guide, index) =>
        guide.orientation === "vertical" ? (
          <div
            key={index}
            className="marble-alignment-guide marble-alignment-guide--vertical"
            style={{
              position: "absolute",
              left: guide.at * viewport.zoom + viewport.pan.x,
              top: guide.from * viewport.zoom + viewport.pan.y,
              height: (guide.to - guide.from) * viewport.zoom,
            }}
          />
        ) : (
          <div
            key={index}
            className="marble-alignment-guide marble-alignment-guide--horizontal"
            style={{
              position: "absolute",
              top: guide.at * viewport.zoom + viewport.pan.y,
              left: guide.from * viewport.zoom + viewport.pan.x,
              width: (guide.to - guide.from) * viewport.zoom,
            }}
          />
        ),
      )}
      {/* Group-resize bounding-box overlay (docs/client/Canvas.md, "Resize
          a multi-selection", rewritten 2026-12-11 to match native Obsidian
          Canvas): one resize handle set on the selection's own bounding
          box, not one per card (CardNode.tsx's own `NodeResizer` is hidden
          for a multi-selected card, `showResizer`'s own comment). Screen-
          projected the same hand-applied `zoom`/`pan` convention the
          alignment guides above use, since this is driven by plain
          component state, not a React Flow node of its own. Hidden while
          `locked` (docs/client/Canvas.md, "Editing lock during
          generation") -- same reasoning `showResizer` already applies to
          the single-card case. */}
      {!locked &&
        multiSelectionBounds &&
        (() => {
          const left = multiSelectionBounds.x * viewport.zoom + viewport.pan.x;
          const top = multiSelectionBounds.y * viewport.zoom + viewport.pan.y;
          const width = multiSelectionBounds.width * viewport.zoom;
          const height = multiSelectionBounds.height * viewport.zoom;
          const handles: { handle: GroupResizeHandle; style: React.CSSProperties }[] = [
            { handle: "nw", style: { left: 0, top: 0, cursor: "nwse-resize" } },
            { handle: "n", style: { left: "50%", top: 0, cursor: "ns-resize" } },
            { handle: "ne", style: { left: "100%", top: 0, cursor: "nesw-resize" } },
            { handle: "e", style: { left: "100%", top: "50%", cursor: "ew-resize" } },
            { handle: "se", style: { left: "100%", top: "100%", cursor: "nwse-resize" } },
            { handle: "s", style: { left: "50%", top: "100%", cursor: "ns-resize" } },
            { handle: "sw", style: { left: 0, top: "100%", cursor: "nesw-resize" } },
            { handle: "w", style: { left: 0, top: "50%", cursor: "ew-resize" } },
          ];
          return (
            <div
              className="marble-group-resize-overlay"
              style={{ position: "absolute", left, top, width, height }}
            >
              {handles.map(({ handle, style }) => (
                <div
                  key={handle}
                  className="marble-group-resize-overlay__handle"
                  style={style}
                  onPointerDown={(event) => handleGroupResizePointerDown(handle, event)}
                />
              ))}
            </div>
          );
        })()}
      {/* docs/client/Client.md, "Error isolation": "If review crashes, the
          Canvas stays editable" — the boundary sits outside <ReactFlow>, so
          a render error in the banner never touches the Canvas element
          above it. Start Review/End Session and ReviewSummary moved out to
          AppLayout.tsx (CLIENT-031, docs/02-Architecture.md: "The Canvas
          Engine renders. It knows nothing about ... Review"); the four
          grade buttons themselves (ReviewGradeMenu.tsx, CLIENT-095) live
          inside CardNode.tsx instead, attached to the current review card's
          own node — a plain child of <ReactFlow> below, not this boundary.
          ReviewBanner stays here (out of this task's named scope). */}
      <ErrorBoundary label="Review">
        <ReviewBanner />
      </ErrorBoundary>
      {/* Group action (CLIENT-039, docs/client/Canvas.md, "Manual creation
          and deletion": "The user creates a group from the current
          selection via a Group action"). Only reachable once shift-click
          has built a 2+ card batch above, and blocked while `locked` like
          every other mutating action here (Canvas.md, "Editing lock during
          generation"). Anchored to the selection's own on-screen bounding
          box (`groupToolbarPosition` above, CLIENT-052) rather than a fixed
          screen coordinate, so it can never collide with StartReviewButton's
          fixed position the way the old hardcoded `{top:48,left:8}` did. */}
      {/* Right-click context menu, per target (CLIENT-046/CLIENT-191,
          docs/client/Canvas.md, "Input bindings": "empty canvas / card / edge
          / group each get their own item set"). `ContextMenu.tsx` owns every
          item's markup/delegation -- this file only supplies *which* target
          was clicked and where. */}
      {contextMenu && !locked && (
        <ContextMenu
          target={contextMenu.target}
          screenPosition={contextMenu.screenPosition}
          store={store}
          obsidian={obsidian}
          onClose={() => setContextMenu(null)}
        />
      )}
      {/* Multi-card selection menu (CLIENT-118, docs/client/Canvas.md,
          "Selection": a multi-card selection "gets the same kind of floating
          toolbar" as a single Card/Edge/Group -- reuses the shared
          `.marble-selection-toolbar` pill shell for that same visual
          treatment, rather than the single bare, unstyled button this used
          to be. project-owner decision 2026-07-25: also offer Enable/
          Disable Review for the whole selection here, alongside Group,
          rather than only being able to group cards from this menu.
          `.marble-group-button` stays the Group button's own class (every
          existing test keys off it directly for presence/text/click) --
          the wrapper below is the new positioned element; the button itself
          is now a plain flex child.
          CLIENT-245 (live-testing report 2026-09-10/11: a Group's own
          toolbar and this multi-card toolbar rendered stacked on top of
          each other -- both when a Local-Context-selected Group's own
          member Card got shift-clicked into the batch, and when a marquee
          swept a Group together with 2+ of its own member Cards at once,
          CLIENT-238's own `multiSelectedGroupIds` overlay). Project-owner
          decision: the Group's own toolbar always wins -- semantically, a
          selection that includes a Group is "act on the Group", not "batch-
          group/batch-review a subset of its own already-grouped members" --
          so this toolbar is suppressed outright whenever a Group is any
          part of the current selection, whether that's the single Local
          Context selection or the marquee-driven batch. */}
      {!locked &&
        multiSelectedCardIds.size >= 2 &&
        groupToolbarPosition &&
        multiSelectedGroupIds.size === 0 &&
        selection.context.type !== "group" && (
        <div
          className="marble-selection-toolbar"
          style={{
            position: "absolute",
            left: groupToolbarPosition.x,
            top: groupToolbarPosition.y,
            transform: "translateY(-100%)",
            zIndex: 10,
          }}
        >
          <button
            type="button"
            className="marble-group-button marble-button"
            onClick={() => {
              createManualGroup(store, [...multiSelectedCardIds]);
              setMultiSelectedCardIds(new Set());
            }}
          >
            Group ({multiSelectedCardIds.size} cards)
          </button>
          {/* Reflects whether the whole selection is already review-enabled
              -- "Disable Review" only once every selected card already is
              (mirroring a single Card's own Enable/Disable Review label);
              otherwise "Enable Review" turns every not-yet-enabled card on
              at once, the more useful default for a mixed batch. Toggling
              never clears the selection (unlike Group, which supersedes
              it) -- the user can keep acting on the same batch afterward. */}
          <button
            type="button"
            className="marble-button"
            onClick={() => setCardsReviewEnabled(store, [...multiSelectedCardIds], !multiSelectionAllReviewEnabled)}
          >
            {multiSelectionAllReviewEnabled ? "Disable Review" : "Enable Review"}
          </button>
        </div>
      )}
      {/* CLIENT-247 (docs/client/Canvas.md, "Groups" -- project-owner
          decision 2026-09-11, new feature request: "при выделении
          нескольких групп их можно будет объединить в группу", let 2+
          marquee-selected Groups be merged into one). First attempt reused
          `createManualGroup` unchanged (flattening every selected Group's
          Cards into one, deleting the originals) -- explicitly rejected
          live: "он не должен их превращать в одну большую, а должен
          объединять несколько групп ещё одной группой" (should wrap the
          selected Groups in a new containing Group, not flatten them).
          `mergeGroupsIntoParent` (state/actions.ts) is the corrected,
          dedicated action -- every selected Group keeps its own identity
          untouched; only a new parent Group referencing them
          (`childGroupIds`) is created. */}
      {!locked && multiSelectedGroupIds.size >= 2 && mergeGroupsToolbarPosition && (
        <div
          className="marble-selection-toolbar"
          style={{
            position: "absolute",
            left: mergeGroupsToolbarPosition.x,
            top: mergeGroupsToolbarPosition.y,
            transform: "translateY(-100%)",
            zIndex: 10,
          }}
        >
          <button
            type="button"
            className="marble-merge-groups-button marble-button"
            onClick={() => {
              // `isBoxSelectingRef`'s own comment (this file, `onSelectionChange`)
              // documents why it can outlive the marquee gesture itself in this
              // repo's jsdom test harness (no real `onSelectionEnd`). Harmless
              // for `createManualGroup`'s own old flatten path, since the merged-
              // away source Groups simply vanish from the node list -- but
              // `mergeGroupsIntoParent` deliberately keeps every source Group
              // alive (nested, not flattened) *and* adds a brand-new parent Group
              // node the still-"active" selection box then re-sweeps on the very
              // next store update, re-populating `multiSelectedGroupIds` right
              // back out from under this click's own clear -- an infinite
              // clear/re-populate loop ("Maximum update depth exceeded"), confirmed
              // by bisection (removing this line reproduces it; direct calls to
              // the action with no live marquee gesture never do). A real pointer-
              // up before this click reaches the button would already have fired
              // `onSelectionEnd` and reset this in a live browser -- this just
              // makes that same "the box-select gesture is over" fact explicit
              // for the one environment that doesn't reliably fire it on its own.
              isBoxSelectingRef.current = false;
              mergeGroupsIntoParent(store, [...multiSelectedGroupIds]);
              setMultiSelectedGroupIds(new Set());
            }}
          >
            Merge {multiSelectedGroupIds.size} groups
          </button>
        </div>
      )}
      {/* CLIENT-100: the actual portal target every SelectionToolbar
          consumer renders into (SelectionToolbarPortal.tsx) -- a plain
          sibling of `<ReactFlow>` above, at the same "escaped the viewport's
          stacking context" level as `contextMenu`/the Group button just
          above. `pointerEvents: "none"` on the container itself keeps it
          from blocking clicks through to the Canvas everywhere it doesn't
          currently have a toolbar rendered inside it; `.marble-selection-
          toolbar` (styles.ts) sets its own `pointer-events: auto` back so it
          stays clickable wherever it does render. `zIndex: 1000` matches
          `.marble-selection-toolbar`'s own value (styles.ts) -- comfortably
          above every other Canvas-level overlay (Generate/Improve,
          Auto-arrange, Ask AI trigger: 10; the context menu/Review Summary:
          20). CLIENT-151 (docs/client/Chat.md, "Layout", project-owner
          decision 2026-07-24): this used to also be above the Chat/Sources
          panels, since AppLayout.tsx's ancestors set no `z-index`/`transform`
          of their own -- exactly the bug where the toolbar painted over a
          panel it happened to overlap. `.marble-app-layout__panel` (styles.
          ts) now sets its own `z-index: 1100`, so the panels win instead;
          this portal's 1000 is unchanged, it's simply no longer the
          stylesheet's highest value on purpose. */}
      <div
        ref={setToolbarPortalNode}
        className="marble-selection-toolbar-portal"
        style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 1000 }}
      />
    </div>
    </SelectionToolbarPortalContext.Provider>
  );
}

export function Canvas({ onAskAi }: { onAskAi?: () => void } = {}): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <CanvasInner onAskAi={onAskAi} />
    </ReactFlowProvider>
  );
}
