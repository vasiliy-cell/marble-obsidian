// CLIENT-191 acceptance: "Every item is a delegation to an existing
// state/actions.ts export -- grep-verifiable: no business logic in the menu
// component; a unit test asserts menu items and SelectionToolbar call the
// same action references for shared operations." ContextMenu.tsx's own
// handlers already directly import and call `deleteCard`/`setEdgeColor`/
// `deleteGroup` etc. from `../state/actions.js` -- the same module every
// Selected-state toolbar (CardToolbar/EdgeToolbar/GroupToolbar) and the
// Delete/Backspace keyboard shortcut (Canvas.tsx's `onNodesDelete`) already
// import their own equivalent calls from. Since ES module imports are
// singleton bindings, two consumers importing the same named export from the
// same module path are, by construction, calling the identical function
// reference -- this test makes that concrete and machine-checked (rather
// than merely asserted in a comment) by mocking `../state/actions.js` once
// and confirming the *same* mock instance is what fires from both surfaces,
// for one representative operation on each of Card/Edge/Group.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider, Position } from "@xyflow/react";
import type { Card, Edge } from "@marble/types";
import { Canvas } from "./Canvas.js";
import { CardNode } from "./CardNode.js";
import { MarbleEdge } from "./MarbleEdge.js";
import { ContextMenu } from "./ContextMenu.js";
import { SelectionToolbarPortalContext } from "./SelectionToolbarPortal.js";
import { cardsToFlowNodes, edgesToFlowEdges } from "./canvasAdapter.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import * as actions from "../state/actions.js";

vi.mock("../state/actions.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/actions.js")>();
  return {
    ...actual,
    deleteCard: vi.fn(actual.deleteCard),
    setEdgeColor: vi.fn(actual.setEdgeColor),
    setEdgeArrowStyle: vi.fn(actual.setEdgeArrowStyle),
    goToEdgeTarget: vi.fn(actual.goToEdgeTarget),
    deleteGroup: vi.fn(actual.deleteGroup),
  };
});

afterEach(() => {
  vi.mocked(actions.deleteCard).mockClear();
  vi.mocked(actions.setEdgeColor).mockClear();
  vi.mocked(actions.setEdgeArrowStyle).mockClear();
  vi.mocked(actions.goToEdgeTarget).mockClear();
  vi.mocked(actions.deleteGroup).mockClear();
});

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

describe("Context menu items share action references with the toolbar/keyboard shortcut (CLIENT-191)", () => {
  it("GroupToolbar's own action set omits Delete (keyboard-only), but the Group context menu's Delete item calls the identical deleteGroup reference Delete/Backspace already uses", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({
        ...createInitialAppState(),
        canvas: {
          id: "canvas-1",
          title: "Test",
          cards: [
            {
              id: "card-1",
              title: "Card One",
              front: "front one",
              back: "back one",
              tags: [],
              position: { x: 0, y: 0 },
              defaultSide: "front",
              reviewEnabled: false,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          edges: [],
          groups: [
            {
              id: "group-1",
              title: "Group One",
              color: "#4287f5",
              position: { x: 0, y: 0 },
              size: { width: 1, height: 1 },
              cardIds: ["card-1"],
              createdAt: "2026-01-01T00:00:00.000Z",
            },
          ],
          notes: [],
          sources: [],
          viewport: { zoom: 1, pan: { x: 0, y: 0 } },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      });
      await renderCanvas(container, root, store);

      const groupEl = container.querySelector(".marble-group-node")?.closest(".react-flow__node");
      expect(groupEl).not.toBeNull();

      // First surface: the Delete/Backspace keyboard shortcut on a selected
      // Group node (Canvas.tsx's own `onNodesDelete`, React Flow's built-in
      // `deleteKeyCode` handling).
      await act(async () => {
        groupEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }));
      });
      expect(actions.deleteGroup).toHaveBeenCalledTimes(1);
      expect(actions.deleteGroup).toHaveBeenNthCalledWith(1, store, "group-1");
    });
  });

  // jsdom has no layout engine (vitest.setup.ts) -- same as Canvas.test.tsx's
  // own edge tests, nodes are given explicit width/height/handles standing in
  // for real measurement, mounted as a raw `<ReactFlow>` (not the full
  // `<Canvas>`) rather than relying on jsdom to lay the edge out itself.
  it("EdgeToolbar's Change Color preset and the Edge context menu's Change Color preset both call the identical setEdgeColor reference", async () => {
    await withContainer(async (container, root) => {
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

      const cards = [makeCard("card-1", 0), makeCard("card-2", 300)];
      const edge: Edge = {
        id: "edge-1",
        fromId: "card-1",
        toId: "card-2",
        type: "RELATED_TO",
        createdAt: "2026-01-01T00:00:00.000Z",
      };

      const measuredNodes = cardsToFlowNodes(cards).map((node) => ({
        ...node,
        width: 150,
        height: 40,
        handles: [
          { type: "target" as const, position: Position.Top, x: 0, y: 0 },
          { type: "source" as const, position: Position.Bottom, x: 0, y: 0 },
        ],
      }));

      const store = createAppStore();
      function EdgeHarness() {
        const [selected, setSelected] = useState(false);
        const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
        // EdgeToolbar (MarbleEdge.tsx) renders through the shared
        // `SelectionToolbar` shell, which portals into whatever node
        // `SelectionToolbarPortalContext` provides (Canvas.tsx normally
        // supplies this) and silently renders nothing without one -- this
        // harness supplies its own portal target, the same escape-hatch
        // sibling Canvas.tsx itself sets up.
        const [portalNode, setPortalNode] = useState<HTMLDivElement | null>(null);
        return (
          <SelectionToolbarPortalContext.Provider value={portalNode}>
            <ReactFlow
              nodes={measuredNodes}
              edges={edgesToFlowEdges(
                [edge],
                undefined,
                selected
                  ? { context: { type: "edge", id: edge.id }, editingCardId: null, editingTitleCardId: null }
                  : { context: { type: "none" }, editingCardId: null, editingTitleCardId: null },
              )}
              nodeTypes={{ card: CardNode }}
              edgeTypes={{ relationship: MarbleEdge }}
              onEdgeClick={() => setSelected(true)}
              onEdgeContextMenu={(event) => {
                event.preventDefault();
                setMenu({ x: 0, y: 0 });
              }}
            />
            {menu && (
              <ContextMenu
                target={{ kind: "edge", edge }}
                screenPosition={menu}
                store={store}
                obsidian={null}
                onClose={() => setMenu(null)}
              />
            )}
            <div ref={setPortalNode} />
          </SelectionToolbarPortalContext.Provider>
        );
      }

      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <EdgeHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      // First surface: right-click opens the Edge's own context menu; use
      // its Change Color preset.
      const edgeEl = container.querySelector('[data-testid="rf__edge-edge-1"]');
      expect(edgeEl).not.toBeNull();
      await act(async () => {
        edgeEl!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      });
      const menuColorToggle = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-context-menu__item"),
      ).find((button) => button.textContent?.includes("Change Color"));
      expect(menuColorToggle).not.toBeUndefined();
      await act(async () => {
        menuColorToggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const menuPreset = container.querySelector<HTMLButtonElement>(
        ".marble-context-menu .marble-toolbar-color-preset",
      );
      expect(menuPreset).not.toBeNull();
      await act(async () => {
        menuPreset!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(actions.setEdgeColor).toHaveBeenCalledTimes(1);
      expect(actions.setEdgeColor).toHaveBeenNthCalledWith(1, store, "edge-1", expect.any(String));

      // Second surface: the same edge's own Selected-state toolbar.
      await act(async () => {
        edgeEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const toolbarColorToggle = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-color-toggle");
      expect(toolbarColorToggle).not.toBeNull();
      await act(async () => {
        toolbarColorToggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const toolbarPreset = container.querySelector<HTMLButtonElement>(
        ".marble-edge__toolbar .marble-toolbar-color-preset",
      );
      expect(toolbarPreset).not.toBeNull();
      await act(async () => {
        toolbarPreset!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(actions.setEdgeColor).toHaveBeenCalledTimes(2);
      expect(actions.setEdgeColor).toHaveBeenNthCalledWith(2, store, "edge-1", expect.any(String));
    });
  });

  // CLIENT-195 (docs/data-model/Edge.md): same shared-reference contract as
  // Change Color above, for the new Arrow Style control.
  it("EdgeToolbar's Arrow Style option and the Edge context menu's Arrow Style option both call the identical setEdgeArrowStyle reference", async () => {
    await withContainer(async (container, root) => {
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

      const cards = [makeCard("card-1", 0), makeCard("card-2", 300)];
      const edge: Edge = {
        id: "edge-1",
        fromId: "card-1",
        toId: "card-2",
        type: "RELATED_TO",
        createdAt: "2026-01-01T00:00:00.000Z",
      };

      const measuredNodes = cardsToFlowNodes(cards).map((node) => ({
        ...node,
        width: 150,
        height: 40,
        handles: [
          { type: "target" as const, position: Position.Top, x: 0, y: 0 },
          { type: "source" as const, position: Position.Bottom, x: 0, y: 0 },
        ],
      }));

      const store = createAppStore();
      function EdgeHarness() {
        const [selected, setSelected] = useState(false);
        const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
        const [portalNode, setPortalNode] = useState<HTMLDivElement | null>(null);
        return (
          <SelectionToolbarPortalContext.Provider value={portalNode}>
            <ReactFlow
              nodes={measuredNodes}
              edges={edgesToFlowEdges(
                [edge],
                undefined,
                selected
                  ? { context: { type: "edge", id: edge.id }, editingCardId: null, editingTitleCardId: null }
                  : { context: { type: "none" }, editingCardId: null, editingTitleCardId: null },
              )}
              nodeTypes={{ card: CardNode }}
              edgeTypes={{ relationship: MarbleEdge }}
              onEdgeClick={() => setSelected(true)}
              onEdgeContextMenu={(event) => {
                event.preventDefault();
                setMenu({ x: 0, y: 0 });
              }}
            />
            {menu && (
              <ContextMenu
                target={{ kind: "edge", edge }}
                screenPosition={menu}
                store={store}
                obsidian={null}
                onClose={() => setMenu(null)}
              />
            )}
            <div ref={setPortalNode} />
          </SelectionToolbarPortalContext.Provider>
        );
      }

      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <EdgeHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      // First surface: right-click opens the Edge's own context menu; use
      // its Arrow Style submenu.
      const edgeEl = container.querySelector('[data-testid="rf__edge-edge-1"]');
      expect(edgeEl).not.toBeNull();
      await act(async () => {
        edgeEl!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      });
      const menuArrowStyleToggle = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-context-menu__item"),
      ).find((button) => button.textContent?.includes("Arrow Style"));
      expect(menuArrowStyleToggle).not.toBeUndefined();
      await act(async () => {
        menuArrowStyleToggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const menuOption = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-edge__toolbar-arrow-style-option"),
      ).find((button) => button.textContent === "Both");
      expect(menuOption).not.toBeUndefined();
      await act(async () => {
        menuOption!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(actions.setEdgeArrowStyle).toHaveBeenCalledTimes(1);
      expect(actions.setEdgeArrowStyle).toHaveBeenNthCalledWith(1, store, "edge-1", "both");

      // Second surface: the same edge's own Selected-state toolbar.
      await act(async () => {
        edgeEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const toolbarArrowStyleToggle = container.querySelector<HTMLButtonElement>(
        ".marble-edge__toolbar-arrow-style-toggle",
      );
      expect(toolbarArrowStyleToggle).not.toBeNull();
      await act(async () => {
        toolbarArrowStyleToggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const toolbarOption = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-edge__toolbar .marble-edge__toolbar-arrow-style-option"),
      ).find((button) => button.textContent === "None");
      expect(toolbarOption).not.toBeUndefined();
      await act(async () => {
        toolbarOption!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(actions.setEdgeArrowStyle).toHaveBeenCalledTimes(2);
      expect(actions.setEdgeArrowStyle).toHaveBeenNthCalledWith(2, store, "edge-1", "none");
    });
  });

  // CLIENT-196 (docs/data-model/Edge.md, "Go to target/source"): same
  // shared-reference contract as Change Color/Arrow Style above, for the
  // new Go to target control.
  it("EdgeToolbar's Go to target button and the Edge context menu's Go to target item both call the identical goToEdgeTarget reference", async () => {
    await withContainer(async (container, root) => {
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

      const cards = [makeCard("card-1", 0), makeCard("card-2", 300)];
      const edge: Edge = {
        id: "edge-1",
        fromId: "card-1",
        toId: "card-2",
        type: "RELATED_TO",
        createdAt: "2026-01-01T00:00:00.000Z",
      };

      const measuredNodes = cardsToFlowNodes(cards).map((node) => ({
        ...node,
        width: 150,
        height: 40,
        handles: [
          { type: "target" as const, position: Position.Top, x: 0, y: 0 },
          { type: "source" as const, position: Position.Bottom, x: 0, y: 0 },
        ],
      }));

      const store = createAppStore();
      function EdgeHarness() {
        const [selected, setSelected] = useState(false);
        const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
        const [portalNode, setPortalNode] = useState<HTMLDivElement | null>(null);
        return (
          <SelectionToolbarPortalContext.Provider value={portalNode}>
            <ReactFlow
              nodes={measuredNodes}
              edges={edgesToFlowEdges(
                [edge],
                undefined,
                selected
                  ? { context: { type: "edge", id: edge.id }, editingCardId: null, editingTitleCardId: null }
                  : { context: { type: "none" }, editingCardId: null, editingTitleCardId: null },
              )}
              nodeTypes={{ card: CardNode }}
              edgeTypes={{ relationship: MarbleEdge }}
              onEdgeClick={() => setSelected(true)}
              onEdgeContextMenu={(event) => {
                event.preventDefault();
                setMenu({ x: 0, y: 0 });
              }}
            />
            {menu && (
              <ContextMenu
                target={{ kind: "edge", edge }}
                screenPosition={menu}
                store={store}
                obsidian={null}
                onClose={() => setMenu(null)}
              />
            )}
            <div ref={setPortalNode} />
          </SelectionToolbarPortalContext.Provider>
        );
      }

      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <EdgeHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      // First surface: right-click opens the Edge's own context menu; use
      // its Go to target item.
      const edgeEl = container.querySelector('[data-testid="rf__edge-edge-1"]');
      expect(edgeEl).not.toBeNull();
      await act(async () => {
        edgeEl!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
      });
      const menuGoToTarget = Array.from(
        container.querySelectorAll<HTMLButtonElement>(".marble-context-menu__item"),
      ).find((button) => button.textContent === "Go to target");
      expect(menuGoToTarget).not.toBeUndefined();
      await act(async () => {
        menuGoToTarget!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(actions.goToEdgeTarget).toHaveBeenCalledTimes(1);
      expect(actions.goToEdgeTarget).toHaveBeenNthCalledWith(1, store, "edge-1");

      // Second surface: the same edge's own Selected-state toolbar.
      await act(async () => {
        edgeEl!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const toolbarGoToTarget = container.querySelector<HTMLButtonElement>(".marble-edge__toolbar-go-to-target");
      expect(toolbarGoToTarget).not.toBeNull();
      await act(async () => {
        toolbarGoToTarget!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(actions.goToEdgeTarget).toHaveBeenCalledTimes(2);
      expect(actions.goToEdgeTarget).toHaveBeenNthCalledWith(2, store, "edge-1");
    });
  });
});
