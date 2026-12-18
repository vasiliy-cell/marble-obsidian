import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Canvas, Card } from "@marble/types";
import { StartReviewButton } from "./StartReviewButton.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import { gradeCurrentReviewCard, startReviewSession } from "../state/actions.js";
import { Rating } from "../services/reviewEngine.js";
import { hydrateCardLearning } from "../state/learning.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderButton(container: HTMLElement, root: Root, store: AppStore) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <StartReviewButton />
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

function canvasWithCards(cards: Card[]): Canvas {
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

describe("StartReviewButton", () => {
  it("shows the current due-card count (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([dueCard("card-1"), dueCard("card-2")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([
          ["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }],
          ["card-2", { stability: 0, difficulty: 0, dueDate: "2026-01-02T00:00:00.000Z", lastReview: "2026-01-02T00:00:00.000Z", repetitions: 0, lapses: 0 }],
        ]),
      );
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(button.textContent).toBe("Start Review (2)");
      expect(button.disabled).toBe(false);
    });
  });

  it("shows 'Nothing due' and disables itself with zero due cards, instead of starting an empty session (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([{ ...dueCard("card-1"), reviewEnabled: false }]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(button.textContent).toBe("Nothing due");
      expect(button.disabled).toBe(true);

      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(store.getState().review.active).toBe(false);
    });
  });

  it("clicking it calls startReviewSession (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }]]),
      );
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().review.active).toBe(true);
      expect(store.getState().review.queue).toEqual(["card-1"]);
    });
  });

  // CLIENT-095 (docs/client/Review.md, "Review session": "a visible End
  // Session control ... occupying that same fixed position Start Review
  // held before the session began ... swapping in place for it"). Same
  // component, same `.marble-start-review-button` position — End Session
  // swaps into it rather than Start Review simply vanishing.
  it("swaps into an End Session control at the same position once a session is active", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }]]),
      );
      startReviewSession(store, now);
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(button).not.toBeNull();
      expect(button.textContent).toBe("End Session");
      expect(button.style.top).toBe("8px");
      expect(button.style.left).toBe("8px");
    });
  });

  // CLIENT-250 (Generate Map removed entirely): this control has no sibling
  // to ever share the top slot with any more -- a single fixed top: 8,
  // regardless of whether the Canvas has cards.
  it("stays at top: 8 on an empty Canvas too", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(button.style.top).toBe("8px");
    });
  });

  it("clicking End Session ends the session, keeping grades already given", async () => {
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
      gradeCurrentReviewCard(store, Rating.Good, now);
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      await act(async () => {
        button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().review.active).toBe(false);
      expect(store.getState().review.completedCount).toBe(1);
      expect(store.getState().review.summary?.completedCount).toBe(1);
    });
  });

  // REVIEW-012, docs/client/Review.md: End Session "is a distinct grading
  // action's opposite, not a fifth option alongside the four grade buttons"
  // — carries the destructive styling token (styles.ts's "Delete, Remove,
  // End Session" list), unlike Start Review's own primary styling.
  it("marks the swapped-in End Session control as destructive, not primary", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }]]),
      );
      startReviewSession(store, now);
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(button.classList.contains("marble-button--destructive")).toBe(true);
      expect(button.classList.contains("marble-button--primary")).toBe(false);
    });
  });

  it("reappears with a fresh due count once a session ends", async () => {
    // StartReviewButton recomputes `dueReviewCount` off the real wall clock
    // (no `now` override reaches it from a render prop) -- pin system time
    // to the same instant used for grading below, so the button's own
    // `new Date()` default agrees with what just happened FSRS-wise instead
    // of drifting with whatever day the test suite actually runs on.
    vi.useFakeTimers();
    try {
      const now = new Date("2026-01-10T00:00:00.000Z");
      vi.setSystemTime(now);
      await withContainer(async (container, root) => {
        const canvas = canvasWithCards([dueCard("card-1")]);
        const store = createAppStore({ ...createInitialAppState(), canvas });
        hydrateCardLearning(
          store,
          new Map([["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }]]),
        );
        startReviewSession(store, now);
        await renderButton(container, root, store);
        expect(container.querySelector<HTMLButtonElement>(".marble-start-review-button")?.textContent).toBe(
          "End Session",
        );

        await act(async () => {
          gradeCurrentReviewCard(store, Rating.Good, now);
        });

        const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
        // Grading rescheduled "card-1" into the future, so nothing is due
        // again immediately after this session.
        expect(button.textContent).toBe("Nothing due");
      });
    } finally {
      vi.useRealTimers();
    }
  });

  // CLIENT-073: shares the token-system button treatment (styles.ts's
  // "marble-button marble-button--primary") with the other primary-action
  // controls the design pass lists.
  it("shares the marble-button primary styling", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      await renderButton(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(button.classList.contains("marble-button")).toBe(true);
      expect(button.classList.contains("marble-button--primary")).toBe(true);
    });
  });

  // CLIENT-098 (docs/client/Canvas.md, "Generating the map"): Start Review /
  // Nothing due / End Session all share the same fixed size/shape class as
  // Generate/Improve Map and Auto-arrange, rather than shrinking/growing to
  // fit their own label.
  it("shares the CLIENT-098 marble-canvas-action-button sizing class, in both the Start Review and End Session states", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(
        store,
        new Map([["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }]]),
      );
      await renderButton(container, root, store);

      const startButton = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(startButton.classList.contains("marble-canvas-action-button")).toBe(true);

      await act(async () => {
        startReviewSession(store, new Date("2026-01-10T00:00:00.000Z"));
      });
      const endButton = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!;
      expect(endButton.textContent).toBe("End Session");
      expect(endButton.classList.contains("marble-canvas-action-button")).toBe(true);
    });
  });

  // CLIENT-111 (docs/client/Canvas.md, line 88): same "never grows when
  // zoomed out" guarantee every other fixed-position Canvas-overlay control
  // gets -- this button lives outside Canvas.tsx's zoom-transformed
  // viewport and never reads `state.viewport.zoom`, so its markup must stay
  // byte-for-byte identical across zoom levels.
  it("renders identically regardless of Canvas zoom -- never grows when zoomed out", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      await renderButton(container, root, store);
      const before = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!.outerHTML;

      await act(async () => {
        store.setState({ viewport: { zoom: 0.1, pan: { x: 0, y: 0 } } });
      });

      expect(container.querySelector<HTMLButtonElement>(".marble-start-review-button")!.outerHTML).toBe(before);
    });
  });

  // CLIENT-112 (docs/client/Canvas.md, line 88): the companion "never
  // shrinks when zoomed in" guarantee -- same reasoning as the CLIENT-111
  // case above (this button never reads `state.viewport.zoom`), just
  // checked at Canvas.tsx's own `maxZoom={4}` instead of `minZoom={0.1}`.
  it("renders identically regardless of Canvas zoom -- never shrinks when zoomed in", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasWithCards([dueCard("card-1")]);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      await renderButton(container, root, store);
      const before = container.querySelector<HTMLButtonElement>(".marble-start-review-button")!.outerHTML;

      await act(async () => {
        store.setState({ viewport: { zoom: 4, pan: { x: 0, y: 0 } } });
      });

      expect(container.querySelector<HTMLButtonElement>(".marble-start-review-button")!.outerHTML).toBe(before);
    });
  });
});
