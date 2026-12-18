import { describe, expect, it } from "vitest";
import type { Canvas, Card, Group } from "@marble/types";
import { animateCanvasTo, LAYOUT_ANIMATION_DURATION_MS } from "./layoutAnimation.js";

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function card(id: string, x: number, y: number, groupId?: string): Card {
  return {
    id,
    title: id,
    front: "front",
    back: "back",
    tags: [],
    position: { x, y },
    groupId,
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function group(id: string, x: number, y: number, width: number, height: number): Group {
  return {
    id,
    title: id,
    color: "#ff0000",
    position: { x, y },
    size: { width, height },
    cardIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function canvas(cards: Card[], groups: Group[] = []): Canvas {
  return {
    id: "canvas-1",
    title: "Canvas",
    cards,
    edges: [],
    groups,
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

// CLIENT-127 (docs/client/Canvas.md, "Auto-layout": "affected objects
// animate smoothly from their old position/size to the new one... never an
// instant snap"). Mirrors view/camera.test.ts's own real-`requestAnimationFrame`
// test pattern (no fake timers) for the same reason: it's the established
// way this codebase tests a hand-rolled RAF tween.
describe("animateCanvasTo", () => {
  it("animates smoothly rather than teleporting: an early frame lands strictly between start and target", async () => {
    let current = canvas([card("card-1", 0, 0)]);
    const target = canvas([card("card-1", 100, 200)]);

    void animateCanvasTo(
      () => current,
      (next) => {
        current = next;
      },
      target,
      200,
    );
    await wait(30);

    const position = current.cards[0].position;
    expect(position.x).toBeGreaterThan(0);
    expect(position.x).toBeLessThan(100);
    expect(position.y).toBeGreaterThan(0);
    expect(position.y).toBeLessThan(200);
  });

  it("reaches exactly the target Canvas (by reference) once the duration elapses", async () => {
    let current = canvas([card("card-1", 0, 0)]);
    const target = canvas([card("card-1", 100, 200)]);

    const done = animateCanvasTo(
      () => current,
      (next) => {
        current = next;
      },
      target,
      50,
    );
    await done;

    expect(current).toBe(target);
  });

  it("interpolates a Group's position and size alongside its member Cards", async () => {
    let current = canvas([card("card-1", 0, 0, "group-1")], [group("group-1", 0, 0, 100, 100)]);
    const target = canvas([card("card-1", 300, 300, "group-1")], [group("group-1", 200, 200, 400, 400)]);

    void animateCanvasTo(
      () => current,
      (next) => {
        current = next;
      },
      target,
      200,
    );
    await wait(30);

    const groupState = current.groups[0];
    expect(groupState.position.x).toBeGreaterThan(0);
    expect(groupState.position.x).toBeLessThan(200);
    expect(groupState.size.width).toBeGreaterThan(100);
    expect(groupState.size.width).toBeLessThan(400);
  });

  it("stops moving toward the target once something else overwrites the Canvas mid-flight", async () => {
    let current = canvas([card("card-1", 0, 0)]);
    const target = canvas([card("card-1", 100, 200)]);
    const interrupting = canvas([card("card-1", 500, 500)]);

    void animateCanvasTo(
      () => current,
      (next) => {
        current = next;
      },
      target,
      200,
    );
    await wait(30);

    // A real edit landing mid-animation interrupts the tween.
    current = interrupting;
    await wait(300);

    expect(current).toBe(interrupting);
  });

  it("resolves immediately without writing anything when start and target are the same reference", async () => {
    const same = canvas([card("card-1", 0, 0)]);
    let writes = 0;

    await animateCanvasTo(
      () => same,
      () => {
        writes += 1;
      },
      same,
    );

    expect(writes).toBe(0);
  });

  it("uses a duration long enough to read as an animation, not an instant snap", () => {
    expect(LAYOUT_ANIMATION_DURATION_MS).toBeGreaterThanOrEqual(150);
  });
});
