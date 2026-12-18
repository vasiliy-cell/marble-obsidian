import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SelectionToolbar } from "./SelectionToolbar.js";
import { SelectionToolbarPortalContext } from "./SelectionToolbarPortal.js";
import type { ScreenAnchor } from "./canvasAdapter.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function storeWithZoom(zoom: number): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    viewport: { zoom, pan: { x: 0, y: 0 } },
  });
}

// Arbitrary but fixed anchor -- CLIENT-100's `ScreenAnchor` (canvasAdapter.ts),
// what every real consumer (CardToolbar, EdgeToolbar, GroupToolbar,
// ReviewGradeMenu) hand-projects from the selected object's own on-screen
// rect. This shell's own tests only care that it positions off of exactly
// these numbers, not how a real consumer derives them (canvasAdapter.test.ts
// covers that).
const TEST_ANCHOR: ScreenAnchor = { centerX: 100, topY: 50, bottomY: 150 };

// CLIENT-100: `SelectionToolbar` renders via `createPortal` into whatever DOM
// node `SelectionToolbarPortalContext` provides (Canvas.tsx supplies the real
// one in production, escaping React Flow's own stacking context -- see
// SelectionToolbarPortal.tsx). Pointing the context straight at this test's
// own `container` keeps every existing `container.querySelector(...)`
// assertion below valid without needing a full Canvas.tsx-shaped harness --
// the portal still lands the shell as a real descendant of `container`,
// just no longer nested inside `.marble-test-ancestor` below (see the
// dedicated "portals" test).
function renderShell(
  container: HTMLElement,
  root: Root,
  store: AppStore,
  props: {
    onAskAi?: () => void;
    className?: string;
    placement?: "above" | "below";
    anchor?: ScreenAnchor;
  } = {},
) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <SelectionToolbarPortalContext.Provider value={container}>
          <div className="marble-test-ancestor">
            <SelectionToolbar anchor={TEST_ANCHOR} {...props}>
              <button type="button" className="marble-test-action">
                Delete
              </button>
            </SelectionToolbar>
          </div>
        </SelectionToolbarPortalContext.Provider>
      </AppStoreProvider>,
    );
  }).then(() => container);
}

// CLIENT-085 (docs/client/Canvas.md, "Selection toolbars"): the shared shell
// every object-specific toolbar (CardToolbar today, Group/Edge toolbars via
// CLIENT-088/089) renders through — covers exactly what the doc calls out as
// common: pill/blur chrome, Ask AI always first, and the zoom-inverse scale.
describe("SelectionToolbar (CLIENT-085)", () => {
  it("carries the shared pill class and React Flow's nodrag class", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      const shell = container.querySelector(".marble-selection-toolbar")!;
      expect(shell.classList.contains("nodrag")).toBe(true);
    });
  });

  it("merges in an extra class alongside its own, so an existing consumer's own selector keeps matching", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1), { className: "marble-card-node__toolbar" });
      const shell = container.querySelector(".marble-selection-toolbar")!;
      expect(shell.classList.contains("marble-card-node__toolbar")).toBe(true);
    });
  });

  it("renders Ask AI as the first action when onAskAi is supplied", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1), { onAskAi: vi.fn() });
      const shell = container.querySelector(".marble-selection-toolbar")!;
      const firstButton = shell.querySelector("button");
      expect(firstButton?.classList.contains("marble-selection-toolbar__ask-ai")).toBe(true);
      expect(firstButton?.textContent).toBe("Ask AI");
    });
  });

  it("invokes onAskAi when Ask AI is clicked", async () => {
    await withContainer(async (container, root) => {
      const onAskAi = vi.fn();
      await renderShell(container, root, storeWithZoom(1), { onAskAi });
      const askAiButton = container.querySelector<HTMLButtonElement>(".marble-selection-toolbar__ask-ai")!;
      await act(async () => {
        askAiButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(onAskAi).toHaveBeenCalledTimes(1);
    });
  });

  it("omits the Ask AI button entirely when onAskAi isn't supplied (e.g. covered elsewhere for that selection)", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      expect(container.querySelector(".marble-selection-toolbar__ask-ai")).toBeNull();
    });
  });

  // CLIENT-120: `MAX_ZOOM_SCALE` was lowered from 2 to 1 -- live testing
  // found the toolbar still ~5x too large relative to the cards at the old
  // cap. At `1`, zooming out no longer enlarges the toolbar past its own
  // designed (zoom = 1) size at all. CLIENT-160 then raised `MIN_ZOOM_SCALE`
  // to that same `1`, so zooming in no longer shrinks it either -- the menu
  // now holds at exactly its designed size across the entire zoom range.
  it("stays at its designed size at 1x zoom (no enlargement, no shrink)", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  it("no longer enlarges past its designed size when zoomed out (zoom=0.5 -> scale(1), not scale(2))", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(0.5));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  // CLIENT-160 (docs/client/Canvas.md, "Selection toolbars": "the menu never
  // renders smaller than its own designed (zoom = 1) size at any zoom level,
  // not even when zoomed in" -- project-owner decision 2026-07-24: live
  // testing at Review Mode's own per-card focus zoom, well past 2x, still
  // found the menu shrunk to half its designed size). `MIN_ZOOM_SCALE` is
  // raised from 0.5 to 1, so a zoom past 1x no longer shrinks the menu at
  // all -- this replaces the old "scales down when zoomed in past 1x"
  // expectation of scale(0.5) at zoom=2.
  it("no longer shrinks below its designed size when zoomed in (zoom=2 -> scale(1), not scale(0.5))", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(2));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  // CLIENT-111 (docs/client/Canvas.md, "Selection toolbars"): uncapped, the
  // zoom-inverse scale above tracks Canvas.tsx's own `minZoom={0.1}` all the
  // way to scale(10) -- growing "far past its intended pill/button size"
  // once nothing is gained in legibility. It must stop growing at a defined
  // maximum instead of continuing to scale linearly with 1/zoom.
  // CLIENT-120 lowered that maximum to `1` (see above) -- this asserts the
  // cap holds all the way out to Canvas.tsx's own `minZoom={0.1}` floor, not
  // just at the still-generous old cap of `2`.
  it("caps the zoom-inverse scale at a maximum, rather than growing without bound at low zoom", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(0.1));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  // CLIENT-112 originally floored the zoom-in shrink at scale(0.5) (Canvas.
  // tsx's own `maxZoom={4}` otherwise lets it shrink all the way to
  // scale(0.25)). CLIENT-160 removed that shrink floor entirely by raising
  // `MIN_ZOOM_SCALE` to `1`, matching `MAX_ZOOM_SCALE` -- so even at the
  // Canvas's own maximum zoom, the menu still renders at exactly its
  // designed size, never smaller.
  it("never shrinks below its designed size, even at the Canvas's own maximum zoom", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(4));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  it("holds at its designed size at any zoom-in level short of 1x (zoom=1.9 -> scale(1), not the uncapped 1/1.9)", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1.9));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  // CLIENT-100 (docs/client/Canvas.md, "Selection toolbars": "horizontally
  // centered on it ... not left-anchored, not anchored to a corner"). Once
  // portaled out, centering comes from the hand-projected `anchor.centerX`
  // (canvasAdapter.ts's `ScreenAnchor`) rather than a `left: 50%` resolved
  // against the selected object's own DOM box.
  it("is horizontally centered on the selected object regardless of placement", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.left).toBe(`${TEST_ANCHOR.centerX}px`);
      expect(shell.style.transformOrigin).toBe("center bottom");
      expect(shell.style.transform).toContain("translate(-50%, calc(-100% - 15px))");
    });
  });

  it("is horizontally centered when placed below too", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1), { placement: "below" });
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.left).toBe(`${TEST_ANCHOR.centerX}px`);
      expect(shell.style.transformOrigin).toBe("center top");
    });
  });

  // CLIENT-095 (docs/client/Review.md, "Rating"): ReviewGradeMenu.tsx is the
  // one consumer that sits below its object instead of above it.
  it("defaults to placement 'above', anchored to the object's top edge (anchor.topY)", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.top).toBe(`${TEST_ANCHOR.topY}px`);
      expect(shell.classList.contains("marble-selection-toolbar--below")).toBe(false);
    });
  });

  it("placement 'below' anchors to the object's bottom edge (anchor.bottomY) instead, with its own modifier class", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1), { placement: "below" });
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.top).toBe(`${TEST_ANCHOR.bottomY}px`);
      expect(shell.classList.contains("marble-selection-toolbar--below")).toBe(true);
    });
  });

  // CLIENT-135 (docs/client/Canvas.md, "Selection toolbars": "sitting a
  // clear 15px above the selection ... never glued flush to its edge").
  // Baked into the translate distance itself (not a CSS margin) -- this
  // file's own top comment explains why a `margin-bottom`/`margin-top` on
  // this element never actually moved it: `top`, not `bottom`, is what
  // drives its position here.
  it("keeps a real ~15px gap from the anchor's top edge when placed above (CLIENT-135 acceptance)", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, calc(-100% - 15px)) scale(1)");
    });
  });

  it("keeps a real ~15px gap from the anchor's bottom edge when placed below (CLIENT-135 acceptance)", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1), { placement: "below" });
      const shell = container.querySelector<HTMLElement>(".marble-selection-toolbar")!;
      expect(shell.style.transform).toBe("translate(-50%, 15px) scale(1)");
    });
  });

  // CLIENT-100 (docs/client/Canvas.md, "Selection toolbars": "renders at the
  // highest z-index in the view ... above every other floating element ...
  // with no exception"). Rendering as a plain DOM child of the selected
  // object's own node wrapper (the pre-CLIENT-100 behavior) can never
  // satisfy that -- React Flow's `.react-flow__viewport` traps any
  // descendant z-index inside its own stacking context. `createPortal` is
  // what actually escapes it.
  it("portals out of its own local ancestor rather than rendering as its DOM child", async () => {
    await withContainer(async (container, root) => {
      await renderShell(container, root, storeWithZoom(1));
      const ancestor = container.querySelector(".marble-test-ancestor")!;
      const shell = container.querySelector(".marble-selection-toolbar")!;
      expect(ancestor.contains(shell)).toBe(false);
      expect(container.contains(shell)).toBe(true);
    });
  });

  it("renders nothing when no portal target is available yet", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithZoom(1);
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <SelectionToolbar anchor={TEST_ANCHOR}>
              <button type="button">Delete</button>
            </SelectionToolbar>
          </AppStoreProvider>,
        );
      });
      expect(container.querySelector(".marble-selection-toolbar")).toBeNull();
    });
  });

  it("clicking inside the shell does not bubble past it (never re-selects/drags the object underneath)", async () => {
    await withContainer(async (container, root) => {
      // A genuine DOM ancestor *above* the React root container itself --
      // `container` is where React's own delegated listener is attached, so
      // a spy there would fire regardless of any inner `stopPropagation()`
      // (same-node listeners aren't affected by it; only propagation to
      // further ancestors is).
      const ancestorClick = vi.fn();
      document.addEventListener("click", ancestorClick);
      await renderShell(container, root, storeWithZoom(1));
      const action = container.querySelector<HTMLButtonElement>(".marble-test-action")!;
      await act(async () => {
        action.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(ancestorClick).not.toHaveBeenCalled();
      document.removeEventListener("click", ancestorClick);
    });
  });
});
