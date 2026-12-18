// Shared floating "Selection toolbar" shell (CLIENT-085, docs/client/
// Canvas.md, "Selection toolbars": every selectable object -- Card, Edge,
// Group, or a multi-card selection -- gets "the same single, unified
// floating toolbar treatment ... one compact pill-shaped menu of icon
// buttons, sitting just above the selection, with a semi-transparent,
// blurred background ... Every control in it lives in that single menu ...
// never as separate buttons scattered around the object's corners/edges
// that can drift into or overlap each other ... Ask AI ... is always the
// first (leftmost) action ... The whole menu scales inversely with the
// Canvas zoom level ... matching the existing Ask AI trigger's own
// behavior"). This shell owns exactly the chrome the doc calls out as
// shared -- background/blur/pill layout, the zoom-inverse scale, and Ask
// AI's fixed leftmost slot -- so each object type's own specific action set
// (CardToolbar in CardNode.tsx is the first consumer; a Group's and an
// Edge's own toolbars follow, CLIENT-088/089) only ever supplies its own
// buttons as `children`, never reinvents this.
//
// CLIENT-100: rendered via `createPortal` into the dedicated DOM node
// `SelectionToolbarPortal.tsx` exposes (a sibling of `<ReactFlow>` inside
// Canvas.tsx's own container, escaping the stacking context React Flow's
// `.react-flow__viewport` creates via its own `transform`) rather than as a
// plain DOM child of the selected object's own node wrapper. That escape is
// what lets this shell satisfy docs/client/Canvas.md's "renders at the
// highest z-index in the view ... above every other floating element" --
// see SelectionToolbarPortal.tsx's own comment for the full stacking-context
// trace. Positioning follows: since this element is no longer a DOM sibling
// of the selected object, it can no longer resolve `left: 50%`/`bottom: 100%`
// against that object's own box -- `anchor` (a `ScreenAnchor`, canvasAdapter
// .ts) instead carries the object's already hand-projected on-screen
// center-x and top/bottom edges, computed by each consumer the same way
// `computeAskAiTriggerPosition` already projects screen coordinates by hand.
// `left: anchor.centerX` + `transform: translate(-50%, ...)` keeps the
// menu's own center aligned with the object's center regardless of the
// menu's own (variable) width -- the translate percentage resolves against
// the menu's own box, not the object's -- while `scale(1 / zoom)` cancels
// the ambient Canvas zoom out, matching `computeAskAiTriggerPosition`'s own
// screen-size-independent behavior.
//
// CLIENT-111 (docs/client/Canvas.md, "Selection toolbars": the zoom-inverse
// scale keeps the menu "legible and clickable at any zoom, rather than
// shrinking into unusable icons") caps that growth at `MAX_ZOOM_SCALE`.
// Uncapped, `1 / zoom` tracks Canvas.tsx's own `minZoom={0.1}` all the way
// down to 10x -- long past the point where growing further does anything
// for legibility, and far past the pill's own intended size. Clamping to
// `Math.min(1 / zoom, MAX_ZOOM_SCALE)` originally kept the growth curve
// between 1x and 2x zoom-out untouched and simply flattened it below that.
//
// CLIENT-120: live testing on a real zoomed-out Canvas found the toolbar
// *still* far too large relative to the cards on screen even capped at 2x
// (~5x too big, by the project owner's own estimate) -- a 2x linear cap is a
// 4x *area* increase over the toolbar's own designed (zoom = 1) footprint,
// which reads as exactly that kind of "dwarfs the object it's attached to"
// oversized chrome the doc warns against. Lowering `MAX_ZOOM_SCALE` to `1`
// removes that growth entirely: the toolbar never renders larger than its
// own designed size, at any zoom-out level, however far `minZoom` allows --
// it can still legibly *shrink* below that when zoomed in (`MIN_ZOOM_SCALE`
// below, untouched), just never grow past it. This trades away some
// legibility at extreme zoom-out (the toolbar gets relatively smaller
// on-screen as cards keep shrinking past this point) in favor of the doc's
// explicit "should never dwarf the object it's attached to" -- the same
// tradeoff direction the project owner's own live-testing feedback called
// for.
//
// CLIENT-112 is the companion floor: zooming *in* shrinks the same
// `1 / zoom` scale toward 0, and Canvas.tsx's own `maxZoom={4}` lets it
// shrink all the way to scale(0.25) -- the same "unusable icons" failure
// CLIENT-111's doc quote warns against, just from the opposite direction.
// `Math.max(..., MIN_ZOOM_SCALE)` originally stopped that shrink at `0.5`,
// chosen (like `MAX_ZOOM_SCALE` above) to land exactly on an already-tested,
// already-legible boundary rather than an arbitrary new number.
//
// CLIENT-160: live testing at Review Mode's own per-card focus zoom (well
// past 2x) found that same 0.5 floor still reading as cramped/tiny -- half
// the toolbar's designed CSS size is exactly the "unusable icons" failure
// this floor was meant to prevent, just not prevented far enough. Per the
// doc's updated "Selection toolbars" section, `MIN_ZOOM_SCALE` is raised to
// `1` (see its own declaration below): combined with `MAX_ZOOM_SCALE` also
// being `1`, the clamp now collapses to a constant -- the menu renders at
// exactly its designed size across the entire zoom range, no shrink curve
// remains at all. Placement "above" (the default) anchors
// `top` to the object's own top edge (`anchor.topY`) and shifts the menu's
// own box fully above it via `translate(-50%, -100%)` -- the portal
// equivalent of the pre-portal `bottom: 100%`; "below" (ReviewGradeMenu)
// anchors to the object's bottom edge (`anchor.bottomY`) with no vertical
// shift, the equivalent of the pre-portal `top: 100%`.
//
// CLIENT-135 (docs/client/Canvas.md, "Selection toolbars": the menu sits "a
// clear 15px above the selection ... never glued flush to its edge", and "a
// submenu keeps that same ~15px gap from the button that opened it"). The
// gap is baked directly into the translate distance below (`GAP_PX`) rather
// than left to a CSS `margin-bottom`/`margin-top` (the pre-CLIENT-100
// approach, and this file's own prior comment): with `top` -- not `bottom`
// -- driving this element's position, and `height`/`bottom` both `auto`, the
// CSS box model resolves the box's own top edge purely from `top` +
// `margin-top`; a trailing-edge margin on the *opposite* side
// (`margin-bottom` for "above", `margin-top`'s counterpart doesn't apply to
// "below" the same way) never enters that calculation, so it rendered with
// zero actual gap for the default "above" placement regardless of its
// pixel value -- the exact "reads as glued" bug this task fixes. Styles.ts's
// old `margin-bottom`/`margin-top` rules on `.marble-selection-toolbar`/
// `--below` are removed accordingly.
import { createPortal } from "react-dom";
import { useAppState } from "../state/context.js";
import type { ScreenAnchor } from "./canvasAdapter.js";
import { useSelectionToolbarPortalNode } from "./SelectionToolbarPortal.js";

// CLIENT-111 (lowered by CLIENT-120): the most the zoom-inverse scale below
// is allowed to enlarge the toolbar past its designed (zoom = 1) size -- see
// this file's top comment for why. At `1`, this permits no enlargement at
// all past that designed size; only the zoom-in shrink below `MIN_ZOOM_SCALE`
// remains.
const MAX_ZOOM_SCALE = 1;
// CLIENT-160 (docs/client/Canvas.md, "Selection toolbars": "the menu never
// renders smaller than its own designed (zoom = 1) size at any zoom level,
// not even when zoomed in" -- project-owner decision 2026-07-24: confirmed
// live that Review Mode's own per-card focus zoom, well past 2x, was still
// shrinking the menu to CLIENT-112's old 0.5 floor, i.e. half its designed
// CSS size, reading exactly as cramped as CLIENT-147's own min-size fix was
// meant to prevent). Raised to `1`, mirroring `MAX_ZOOM_SCALE` above: the
// zoom-inverse scale can no longer shrink the menu below its designed size
// at any zoom level, only the zoom-out growth stays capped at that same `1`.
const MIN_ZOOM_SCALE = 1;

// CLIENT-135: the ~15px "give it air" gap between this menu (or its
// submenu) and whatever it's anchored to -- see this file's top comment for
// why it lives in the transform rather than a CSS margin.
const GAP_PX = 15;

export function SelectionToolbar({
  onAskAi,
  className,
  children,
  placement = "above",
  anchor,
}: {
  // Omitted only when this selection's Ask AI action is already covered
  // elsewhere (AskAiTrigger.tsx still covers "text"/"edge"/"group" selection
  // until CLIENT-088/089 migrate those onto this same shell) -- never
  // rendered alongside another Ask AI trigger for the same selection, since
  // two would be exactly the "buttons scattered/overlap" bug this shell
  // exists to prevent.
  onAskAi?: () => void;
  // An extra class alongside "marble-selection-toolbar" -- e.g. CardToolbar
  // keeps its own pre-existing "marble-card-node__toolbar" so its existing
  // tests/selectors still find it.
  className?: string;
  children?: React.ReactNode;
  // CLIENT-095 (docs/client/Review.md, "Rating": the review grade menu sits
  // "neatly below the card", not above it like every other selection's own
  // toolbar) -- every other consumer (CardToolbar, EdgeToolbar) wants the
  // pre-existing "just above the selection" placement, so this defaults to
  // "above" and only ReviewGradeMenu.tsx opts into "below".
  placement?: "above" | "below";
  // Screen-space anchor (canvasAdapter.ts's `ScreenAnchor`) for the selected
  // object this toolbar belongs to -- see this file's own top comment.
  anchor: ScreenAnchor;
}): React.JSX.Element | null {
  const zoom = useAppState((state) => state.viewport.zoom);
  const portalNode = useSelectionToolbarPortalNode();
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();
  const below = placement === "below";

  if (!portalNode) return null;

  return createPortal(
    <div
      className={[
        "marble-selection-toolbar",
        below && "marble-selection-toolbar--below",
        "nodrag",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        position: "absolute",
        left: anchor.centerX,
        top: below ? anchor.bottomY : anchor.topY,
        transformOrigin: below ? "center top" : "center bottom",
        transform: `translate(-50%, ${below ? `${GAP_PX}px` : `calc(-100% - ${GAP_PX}px)`}) scale(${Math.max(Math.min(1 / zoom, MAX_ZOOM_SCALE), MIN_ZOOM_SCALE)})`,
      }}
      onClick={stop}
      onDoubleClick={stop}
      onMouseDown={stop}
    >
      {onAskAi && (
        <button
          type="button"
          className="marble-selection-toolbar__ask-ai marble-button marble-button--primary"
          onClick={onAskAi}
        >
          Ask AI
        </button>
      )}
      {children}
    </div>,
    portalNode,
  );
}

// CLIENT-086 (docs/client/Canvas.md, "Selection toolbars": a card's "Default
// Side"/"Change Color" actions each open "a small submenu directly below it
// ... Both submenus use CLIENT-085's shared toolbar shell/styling"). This is
// that shared submenu shell -- the same pill/blur/shadow treatment as the
// top-level `SelectionToolbar` above, just a vertical stack rather than a
// row, and positioned directly below whichever icon button opened it rather
// than above the object. It carries no zoom-inverse `transform` of its own:
// it renders as a plain descendant of the already-scaled `SelectionToolbar`
// shell, so it inherits that ancestor's CSS `transform` automatically
// (transforms apply to a whole subtree) -- applying a second `scale(1/zoom)`
// here would compound onto the parent's and end up double-scaled. The
// triggering icon button must be wrapped in a
// `marble-selection-toolbar__submenu-anchor` sibling (`position: relative`,
// styles.ts) so this submenu's own `position: absolute; top: 100%` resolves
// against that button rather than the whole outer toolbar shell -- unaffected
// by CLIENT-100's portal move above, since that's purely a change to where
// `SelectionToolbar`'s own root div sits in the DOM, not how its own
// descendants lay out relative to each other.
export function ToolbarSubmenu({ children }: { children?: React.ReactNode }): React.JSX.Element {
  return (
    <div className="marble-selection-toolbar__submenu" role="menu">
      {children}
    </div>
  );
}

// CLIENT-157 (architect review, 2026-07-24: the 5-hex preset row and its
// swatch-button JSX were copy-pasted verbatim across CardNode.tsx/
// GroupNode.tsx/MarbleEdge.tsx's own Change Color submenus). One shared
// component, alongside the SelectionToolbar/ToolbarSubmenu shell those same
// three consumers already share, rather than three per-entity copies of both
// the preset array and the row markup. Plain hex literals, not Obsidian theme
// variables -- unlike this shell's own chrome (styles.ts, whose own tests
// assert no hardcoded hex), these are literal user-facing color choices, the
// same kind of arbitrary value `card.color`/`group.color`/`edge.color`
// already store, not part of the plugin's own theme-adaptive UI. `onSelect`
// (rather than this component reading/writing the entity itself) keeps it
// agnostic to which of the three entity types -- and which store action --
// is selecting a color, the same shape `ToolbarSubmenu`'s own `children`
// keeps it agnostic to which buttons it hosts.
const TOOLBAR_COLOR_PRESETS: readonly string[] = [
  "#e06c75",
  "#e5a76a",
  "#e5d76a",
  "#7ec699",
  "#6ca0e5",
];

export function ColorPresetSwatches({
  locked,
  onSelect,
}: {
  locked: boolean;
  onSelect: (preset: string) => void;
}): React.JSX.Element {
  return (
    <div className="marble-toolbar-color-presets">
      {TOOLBAR_COLOR_PRESETS.map((preset) => (
        <button
          key={preset}
          type="button"
          className="marble-toolbar-color-preset"
          aria-label={`Set color ${preset}`}
          style={{ backgroundColor: preset }}
          disabled={locked}
          onClick={() => onSelect(preset)}
        />
      ))}
    </div>
  );
}
