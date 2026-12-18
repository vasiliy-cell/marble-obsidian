import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Plugin } from "obsidian";
import type { Card } from "@marble/types";
import { AppLayout } from "./AppLayout.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";
import { startReviewSession, gradeCurrentReviewCard } from "../state/actions.js";
import { Rating } from "../services/reviewEngine.js";
import { hydrateCardLearning } from "../state/learning.js";
import { injectMarbleStyles } from "./styles.js";

/** Minimal in-memory stand-in for Obsidian's Vault text adapter API — the
 * Knowledge Panel (CHAT-005) reads settings.json via `useObsidian()`. */
function fakeObsidianEnv(): { app: App; plugin: Plugin } {
  const disk = new Map<string, string>();
  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
        async read(path: string): Promise<string> {
          const data = disk.get(path);
          if (data === undefined) throw new Error(`no such file: ${path}`);
          return data;
        },
        async write(path: string, data: string): Promise<void> {
          disk.set(path, data);
        },
      },
    },
  } as unknown as App;
  const plugin = { manifest: { dir: ".obsidian/plugins/marble" } } as unknown as Plugin;
  return { app, plugin };
}

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderLayout(container: HTMLElement, root: Root, store: AppStore) {
  const { app, plugin } = fakeObsidianEnv();
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
          <AppLayout />
        </ObsidianProvider>
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function card(id: string): Card {
  return {
    id,
    title: "Photosynthesis",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function storeWithCard(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [card("card-1")],
      edges: [],
      groups: [],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

/** Builds a store with one due, review-enabled card, its learning state
 * hydrated exactly as `loadCanvasIntoStore` would from SQLite — mirrors
 * ReviewGradeMenu.test.tsx/ReviewSummary.test.tsx's own fixture. */
function storeWithDueCard(): AppStore {
  const store = createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [{ ...card("card-1"), reviewEnabled: true }],
      edges: [],
      groups: [],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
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
  return store;
}

function toggleButton(container: HTMLElement): HTMLButtonElement {
  return container.querySelector(".marble-chat-panel__toggle") as HTMLButtonElement;
}

function knowledgeToggleButton(container: HTMLElement): HTMLButtonElement {
  return container.querySelector(".marble-knowledge-panel__toggle") as HTMLButtonElement;
}

describe("AppLayout", () => {
  // Composer (CLIENT-217) fetches `GET /providers` once on mount to populate
  // its Model/Effort selectors -- stubbed here so expanding the Chat panel
  // in these tests never attempts a real network call.
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ default: "", providers: [] }), { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mounts the Canvas as the rendering engine", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);
      expect(container.querySelector(".react-flow")).not.toBeNull();
    });
  });

  it("renders the chat panel collapsed by default (CLIENT-090: only the toggle button is mounted, no header row/body)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);

      expect(container.querySelector(".marble-chat-panel")).not.toBeNull();
      expect(container.querySelector(".marble-chat-panel__body")).toBeNull();
      expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
    });
  });

  it("toggles the panel open and closed", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(container.querySelector<HTMLElement>(".marble-chat-panel__body")).not.toBeNull();
      expect(toggleButton(container).getAttribute("aria-expanded")).toBe("true");

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(container.querySelector(".marble-chat-panel__body")).toBeNull();
      expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
    });
  });

  it("opens at a sane default width", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const panel = container.querySelector<HTMLElement>(".marble-chat-panel");
      expect(panel?.style.width).toBe("320px");
    });
  });

  it("resizes the panel by dragging its resize handle", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const handle = container.querySelector<HTMLElement>(".marble-chat-panel__resize-handle")!;
      await act(async () => {
        handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 500 }));
        // Dragging the handle left (toward the canvas) widens the panel —
        // it sits on the right edge, so "left" means "more panel."
        window.dispatchEvent(new PointerEvent("pointermove", { clientX: 420 }));
        window.dispatchEvent(new PointerEvent("pointerup", { clientX: 420 }));
      });

      const panel = container.querySelector<HTMLElement>(".marble-chat-panel");
      expect(panel?.style.width).toBe("400px");
    });
  });

  it("clamps the resized width between a minimum and maximum", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const handle = container.querySelector<HTMLElement>(".marble-chat-panel__resize-handle")!;
      await act(async () => {
        handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 500 }));
        window.dispatchEvent(new PointerEvent("pointermove", { clientX: -5000 }));
        window.dispatchEvent(new PointerEvent("pointerup", { clientX: -5000 }));
      });

      let panel = container.querySelector<HTMLElement>(".marble-chat-panel");
      expect(panel?.style.width).toBe("640px");

      await act(async () => {
        handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 500 }));
        window.dispatchEvent(new PointerEvent("pointermove", { clientX: 5000 }));
        window.dispatchEvent(new PointerEvent("pointerup", { clientX: 5000 }));
      });

      panel = container.querySelector<HTMLElement>(".marble-chat-panel");
      expect(panel?.style.width).toBe("240px");
    });
  });

  it("keeps the Canvas mounted (never unmounted or destroyed) while the panel opens, resizes, and closes", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);
      const initialFlow = container.querySelector(".react-flow");

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(container.querySelector(".react-flow")).toBe(initialFlow);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(container.querySelector(".react-flow")).toBe(initialFlow);
    });
  });

  it("Canvas stays interactive (selection still works) while the panel is open", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(container.querySelector(".marble-chat-panel__body")).not.toBeNull();

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().selection.context).toEqual({ type: "card", id: "card-1" });
    });
  });

  // CLIENT-085: a selected Card's Ask AI action now lives in its own
  // floating toolbar (CardNode.tsx's CardToolbar, via the shared
  // SelectionToolbar shell, `.marble-selection-toolbar__ask-ai`) instead of
  // the separately-anchored `.marble-ask-ai-trigger` (still reachable for
  // Group/Edge/text selections, AskAiTrigger.tsx, until CLIENT-088/089
  // migrate those onto the same shell) — this is the end-to-end wiring
  // test that Canvas.tsx's own `onAskAi` prop (threaded from here down to
  // CardToolbar via canvasAdapter.ts/CardNode.tsx) actually reaches
  // AppLayout's collapsed Chat panel state.
  it("shows the Ask AI action on a selected card's own toolbar while the chat panel is collapsed, and invoking it expands the panel with the pill attached (CHAT-011)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderLayout(container, root, store);
      expect(container.querySelector(".marble-chat-panel__body")).toBeNull(); // collapsed by default
      expect(container.querySelector(".marble-selection-toolbar__ask-ai")).toBeNull(); // nothing selected yet

      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const askAiButton = container.querySelector<HTMLButtonElement>(
        ".marble-selection-toolbar__ask-ai",
      );
      expect(askAiButton).not.toBeNull(); // reachable even though the panel is still collapsed

      await act(async () => {
        askAiButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelector(".marble-chat-panel__body")).not.toBeNull(); // now expanded
      expect(store.getState().chat.pills).toHaveLength(1);
      // CLIENT-092: generic label, never the card's own title ("Photosynthesis").
      expect(store.getState().chat.pills[0]!.label).toBe("Selected Card");
    });
  });

  it("renders the current Chat Session's messages in the panel body (CHAT-003)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        chat: {
          messages: [{ id: "msg-1", role: "user", content: "Explain TCP.", createdAt: "2026-01-01T00:00:00.000Z" }],
          pills: [],
          model: null,
          effort: null,
        },
      });
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const body = container.querySelector(".marble-chat-panel__body");
      expect(body?.querySelector('[data-message-id="msg-1"]')?.textContent).toContain("Explain TCP.");
    });
  });

  // CLIENT-092, docs/client/Chat.md, "Context Pills": "Pills render directly
  // above the Composer ... not at the top of the message list" — they used
  // to sit inside `.marble-chat-panel__body` above ChatMessages; this covers
  // that they've moved out of the scrollable message-list body entirely and
  // sit immediately before the Composer instead.
  it("renders Context Pills directly above the Composer, not inside the message-list body (CLIENT-092)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCard();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
      await act(async () => {
        firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const askAiButton = container.querySelector<HTMLButtonElement>(".marble-selection-toolbar__ask-ai");
      await act(async () => {
        askAiButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const body = container.querySelector(".marble-chat-panel__body");
      expect(body?.querySelector(".marble-context-pills")).toBeNull();

      const pills = container.querySelector(".marble-context-pills");
      const composer = container.querySelector(".marble-composer");
      expect(pills).not.toBeNull();
      expect(composer).not.toBeNull();
      // Pills sit immediately before the Composer as sibling elements.
      expect(pills?.nextElementSibling).toBe(composer);
    });
  });

  it("Canvas stays interactive (pan/zoom still work) while the panel is open", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderLayout(container, root, store);

      await act(async () => {
        toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      await act(async () => {
        store.setState({ viewport: { zoom: 2, pan: { x: 50, y: 60 } } });
      });

      expect(
        container.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform,
      ).toBe("translate(50px,60px) scale(2)");
    });
  });

  // CLIENT-031: ReviewSummary moved out of Canvas.tsx into AppLayout.tsx
  // (docs/02-Architecture.md: "The Canvas Engine renders. It knows nothing
  // about ... Review") — asserting it still renders and functions from its
  // new home, over the Canvas, with no behavior change.
  //
  // CLIENT-095: the four grade buttons themselves no longer live in a
  // bottom-center bar rendered here — they're ReviewGradeMenu.tsx now,
  // attached directly to the current review card's own CardNode (docs/
  // client/Review.md, "Rating"), so this asserts they render inside the
  // actual React Flow tree AppLayout mounts, not as a separate overlay.
  it("renders the grade menu attached to the current review card during an active session (CLIENT-095)", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard();
      startReviewSession(store, now);
      await renderLayout(container, root, store);

      const menu = container.querySelector<HTMLElement>(".marble-review-grade-menu");
      expect(menu).not.toBeNull();
      // CLIENT-100: the menu now portals out to a sibling of `<ReactFlow>`
      // (SelectionToolbarPortal.tsx), so "attached to the review card" is no
      // longer provable via DOM containment (`.closest(...)`) -- instead
      // assert it's anchored to that card's own on-screen position (position
      // (0,0), ASSUMED_CARD_WIDTH/HEIGHT 240x120, zoom 1/pan 0 -- canvasAdapter
      // .ts's `computeCardToolbarAnchor`).
      expect(menu?.style.left).toBe("120px");
      expect(menu?.style.top).toBe("120px");
      expect(container.querySelector(".react-flow")).not.toBeNull();

      const goodButton = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Good")!;
      await act(async () => {
        goodButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().review.active).toBe(false);
      expect(container.querySelector(".marble-review-grade-menu")).toBeNull();
    });
  });

  it("renders the Review summary and lets it be dismissed once a session completes (CLIENT-031)", async () => {
    await withContainer(async (container, root) => {
      const now = new Date("2026-01-10T00:00:00.000Z");
      const store = storeWithDueCard();
      startReviewSession(store, now);
      gradeCurrentReviewCard(store, Rating.Good, now);
      await renderLayout(container, root, store);

      expect(container.querySelector(".marble-review-summary__completed-count")?.textContent).toContain("1");

      const closeButton = container.querySelector<HTMLButtonElement>(".marble-review-summary__close")!;
      await act(async () => {
        closeButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelector(".marble-review-summary")).toBeNull();
      expect(store.getState().review.summary).toBeNull();
    });
  });

  // CLIENT-072: Chat and the Knowledge Panel used to share one `collapsed`
  // state and one shared toggle (docs/client/Chat.md, "Layout": now "two
  // genuinely separate floating panels ... collapsing one never affects the
  // other"). This block covers each panel's own header/toggle and their
  // independence from each other.
  describe("independent Chat / Knowledge Panel collapse (CLIENT-072)", () => {
    it("renders the Knowledge Panel collapsed by default, with its own always-visible header and toggle", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        expect(container.querySelector(".marble-knowledge-panel-container")).not.toBeNull();
        expect(container.querySelector(".marble-knowledge-panel")).toBeNull(); // body not mounted
        expect(knowledgeToggleButton(container).getAttribute("aria-expanded")).toBe("false");
      });
    });

    it("each panel shows its own title in its own header once expanded (CLIENT-090: collapsed has no title row at all)", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const chatTitle = container.querySelector(".marble-chat-panel .marble-app-layout__panel-title");
        const sourcesTitle = container.querySelector(".marble-knowledge-panel-container .marble-app-layout__panel-title");
        expect(chatTitle?.textContent).toBe("Chat");
        expect(sourcesTitle?.textContent).toBe("Sources");
      });
    });

    // CLIENT-144 (docs/client/Chat.md, "Layout": "a proper chevron/panel
    // glyph ... rather than a bare geometric triangle"). Both panels share
    // AppLayout's `PanelHeader`, so one test covering Chat's toggle proves
    // Sources' identical treatment too -- confirmed explicitly below anyway.
    it("both panels' collapse/expand toggles render a proper SVG icon, not a bare triangle glyph, and the icon flips direction with state", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        // Collapsed (default): no leftover Unicode triangle text, a real
        // <svg> icon instead, oriented as the "open" (collapsed) variant.
        expect(toggleButton(container).textContent).toBe("");
        expect(toggleButton(container).querySelector("svg")).not.toBeNull();
        expect(knowledgeToggleButton(container).textContent).toBe("");
        expect(knowledgeToggleButton(container).querySelector("svg")).not.toBeNull();
        expect(
          toggleButton(container).querySelector(".marble-app-layout__panel-toggle-icon--collapsed"),
        ).not.toBeNull();
        expect(
          knowledgeToggleButton(container).querySelector(".marble-app-layout__panel-toggle-icon--collapsed"),
        ).not.toBeNull();

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        // Expanded: still a real SVG icon, but no longer the collapsed
        // orientation -- the glyph itself communicates the state flip.
        expect(toggleButton(container).querySelector("svg")).not.toBeNull();
        expect(
          toggleButton(container).querySelector(".marble-app-layout__panel-toggle-icon--collapsed"),
        ).toBeNull();
        expect(
          knowledgeToggleButton(container).querySelector(".marble-app-layout__panel-toggle-icon--collapsed"),
        ).toBeNull();
        // CLIENT-159: expanded has its own (currently no-op) class-driven
        // rotate(0deg) rule, mirroring collapsed's rotate(180deg) -- assert
        // the class is actually applied rather than left dangling/unstyled.
        expect(
          toggleButton(container).querySelector(".marble-app-layout__panel-toggle-icon--expanded"),
        ).not.toBeNull();
        expect(
          knowledgeToggleButton(container).querySelector(".marble-app-layout__panel-toggle-icon--expanded"),
        ).not.toBeNull();
      });
    });

    it("opening the Knowledge Panel never opens or affects the Chat panel", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(container.querySelector(".marble-knowledge-panel")).not.toBeNull();
        expect(container.querySelector(".marble-chat-panel__body")).toBeNull();
        expect(toggleButton(container).getAttribute("aria-expanded")).toBe("false");
      });
    });

    it("opening the Chat panel never opens or affects the Knowledge Panel", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(container.querySelector(".marble-chat-panel__body")).not.toBeNull();
        expect(container.querySelector(".marble-knowledge-panel")).toBeNull();
        expect(knowledgeToggleButton(container).getAttribute("aria-expanded")).toBe("false");
      });
    });

    it("both panels can be open at once, each independently closable", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.querySelector(".marble-chat-panel__body")).not.toBeNull();
        expect(container.querySelector(".marble-knowledge-panel")).not.toBeNull();

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(container.querySelector(".marble-chat-panel__body")).toBeNull();
        // Knowledge Panel is untouched by closing Chat.
        expect(container.querySelector(".marble-knowledge-panel")).not.toBeNull();
      });
    });

    // CLIENT-099: panels are absolutely-positioned overlays now, not flex
    // siblings sharing a `gap` -- the "real gap between them" comes from
    // Chat's `right` offset clearing Sources' current on-screen width
    // (collapsed toggle or full expanded width) plus one more PANEL_GAP.
    it("renders both panels as distinct floating rounded-corner containers, with Chat's right offset clearing Sources' current width plus a gap", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const chatPanel = container.querySelector<HTMLElement>(".marble-chat-panel");
        const knowledgePanel = container.querySelector<HTMLElement>(".marble-knowledge-panel-container");
        expect(chatPanel?.classList.contains("marble-app-layout__panel")).toBe(true);
        expect(knowledgePanel?.classList.contains("marble-app-layout__panel")).toBe(true);

        // Both collapsed: Sources' toggle is 32px wide (TOGGLE_SIZE), so
        // Chat sits at 16 (edge) + 32 (Sources toggle) + 16 (gap) = 64px.
        expect(knowledgePanel?.style.right).toBe("16px");
        expect(chatPanel?.style.right).toBe("64px");

        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        // Sources expanded to its full 220px width: Chat clears
        // 16 + 220 + 16 = 252px instead.
        expect(chatPanel?.style.right).toBe("252px");
      });
    });
  });

  // CLIENT-090, docs/client/Chat.md, "Layout": project owner reported a
  // large opaque area left behind the collapse toggles even when collapsed,
  // and panels stretching to the view's full height when expanded -- both
  // contradicting "the Chat never blocks the Canvas." This covers the fix:
  // collapsed renders nothing but the toggle, expanded is height-bounded.
  describe("collapsed shrinks to just the toggle, expanded is bounded (CLIENT-090)", () => {
    it("collapsed Chat/Sources panels render only their toggle button -- no title row, no panel chrome behind it", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const chatPanel = container.querySelector<HTMLElement>(".marble-chat-panel")!;
        const sourcesPanel = container.querySelector<HTMLElement>(".marble-knowledge-panel-container")!;

        // No leftover header row or title text behind the toggle.
        expect(chatPanel.querySelector(".marble-app-layout__panel-header")).toBeNull();
        expect(chatPanel.querySelector(".marble-app-layout__panel-title")).toBeNull();
        expect(sourcesPanel.querySelector(".marble-app-layout__panel-header")).toBeNull();
        expect(sourcesPanel.querySelector(".marble-app-layout__panel-title")).toBeNull();

        // The panel shell itself is neutralized (no background/border/shadow
        // reserving space) -- only the CSS modifier class differs, since the
        // structural `.marble-app-layout__panel` class stays for selectors
        // that key off "is this a floating panel container" (CLIENT-072).
        expect(chatPanel.classList.contains("marble-app-layout__panel--collapsed")).toBe(true);
        expect(sourcesPanel.classList.contains("marble-app-layout__panel--collapsed")).toBe(true);

        // The only child left is the toggle button itself.
        expect(chatPanel.children).toHaveLength(1);
        expect(chatPanel.firstElementChild).toBe(toggleButton(container));
        expect(sourcesPanel.children).toHaveLength(1);
        expect(sourcesPanel.firstElementChild).toBe(knowledgeToggleButton(container));
      });
    });

    // CLIENT-099: CLIENT-090's `maxHeight: 70%` read as an artificially
    // short/compact box (project owner: "дико короткие"). The revised intent
    // (docs/client/Chat.md, "Layout") is close to the view's full height --
    // a small, symmetric top/bottom margin (PANEL_GAP, matching the existing
    // side gap) via absolute `top`/`bottom`, not a height percentage -- with
    // the panel's own internal scroll (unchanged) bounding taller content.
    it("expanded panels drop the --collapsed modifier and sit close to the view's full height (small top/bottom margin, not a short/compact box)", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const chatPanel = container.querySelector<HTMLElement>(".marble-chat-panel")!;
        const sourcesPanel = container.querySelector<HTMLElement>(".marble-knowledge-panel-container")!;

        expect(chatPanel.classList.contains("marble-app-layout__panel--collapsed")).toBe(false);
        expect(sourcesPanel.classList.contains("marble-app-layout__panel--collapsed")).toBe(false);

        // Pinned to a small, equal margin from both the top and bottom
        // edges (16px, the same PANEL_GAP kept from the sides) -- not a
        // height percentage, and not left/unset (which would collapse to
        // content height instead of spanning near-full height).
        expect(chatPanel.style.top).toBe("16px");
        expect(chatPanel.style.bottom).toBe("16px");
        expect(chatPanel.style.height).toBe("");
        expect(chatPanel.style.maxHeight).toBe("");
        expect(sourcesPanel.style.top).toBe("16px");
        expect(sourcesPanel.style.bottom).toBe("16px");
        expect(sourcesPanel.style.height).toBe("");
        expect(sourcesPanel.style.maxHeight).toBe("");
      });
    });

    // CLIENT-122: live testing reported the collapsed toggle pills rendering
    // mostly above the visible viewport (only their bottom half visible).
    // AppLayout.tsx's own authored `top`/`transform`/`margin` were already
    // reviewed and found to carry no negative/clipped offset -- this locks
    // that in as a regression guard (the live-render cause, if any, is
    // outside this component's own inline styles/CSS; see CLIENT-122's
    // progress.txt entry for what was ruled out and what still needs live
    // DevTools confirmation).
    it("collapsed toggle panels sit at a small positive margin (PANEL_GAP) from the top edge, with no offsetting transform/margin (CLIENT-122)", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const chatPanel = container.querySelector<HTMLElement>(".marble-chat-panel")!;
        const sourcesPanel = container.querySelector<HTMLElement>(".marble-knowledge-panel-container")!;

        for (const panel of [chatPanel, sourcesPanel]) {
          expect(panel.style.top).toBe("16px");
          expect(panel.style.transform).toBe("");
          expect(panel.style.marginTop).toBe("");
          expect(getComputedStyle(panel).transform).toBe("none");
        }
      });
    });

    it("expanded panel bodies keep their own internal scroll for longer content", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const body = container.querySelector<HTMLElement>(".marble-chat-panel__body")!;
        expect(body.style.overflow).toBe("auto");
      });
    });

    // CLIENT-099: the Canvas is no longer a flex sibling sharing width with
    // the panels -- it's `position: absolute; inset: 0`, filling the view
    // edge-to-edge underneath both panels as overlays, so its own bounds
    // never change regardless of panel collapse state.
    it("the Canvas area fills the view edge-to-edge regardless of panel collapse state, so it's never squeezed to make room for reserved panel chrome", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const canvasArea = container.querySelector<HTMLElement>(".marble-app-layout__canvas")!;
        expect(canvasArea.style.position).toBe("absolute");
        expect(canvasArea.style.top).toBe("0px");
        expect(canvasArea.style.left).toBe("0px");
        expect(canvasArea.style.right).toBe("0px");
        expect(canvasArea.style.bottom).toBe("0px");

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        expect(canvasArea.style.top).toBe("0px");
        expect(canvasArea.style.left).toBe("0px");
        expect(canvasArea.style.right).toBe("0px");
        expect(canvasArea.style.bottom).toBe("0px");
      });
    });
  });

  // CLIENT-221 (live-testing report 2026-09-07, project-owner observation:
  // toggling a panel between collapsed/expanded read as a small downward
  // "jump" of the toggle button itself). Root cause was the toggle rendering
  // as two structurally different boxes -- a fixed 32x32 standalone button
  // when collapsed vs. an unfixed-size inline item inside the header row's
  // own 8px/12px padding when expanded. The fix gives both states the exact
  // same 32x32 box with zero padding/margin of its own (the header row's
  // padding moved onto the title instead), so the toggle sits at the same
  // flush top-right corner of the panel regardless of state.
  describe("toggle button position/size stays consistent across collapse/expand (CLIENT-221)", () => {
    it("renders the toggle at the same 32x32 size whether collapsed or expanded", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const collapsedSize = getComputedStyle(toggleButton(container));
        expect(collapsedSize.width).toBe("32px");
        expect(collapsedSize.height).toBe("32px");

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const expandedSize = getComputedStyle(toggleButton(container));
        expect(expandedSize.width).toBe("32px");
        expect(expandedSize.height).toBe("32px");
      });
    });

    it("gives the toggle zero padding/margin of its own in both states, so it sits flush against the panel's own corner either way", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        expect(getComputedStyle(toggleButton(container)).padding).toBe("0px");

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        // The expanded toggle sits inside `.marble-app-layout__panel-header`
        // now — that row (not the title) is what used to carry the 8px/12px
        // padding responsible for the jump; asserting it's gone here is what
        // actually proves the toggle itself is no longer offset.
        const header = container.querySelector<HTMLElement>(".marble-app-layout__panel-header")!;
        expect(getComputedStyle(header).padding).toBe("0px");
        expect(getComputedStyle(toggleButton(container)).padding).toBe("0px");
      });
    });

    it("Sources' toggle stays the same 32x32 size across collapse/expand too, not just Chat's", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        expect(getComputedStyle(knowledgeToggleButton(container)).width).toBe("32px");
        expect(getComputedStyle(knowledgeToggleButton(container)).height).toBe("32px");

        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(getComputedStyle(knowledgeToggleButton(container)).width).toBe("32px");
        expect(getComputedStyle(knowledgeToggleButton(container)).height).toBe("32px");
      });
    });

    it("still line up CLIENT-090/CLIENT-099's own guarantees: collapsed shrinks to just the toggle, and Chat's collapsed right offset still clears Sources' collapsed TOGGLE_SIZE", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const chatPanel = container.querySelector<HTMLElement>(".marble-chat-panel")!;
        expect(chatPanel.children).toHaveLength(1);
        expect(chatPanel.firstElementChild).toBe(toggleButton(container));
        // 16 (edge) + 32 (Sources' collapsed TOGGLE_SIZE) + 16 (gap) = 64px,
        // same math CLIENT-099's own test already covers -- unaffected by
        // this task's toggle-sizing change since TOGGLE_SIZE itself (32) is
        // unchanged, only where that 32px now lives in the CSS.
        expect(chatPanel.style.right).toBe("64px");
      });
    });
  });

  // CLIENT-221 follow-up (live-testing report 2026-09-08: project owner
  // reported the toggle jump was "not fixed" despite the prior commit and
  // its full test pass above). The prior pass only proved the toggle
  // *button's own* box was a consistent 32x32 with no padding of its own --
  // it never checked the two other things that actually determine the
  // button's on-screen position: the height of the expanded header row it
  // sits inside (which grows past 32px if the title's own padding is
  // taller, re-centering the button a few px below the collapsed button's
  // flush position), and whether the panel container's own border occupies
  // the same box-model space in both states (the collapsed container
  // previously dropped its border outright rather than just hiding it,
  // shifting the toggle by that border's width). These tests cover both,
  // so a future regression on either axis fails loudly instead of passing
  // a "same 32x32 box" check that never actually caught the real jump.
  describe("toggle vertical/positional consistency across collapse/expand (CLIENT-221 follow-up)", () => {
    it("the expanded header row is exactly TOGGLE_SIZE (32px) tall, not stretched by the title's own content", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const header = container.querySelector<HTMLElement>(".marble-app-layout__panel-header")!;
        expect(getComputedStyle(header).height).toBe("32px");
      });
    });

    it("the panel title carries no vertical padding, so it can't grow the header row past the toggle's own height", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const title = container.querySelector<HTMLElement>(".marble-app-layout__panel-title")!;
        const titleStyle = getComputedStyle(title);
        expect(titleStyle.paddingTop).toBe("0px");
        expect(titleStyle.paddingBottom).toBe("0px");
      });
    });

    // jsdom's CSS engine can't resolve `border: 1px solid var(--x)` as a
    // computed style (the unresolved var() inside the shorthand makes it
    // report the initial "medium" rather than "1px"), so this asserts
    // against the injected stylesheet's own source text instead -- the same
    // pattern Canvas.test.tsx already uses for other var()-bearing rules.
    it("the collapsed panel's border rule only overrides border-color (to transparent), never border-width -- so the 1px the base rule reserves stays identical to the expanded state", () => {
      injectMarbleStyles();
      const css = document.getElementById("marble-app-layout-styles")!.textContent ?? "";

      const baseMatch = css.match(/\.marble-app-layout__panel\s*{([^}]*)}/);
      expect(baseMatch).not.toBeNull();
      expect(baseMatch![1]).toMatch(/border:\s*1px solid/);

      const collapsedMatch = css.match(/\.marble-app-layout__panel--collapsed\s*{([^}]*)}/);
      expect(collapsedMatch).not.toBeNull();
      expect(collapsedMatch![1]).toMatch(/border-color:\s*transparent/);
      // The old, jump-causing rule dropped the border outright -- assert
      // that's gone, not just that a replacement exists.
      expect(collapsedMatch![1]).not.toMatch(/border:\s*none/);
    });
  });

  // CLIENT-099, docs/client/Canvas.md, "Responsibilities" and docs/client/
  // Chat.md, "Layout" (revised): the project owner's most-emphasized item --
  // the Canvas previously rendered inset within a padded/gapped flex wrapper,
  // reading as a bordered frame around it. This covers the fix: the root
  // layout element carries no padding/gap/background of its own, and neither
  // toggle button nor panel sits inside any extra wrapper that has one.
  describe("Canvas fills the view edge-to-edge, panels float directly on top with no wrapper frame (CLIENT-099)", () => {
    it("the root layout element has no padding, gap, or background of its own", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const layoutRoot = container.querySelector<HTMLElement>(".marble-app-layout")!;
        expect(layoutRoot.style.padding).toBe("");
        expect(layoutRoot.style.gap).toBe("");
        expect(layoutRoot.style.background).toBe("");
        expect(layoutRoot.style.border).toBe("");
      });
    });

    it("the collapsed toggle buttons are direct children of the root layout element -- no intermediate wrapper carries a background behind them", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        const layoutRoot = container.querySelector<HTMLElement>(".marble-app-layout")!;
        const chat = toggleButton(container);
        const sources = knowledgeToggleButton(container);

        // Each toggle's own parent is the panel shell itself (which carries
        // the --collapsed modifier stripping its background/border/shadow,
        // per CLIENT-090), and that panel shell is a direct child of the
        // layout root -- not nested inside any other wrapper div.
        expect(chat.parentElement?.classList.contains("marble-app-layout__panel--collapsed")).toBe(true);
        expect(chat.parentElement?.parentElement).toBe(layoutRoot);
        expect(sources.parentElement?.classList.contains("marble-app-layout__panel--collapsed")).toBe(true);
        expect(sources.parentElement?.parentElement).toBe(layoutRoot);
      });
    });

    it("expanded panels are positioned as overlays directly on the layout root, not inside any other wrapper", async () => {
      await withContainer(async (container, root) => {
        const store = createAppStore();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const layoutRoot = container.querySelector<HTMLElement>(".marble-app-layout")!;
        const chatPanel = container.querySelector<HTMLElement>(".marble-chat-panel")!;
        const sourcesPanel = container.querySelector<HTMLElement>(".marble-knowledge-panel-container")!;

        expect(chatPanel.parentElement).toBe(layoutRoot);
        expect(sourcesPanel.parentElement).toBe(layoutRoot);
        expect(chatPanel.style.position).toBe("absolute");
        expect(sourcesPanel.style.position).toBe("absolute");
      });
    });

    it("Canvas stays interactive (selection works) with both panels expanded, overlaying it", async () => {
      await withContainer(async (container, root) => {
        const store = storeWithCard();
        await renderLayout(container, root, store);

        await act(async () => {
          toggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });
        await act(async () => {
          knowledgeToggleButton(container).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        const [firstNode] = Array.from(container.querySelectorAll(".react-flow__node"));
        await act(async () => {
          firstNode!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        });

        expect(store.getState().selection.context).toEqual({ type: "card", id: "card-1" });
      });
    });
  });
});
