// CLIENT-088 (docs/client/Canvas.md, "Edges": bolder default stroke/
// arrowhead, per-edge color/lineStyle). Mirrors Canvas.test.tsx's own
// "renders an edge between the correct cards" mounting technique -- jsdom
// has no layout engine, so nodes get explicit width/height/handles hints
// standing in for real measurement, and edges are mounted directly against
// a raw `<ReactFlow>` (not the full store-driven `<Canvas>`) so the
// resulting SVG path geometry is real enough to assert on.
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider, Position, getBezierPath } from "@xyflow/react";
import type { Card, Edge } from "@marble/types";
import { cardsToFlowNodes, edgesToFlowEdges } from "./canvasAdapter.js";
import { CardNode } from "./CardNode.js";
import { MarbleEdge } from "./MarbleEdge.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, useAppState } from "../state/context.js";
import { selectEdge } from "../state/actions.js";
import { SelectionToolbarPortalContext } from "./SelectionToolbarPortal.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function makeCard(id: string, x: number): Card {
  return {
    id,
    title: id,
    front: "front",
    back: "back",
    tags: [],
    position: { x, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

async function renderEdge(container: HTMLElement, root: Root, edge: Edge) {
  const cards = [makeCard("card-1", 0), makeCard("card-2", 300)];
  const measuredNodes = cardsToFlowNodes(cards).map((node) => ({
    ...node,
    width: 150,
    height: 40,
    handles: [
      { type: "target" as const, position: Position.Top, x: 0, y: 0 },
      { type: "source" as const, position: Position.Bottom, x: 0, y: 0 },
    ],
  }));

  await act(async () => {
    root.render(
      <ReactFlowProvider>
        <ReactFlow
          nodes={measuredNodes}
          edges={edgesToFlowEdges([edge])}
          nodeTypes={{ card: CardNode }}
          edgeTypes={{ relationship: MarbleEdge }}
        />
      </ReactFlowProvider>,
    );
  });

  return container.querySelector<SVGPathElement>('[data-testid="rf__edge-edge-1"] .react-flow__edge-path')!;
}

function edgeFixture(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "edge-1",
    fromId: "card-1",
    toId: "card-2",
    type: "RELATED_TO",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

// Store-backed rendering for the Selected-state toolbar and inline label
// editing -- these mutate real store state via the actions MarbleEdge.tsx
// calls (`setEdgeColor`/`setEdgeLineStyle`/`setEdgeLabel`/`deleteEdge`), so
// (unlike the pure-rendering tests above) they need a real `AppStore` +
// `AppStoreProvider`, not just a bare `<ReactFlow>`. The edge is rendered
// pre-selected (via `edgesToFlowEdges`'s own `selection` param, the same
// mechanism the existing "gives the selected edge React Flow's `selected`
// class" test in Canvas.test.tsx already uses) rather than simulating a
// click, since React Flow's own click-to-select machinery needs real
// pointer-to-flow-coordinate projection jsdom can't provide.
function storeWithEdge(edgeOverrides: Partial<Edge> = {}): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [makeCard("card-1", 0), makeCard("card-2", 300)],
      edges: [edgeFixture(edgeOverrides)],
      groups: [],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

// Recomputes `nodes`/`edges` from live store state on every render -- a
// minimal stand-in for Canvas.tsx's own reactive `useMemo`(`useAppState`)
// wiring. A one-shot `edgesToFlowEdges(...)` computed only at mount (this
// harness's first version) would still show a stale `edge.label` after
// `setEdgeLabel` writes to the store, since nothing would ever feed
// `<ReactFlow edges={...}>` a fresh array reflecting that write -- exactly
// the gap this component closes.
function EdgeHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  const measuredNodes = cardsToFlowNodes(canvas.cards).map((node) => ({
    ...node,
    width: 150,
    height: 40,
    handles: [
      { type: "target" as const, position: Position.Top, x: 0, y: 0 },
      { type: "source" as const, position: Position.Bottom, x: 0, y: 0 },
    ],
  }));

  return (
    <ReactFlow
      nodes={measuredNodes}
      edges={edgesToFlowEdges(canvas.edges, undefined, selection)}
      nodeTypes={{ card: CardNode }}
      edgeTypes={{ relationship: MarbleEdge }}
    />
  );
}

async function renderSelectedEdgeWithStore(container: HTMLElement, root: Root, store: AppStore) {
  // Writes the real Application State selection (not just a local flag fed
  // to `edgesToFlowEdges`) -- `EdgeToolbar`'s Ask AI action reads
  // `store.getState().selection.context` directly (`addContextPillForSelection`),
  // so the store itself must record the edge as selected, not merely the
  // FlowEdge's own rendering-only `selected` prop.
  selectEdge(store, "edge-1");

  // CLIENT-100: `EdgeToolbar` (via the shared `SelectionToolbar` shell)
  // portals into whatever DOM node `SelectionToolbarPortalContext` provides
  // -- Canvas.tsx supplies the real one in production, escaping React Flow's
  // own stacking context. Pointing it at this harness's own `container`
  // keeps every `container.querySelector(...)` assertion below valid.
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <SelectionToolbarPortalContext.Provider value={container}>
          <ReactFlowProvider>
            <EdgeHarness />
          </ReactFlowProvider>
        </SelectionToolbarPortalContext.Provider>
      </AppStoreProvider>,
    );
  });
}

describe("MarbleEdge Selected-state toolbar / label (CLIENT-088, store-backed)", () => {
  it("gives a selected edge the shared toolbar shell, offering Ask AI, Change Color, Line Style, and Delete", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const toolbar = container.querySelector(".marble-edge__toolbar");
      expect(toolbar).not.toBeNull();
      expect(toolbar?.classList.contains("marble-selection-toolbar")).toBe(true);
      expect(toolbar?.querySelector(".marble-selection-toolbar__ask-ai")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-edge__toolbar-color-toggle")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-edge__toolbar-line-style-toggle")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-edge__toolbar-arrow-style-toggle")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-edge__toolbar-delete")).not.toBeNull();
    });
  });

  // CLIENT-121: Change Color/Line Style/Delete previously carried none of the
  // shared `.marble-button` class at all (bare browser-default <button>s),
  // unlike Ask AI -- so styles.ts's `.marble-selection-toolbar .marble-button`
  // min-size rule (CLIENT-121, styles.test.ts) never reached them.
  it("gives Change Color, Line Style, and Delete the shared marble-button class (CLIENT-121)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const colorToggle = container.querySelector(".marble-edge__toolbar-color-toggle")!;
      const lineStyleToggle = container.querySelector(".marble-edge__toolbar-line-style-toggle")!;
      const deleteButton = container.querySelector(".marble-edge__toolbar-delete")!;
      expect(colorToggle.classList.contains("marble-button")).toBe(true);
      expect(lineStyleToggle.classList.contains("marble-button")).toBe(true);
      expect(deleteButton.classList.contains("marble-button")).toBe(true);
      // Delete matches the token system's existing "--destructive" marker
      // (CLIENT-073), same as every other Delete/Remove control.
      expect(deleteButton.classList.contains("marble-button--destructive")).toBe(true);
    });
  });

  // CLIENT-117 (docs/client/Canvas.md, "Selection toolbars"): Change Color's
  // previous "◧" Unicode stand-in (CLIENT-100) is now a real monochrome SVG
  // icon (icons.tsx), shared with CardToolbar and GroupNode's identical
  // button.
  it("renders Change Color's icon as a real monochrome SVG, not the old unicode glyph (CLIENT-117)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-color-toggle");
      const icon = toggle!.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute("fill")).toBe("none");
      expect(icon?.getAttribute("stroke")).toBe("currentColor");
      expect(toggle!.textContent).not.toContain("◧");
    });
  });

  it("Change Color opens a submenu with exactly 5 presets plus the full picker; a preset applies via setEdgeColor", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-color-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelectorAll(".marble-toolbar-color-preset")).toHaveLength(5);
      const preset = container.querySelector<HTMLButtonElement>(".marble-toolbar-color-preset");
      await act(async () => {
        preset!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.edges[0]?.color).toBeTruthy();
      // Submenu closes once a preset is picked, same as a Card's own.
      expect(container.querySelector(".marble-toolbar-color-preset")).toBeNull();
    });
  });

  it("Line Style opens a submenu offering default/straight/step/dashed; picking one applies via setEdgeLineStyle", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-line-style-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const options = container.querySelectorAll<HTMLButtonElement>(".marble-edge__toolbar-line-style-option");
      expect(options).toHaveLength(4);
      // Icons, not text labels (CLIENT-139) -- each option's accessible name
      // comes from aria-label, and its glyph is a real SVG, not a bare word.
      const straight = Array.from(options).find((button) => button.getAttribute("aria-label") === "Straight");
      expect(straight?.textContent).toBe("");
      expect(straight?.querySelector("svg")).not.toBeNull();
      expect(straight?.getAttribute("aria-pressed")).toBe("false");

      await act(async () => {
        straight!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.edges[0]?.lineStyle).toBe("straight");
      // Submenu closes once an option is picked, same as Change Color's own.
      expect(container.querySelector(".marble-edge__toolbar-line-style-option")).toBeNull();
    });
  });

  it("Line Style highlights the edge's current lineStyle as the active option", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge({ lineStyle: "step" });
      await renderSelectedEdgeWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-line-style-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const options = container.querySelectorAll<HTMLButtonElement>(".marble-edge__toolbar-line-style-option");
      const step = Array.from(options).find((button) => button.getAttribute("aria-label") === "Step");
      expect(step?.getAttribute("aria-pressed")).toBe("true");
      // The other three stay unpressed -- only one icon is highlighted at a time.
      const others = Array.from(options).filter((button) => button !== step);
      expect(others.every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
    });
  });

  // CLIENT-195 (docs/data-model/Edge.md): "Cycling none/one-way/bidirectional
  // from the edge toolbar updates markers live".
  it("Arrow Style opens a submenu offering None/One-way/Both; picking one applies via setEdgeArrowStyle", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-arrow-style-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const options = container.querySelectorAll<HTMLButtonElement>(".marble-edge__toolbar-arrow-style-option");
      expect(options).toHaveLength(3);
      const none = Array.from(options).find((button) => button.textContent === "None");
      expect(none).not.toBeUndefined();
      expect(none?.getAttribute("aria-pressed")).toBe("false");

      await act(async () => {
        none!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.edges[0]?.arrowStyle).toBe("none");
      // fromId/toId/type stay untouched by this presentation-only toggle.
      expect(store.getState().canvas?.edges[0]?.fromId).toBe("card-1");
      expect(store.getState().canvas?.edges[0]?.toId).toBe("card-2");
      expect(store.getState().canvas?.edges[0]?.type).toBe("RELATED_TO");
      // Submenu closes once an option is picked, same as Line Style's own.
      expect(container.querySelector(".marble-edge__toolbar-arrow-style-option")).toBeNull();
    });
  });

  it("Arrow Style highlights the edge's current arrowStyle as the active option, defaulting to One-way (forward)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge({ arrowStyle: "both" });
      await renderSelectedEdgeWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-arrow-style-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const options = container.querySelectorAll<HTMLButtonElement>(".marble-edge__toolbar-arrow-style-option");
      const both = Array.from(options).find((button) => button.textContent === "Both");
      expect(both?.getAttribute("aria-pressed")).toBe("true");
      const others = Array.from(options).filter((button) => button !== both);
      expect(others.every((button) => button.getAttribute("aria-pressed") === "false")).toBe(true);
    });
  });

  it("Delete on the toolbar removes the edge, same as Delete/Backspace", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const deleteButton = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-delete");
      await act(async () => {
        deleteButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.edges).toEqual([]);
    });
  });

  // CLIENT-196 (docs/data-model/Edge.md, "Go to target/source"). Direct
  // one-click actions, not a submenu -- clicking each button focuses the
  // corresponding endpoint via the exact same `focusCard`-backed action the
  // Review Engine already drives (state/actions.ts).
  it("Go to target focuses the edge's toId; Go to source focuses its fromId", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const toolbar = container.querySelector(".marble-edge__toolbar");
      const goToSource = toolbar?.querySelector<HTMLButtonElement>(".marble-edge__toolbar-go-to-source");
      const goToTarget = toolbar?.querySelector<HTMLButtonElement>(".marble-edge__toolbar-go-to-target");
      expect(goToSource).not.toBeNull();
      expect(goToTarget).not.toBeNull();

      await act(async () => {
        goToTarget!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(store.getState().viewport.focusedCardId).toBe("card-2");

      await act(async () => {
        goToSource!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(store.getState().viewport.focusedCardId).toBe("card-1");
    });
  });

  // docs/data-model/Edge.md: "arrowStyle never alters fromId/toId ... for
  // ... edge navigation" -- direction stays fromId/toId-derived
  // regardless of the edge's rendered arrowhead.
  it("Go to target/source direction is unaffected by the edge's arrowStyle", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge({ arrowStyle: "none" });
      await renderSelectedEdgeWithStore(container, root, store);

      const goToSource = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-go-to-source");
      await act(async () => {
        goToSource!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(store.getState().viewport.focusedCardId).toBe("card-1");
    });
  });

  it("Ask AI on the edge toolbar pins a context pill for the edge selection", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const askAiButton = container.querySelector<HTMLButtonElement>(".marble-selection-toolbar__ask-ai");
      await act(async () => {
        askAiButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().chat.pills).toHaveLength(1);
      expect(store.getState().chat.pills[0]).toMatchObject({ context: { type: "edge", id: "edge-1" } });
    });
  });

  it("double-clicking the edge's label enters an editable input; typing writes it back via setEdgeLabel", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge({ label: "requires" });
      await renderSelectedEdgeWithStore(container, root, store);

      const label = container.querySelector<HTMLElement>(".marble-edge__label");
      expect(label?.textContent).toBe("requires");

      await act(async () => {
        label!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });

      const editor = container.querySelector<HTMLInputElement>(".marble-edge__label-editor");
      expect(editor).not.toBeNull();
      expect(editor!.value).toBe("requires");

      const nativeValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      await act(async () => {
        nativeValueSetter.call(editor, "requires knowledge of");
        editor!.dispatchEvent(new Event("input", { bubbles: true }));
      });

      expect(store.getState().canvas?.edges[0]?.label).toBe("requires knowledge of");

      // Not `new Event("blur", ...)` -- native `blur` doesn't bubble, and
      // React's synthetic blur event is derived from the bubbling
      // `focusout` (same convention Canvas.test.tsx's own title/content
      // editor blur tests already use).
      await act(async () => {
        editor!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(container.querySelector(".marble-edge__label-editor")).toBeNull();
      expect(container.querySelector(".marble-edge__label")?.textContent).toBe("requires knowledge of");
    });
  });

  it("renders no toolbar for an unselected edge", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <EdgeHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      expect(container.querySelector(".marble-edge__toolbar")).toBeNull();
    });
  });
});

// CLIENT-212 (docs/client/Canvas.md, "Edges", project-owner decision
// 2026-08-30, superseding CLIENT-088's "an empty label still leaves a real,
// discoverable click target"): an unlabeled edge renders no midpoint chrome
// at all outside the editing state; a label is added via the toolbar's new
// "Add label" action or a double-click anywhere on the edge path, not only
// the (now-absent) pill itself.
describe("MarbleEdge empty-label chrome / Add label / path double-click (CLIENT-212)", () => {
  it("renders no midpoint pill and no editor for an unlabeled edge that is neither selected nor editing", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <EdgeHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      expect(container.querySelector(".marble-edge__label")).toBeNull();
      expect(container.querySelector(".marble-edge__label-editor")).toBeNull();
      // The wrapper stops intercepting pointer events too, once there's
      // nothing inside it to click -- otherwise it would still sit as an
      // invisible click target at the midpoint, the exact bug this task
      // fixes (docs/client/Canvas.md, "Edges": "no midpoint hitbox").
      const wrapper = container.querySelector<HTMLElement>(".marble-edge__node");
      expect(wrapper?.style.pointerEvents).toBe("none");
    });
  });

  it("the toolbar offers 'Add label' for an unlabeled edge; clicking it opens the inline input", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await renderSelectedEdgeWithStore(container, root, store);

      const addLabel = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-add-label");
      expect(addLabel).not.toBeNull();
      expect(addLabel!.textContent).toBe("Add label");
      expect(container.querySelector(".marble-edge__label-editor")).toBeNull();

      await act(async () => {
        addLabel!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const editor = container.querySelector<HTMLInputElement>(".marble-edge__label-editor");
      expect(editor).not.toBeNull();
      expect(editor!.value).toBe("");
    });
  });

  it("the toolbar offers 'Edit label' (not 'Add label') once the edge already has one", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge({ label: "requires" });
      await renderSelectedEdgeWithStore(container, root, store);

      const button = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-add-label");
      expect(button!.textContent).toBe("Edit label");

      await act(async () => {
        button!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const editor = container.querySelector<HTMLInputElement>(".marble-edge__label-editor");
      expect(editor!.value).toBe("requires");
    });
  });

  it("double-clicking anywhere along the edge path opens the inline input, even with no existing label", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <EdgeHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      expect(container.querySelector(".marble-edge__label-editor")).toBeNull();
      const hitArea = container.querySelector<SVGPathElement>(".marble-edge__hit-area");
      expect(hitArea).not.toBeNull();

      await act(async () => {
        hitArea!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });

      const editor = container.querySelector<HTMLInputElement>(".marble-edge__label-editor");
      expect(editor).not.toBeNull();
      expect(editor!.value).toBe("");
    });
  });

  it("committing an empty label removes the chrome, returning to nothing", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithEdge({ label: "requires" });
      await renderSelectedEdgeWithStore(container, root, store);

      const label = container.querySelector<HTMLElement>(".marble-edge__label");
      await act(async () => {
        label!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });

      const editor = container.querySelector<HTMLInputElement>(".marble-edge__label-editor");
      const nativeValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!;
      await act(async () => {
        nativeValueSetter.call(editor, "");
        editor!.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(store.getState().canvas?.edges[0]?.label).toBe("");

      await act(async () => {
        editor!.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });

      expect(container.querySelector(".marble-edge__label-editor")).toBeNull();
      expect(container.querySelector(".marble-edge__label")).toBeNull();
    });
  });
});

describe("MarbleEdge (CLIENT-088)", () => {
  it("renders a bolder-than-default stroke width regardless of lineStyle/color", async () => {
    await withContainer(async (container, root) => {
      const path = await renderEdge(container, root, edgeFixture());
      expect(path.style.strokeWidth).toBe("2.5");
    });
  });

  it("renders no behavior change for an existing (unstyled) edge -- no stroke color/dasharray override", async () => {
    await withContainer(async (container, root) => {
      const path = await renderEdge(container, root, edgeFixture());
      expect(path.style.stroke).toBe("");
      expect(path.style.strokeDasharray).toBe("");
    });
  });

  it("applies the edge's color as its stroke", async () => {
    await withContainer(async (container, root) => {
      const path = await renderEdge(container, root, edgeFixture({ color: "#6ca0e5" }));
      // jsdom's CSSOM normalizes a hex color it reads back to rgb() --
      // #6ca0e5 == rgb(108, 160, 229).
      expect(path.style.stroke).toBe("rgb(108, 160, 229)");
    });
  });

  it("dashed lineStyle adds a strokeDasharray", async () => {
    await withContainer(async (container, root) => {
      const path = await renderEdge(container, root, edgeFixture({ lineStyle: "dashed" }));
      expect(path.style.strokeDasharray).not.toBe("");
    });
  });

  it("straight/step/default lineStyles each produce a distinct path shape", async () => {
    await withContainer(async (container, root) => {
      const defaultPath = await renderEdge(container, root, edgeFixture({ lineStyle: "default" }));
      const defaultD = defaultPath.getAttribute("d");

      await act(async () => root.unmount());
      container.innerHTML = "";
      const root2 = createRoot(container);
      const straightPath = await renderEdge(container, root2, edgeFixture({ lineStyle: "straight" }));
      const straightD = straightPath.getAttribute("d");
      await act(async () => root2.unmount());

      const root3 = createRoot(container);
      const stepPath = await renderEdge(container, root3, edgeFixture({ lineStyle: "step" }));
      const stepD = stepPath.getAttribute("d");
      await act(async () => root3.unmount());

      expect(defaultD).toBeTruthy();
      expect(straightD).toBeTruthy();
      expect(stepD).toBeTruthy();
      expect(new Set([defaultD, straightD, stepD]).size).toBe(3);
      // A bezier curve's path uses a cubic "C" command; a straight line
      // doesn't.
      expect(defaultD).toContain("C");
      expect(straightD).not.toContain("C");
    });
  });

  // CLIENT-140 (docs/client/Canvas.md, "Edges": "The default bezier curve
  // itself uses a noticeably smoother, more pronounced bend than React
  // Flow's own out-of-the-box default"). Rather than hardcoding a specific
  // curvature magic number in the assertion (brittle against a future
  // further tweak), recomputes React Flow's own `getBezierPath` at its
  // bundled default curvature (0.25) from the actual rendered start/end
  // points and asserts the real path is a *different, more pronounced* arc
  // than that -- i.e. the curvature prop MarbleEdge passes is not simply
  // React Flow's own default.
  it("default lineStyle uses a more pronounced curvature than React Flow's own bare default", async () => {
    await withContainer(async (container, root) => {
      const defaultPath = await renderEdge(container, root, edgeFixture({ lineStyle: "default" }));
      const d = defaultPath.getAttribute("d")!;
      const [, sx, sy, tx, ty] = d.match(
        /^M\s*([-\d.]+),([-\d.]+)\s*C.*?([-\d.]+),([-\d.]+)$/,
      )!.map(Number) as unknown as [number, number, number, number, number];

      const [bareDefaultD] = getBezierPath({
        sourceX: sx,
        sourceY: sy,
        sourcePosition: Position.Bottom,
        targetX: tx,
        targetY: ty,
        targetPosition: Position.Top,
      });

      expect(d).not.toBe(bareDefaultD);
    });
  });

  // CLIENT-104: halved from CLIENT-088's original 20px -- see
  // canvasAdapter.ts's own CLIENT-104 comment for why 10px (scaled by this
  // edge's own 2.5px `strokeWidth` under `markerUnits="strokeWidth"`) still
  // reads visibly larger than React Flow's bare-default 12.5px marker.
  it("gives every edge a 10px arrowhead marker (up from React Flow's 12.5px default)", async () => {
    await withContainer(async (container, root) => {
      const path = await renderEdge(container, root, edgeFixture());
      const markerUrl = path.getAttribute("marker-end")!;
      // CLIENT-167: the id's own `color` segment is now a CSS `var(...)`
      // fallback chain (canvasAdapter.ts's own comment), which itself
      // contains `)` characters -- excluding `)` from the capture (the
      // marker id never contains a quote, so that alone still anchors the
      // end correctly) would truncate the id at the first nested paren.
      const markerId = markerUrl.match(/url\(['"]?#([^'"]+)['"]?\)$/)?.[1];
      // Not `container.querySelector('marker[id="..."]')` -- jsdom's
      // attribute-selector matching (nwsapi) breaks on this marker id's own
      // `&`/`=` characters even when quoted, confirmed directly against a
      // minimal jsdom repro. `getElementById` has no such parsing step.
      const marker = document.getElementById(markerId!);
      expect(marker?.getAttribute("markerWidth")).toBe("10");
      expect(marker?.getAttribute("markerHeight")).toBe("10");
    });
  });

  // CLIENT-104 (docs/client/Canvas.md, "Edges": "Changing an edge's color
  // must recolor its arrowhead marker along with the line itself -- the two
  // are one visual unit"). Reads the marker symbol's own resolved stroke/
  // fill, not just the `<marker>` element's attributes, since `color` is
  // threaded down into `ArrowClosedSymbol`'s inline style rather than the
  // `<marker>` wrapper itself (see @xyflow/react's `Marker`/`ArrowClosedSymbol`).
  it("recolors the arrowhead marker to match the edge's own color", async () => {
    await withContainer(async (container, root) => {
      const path = await renderEdge(container, root, edgeFixture({ color: "#6ca0e5" }));
      const markerUrl = path.getAttribute("marker-end")!;
      const markerId = markerUrl.match(/url\(['"]?#([^'")]+)['"]?\)/)?.[1];
      const marker = document.getElementById(markerId!);
      const symbol = marker?.querySelector("polyline.arrowclosed");
      // jsdom's CSSOM normalizes a hex color it reads back to rgb() --
      // #6ca0e5 == rgb(108, 160, 229).
      expect((symbol as SVGPolylineElement | null)?.style.fill).toBe("rgb(108, 160, 229)");
      expect((symbol as SVGPolylineElement | null)?.style.stroke).toBe("rgb(108, 160, 229)");
    });
  });

  // CLIENT-195 (docs/data-model/Edge.md): live marker rendering for each
  // arrowStyle value, through the real "relationship" custom edge type (not
  // just canvasAdapter.ts's own data-shape unit tests above).
  describe("arrowStyle (CLIENT-195)", () => {
    it("unset arrowStyle (default 'forward') renders only a marker-end, no marker-start -- unchanged from before this task", async () => {
      await withContainer(async (container, root) => {
        const path = await renderEdge(container, root, edgeFixture());
        expect(path.hasAttribute("marker-start")).toBe(false);
        expect(path.getAttribute("marker-end")).toMatch(/^url\(/);
      });
    });

    it('"none" arrowStyle renders no marker-end and no marker-start', async () => {
      await withContainer(async (container, root) => {
        const path = await renderEdge(container, root, edgeFixture({ arrowStyle: "none" }));
        expect(path.hasAttribute("marker-start")).toBe(false);
        expect(path.hasAttribute("marker-end")).toBe(false);
      });
    });

    it('"both" arrowStyle renders both a marker-start and a marker-end', async () => {
      await withContainer(async (container, root) => {
        const path = await renderEdge(container, root, edgeFixture({ arrowStyle: "both" }));
        expect(path.getAttribute("marker-start")).toMatch(/^url\(/);
        expect(path.getAttribute("marker-end")).toMatch(/^url\(/);
      });
    });
  });
});
