// Camera focus animation (docs/client/Canvas.md, "Viewport & camera":
// "Review: focus(cardId) -> Canvas: smooth pan + zoom + optional highlight
// ... Transitions animate (never teleport) and the user can interrupt
// them."). This is a hand-rolled tween over `setViewport` calls rather than
// React Flow/d3-zoom's own curved-zoom transition: d3-zoom's interpolator
// divides by the container's real screen width, and jsdom (this project's
// test environment, see vitest.setup.ts) implements no layout engine, so
// every element's bounding rect is zero-sized there — that division
// produces NaN and the animation is untestable. Tweening `pan`/`zoom`
// directly keeps "viewport state lives in the app store, not React Flow"
// (docs/client/Canvas.md, CLIENT-004) and is deterministic to test.
import type { Position, ViewportState } from "@marble/types";
import { resolveCardFootprint, type CardFootprint } from "@marble/shared";
import type { AppStore } from "../state/appStore.js";
import { setViewport } from "../state/actions.js";

export const FOCUS_ZOOM = 1.5;
export const FOCUS_DURATION_MS = 400;

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// CLIENT-235 (live-testing report 2026-09-11: the double-click zoom-focus
// feature "doesn't work for filenode"): widened from a concrete `Card`
// parameter to this minimal structural shape -- a NoteNode (packages/types'
// own `NoteNode`) has the identical `id`/`position`/optional `size` shape
// Card does, so the exact same centering math applies to it unchanged; a
// Card still satisfies this type with no caller-side change needed.
interface FocusableEntity {
  id: string;
  position: Position;
  size?: CardFootprint;
}

/**
 * The viewport that centers `entity` (a Card or NoteNode) in a container of
 * `containerSize` at `zoom`, using its real footprint (CLIENT-049's `size`,
 * CLIENT-056) — falling back to the fixed assumed footprint via
 * `resolveCardFootprint` for an entity with no real size yet — to find its
 * visual middle rather than its top-left corner.
 */
export function computeFocusTarget(
  entity: FocusableEntity,
  containerSize: { width: number; height: number },
  zoom: number = FOCUS_ZOOM,
): ViewportState {
  const footprint = resolveCardFootprint(entity.size);
  const centerX = entity.position.x + footprint.width / 2;
  const centerY = entity.position.y + footprint.height / 2;
  return {
    zoom,
    pan: {
      x: containerSize.width / 2 - centerX * zoom,
      y: containerSize.height / 2 - centerY * zoom,
    },
    focusedCardId: entity.id,
  };
}

/**
 * Animates the store's viewport from its current value to `target` over
 * `durationMs`, via `requestAnimationFrame`. Interruptible: each frame first
 * checks that the store's viewport is still exactly what this loop itself
 * last wrote — if something else changed it (a manual pan/zoom reported
 * through `onViewportChange`, or a second focus request), that's the
 * interruption signal, and the loop stops instead of fighting it.
 */
export function animateViewportTo(
  store: AppStore,
  target: ViewportState,
  durationMs: number = FOCUS_DURATION_MS,
): void {
  const start = store.getState().viewport;
  const startTime = performance.now();
  let lastWritten = start;

  // Ignores the timestamp `requestAnimationFrame` passes to its callback and
  // calls `performance.now()` directly instead: jsdom's `requestAnimationFrame`
  // polyfill (this project's test environment) doesn't share a time origin
  // with `performance.now()`, so diffing against the callback's own argument
  // produced a negative elapsed time and an out-of-[0,1] `t` — clamping alone
  // wasn't the actual bug, the two clocks were.
  function step(): void {
    if (store.getState().viewport !== lastWritten) return;

    const t = Math.max(0, Math.min(1, (performance.now() - startTime) / durationMs));
    const eased = easeInOutQuad(t);
    const next: ViewportState = {
      zoom: lerp(start.zoom, target.zoom, eased),
      pan: {
        x: lerp(start.pan.x, target.pan.x, eased),
        y: lerp(start.pan.y, target.pan.y, eased),
      },
      focusedCardId: target.focusedCardId,
    };
    lastWritten = next;
    setViewport(store, next);

    if (t < 1) {
      requestAnimationFrame(step);
    }
  }

  requestAnimationFrame(step);
}
