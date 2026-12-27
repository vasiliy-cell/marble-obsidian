// CLIENT-183: positioning the wikilink suggest popup needs the on-screen
// pixel location of a `<textarea>`'s caret -- but `selectionStart` is only a
// character offset, and a plain textarea exposes no API that turns that
// into coordinates (unlike `contenteditable`, which has `Range.
// getBoundingClientRect`). The standard workaround (the same technique
// behind the long-standing `component/textarea-caret-position` package):
// clone the textarea's own text-layout-relevant computed styles onto a
// hidden mirror `<div>`, fill it with the value up to the caret, insert a
// marker `<span>` at that exact point, and read the marker's own
// `offsetTop`/`offsetLeft` -- the mirror reproduces the textarea's line
// wrapping closely enough for a suggest popup's "roughly under the caret"
// positioning need (pixel-perfect isn't required; jsdom itself has no
// layout engine at all, so this can only ever be exercised for real in a
// live browser/Electron regardless).
const MIRROR_PROPERTIES = [
  "boxSizing",
  "width",
  "height",
  "overflowX",
  "overflowY",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "borderStyle",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "fontStretch",
  "fontSize",
  "fontFamily",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "tabSize",
  "textAlign",
  "textTransform",
  "textIndent",
  "textDecoration",
  "whiteSpace",
  "wordWrap",
  "overflowWrap",
] as const;

export interface CaretCoordinates {
  // Relative to the textarea's own top-left border edge, already netted
  // against its current scroll offset. These are unscaled CSS-pixel values
  // (measured off a mirror `<div>` appended straight to `document.body`,
  // never a descendant of React Flow's own zoom/pan-transformed pane) --
  // callers on a canvas that can be zoomed must run them through
  // `computeFixedScreenPosition` below, not add them to
  // `textarea.getBoundingClientRect()` directly (see CLIENT-185).
  top: number;
  left: number;
  height: number;
}

// CLIENT-185 (project-owner report 2026-08-08, live testing: the CLIENT-183
// wikilink suggest popup rendered pinned near the bottom-right corner of the
// whole window instead of near the caret). First root cause: the popup's
// position was computed as `textarea.getBoundingClientRect() + caretCoords`,
// mixing two different coordinate scales -- `getBoundingClientRect()`
// returns the textarea's real *on-screen* rect, already shrunk/grown by
// React Flow's own pan/zoom transform on its ancestor pane, while
// `getCaretCoordinates` (above) measures off an out-of-tree mirror `<div>`
// that inherits the textarea's *authored* `getComputedStyle` font metrics --
// unaffected by any ancestor transform, since a CSS transform never changes a
// descendant's own computed style values, only how it paints. Multiplying by
// `zoom` converts the mirror's authored-pixel offset into the same
// on-screen-pixel scale `rect` is already in -- necessary, but not
// sufficient (see second root cause below).
//
// Second root cause (re-verified live in marble-test-vault 2026-08-19, after
// the `zoom` fix above still rendered the popup off the right edge of the
// window entirely): `getBoundingClientRect()` is relative to the true
// browser viewport, but this popup renders `position: fixed`, and Obsidian's
// own core CSS sets `contain: strict` on `.workspace-leaf.mod-active` (each
// pane is CSS-contained for render-isolation between split panes) -- per the
// CSS Containment spec, `contain: strict` (like a `transform`) establishes a
// *new containing block* for any `position: fixed` descendant. So this
// popup's "fixed" coordinates were never actually relative to the window --
// they were relative to that leaf pane's own box, which starts well inside
// the window (after the left sidebar + tab bar). Confirmed live: the leaf's
// own `getBoundingClientRect()` was `{left: 244, top: 40}`, and the popup's
// *rendered* position was off by exactly that amount from what this
// function computed. Fix: take the same `position: absolute`-inside-a-
// portal approach `SelectionToolbar.tsx` already uses successfully for this
// exact problem (`anchor.centerX`/`topY`, `position: "absolute"`) --
// subtract the portal node's own on-screen rect (`origin`) from `rect`
// before adding the caret offset, so the result is relative to the portal
// node's own padding box, matching `WikilinkSuggestPopup.tsx`'s `<ul>` now
// using `position: absolute` instead of `fixed`.
export function computeFixedScreenPosition(
  rect: { top: number; left: number },
  caret: CaretCoordinates,
  zoom: number,
  origin: { top: number; left: number } = { top: 0, left: 0 },
): { top: number; left: number } {
  return {
    top: rect.top - origin.top + (caret.top + caret.height) * zoom,
    left: rect.left - origin.left + caret.left * zoom,
  };
}

export function getCaretCoordinates(el: HTMLTextAreaElement, position: number): CaretCoordinates {
  const doc = el.ownerDocument;
  const computed = (doc.defaultView ?? window).getComputedStyle(el);

  const mirror = doc.createElement("div");
  const mirrorStyles: Partial<CSSStyleDeclaration> = {
    position: "absolute",
    visibility: "hidden",
    top: "0",
    left: "-9999px",
  };
  for (const prop of MIRROR_PROPERTIES) {
    mirrorStyles[prop] = computed[prop];
  }
  mirror.setCssStyles(mirrorStyles);

  doc.body.appendChild(mirror);

  const value = el.value;
  mirror.textContent = value.slice(0, position);
  const marker = doc.createElement("span");
  // Zero-width, but real content -- an empty <span> can collapse to zero
  // size in some layout contexts, which would make its own offsetTop/
  // offsetLeft meaningless at the very start/end of the text.
  marker.textContent = "​";
  mirror.appendChild(marker);
  // A trailing character after the marker keeps trailing whitespace/newlines
  // before the caret from being collapsed away by normal HTML whitespace
  // handling, which would otherwise pull the marker's own position leftward.
  mirror.appendChild(doc.createTextNode(value.slice(position) || "."));

  const coordinates: CaretCoordinates = {
    top: marker.offsetTop - el.scrollTop,
    left: marker.offsetLeft - el.scrollLeft,
    height: marker.offsetHeight,
  };

  doc.body.removeChild(mirror);
  return coordinates;
}
