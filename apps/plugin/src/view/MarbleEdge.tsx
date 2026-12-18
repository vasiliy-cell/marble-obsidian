// The custom "relationship" edge type (CLIENT-088, docs/client/Canvas.md,
// "Edges" / "Selection toolbars": every Edge gets the same Selected-state
// floating toolbar shell as a Card/Group -- Change Color, Line Style,
// Delete -- plus an inline-editable label, "the same way a card's title is
// (click into it, type, done)"). React Flow's own bundled default edge type
// has no room for either (a bare SVG path, no attachable DOM children beyond
// a plain string `label`) -- `EdgeLabelRenderer` is what gives this an
// actual DOM node, positioned at the edge's midpoint inside the same zoomed
// `.react-flow__viewport` pane a Card's own node wrapper lives in
// (`@xyflow/react`'s source, traced directly: the `.react-flow__
// edgelabel-renderer` portal target sits inside `<Viewport>` alongside
// `EdgeRenderer`/`NodeRenderer`), so it needs no hand-rolled pan/zoom
// projection the way CLIENT-052's multi-select toolbar (or the pre-
// CLIENT-088 Ask AI trigger for an edge selection, canvasAdapter.ts's
// `computeAskAiTriggerPosition`) needed -- `labelX`/`labelY` are already in
// flow coordinate space, and the ambient CSS transform on that shared pane
// applies pan/zoom for free.
import { useState } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getSmoothStepPath,
  getStraightPath,
  type Edge as FlowEdge,
  type EdgeProps,
} from "@xyflow/react";
import type { Edge, EdgeArrowStyle, EdgeLineStyle } from "@marble/types";
import { useOptionalAppState, useOptionalAppStore } from "../state/context.js";
import {
  addContextPillForSelection,
  deleteEdge,
  goToEdgeSource,
  goToEdgeTarget,
  setEdgeArrowStyle,
  setEdgeColor,
  setEdgeLabel,
  setEdgeLineStyle,
} from "../state/actions.js";
import { computeEdgeToolbarAnchor } from "./canvasAdapter.js";
import { ColorPresetSwatches, SelectionToolbar, ToolbarSubmenu } from "./SelectionToolbar.js";
import {
  ChangeColorIcon,
  LineStyleCurvedIcon,
  LineStyleDashedIcon,
  LineStyleStepIcon,
  LineStyleStraightIcon,
} from "./icons.js";

// CLIENT-139 (docs/client/Canvas.md, "Edges"): each option's `label` is now
// the button's accessible name (`aria-label`) rather than visible text -- the
// icon itself is what a sighted user reads to tell the four apart, the same
// show-don't-tell treatment as the Change Color swatches above.
const LINE_STYLE_OPTIONS: ReadonlyArray<{ value: EdgeLineStyle; label: string; Icon: () => React.JSX.Element }> = [
  { value: "default", label: "Curved", Icon: LineStyleCurvedIcon },
  { value: "straight", label: "Straight", Icon: LineStyleStraightIcon },
  { value: "step", label: "Step", Icon: LineStyleStepIcon },
  { value: "dashed", label: "Dashed", Icon: LineStyleDashedIcon },
];

// CLIENT-195 (docs/data-model/Edge.md: `arrowStyle` is "none" / "forward" /
// "both"). No canonical doc mandates glyph icons for this submenu the way
// Canvas.md's "Edges" section does for Line Style ("small visual glyphs ...
// rather than text labels") -- that requirement is scoped to Line Style by
// name, so this uses plain text labels instead of inventing a new icon
// design. A future design pass may want glyphs to match Line Style's
// treatment -- not this task's call.
const ARROW_STYLE_OPTIONS: ReadonlyArray<{ value: EdgeArrowStyle; label: string }> = [
  { value: "none", label: "None" },
  { value: "forward", label: "One-way" },
  { value: "both", label: "Both" },
];

export type MarbleFlowEdge = FlowEdge<{ edge: Edge; locked: boolean; onAskAi?: () => void }>;

// Inline-editable label (CLIENT-088, docs/client/Canvas.md, "Edges": "An
// edge's label is user-editable the same way a card's title is (click into
// it, type, done) -- a blank label renders no text, it does not need one").
// Mirrors CardNode.tsx's own CardTitle/CardTitleEditor split -- double-click
// to enter, blur/Escape/Enter to leave, live-writing on every keystroke
// rather than a separate commit step. `useOptionalAppStore` (not
// `useAppStore`) keeps this safe in the same store-less rendering contexts
// CardNode.tsx's own title already tolerates (Canvas.test.tsx's raw-
// `<ReactFlow>` edge-rendering tests, no `AppStoreProvider`) -- editing
// simply no-ops there.
//
// CLIENT-212 (docs/client/Canvas.md, "Edges", project-owner decision
// 2026-08-30, superseding CLIENT-088's "an empty label still leaves a real,
// discoverable click target"): `editing` is now lifted to MarbleEdge (owned
// there, passed down) rather than local `useState` here -- the Selected-
// state toolbar's new "Add label" action and a double-click anywhere on the
// edge path (MarbleEdge's own `<BaseEdge onDoubleClick>` below) both need to
// enter this same state, not only a double-click on this pill itself. When
// not editing and the label is empty, this renders nothing at all -- no
// pill, no click target -- matching native Obsidian Canvas's bare
// unlabeled line.
function EdgeLabel({
  edge,
  locked,
  editing,
  onStartEditing,
  onStopEditing,
}: {
  edge: Edge;
  locked: boolean;
  editing: boolean;
  onStartEditing: () => void;
  onStopEditing: () => void;
}): React.JSX.Element {
  const store = useOptionalAppStore();
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();

  if (editing) {
    return (
      <input
        type="text"
        className="marble-edge__label-editor nodrag nopan"
        aria-label="Edit edge label"
        value={edge.label ?? ""}
        readOnly={locked}
        autoFocus
        onChange={(event) => {
          if (locked || !store) return;
          setEdgeLabel(store, edge.id, event.target.value);
        }}
        onBlur={onStopEditing}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter") event.currentTarget.blur();
        }}
        onClick={stop}
        onDoubleClick={stop}
        onMouseDown={stop}
      />
    );
  }

  // No label and not editing: no visible chrome, no click target (docs/
  // client/Canvas.md, "Edges": "An unlabeled edge renders as a bare line
  // ... no midpoint hitbox, no empty pill").
  if (!edge.label) return <></>;

  return (
    <div
      className="marble-edge__label nodrag nopan"
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (!store || locked) return;
        onStartEditing();
      }}
    >
      {edge.label}
    </div>
  );
}

// Selected-state floating toolbar (docs/client/Canvas.md, "Selection
// toolbars": "an Edge: Change Color, Line Style, Delete"). Built on the same
// shared `SelectionToolbar` shell CardToolbar (CardNode.tsx) uses --
// background/blur/pill layout, propagation-stopping, the zoom-inverse scale,
// and Ask AI's dedicated leftmost slot all come from there; this only
// supplies the edge-specific buttons. Change Color's presets/picker (and
// their CSS) are the exact same swatch treatment CardToolbar's own Change
// Color submenu already established -- literally the same classes, not a
// duplicated ruleset, since the shape is identical and only the underlying
// entity differs.
function EdgeToolbar({
  edge,
  locked,
  onAskAi,
  labelX,
  labelY,
  onAddLabel,
}: {
  edge: Edge;
  locked: boolean;
  onAskAi?: () => void;
  // The edge's own rendered label midpoint, in flow coordinates (already
  // computed by MarbleEdge's own path function, below) -- CLIENT-100's
  // anchor for this toolbar (canvasAdapter.ts's `computeEdgeToolbarAnchor`).
  labelX: number;
  labelY: number;
  // CLIENT-212 (docs/client/Canvas.md, "Selection toolbars": "an Edge:
  // Change Color, Line Style, Add/Edit Label, Delete"): opens the same
  // inline input `EdgeLabel`'s own double-click already uses -- owned by
  // MarbleEdge (below) so this button and a double-click on the edge path
  // enter the identical editing state.
  onAddLabel: () => void;
}): React.JSX.Element {
  const store = useOptionalAppStore();
  const viewport = useOptionalAppState((state) => state.viewport, { zoom: 1, pan: { x: 0, y: 0 } });
  const [openSubmenu, setOpenSubmenu] = useState<"color" | "lineStyle" | "arrowStyle" | null>(null);
  const toggleSubmenu = (name: "color" | "lineStyle" | "arrowStyle"): void =>
    setOpenSubmenu((current) => (current === name ? null : name));
  const currentLineStyle: EdgeLineStyle = edge.lineStyle ?? "default";
  const currentArrowStyle: EdgeArrowStyle = edge.arrowStyle ?? "forward";

  return (
    <SelectionToolbar
      className="marble-edge__toolbar"
      anchor={computeEdgeToolbarAnchor(labelX, labelY, viewport)}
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
          className="marble-button marble-edge__toolbar-color-toggle"
          aria-label="Change color"
          aria-expanded={openSubmenu === "color"}
          disabled={locked}
          onClick={() => toggleSubmenu("color")}
        >
          {/* CLIENT-117: same real SVG icon swap as CardToolbar's own
              Change Color button -- see icons.tsx's own comment. */}
          <ChangeColorIcon />
        </button>
        {openSubmenu === "color" && (
          <ToolbarSubmenu>
            <ColorPresetSwatches
              locked={locked}
              onSelect={(preset) => {
                if (!store) return;
                setEdgeColor(store, edge.id, preset);
                setOpenSubmenu(null);
              }}
            />
            <input
              type="color"
              className="marble-edge__toolbar-color"
              aria-label="Custom color"
              value={edge.color ?? "#ffffff"}
              disabled={locked}
              onChange={(event) => {
                if (!store) return;
                setEdgeColor(store, edge.id, event.target.value);
              }}
            />
          </ToolbarSubmenu>
        )}
      </div>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-button marble-edge__toolbar-line-style-toggle"
          aria-label="Line style"
          aria-expanded={openSubmenu === "lineStyle"}
          disabled={locked}
          onClick={() => toggleSubmenu("lineStyle")}
        >
          ┄
        </button>
        {openSubmenu === "lineStyle" && (
          <ToolbarSubmenu>
            <div className="marble-edge__toolbar-line-style-options">
              {LINE_STYLE_OPTIONS.map((option) => {
                const Icon = option.Icon;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className="marble-button marble-edge__toolbar-line-style-option"
                    aria-label={option.label}
                    aria-pressed={currentLineStyle === option.value}
                    disabled={locked}
                    onClick={() => {
                      if (!store) return;
                      setEdgeLineStyle(store, edge.id, option.value);
                      setOpenSubmenu(null);
                    }}
                  >
                    <Icon />
                  </button>
                );
              })}
            </div>
          </ToolbarSubmenu>
        )}
      </div>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-button marble-edge__toolbar-arrow-style-toggle"
          aria-label="Arrow style"
          aria-expanded={openSubmenu === "arrowStyle"}
          disabled={locked}
          onClick={() => toggleSubmenu("arrowStyle")}
        >
          →
        </button>
        {openSubmenu === "arrowStyle" && (
          <ToolbarSubmenu>
            <div className="marble-edge__toolbar-arrow-style-options">
              {ARROW_STYLE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="marble-button marble-edge__toolbar-arrow-style-option"
                  aria-pressed={currentArrowStyle === option.value}
                  disabled={locked}
                  onClick={() => {
                    if (!store) return;
                    setEdgeArrowStyle(store, edge.id, option.value);
                    setOpenSubmenu(null);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </ToolbarSubmenu>
        )}
      </div>
      {/* CLIENT-212 (docs/client/Canvas.md, "Edges" + "Selection toolbars":
          "A label is added either via an explicit 'Add label' action on the
          edge's own Selected-state toolbar ... or by double-clicking
          directly on the edge path; either opens the same inline input").
          Plain direct action, matching Go to source/target below -- opens
          `EdgeLabel`'s editing state, the same one a path double-click
          (MarbleEdge's own `<BaseEdge onDoubleClick>`) enters. */}
      <button
        type="button"
        className="marble-button marble-edge__toolbar-add-label"
        disabled={locked}
        onClick={onAddLabel}
      >
        {edge.label ? "Edit label" : "Add label"}
      </button>
      {/* CLIENT-196 (docs/data-model/Edge.md, "arrowStyle never alters
          fromId/toId ... for ... edge navigation"; docs/client/Review.md's
          `focusCard`/camera.ts path). Direction is read from the edge's
          canonical `fromCardId`/`toCardId`, never `arrowStyle` -- these two
          buttons stay available and mean the same thing regardless of
          which way (or whether) the arrowhead points. Plain text buttons,
          not a submenu -- each is a single direct action with no options to
          pick, unlike Change Color/Line Style/Arrow Style above. */}
      <button
        type="button"
        className="marble-button marble-edge__toolbar-go-to-source"
        onClick={() => store && goToEdgeSource(store, edge.id)}
      >
        Go to source
      </button>
      <button
        type="button"
        className="marble-button marble-edge__toolbar-go-to-target"
        onClick={() => store && goToEdgeTarget(store, edge.id)}
      >
        Go to target
      </button>
      <button
        type="button"
        className="marble-button marble-button--destructive marble-edge__toolbar-delete"
        disabled={locked}
        onClick={() => store && deleteEdge(store, edge.id)}
      >
        Delete
      </button>
    </SelectionToolbar>
  );
}

// docs/client/Canvas.md, "Edges": "An edge ... is a thicker, more visually
// confident line than a bare default ... the arrowhead itself should read
// clearly." `strokeWidth` defaults to 2.5px (up from React Flow's ~1px
// bundled default) on every edge regardless of `lineStyle`/`color` --
// canvasAdapter.ts's own `markerEnd` bump (12.5px -> 10px, CLIENT-104) is
// the arrowhead half of the same requirement. Only `lineStyle === "dashed"`
// adds a
// `strokeDasharray`; `edge.color`, when set, arrives already resolved to an
// inline `style.stroke` (canvasAdapter.ts) and is spread in last so it wins
// over nothing else in this object (neither `strokeWidth` nor
// `strokeDasharray` is a color, so there's no real conflict to order
// around) -- an uncolored edge keeps the theme's own default stroke
// (styles.ts), unchanged from before this task.
export function MarbleEdge({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  style,
  markerStart,
  markerEnd,
  selected,
  data,
}: EdgeProps<MarbleFlowEdge>): React.JSX.Element {
  // CardNode.tsx's own CardToolbar never has to guard on this -- Canvas.tsx
  // always mounts inside an `AppStoreProvider`, and this app's store-less
  // test contexts (Canvas.test.tsx's raw `<ReactFlow>` edge-rendering tests)
  // never select a Card node, so CardToolbar simply never renders there.
  // These same tests *do* mark an Edge selected (to assert React Flow's own
  // `selected` class), so `EdgeToolbar` needs an explicit guard --
  // `SelectionToolbar` unconditionally calls `useAppState`, which throws
  // outside a provider.
  const store = useOptionalAppStore();
  const edge = data?.edge;
  const locked = data?.locked ?? false;
  const lineStyle: EdgeLineStyle = edge?.lineStyle ?? "default";
  // CLIENT-212: the label's editing state lives here, one level above
  // `EdgeLabel`/`EdgeToolbar`, so all three of this edge's entry points --
  // double-clicking the label pill (existing label only), the toolbar's new
  // "Add label"/"Edit label" action, and double-clicking the edge path
  // itself (below, the hand-rendered wide invisible path) -- open the
  // identical editing state rather than each owning a disconnected copy.
  const [editingLabel, setEditingLabel] = useState(false);
  const startEditingLabel = (): void => {
    if (locked || !store) return;
    setEditingLabel(true);
  };
  const stopEditingLabel = (): void => setEditingLabel(false);

  const [path, labelX, labelY] =
    lineStyle === "straight"
      ? getStraightPath({ sourceX, sourceY, targetX, targetY })
      : lineStyle === "step"
        ? getSmoothStepPath({
            sourceX,
            sourceY,
            sourcePosition,
            targetX,
            targetY,
            targetPosition,
            // "step (angular, right-angle routing)" -- a 0 border radius is
            // exactly React Flow's own built-in "step" type (as opposed to
            // "smoothstep"'s rounded corners, traced directly in
            // `@xyflow/react`'s bundled `StepEdge` source).
            borderRadius: 0,
          })
      : getBezierPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
          // CLIENT-140 (docs/client/Canvas.md, "Edges": the default bezier
          // "uses a noticeably smoother, more pronounced bend than React
          // Flow's own out-of-the-box default ... a gentle, clearly-curved
          // arc rather than a nearly-straight line with barely-rounded
          // ends"). React Flow's own bundled default curvature is 0.25
          // (`@xyflow/system`'s `getBezierPath`); doubling it is a single
          // parameter bump, not a different routing algorithm -- `straight`/
          // `step` above call their own distinct path functions entirely,
          // so neither is touched by this.
          curvature: 0.5,
        });

  const pathStyle: React.CSSProperties = {
    strokeWidth: 2.5,
    ...(lineStyle === "dashed" ? { strokeDasharray: "8 6" } : {}),
    ...style,
  };

  const hasMidpointChrome = editingLabel || Boolean(edge?.label);

  return (
    <>
      <BaseEdge id={id} path={path} markerStart={markerStart} markerEnd={markerEnd} style={pathStyle} />
      {/* CLIENT-212 (docs/client/Canvas.md, "Edges": "A label is added
          either via an explicit 'Add label' action on the edge's own
          Selected-state toolbar ... or by double-clicking directly on the
          edge path"). `BaseEdge`'s own bundled invisible "interaction" path
          (`@xyflow/react`'s internal `interactionWidth`, 20px by default) is
          what actually catches a click anywhere near the thin 2.5px visible
          stroke -- but it's rendered internally with no way to attach a
          handler to it. This is that same widened hit-target, rendered by
          hand alongside it (identical `path` geometry) purely to carry
          `onDoubleClick`, so a double-click anywhere along the line -- not
          only its exact 2.5px stroke -- opens the same editing state a
          labeled edge's pill double-click already used. */}
      <path
        className="marble-edge__hit-area"
        d={path}
        fill="none"
        stroke="transparent"
        strokeWidth={20}
        style={{ pointerEvents: "stroke" }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          startEditingLabel();
        }}
      />
      {edge && (
        <EdgeLabelRenderer>
          <div
            className="marble-edge__node"
            style={{
              position: "absolute",
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
              // CLIENT-212: no midpoint click target at all once there's
              // nothing to show there (docs/client/Canvas.md, "Edges": "no
              // midpoint hitbox, no empty pill") -- `EdgeLabel` itself
              // renders nothing in that case too, but the wrapper must also
              // stop intercepting clicks/double-clicks so they fall through
              // to the edge path underneath instead.
              pointerEvents: selected || hasMidpointChrome ? "all" : "none",
            }}
            onClick={(event) => event.stopPropagation()}
          >
            {selected && store && (
              <EdgeToolbar
                edge={edge}
                locked={locked}
                onAskAi={data?.onAskAi}
                labelX={labelX}
                labelY={labelY}
                onAddLabel={startEditingLabel}
              />
            )}
            <EdgeLabel
              edge={edge}
              locked={locked}
              editing={editingLabel}
              onStartEditing={startEditingLabel}
              onStopEditing={stopEditingLabel}
            />
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
