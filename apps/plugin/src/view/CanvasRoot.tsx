// Split out of CanvasView.tsx (CLIENT-114) so it can be unit-tested without
// pulling in the real "obsidian" package, which CanvasView.tsx's FileView
// subclass needs at runtime (not just as types) and which the "obsidian" npm
// package can't provide outside a real Obsidian host (types-only, `main: ""`).
import { useEffect, useRef } from "react";
import { AppLayout } from "./AppLayout.js";

export function CanvasRoot(): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null);

  // CLIENT-122 (docs/client/Chat.md, "Layout"): `position: absolute; inset:
  // 0` below only pins to this div's *parent*'s own edges if that parent
  // (Obsidian's `.view-content`, CanvasView.tsx) actually establishes a CSS
  // positioning context (i.e. isn't `position: static`, the default) --
  // nothing in Obsidian's public API/CSS guarantees that, and this plugin
  // previously just assumed it. If `.view-content` (or the nearest ancestor
  // between it and `<body>`) turns out to be `static`, `inset: 0` silently
  // resolves against a farther, taller ancestor instead -- one that can
  // include Obsidian's own tab header above `.view-content` -- shifting
  // everything inside AppLayout (including the collapsed panel toggles'
  // `top: PANEL_GAP` offset) upward by that header's height, landing them
  // almost entirely above the visible viewport with only their bottom edge
  // showing. That closely matches CLIENT-122's reported symptom. Guarding on
  // `position: static` specifically means this never overrides a real,
  // intentional non-static value some other Obsidian/theme mechanism
  // already relies on -- it only fills in the one case (no positioning
  // context at all) that would otherwise break this div's own `inset: 0`.
  useEffect(() => {
    const parent = rootRef.current?.parentElement;
    if (parent && getComputedStyle(parent).position === "static") {
      parent.setCssStyles({ position: "relative" });
    }
  }, []);

  // CLIENT-114 (docs/client/Canvas.md, "Responsibilities": "The Canvas
  // fills the entire Marble view, edge to edge"): this div's parent is
  // Obsidian's own `.view-content` (`this.contentEl`, CanvasView.tsx) -- a
  // box this plugin doesn't control or override. A plain `width/height: 100%`
  // only fills that box correctly if `.view-content` itself resolves to a
  // definite height with no reserved space; live testing found it falling
  // short at the bottom instead. `position: absolute; inset: 0` pins this
  // div directly to `.view-content`'s edges instead of depending on a
  // percentage-height chain -- the same full-bleed idiom CLIENT-099 already
  // uses one level down for `.marble-app-layout__canvas`.
  return (
    <div ref={rootRef} className="marble-canvas-root" style={{ position: "absolute", inset: 0 }}>
      <AppLayout />
    </div>
  );
}
