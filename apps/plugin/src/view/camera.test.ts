import { describe, expect, it } from "vitest";
import type { Card } from "@marble/types";
import { createAppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { animateViewportTo, computeFocusTarget, FOCUS_ZOOM } from "./camera.js";

function card(id: string, x: number, y: number, size?: { width: number; height: number }): Card {
  return {
    id,
    title: id,
    front: "front",
    back: "back",
    tags: [],
    position: { x, y },
    size,
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("computeFocusTarget", () => {
  it("centers the card (plus its assumed footprint) in the given container at the focus zoom", () => {
    const target = computeFocusTarget(card("card-1", 1000, 2000), { width: 800, height: 600 });
    expect(target).toEqual({
      zoom: FOCUS_ZOOM,
      pan: {
        x: 800 / 2 - (1000 + 120) * FOCUS_ZOOM,
        y: 600 / 2 - (2000 + 60) * FOCUS_ZOOM,
      },
      focusedCardId: "card-1",
    });
  });

  it("accepts an explicit zoom override", () => {
    const target = computeFocusTarget(card("card-1", 0, 0), { width: 0, height: 0 }, 1);
    expect(target.zoom).toBe(1);
  });

  // CLIENT-056: centering used to add the fixed 240x120 assumed footprint
  // regardless of the Card's real `size` (CLIENT-049) — a resized Card's
  // visual middle drifted away from where the camera actually centered.
  it("centers on the Card's real (resized) footprint, not the fixed assumed one (CLIENT-056)", () => {
    const target = computeFocusTarget(card("card-1", 1000, 2000, { width: 800, height: 400 }), {
      width: 800,
      height: 600,
    });
    expect(target).toEqual({
      zoom: FOCUS_ZOOM,
      pan: {
        x: 800 / 2 - (1000 + 400) * FOCUS_ZOOM,
        y: 600 / 2 - (2000 + 200) * FOCUS_ZOOM,
      },
      focusedCardId: "card-1",
    });
  });
});

describe("animateViewportTo", () => {
  it("animates smoothly rather than teleporting: an early frame lands strictly between start and target", async () => {
    const store = createAppStore({
      ...createInitialAppState(),
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    });

    animateViewportTo(store, { zoom: 2, pan: { x: 100, y: 200 }, focusedCardId: "card-1" }, 200);
    await wait(30);

    const mid = store.getState().viewport;
    expect(mid.zoom).toBeGreaterThan(1);
    expect(mid.zoom).toBeLessThan(2);
    expect(mid.pan.x).toBeGreaterThan(0);
    expect(mid.pan.x).toBeLessThan(100);
  });

  it("reaches exactly the target viewport once the duration elapses", async () => {
    const store = createAppStore({
      ...createInitialAppState(),
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    });

    animateViewportTo(store, { zoom: 2, pan: { x: 100, y: 200 }, focusedCardId: "card-1" }, 50);
    await wait(200);

    expect(store.getState().viewport).toEqual({
      zoom: 2,
      pan: { x: 100, y: 200 },
      focusedCardId: "card-1",
    });
  });

  it("stops moving toward the target once something else overwrites the viewport mid-flight", async () => {
    const store = createAppStore({
      ...createInitialAppState(),
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    });

    animateViewportTo(store, { zoom: 2, pan: { x: 100, y: 200 }, focusedCardId: "card-1" }, 200);
    await wait(30);

    // A manual pan/zoom (reported through onViewportChange on a real drag)
    // interrupts the animation.
    store.setState({ viewport: { zoom: 1, pan: { x: 500, y: 500 } } });
    await wait(300);

    expect(store.getState().viewport).toEqual({ zoom: 1, pan: { x: 500, y: 500 } });
  });
});
