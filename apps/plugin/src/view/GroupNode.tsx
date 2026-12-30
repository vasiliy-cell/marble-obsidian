// The custom Group container node (docs/client/Canvas.md, "Node rendering":
// "Groups use React Flow's default container capabilities"; "Groups have
// their own independent bounds (position + size)... the user can otherwise
// resize the group manually at any time"). React Flow's own built-in "group"
// node type renders nothing (@xyflow/react ships an empty div for it) — it
// has no title, so this component fills that gap the same way CardNode
// fills in for React Flow's default node. Position and size both come from
// canvasAdapter.ts's `group.position`/`group.size` (via React Flow's own
// node wrapper, CLIENT-063 — see this component's own comment below) plus
// the border-drag resize / body-drag move interactions (CLIENT-050).
import { useState } from "react";
import { NodeResizer, type Node, type NodeProps } from "@xyflow/react";
import type { Group } from "@marble/types";
import { GROUP_PADDING } from "@marble/shared";
import { useOptionalAppState, useOptionalAppStore } from "../state/context.js";
import { addContextPillForSelection, resizeGroup, setGroupColor } from "../state/actions.js";
import { computeGroupToolbarAnchor } from "./canvasAdapter.js";
import { resizeFrameFromParams } from "./resizeFrame.js";
import { ColorPresetSwatches, SelectionToolbar, ToolbarSubmenu } from "./SelectionToolbar.js";
import { ChangeColorIcon } from "./icons.js";

export type GroupFlowNode = Node<
  {
    group: Group;
    pending: boolean;
    locked: boolean;
    onAskAi?: () => void;
    // CLIENT-247 (docs/client/Canvas.md, "Groups" -- 2+ marquee-selected
    // Groups can be merged into one): mirrors CardNode's own CLIENT-118
    // flag -- true once this Group is one of 2+ in the current
    // `multiSelectedGroupIds` batch (Canvas.tsx), so its own individual
    // toolbar below gives way to the batch's "Merge groups" toolbar
    // instead of both rendering at once.
    multiSelected?: boolean;
  },
  "group"
>;

// A Group can never shrink below the space its own chrome (padding on every
// side) needs — mirrors CardNode's reuse of ASSUMED_CARD_WIDTH/HEIGHT as its
// own resize floor (CLIENT-049). No longer adds an extra top-only header
// term (live-testing report 2026-09-10, packages/shared/src/layout.ts's own
// `GROUP_HEADER_HEIGHT` comment): the title has rendered as a pill floating
// *above* the border since CLIENT-220, not inside it, so reserving interior
// space for it here was pure leftover dead space, not an actual floor this
// component's own chrome still needs.
const GROUP_MIN_WIDTH = GROUP_PADDING * 2;
const GROUP_MIN_HEIGHT = GROUP_PADDING * 2;

// CLIENT-259 (live-testing report 2026-12-28): matches CardNode.tsx's own
// CARD_BORDER_RADIUS -- a Group's sharp corners read as visually
// inconsistent next to every Card's rounded ones.
const GROUP_BORDER_RADIUS = 12;

// CLIENT-077 (docs/client/Canvas.md, "Groups": "A group's only interactive
// surface is a border band ... plus its title label; the rest of its
// interior is inert"). Thick enough to grab reliably with a mouse, thin
// enough to leave the interior genuinely free for cards sitting near the
// edge — the same "not too narrow, not too wide" balance the project owner
// asked for directly.
const GROUP_BORDER_HIT_PX = 12;

// Selected-state floating toolbar (CLIENT-089, docs/client/Canvas.md,
// "Selection toolbars": "A Group's ... own toolbar follow[s] the identical
// menu treatment ... a Group: Change Color, Delete, and the interactions
// already described above"). Built on the same shared `SelectionToolbar`
// shell CardToolbar/EdgeToolbar already use -- background/blur/pill layout,
// propagation-stopping, the zoom-inverse scale, and Ask AI's dedicated
// leftmost slot all come from there. Delete is intentionally omitted here:
// a Group is already deleted via the Delete/Backspace key on a selected
// Group node (CLIENT-039, Canvas.tsx's own `onNodesDelete`), the same
// keyboard-only path this task's own scope (color assignment) leaves
// untouched -- adding a redundant toolbar button is a separate concern, not
// part of this task's acceptance.
function GroupToolbar({
  group,
  locked,
  onAskAi,
}: {
  group: Group;
  locked: boolean;
  onAskAi?: () => void;
}): React.JSX.Element {
  const store = useOptionalAppStore();
  const viewport = useOptionalAppState((state) => state.viewport, { zoom: 1, pan: { x: 0, y: 0 } });
  const [colorOpen, setColorOpen] = useState(false);

  return (
    <SelectionToolbar
      className="marble-group-node__toolbar"
      anchor={computeGroupToolbarAnchor(group, viewport)}
      onAskAi={
        store
          ? () => {
              addContextPillForSelection(store);
              onAskAi?.();
            }
          : undefined
      }
    >
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-button marble-group-node__toolbar-color-toggle"
          aria-label="Change color"
          aria-expanded={colorOpen}
          disabled={locked}
          onClick={() => setColorOpen((current) => !current)}
        >
          {/* CLIENT-117: same real SVG icon swap as CardToolbar's own
              Change Color button -- see icons.tsx's own comment. */}
          <ChangeColorIcon />
        </button>
        {colorOpen && (
          <ToolbarSubmenu>
            <ColorPresetSwatches
              locked={locked}
              onSelect={(preset) => {
                if (!store) return;
                setGroupColor(store, group.id, preset);
                setColorOpen(false);
              }}
            />
            <input
              type="color"
              className="marble-group-node__toolbar-color"
              aria-label="Custom color"
              value={group.color}
              disabled={locked}
              onChange={(event) => {
                if (!store) return;
                setGroupColor(store, group.id, event.target.value);
              }}
            />
          </ToolbarSubmenu>
        )}
      </div>
    </SelectionToolbar>
  );
}

export function GroupNode({ data, selected }: NodeProps<GroupFlowNode>): React.JSX.Element {
  const store = useOptionalAppStore();
  const { group, pending, locked, onAskAi } = data;

  // CLIENT-063 (docs/client/Canvas.md: "dragging the border resizes the
  // group... grows/shrinks it in that direction ... never the reverse"):
  // this component does NOT track its own live resize size/position in
  // local state, mirroring CardNode.tsx's own identical CLIENT-063 fix (see
  // its comment for the full trace through `@xyflow/react`'s installed
  // `NodeResizer`/`ResizeControl` source). In short: `ResizeControl`'s own
  // internal `onChange` already live-updates *this node's own* `width`/
  // `height`/`position` in React Flow's internal store on every drag frame,
  // independent of whatever `onResize` prop is passed to `NodeResizer` below
  // — the node wrapper (an ancestor this component doesn't render) already
  // translates to that live position. A prior version of this component
  // mirrored `group.size`/`position` into local state and re-applied the
  // same delta as this div's own `transform`, which *doubled* the offset —
  // the wrapper moved by the delta, and this div moved by the delta again,
  // relative to the wrapper — producing the reported "grows the wrong way,
  // then flips" symptom, snapping back to the correct single amount only
  // once `onResizeEnd`'s commit resynced things. `width: "100%"`/
  // `height: "100%"` below simply fills whatever box the wrapper currently
  // is; `onResizeEnd` only persists the final result to the store.

  // Border hover feedback (docs/client/Canvas.md: "A group's border is a
  // distinct, hoverable hit-target (visually thicker on hover) from its
  // interior"). Reuses the same two hit-targets that can actually receive
  // pointer events on this node (`.react-flow__resize-control`, only once
  // selected, and this component's own always-present
  // `.marble-group-node__drag-handle` bands below) via mouseover/mouseout
  // bubbling. `event.target`, not `currentTarget`, is what's checked — these
  // are bubbling (not capturing) handlers on the outer div, so the actual
  // hovered element is what matters, not the div they're attached to.
  const [borderHovered, setBorderHovered] = useState(false);

  // CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- see CardNode.tsx's
  // identical CLIENT-161 comment for the full root-cause writeup): the
  // CLIENT-146/150 `marble-node-dragging`/`marble-node-resizing` classes
  // existed only to except a live drag/resize from a CSS transition on
  // `.react-flow__node` -- but toggling that state through Canvas.tsx's
  // `flowNodes` handed React Flow's controlled `nodes` prop a new reference
  // mid-drag, which fought the library's own live position tracking. styles.ts
  // no longer puts a transition on `.react-flow__node`, so there's nothing
  // left to except this component from.
  const isBorderHitTarget = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null;
    if (!el?.classList) return false;
    return (
      el.classList.contains("react-flow__resize-control") ||
      el.classList.contains("marble-group-node__drag-handle")
    );
  };

  const className = ["marble-group-node", pending ? "marble-group-node--pending" : null]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={className}
      style={{
        position: "relative",
        // CLIENT-063: fills the node wrapper's own live-managed box exactly
        // (border, title, resize handles all follow along as its children) —
        // no local `transform` here, see this component's own CLIENT-063
        // comment above for why adding one back would reintroduce the
        // resize-flip bug.
        width: "100%",
        height: "100%",
      }}
      onMouseOver={(event) => {
        if (isBorderHitTarget(event.target)) setBorderHovered(true);
      }}
      onMouseOut={(event) => {
        if (isBorderHitTarget(event.target)) setBorderHovered(false);
      }}
    >
      {/* CLIENT-077 (docs/client/Canvas.md, "Groups": "A group's only
          interactive surface is a border band ... plus its title label; the
          rest of its interior is inert"). Four always-present bands (not
          gated on `selected` — this is what makes the group selectable in
          the first place, since `styles.ts` gives the whole node wrapper
          `pointer-events: none` and re-enables it only on these bands, the
          title, and NodeResizer's own controls) covering each edge at a
          fixed, modest thickness. `groupsToFlowNodes` (canvasAdapter.ts)
          points React Flow's `dragHandle` at this same class, so a
          press-and-drag only ever starts here or on the title — never
          anywhere in the open interior, which instead falls straight through
          to whatever a click there actually meant to hit (a card, or empty
          canvas for a rubber-band selection). */}
      <div
        className="marble-group-node__drag-handle"
        style={{ position: "absolute", top: 0, left: 0, right: 0, height: `${GROUP_BORDER_HIT_PX}px` }}
      />
      <div
        className="marble-group-node__drag-handle"
        style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: `${GROUP_BORDER_HIT_PX}px` }}
      />
      <div
        className="marble-group-node__drag-handle"
        style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: `${GROUP_BORDER_HIT_PX}px` }}
      />
      <div
        className="marble-group-node__drag-handle"
        style={{ position: "absolute", top: 0, bottom: 0, right: 0, width: `${GROUP_BORDER_HIT_PX}px` }}
      />
      {/* Border-drag resize (CLIENT-050, docs/client/Canvas.md, "Groups":
          "dragging the border resizes the group (grow or shrink; shrinking
          below the current members' bounding box is allowed — it does not
          evict members"). Gated on `selected`, matching CardNode's own
          resize-handle gating (CLIENT-049) for consistency — both are the
          same "drag any edge to resize" gesture. Also hidden while `locked`
          (docs/client/Canvas.md, "Editing lock during generation": "cannot
          mutate the Canvas"), matching `groupsToFlowNodes`' own
          `draggable: !locked` for the move gesture. No `onResize` prop — the
          box already grows/shrinks live via React Flow's own node wrapper
          (see this component's own CLIENT-063 comment above); `onResizeEnd`
          only commits the final `{ size, position }`, derived from `params`
          via the same `resizeFrameFromParams` CardNode.tsx uses, once the
          drag ends. */}
      {selected && !locked && (
        <NodeResizer
          minWidth={GROUP_MIN_WIDTH}
          minHeight={GROUP_MIN_HEIGHT}
          onResizeEnd={(_event, params) => {
            if (!store) return;
            const frame = resizeFrameFromParams(params);
            resizeGroup(store, group.id, frame.size, frame.position);
          }}
        />
      )}
      {/* CLIENT-089 (docs/client/Canvas.md, "Groups": a Group's toolbar
          offers "Change Color, Delete, and the interactions already
          described above"). Selected, matching CardToolbar's/EdgeToolbar's
          own gating — not additionally gated on `!locked` (its own controls
          are individually `disabled` while locked, same as those two). */}
      {selected && !data.multiSelected && <GroupToolbar group={group} locked={locked} onAskAi={onAskAi} />}
      {/* CLIENT-077: the title is a drag-handle too — matching native
          Obsidian Canvas, where a group is grabbed by its label, never its
          open interior.
          CLIENT-089 (docs/client/Canvas.md, "Groups": the color "renders the
          same way" as a card's — "a soft, partially-transparent wash ...
          not a hard, fully-opaque or heavily-saturated block"): the title's
          previous flat `background: group.color` was exactly that opaque
          block, so it now uses the same `color-mix` wash as the fill below
          rather than its own separate treatment.
          CLIENT-220 (live-testing report 2026-09-07, project-owner reference
          screenshots of native Obsidian Canvas: the label is "a small pill-
          shaped label floating directly ABOVE the group's top-left corner
          (outside the border, not painted on top of it)"): previously a
          normal-flow, full-width block — the first in-flow child inside this
          `position: relative` root, so it stretched edge-to-edge across the
          top and consumed its own slice of interior height, reading as a
          solid title banner. `position: absolute` + `bottom: 100%` lifts it
          fully above the box (a CSS percentage on `bottom` is relative to
          the containing block's own height, so "100% from the bottom" lands
          exactly level with the top edge), `marginBottom` then pushes it the
          rest of the way clear so it doesn't sit flush on the border —
          matching the "outside its border" requirement literally, not just
          visually. No `right` is set, so the box sizes to its own content
          (a pill), not the group's full width — `maxWidth` + the ellipsis
          trio below keep a long title from outgrowing a narrow group,
          mirroring CardNode.tsx's own identical CLIENT-084 title-truncation
          treatment (`renders as a single line, truncated with an ellipsis
          rather than wrapping`, "Visual design"). */}
      <div
        className="marble-group-node__title marble-group-node__drag-handle"
        style={{
          position: "absolute",
          left: 0,
          bottom: "100%",
          marginBottom: "6px",
          maxWidth: "calc(100% - 16px)",
          boxSizing: "border-box",
          padding: "2px 10px",
          borderRadius: "999px",
          fontSize: "12px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
          background: `color-mix(in srgb, ${group.color} 35%, var(--background-primary))`,
        }}
      >
        {group.title}
      </div>
      {/* CLIENT-089: the fill itself is the new translucent wash (previously
          this div painted only a border, with the interior left fully
          transparent) — `color-mix`-ing the user's color against `transparent`
          (rather than CardNode's own `--background-primary` mix, which would
          paint an opaque surface over whatever's visually "inside" the group,
          cards included) keeps the wash a soft tint over the Canvas/cards
          rather than a solid card-like block. `borderColor` is left as the
          group's own plain, fully-opaque `color` (unchanged from before this
          task) specifically so the border "stays clearly legible against"
          the now-translucent fill, per the same doc sentence. `zIndex: -1`
          is required now that this div actually paints something over its
          own `inset: 0` box: a `position: absolute` child paints above its
          non-positioned siblings by default regardless of DOM order (CSS
          stacking, not document order) — without this, the wash would sit
          on top of the title text above (a plain static in-flow div) rather
          than underneath it, muddying the title CardNode's own analogous
          color wash never has to worry about, since it never layers a
          full-box fill under other in-flow content the way this container
          node does. */}
      {/* Live-testing clarification (2026-09-08, project-owner correction of
          CLIENT-077's original "border-only" framing): a group is only ever
          *selected* via its border band or title (unchanged, `dragHandle`
          above) -- but once selected, the empty interior itself (not a card
          sitting on top of it) should also drag the group, not just the
          12px border band. Reusing the exact same `.marble-group-node__drag-
          handle` class React Flow's `dragHandle` selector already targets
          means no separate drag-start wiring is needed here -- gating the
          class (and the matching `pointerEvents`) on `selected` keeps an
          *unselected* group's interior inert, exactly as CLIENT-077 still
          requires for the initial click-to-select gesture. */}
      <div
        className={
          selected ? "marble-group-node__background marble-group-node__drag-handle" : "marble-group-node__background"
        }
        style={{
          position: "absolute",
          inset: 0,
          zIndex: -1,
          backgroundColor: `color-mix(in srgb, ${group.color} 15%, transparent)`,
          borderStyle: "solid",
          borderColor: group.color,
          borderWidth: borderHovered ? "4px" : "1px",
          borderRadius: `${GROUP_BORDER_RADIUS}px`,
          pointerEvents: selected ? "auto" : "none",
        }}
      />
    </div>
  );
}
