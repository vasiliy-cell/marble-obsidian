import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Canvas as CanvasType, Card } from "@marble/types";
import { Canvas } from "./Canvas.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import { selectCard, startReviewSession } from "../state/actions.js";
import { getCardLearning, hydrateCardLearning } from "../state/learning.js";
import { injectMarbleStyles } from "./styles.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderCanvas(container: HTMLElement, root: Root, store: AppStore) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <Canvas />
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function dueCard(id: string): Card {
  return {
    id,
    title: "t",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function canvasWithCards(cards: Card[]): CanvasType {
  return {
    id: "canvas-1",
    title: "Physics",
    cards,
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

/** Builds a store with one due, review-enabled card, its learning state
 * hydrated into state/learning.ts (docs/data-model/Card.md: never on the
 * Card itself) exactly as `loadCanvasIntoStore` would from SQLite. */
function storeWithDueCard(cardId: string, dueDate: string): AppStore {
  const canvas = canvasWithCards([dueCard(cardId)]);
  const store = createAppStore({ ...createInitialAppState(), canvas });
  hydrateCardLearning(
    store,
    new Map([[cardId, { stability: 0, difficulty: 0, dueDate, lastReview: dueDate, repetitions: 0, lapses: 0 }]]),
  );
  return store;
}

const RATING_LABELS = ["Again", "Hard", "Good", "Easy"];

// CLIENT-095 (docs/client/Review.md, "Rating": "the four grade buttons
// attach directly to the current review card as one unified menu (the same
// 'Selection toolbars' treatment client/Canvas.md describes for a selected
// card/edge/group's own action menu) ... sitting neatly below the card, not
// loose elsewhere in the view"). Renders a real `<Canvas />` (not just
// ReviewGradeMenu standalone) since attaching to a specific card only means
// anything inside React Flow's actual zoomed node tree — same rationale as
// CardToolbar's own tests living in Canvas.test.tsx.
describe("ReviewGradeMenu (CLIENT-095)", () => {
  it("renders no grade menu when no review session is active", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      await renderCanvas(container, root, store);
      expect(container.querySelector(".marble-review-grade-menu")).toBeNull();
    });
  });

  it("attaches the four FSRS grades to the current review card's own node, using the shared SelectionToolbar shell", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const menu = container.querySelector<HTMLElement>(".marble-review-grade-menu")!;
      expect(menu).not.toBeNull();
      expect(menu.classList.contains("marble-selection-toolbar")).toBe(true);
      // Sits below, not above, the card (SelectionToolbar's "below" placement).
      expect(menu.classList.contains("marble-selection-toolbar--below")).toBe(true);

      // CLIENT-100: the menu now portals out to a sibling of `<ReactFlow>`
      // (SelectionToolbarPortal.tsx) rather than rendering as a DOM child of
      // the review card's own node wrapper, so "attaches to this card" is no
      // longer provable via DOM containment (`.closest(".react-flow__node")`)
      // -- instead assert it's anchored to card-1's own on-screen position
      // (position (0,0), ASSUMED_CARD_WIDTH/HEIGHT 240x120, zoom 1/pan 0 --
      // canvasAdapter.ts's `computeCardToolbarAnchor`).
      expect(menu.style.left).toBe("120px");
      expect(menu.style.top).toBe("120px");

      const labels = Array.from(menu.querySelectorAll("button")).map((button) => button.textContent);
      expect(labels).toEqual(RATING_LABELS);
    });
  });

  // CLIENT-101 (docs/client/Canvas.md, "Selection toolbars": the Review
  // Engine's four grade buttons "use this identical toolbar shell too, and
  // are likewise horizontally centered on the card being reviewed"). The
  // test above already pins `menu.style.left` to the card's `centerX`, but
  // `left` alone would be equally true of a left-anchored menu whose own box
  // starts at that x — what actually makes it *centered* (the menu's own
  // midpoint landing on the card's midpoint, not its left edge) is the
  // `translate(-50%, ...)` horizontal shift SelectionToolbar.tsx applies.
  // Uses an off-center card position (unlike the x=0 card above, where
  // `left: centerX` and `left: position.x` could coincidentally look similar
  // in isolation) to make the assertion unambiguous.
  it("horizontally centers the grade menu on the reviewing card, not left-anchored to it (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const card = { ...dueCard("card-1"), position: { x: 200, y: 0 } };
      const canvas = canvasWithCards([card]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([
          [
            "card-1",
            {
              stability: 0,
              difficulty: 0,
              dueDate: "2026-01-01T00:00:00.000Z",
              lastReview: "2026-01-01T00:00:00.000Z",
              repetitions: 0,
              lapses: 0,
            },
          ],
        ]),
      );
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const menu = container.querySelector<HTMLElement>(".marble-review-grade-menu")!;
      // Card at x=200, ASSUMED_CARD_WIDTH 240 -> card center x = 200 + 120 = 320.
      expect(menu.style.left).toBe("320px");
      // The menu's own box is shifted left by half its own width so its
      // center -- not its left edge -- lands at that x.
      expect(menu.style.transform).toContain("translate(-50%, 15px)");
    });
  });

  it("visually highlights the current review card with an accent border, distinguishing it from other cards (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const canvas = canvasWithCards([dueCard("card-1"), dueCard("card-2")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([
          ["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }],
          ["card-2", { stability: 0, difficulty: 0, dueDate: "2026-01-02T00:00:00.000Z", lastReview: "2026-01-02T00:00:00.000Z", repetitions: 0, lapses: 0 }],
        ]),
      );
      startReviewSession(store, now);
      expect(store.getState().review.queue[0]).toBe("card-1");
      await renderCanvas(container, root, store);

      // CLIENT-165: each card now renders two permanently-mounted faces
      // (front/back), both carrying this Card-level modifier -- filter
      // front faces only (one per card) rather than every marked element.
      const nodes = Array.from(container.querySelectorAll(".marble-card-node--front"));
      const reviewingNodes = nodes.filter((node) => node.classList.contains("marble-card-node--reviewing"));
      expect(reviewingNodes).toHaveLength(1);
      expect((reviewingNodes[0] as HTMLElement).style.borderColor).toContain("interactive-accent");
      expect((reviewingNodes[0] as HTMLElement).style.boxShadow).toContain("interactive-accent");

      // The other, not-yet-reviewed card gets none of this.
      const otherNode = nodes.find((node) => node !== reviewingNodes[0])!;
      expect(otherNode.classList.contains("marble-card-node--reviewing")).toBe(false);
    });
  });

  it("keeps attaching to the current review card even if a different card is separately Selected", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const canvas = canvasWithCards([dueCard("card-1"), dueCard("card-2")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([
          ["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }],
          ["card-2", { stability: 0, difficulty: 0, dueDate: "2026-01-02T00:00:00.000Z", lastReview: "2026-01-02T00:00:00.000Z", repetitions: 0, lapses: 0 }],
        ]),
      );
      startReviewSession(store, now);
      selectCard(store, "card-2");
      await renderCanvas(container, root, store);

      expect(container.querySelectorAll(".marble-review-grade-menu")).toHaveLength(1);
      // CLIENT-100: the menu is no longer a DOM descendant of the review
      // card's own node wrapper (it portals out, see the test above), so
      // "attaches to the review card, not the Selected one" is checked via
      // the reviewing card's own accent class instead of `.closest(...)`.
      const reviewingNode = container.querySelector(".marble-card-node--reviewing")!;
      expect(reviewingNode.classList.contains("marble-card-node--selected")).toBe(false);
    });
  });

  it.each(RATING_LABELS)(
    "clicking %s grades the current card and updates its learning state (acceptance: matching FSRS grade)",
    async (label) => {
      await withContainer(async (container, root) => {
        const now = new Date("2026-01-10T00:00:00.000Z");
        const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
        startReviewSession(store, now);
        await renderCanvas(container, root, store);

        const button = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === label)!;
        await act(async () => {
          button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const learning = getCardLearning(store, "card-1")!;
        expect(learning.repetitions).toBe(1);
        expect(learning.dueDate).not.toBe("2026-01-01T00:00:00.000Z");
      });
    },
  );

  it("removes the grade menu once the queue is exhausted and the session ends", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const goodButton = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Good")!;
      await act(async () => {
        goodButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().review.active).toBe(false);
      expect(container.querySelector(".marble-review-grade-menu")).toBeNull();
    });
  });

  // CLIENT-095: End Session no longer lives on this menu at all — it swaps
  // into Start Review's own fixed position instead (StartReviewButton.test.tsx).
  it("never renders an End Session control on the grade menu itself", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const menu = container.querySelector(".marble-review-grade-menu")!;
      expect(Array.from(menu.querySelectorAll("button")).some((b) => b.textContent === "End Session")).toBe(false);
    });
  });

  // CLIENT-121 (docs/client/Review.md, "Rating"): root cause of "grade
  // buttons render very small" was that ReviewGradeMenu's buttons had *no*
  // dedicated CSS rule at all, falling back entirely to `.marble-button`'s
  // bare `padding: 4px 12px; font: inherit` -- so CLIENT-112's zoom-in floor
  // had nothing adequate to floor. This proves the actual fix mechanism end
  // to end (real injected stylesheet + a really-mounted grade button, not
  // just a class-name check), the same "prove it, don't just trust it"
  // pattern this suite's own CLIENT-101 test already established.
  it("renders each grade button at a real, comfortable min-width/min-height/font-size, not the bare marble-button default (CLIENT-121 acceptance)", async () => {
    injectMarbleStyles();
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const buttons = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-review-grade-menu button"),
      );
      expect(buttons).toHaveLength(4);
      for (const button of buttons) {
        const computed = getComputedStyle(button);
        expect(parseFloat(computed.minWidth)).toBeGreaterThanOrEqual(32);
        expect(parseFloat(computed.minHeight)).toBeGreaterThanOrEqual(32);
        expect(parseFloat(computed.fontSize)).toBeGreaterThan(0);
      }
    });
  });

  // CLIENT-121: the min-size floor above is a static CSS property of
  // `.marble-button` inside the toolbar shell -- it does not depend on the
  // ambient Canvas zoom, unlike the shell's own `scale(1 / zoom)` transform
  // (SelectionToolbar.tsx). CLIENT-160 removed that transform's own zoom-in
  // shrink floor entirely (`MIN_ZOOM_SCALE` raised to `1`, matching
  // `MAX_ZOOM_SCALE`) after live-testing at Review Mode's own per-card focus
  // zoom -- past 2x -- found the menu still shrunk to half its designed
  // size. So even zoomed all the way in (this suite's own zoom=2 fixture),
  // the menu itself no longer scales down at all, and each button's own
  // declared min-size is still the same real comfortable floor.
  it("keeps that same real min-size declared on each grade button even zoomed all the way in (CLIENT-121 + CLIENT-160 acceptance)", async () => {
    injectMarbleStyles();
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      store.setState({ viewport: { zoom: 2, pan: { x: 0, y: 0 } } });
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const menu = container.querySelector<HTMLElement>(".marble-review-grade-menu")!;
      expect(menu.style.transform).toContain("scale(1)");

      const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button"));
      expect(buttons).toHaveLength(4);
      for (const button of buttons) {
        const computed = getComputedStyle(button);
        expect(parseFloat(computed.minWidth)).toBeGreaterThanOrEqual(32);
        expect(parseFloat(computed.minHeight)).toBeGreaterThanOrEqual(32);
      }
    });
  });

  it("shares the marble-button styling on every grade button", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      await renderCanvas(container, root, store);

      const buttons = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-review-grade-menu button"),
      );
      expect(buttons).toHaveLength(4);
      for (const button of buttons) {
        expect(button.classList.contains("marble-button")).toBe(true);
      }
    });
  });
});
