// Auto-layout animation (docs/client/Canvas.md, "Auto-layout (AI-generated
// cards)": "When a layout pass moves or resizes existing cards/groups...
// affected objects animate smoothly from their old position/size to the new
// one... never an instant snap" -- CLIENT-127). Mirrors view/camera.ts's own
// requestAnimationFrame tween of the app store rather than a CSS transition:
// a blanket CSS transition on React Flow's node `transform`/`width`/`height`
// would also animate live drag/resize updates (the exact "track the cursor
// continuously" behavior Canvas.md separately requires stays snap-free
// today, see CardNode.tsx's CLIENT-063 comment), so the animated field has
// to live in state the drag/resize path never touches -- this module, not
// styles.ts.
import type { Canvas } from "@marble/types";

export const LAYOUT_ANIMATION_DURATION_MS = 300;

function easeInOutQuad(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Interpolates every Card's `position` and every Group's `position`/`size`
 * from `start` toward `target`, matched by id -- `computeAutoLayout` only
 * ever repositions/resizes existing Cards/Groups, never adds or removes
 * one, so every `target` entry has a `start` counterpart. Anything else
 * (front/back, title, color, cardIds...) comes straight from `target`,
 * matching `computeAutoLayout`'s own "nothing else changes" contract. */
function lerpCanvas(start: Canvas, target: Canvas, t: number): Canvas {
  const startCardsById = new Map(start.cards.map((card) => [card.id, card]));
  const cards = target.cards.map((card) => {
    const from = startCardsById.get(card.id);
    if (!from) return card;
    return {
      ...card,
      position: {
        x: lerp(from.position.x, card.position.x, t),
        y: lerp(from.position.y, card.position.y, t),
      },
    };
  });

  const startGroupsById = new Map(start.groups.map((group) => [group.id, group]));
  const groups = target.groups.map((group) => {
    const from = startGroupsById.get(group.id);
    if (!from) return group;
    return {
      ...group,
      position: {
        x: lerp(from.position.x, group.position.x, t),
        y: lerp(from.position.y, group.position.y, t),
      },
      size: {
        width: lerp(from.size.width, group.size.width, t),
        height: lerp(from.size.height, group.size.height, t),
      },
    };
  });

  return { ...target, cards, groups };
}

/**
 * Animates whatever Canvas `get()` currently returns to `target` over
 * `durationMs`, writing each interpolated frame through `set`.
 * Interruptible exactly like `view/camera.ts`'s `animateViewportTo`: every
 * frame first checks that `get()` still returns the last frame this loop
 * itself wrote -- if something else changed it (a real edit landing
 * mid-animation, a second layout pass), that's the interruption signal, and
 * the loop stops instead of fighting it. Resolves once the animation
 * finishes (or is interrupted), so a caller can tell whether it actually
 * reached `target` by checking `get() === target` afterward -- e.g. to
 * decide whether to record an undo transaction for it.
 */
export function animateCanvasTo(
  get: () => Canvas,
  set: (next: Canvas) => void,
  target: Canvas,
  durationMs: number = LAYOUT_ANIMATION_DURATION_MS,
): Promise<void> {
  const start = get();
  if (start === target) return Promise.resolve();

  return new Promise((resolve) => {
    const startTime = performance.now();
    let lastWritten = start;

    function step(): void {
      if (get() !== lastWritten) {
        resolve();
        return;
      }

      const t = Math.max(0, Math.min(1, (performance.now() - startTime) / durationMs));
      const next = t >= 1 ? target : lerpCanvas(start, target, easeInOutQuad(t));
      lastWritten = next;
      set(next);

      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        resolve();
      }
    }

    requestAnimationFrame(step);
  });
}
