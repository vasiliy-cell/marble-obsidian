// CLIENT-183: the actual dropdown UI for the wikilink autocomplete popup
// (CardNode.tsx's `CardEditor` owns all the state/logic -- query detection,
// filtering, keyboard nav, insertion -- this component only renders it).
// Portaled into the same shared escape-hatch node every SelectionToolbar
// consumer already uses (`useSelectionToolbarPortalNode`,
// SelectionToolbarPortal.tsx) rather than a plain child of the editing
// textarea: the textarea's own card ancestor clips overflow (`overflow-y:
// auto` on both the card's content area and the editor itself,
// CardNode.tsx), which would clip a dropdown extending below the card's own
// visible bounds, and that portal node is already established as a plain,
// untransformed sibling of `<ReactFlow>` that flattens into one shared
// stacking context with everything else at the Canvas level -- reusing it
// needs no z-index reasoning of this component's own. `position: fixed`
// (styles.ts) with real viewport pixel coordinates (computed by the caller
// from `getBoundingClientRect()` + `caretCoordinates.ts`) still tracks the
// caret correctly regardless of the Canvas's own pan/zoom transform, since
// that portal node's own ancestors set no `transform` that would otherwise
// give fixed-position descendants a different containing block.
//
// (An earlier version of this portaled straight to `document.body` instead
// -- simpler in isolation, but it turned out to have a real, reproducible
// side effect: dispatching a native `mousedown`/`click` on a node appended
// directly to `document.body`, completely outside every React root's own
// container element, measurably disturbed `react-dom`'s own internal
// selection-tracking state in a way that made a *later*, unrelated test's
// genuine text-selection event silently fail to fire its `onSelect` --
// reproduced by removing just that one dispatch and watching the unrelated
// failure disappear. Portaling into a node that's a real descendant of the
// same Canvas/root tree everything else already renders into avoids that
// class of cross-root interference entirely, not just the test symptom.)
import { createPortal } from "react-dom";
import { useSelectionToolbarPortalNode } from "./SelectionToolbarPortal.js";
import type { VaultFileOption } from "./wikilinkSuggest.js";

export function WikilinkSuggestPopup({
  options,
  highlightedIndex,
  position,
  onSelect,
  onHighlight,
}: {
  options: VaultFileOption[];
  highlightedIndex: number;
  position: { top: number; left: number };
  onSelect: (option: VaultFileOption) => void;
  onHighlight: (index: number) => void;
}): React.JSX.Element | null {
  const portalNode = useSelectionToolbarPortalNode();
  if (!portalNode) return null;

  return createPortal(
    <ul
      className="marble-wikilink-suggest"
      role="listbox"
      aria-label="Wikilink suggestions"
      style={{ top: position.top, left: position.left }}
    >
      {options.map((option, index) => (
        <li
          key={option.path}
          role="option"
          aria-selected={index === highlightedIndex}
          className={
            index === highlightedIndex
              ? "marble-wikilink-suggest__item marble-wikilink-suggest__item--active"
              : "marble-wikilink-suggest__item"
          }
          // Keeps the textarea focused through the click -- a plain click on
          // this <li> would otherwise blur the textarea on mousedown (moving
          // focus here) *before* the click/select logic ever runs, which
          // (per CardEditor's own onBlur) exits editing entirely instead of
          // just inserting the link. `stopPropagation` on both is separately
          // required because this is a portal -- React delivers its events
          // along the *React* tree, not the DOM tree, so an unstopped click
          // here would otherwise keep bubbling past CardEditor into React
          // Flow's own node wrapper and fire as if the card itself had been
          // clicked (`onNodeClick`, Canvas.tsx), which calls `selectCard`
          // and would reset `editingCardId` out from under the very
          // insertion this click is trying to make.
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onMouseEnter={() => onHighlight(index)}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(option);
          }}
        >
          {option.basename}
        </li>
      ))}
    </ul>,
    portalNode,
  );
}
