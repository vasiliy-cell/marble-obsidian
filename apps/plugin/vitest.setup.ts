import { readFileSync } from "node:fs";

// React's `act()` (used by state/context.test.tsx) requires this flag to
// know it's running inside a test environment.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Obsidian plugins can't inject a `<style>` tag at runtime -- all CSS ships
// via the static styles.css, view/marble.css concatenated in at build time
// (esbuild.config.mjs) -- but *this* is test-only harness setup, never part
// of the real plugin bundle. Many tests across this suite assert real
// computed styles (getComputedStyle) that only resolve correctly if Marble's
// actual rules are present in the document for jsdom's own CSS engine to
// apply; the pre-2026-12 code got this for free because AppLayout.tsx used
// to inject a `<style>` tag as a module-load side effect every test
// importing it inherited. Doing it once, globally, here reproduces that
// same ambient effect without any plugin code creating a `<style>` element.
document.head.appendChild(
  Object.assign(document.createElement("style"), {
    textContent: readFileSync("src/view/marble.css", "utf8"),
  }),
);

// jsdom implements no layout engine, so it has no ResizeObserver — React
// Flow (view/Canvas.tsx) uses one to track its container's size. A no-op
// stub is enough for tests: they only assert on data/behavior, never on
// pixel measurements.
//
// This also means React Flow never DOM-measures node dimensions in tests,
// so it never computes Handle positions from a node's real layout — tests
// that need an edge to actually render (e.g. Canvas.test.tsx's edge test)
// must give their nodes explicit `width`/`height`/`handles` so React Flow
// treats them as pre-measured, per React Flow's own supported mechanism
// for headless/SSR rendering. (A real `ResizeObserver`-driven measurement
// path was tried and rejected here: it bottoms out in React Flow needing
// `window.DOMMatrixReadOnly` to parse a CSS `transform` string, which
// jsdom doesn't implement — polyfilling a correct CSS transform-list
// parser is out of scope for this test harness.)
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
(globalThis as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver =
  ResizeObserverStub;

// `setCssProps`/`setCssStyles` are methods the real Obsidian app patches
// onto `HTMLElement.prototype` at runtime (obsidian.d.ts only declares their
// *types*, for every Obsidian-aware file to use instead of a raw `el.style.x
// = y` assignment -- the Community Plugins review flags that pattern
// directly). jsdom has no such patching, so any code path exercised under
// vitest needs its own stand-in; a plain pass-through onto the element's
// real `style` property reproduces the same visible effect these call sites
// actually rely on (CanvasRoot.tsx, caretCoordinates.ts).
if (!("setCssStyles" in HTMLElement.prototype)) {
  HTMLElement.prototype.setCssStyles = function (styles: Partial<CSSStyleDeclaration>): void {
    Object.assign(this.style, styles);
  };
}
if (!("setCssProps" in HTMLElement.prototype)) {
  HTMLElement.prototype.setCssProps = function (props: Record<string, string>): void {
    for (const [key, value] of Object.entries(props)) {
      this.style.setProperty(key, value);
    }
  };
}

// jsdom implements no layout engine, so `document.elementFromPoint` doesn't
// exist at all (real browsers use it for hit-testing under the cursor).
// React Flow's own connection-dragging code (`@xyflow/system`'s XYHandle)
// already treats a missing/null result from it as just one signal among
// several — it falls back to locating the *closest* handle from measured
// node/handle bounds (Canvas.test.tsx's CLIENT-038 tests rely on exactly
// this fallback to drive a real onConnect) — so a stub returning `null` is
// enough; it must exist as a function at all, or React Flow throws instead
// of falling back.
(document as unknown as { elementFromPoint: () => null }).elementFromPoint = () => null;
