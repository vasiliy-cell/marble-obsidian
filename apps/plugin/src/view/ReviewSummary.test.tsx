import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Canvas, Card } from "@marble/types";
import { ReviewSummary } from "./ReviewSummary.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import { startReviewSession, gradeCurrentReviewCard } from "../state/actions.js";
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

function renderSummary(container: HTMLElement, root: Root, store: AppStore) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ReviewSummary />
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

function canvasWithCard(card: Card): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [card],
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
  const canvas = canvasWithCard(dueCard(cardId));
  const store = createAppStore({ ...createInitialAppState(), canvas });
  hydrateCardLearning(
    store,
    new Map([[cardId, { stability: 0, difficulty: 0, dueDate, lastReview: dueDate, repetitions: 0, lapses: 0 }]]),
  );
  return store;
}

describe("ReviewSummary", () => {
  it("renders nothing when no session has completed", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderSummary(container, root, store);
      expect(container.querySelector(".marble-review-summary")).toBeNull();
    });
  });

  it("renders nothing while a session is still active", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      await renderSummary(container, root, store);

      expect(container.querySelector(".marble-review-summary")).toBeNull();
    });
  });

  it("shows completed count, grade breakdown, and next-review info once the session completes (acceptance: summary shows on completion)", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      gradeCurrentReviewCard(store, Rating.Good, now);
      await renderSummary(container, root, store);

      expect(container.querySelector(".marble-review-summary__completed-count")?.textContent).toContain("1");
      expect(container.querySelector(".marble-review-summary__grade-counts-item--good")?.textContent).toContain("1");
      expect(container.querySelector(".marble-review-summary__next-review")).not.toBeNull();
    });
  });

  // CLIENT-095 (docs/client/Review.md, "Session completion": "shown as a
  // single, prominent, centered summary panel (not a small inline strip
  // tucked to one side)"). Previously only horizontally centered
  // (`left: 50%` + `translateX`, `top: 16` — pinned to the top edge); now
  // centered on both axes, matching "prominent" panel weight rather than a
  // thin top strip.
  it("centers the summary panel on both axes, not just pinned to the top edge (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      gradeCurrentReviewCard(store, Rating.Good, now);
      await renderSummary(container, root, store);

      const panel = container.querySelector<HTMLElement>(".marble-review-summary")!;
      expect(panel.style.top).toBe("50%");
      expect(panel.style.left).toBe("50%");
      expect(panel.style.transform).toBe("translate(-50%, -50%)");
    });
  });

  it("shows 'No cards scheduled' when the completed session's summary has no next-review date", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        review: {
          active: false,
          queue: [],
          completedCount: 1,
          gradeCounts: { 1: 0, 2: 0, 3: 1, 4: 0 },
          summary: { completedCount: 1, gradeCounts: { 1: 0, 2: 0, 3: 1, 4: 0 }, nextReviewDate: null },
        },
      });
      await renderSummary(container, root, store);

      expect(container.querySelector(".marble-review-summary__next-review")?.textContent).toContain(
        "No cards scheduled",
      );
    });
  });

  it("clicking Close dismisses the summary", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard("card-1", "2026-01-01T00:00:00.000Z");
      startReviewSession(store, now);
      gradeCurrentReviewCard(store, Rating.Good, now);
      await renderSummary(container, root, store);

      const closeButton = container.querySelector<HTMLButtonElement>(".marble-review-summary__close")!;
      await act(async () => {
        closeButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelector(".marble-review-summary")).toBeNull();
      expect(store.getState().review.summary).toBeNull();
    });
  });
});
