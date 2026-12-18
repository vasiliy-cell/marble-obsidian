// React's `act()` (used by state/context.test.tsx) requires this flag to
// know it's running inside a test environment.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
