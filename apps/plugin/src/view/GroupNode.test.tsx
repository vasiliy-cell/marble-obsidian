// CLIENT-089 (docs/client/Canvas.md, "Groups"/"Selection toolbars": a
// Group's color becomes user-assignable from its own Selected-state toolbar
// -- CLIENT-085's shared shell, the same preset+picker UX as cards/edges --
// and renders as a translucent wash on the fill, not the previous hard/
// opaque border+title treatment, with the border staying clearly legible
// against it). Mirrors MarbleEdge.test.tsx's own store-backed toolbar
// harness -- GroupToolbar's Change Color action mutates real store state via
// `setGroupColor`, so this needs a real `AppStore`/`AppStoreProvider`, not
// just a bare `<ReactFlow>`.
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Group } from "@marble/types";
import { groupsToFlowNodes } from "./canvasAdapter.js";
import { GroupNode } from "./GroupNode.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, useAppState } from "../state/context.js";
import { selectGroup } from "../state/actions.js";
import { SelectionToolbarPortalContext } from "./SelectionToolbarPortal.js";
import { readFileSync } from "node:fs";

const marbleCss = readFileSync("src/view/marble.css", "utf8");

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function groupFixture(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Cell Biology",
    color: "#4287f5",
    position: { x: 0, y: 0 },
    size: { width: 300, height: 200 },
    cardIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWithGroup(groupOverrides: Partial<Group> = {}): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [],
      edges: [],
      groups: [groupFixture(groupOverrides)],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

// Recomputes `nodes` from live store state on every render, the same
// "otherwise a write never re-renders" gap MarbleEdge.test.tsx's own
// EdgeHarness closes.
function GroupHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);

  return (
    <ReactFlow
      nodes={groupsToFlowNodes(canvas.groups, selection)}
      nodeTypes={{ group: GroupNode }}
    />
  );
}

async function renderSelectedGroupWithStore(container: HTMLElement, root: Root, store: AppStore) {
  // Writes the real Application State selection -- GroupToolbar's Ask AI
  // action reads `store.getState().selection.context` directly
  // (`addContextPillForSelection`), so the store itself must record the
  // group as selected, not merely the FlowNode's own rendering-only
  // `selected` prop.
  selectGroup(store, "group-1");

  // CLIENT-100: `GroupToolbar` (via the shared `SelectionToolbar` shell)
  // portals into whatever DOM node `SelectionToolbarPortalContext` provides
  // -- Canvas.tsx supplies the real one in production, escaping React Flow's
  // own stacking context. Pointing it at this harness's own `container`
  // keeps every `container.querySelector(...)` assertion below valid.
  await act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <SelectionToolbarPortalContext.Provider value={container}>
          <ReactFlowProvider>
            <GroupHarness />
          </ReactFlowProvider>
        </SelectionToolbarPortalContext.Provider>
      </AppStoreProvider>,
    );
  });
}

describe("GroupNode Selected-state toolbar (CLIENT-089, store-backed)", () => {
  it("gives a selected group the shared toolbar shell, offering Ask AI and Change Color", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const toolbar = container.querySelector(".marble-group-node__toolbar");
      expect(toolbar).not.toBeNull();
      expect(toolbar?.classList.contains("marble-selection-toolbar")).toBe(true);
      expect(toolbar?.querySelector(".marble-selection-toolbar__ask-ai")).not.toBeNull();
      expect(toolbar?.querySelector(".marble-group-node__toolbar-color-toggle")).not.toBeNull();
    });
  });

  // CLIENT-121: the Change Color toggle previously carried no shared
  // `.marble-button` class at all (a bare browser-default <button>), unlike
  // Ask AI -- so styles.ts's `.marble-selection-toolbar .marble-button`
  // min-size rule (CLIENT-121, styles.test.ts) never reached it.
  it("gives the Change Color toggle the shared marble-button class (CLIENT-121)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const toggle = container.querySelector(".marble-group-node__toolbar-color-toggle")!;
      expect(toggle.classList.contains("marble-button")).toBe(true);
    });
  });

  // CLIENT-117 (docs/client/Canvas.md, "Selection toolbars"): Change Color's
  // previous "◧" Unicode stand-in (CLIENT-100) is now a real monochrome SVG
  // icon (icons.tsx), shared with CardToolbar and EdgeToolbar's identical
  // button.
  it("renders Change Color's icon as a real monochrome SVG, not the old unicode glyph (CLIENT-117)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-group-node__toolbar-color-toggle");
      const icon = toggle!.querySelector("svg");
      expect(icon).not.toBeNull();
      expect(icon?.getAttribute("fill")).toBe("none");
      expect(icon?.getAttribute("stroke")).toBe("currentColor");
      expect(toggle!.textContent).not.toContain("◧");
    });
  });

  it("Change Color opens a submenu with exactly 5 presets plus the full picker; a preset applies via setGroupColor", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-group-node__toolbar-color-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelectorAll(".marble-toolbar-color-preset")).toHaveLength(5);
      const preset = container.querySelector<HTMLButtonElement>(".marble-toolbar-color-preset");
      const presetColor = preset!.style.backgroundColor;
      await act(async () => {
        preset!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.groups[0]?.color).toBeTruthy();
      expect(store.getState().canvas?.groups[0]?.color).not.toBe("#4287f5");
      // Submenu closes once a preset is picked, same as a Card's/Edge's own.
      expect(container.querySelector(".marble-toolbar-color-preset")).toBeNull();
      expect(presetColor).toBeTruthy();
    });
  });

  // CLIENT-105: the project owner reported picking a color had no visible
  // effect on a group's fill. The store-level assertions above (already
  // passing pre-CLIENT-105) prove `setGroupColor` itself was never a no-op --
  // the actual reported bug was structural, not a dispatch bug: before
  // CLIENT-100's portal rewrite, `GroupToolbar` rendered as a plain DOM
  // descendant of React Flow's own `.react-flow__node-group` wrapper, which
  // `styles.ts` (CLIENT-077) gives `pointer-events: none !important` --
  // re-enabled only on the group's own border/title drag-handles and
  // `NodeResizer`'s controls, never on the toolbar. A real browser's hit-
  // testing respects `pointer-events`, so every click on the toolbar's Change
  // Color toggle/presets/picker silently fell through to whatever sat
  // beneath it -- "exists but doesn't actually apply a color" is exactly
  // what that looks like from the outside. jsdom never enforces CSS
  // `pointer-events` on dispatched events, so no test using
  // `dispatchEvent`/`.click()` (this file's own included) could have ever
  // caught it -- only a structural DOM-containment assertion can. CLIENT-100
  // moved `SelectionToolbar` into a portal that's a sibling of `<ReactFlow>`
  // (see SelectionToolbarPortal.tsx), which incidentally already resolves
  // this: the toolbar is provably no longer inside the pointer-events-
  // disabled wrapper. This test locks that structural guarantee in as this
  // task's own regression coverage, the same "prove it, don't just trust it"
  // gap CLIENT-101 closed for ReviewGradeMenu's centering.
  it("renders the toolbar outside the pointer-events-disabled node wrapper, so its Change Color controls are actually reachable by a real click (CLIENT-105 regression)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const nodeWrapper = container.querySelector(".react-flow__node-group");
      expect(nodeWrapper).not.toBeNull();
      // The pointer-events-disabled wrapper still contains the group's own
      // chrome (drag handles, title) -- proving this isn't just an empty
      // wrapper the toolbar happens not to be in for unrelated reasons.
      expect(nodeWrapper!.querySelector(".marble-group-node__drag-handle")).not.toBeNull();
      // But never the toolbar itself, nor its Change Color controls -- those
      // must be portaled out to a sibling, not nested inside this wrapper.
      expect(nodeWrapper!.querySelector(".marble-group-node__toolbar")).toBeNull();
      expect(nodeWrapper!.querySelector(".marble-group-node__toolbar-color-toggle")).toBeNull();
      // The toolbar does render -- just elsewhere in the container (the
      // portal target), where pointer-events actually reach it.
      expect(container.querySelector(".marble-group-node__toolbar-color-toggle")).not.toBeNull();
    });
  });

  // CLIENT-105 acceptance: "Picking a color ... visibly changes that group's
  // rendered fill" -- this is the "-> re-render" leg the pre-existing tests
  // above never checked (they stop at `store.getState()`, never re-querying
  // the actual rendered fill afterward). A real end-to-end proof needs all
  // three legs: dispatch (a real click), store (the color lands in state),
  // re-render (the fill/title DOM this component renders from `group.color`
  // actually picks the new value up).
  it("picking a preset color end to end (dispatch -> store -> re-render) visibly changes the group's rendered fill", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup({ color: "#4287f5" });
      await renderSelectedGroupWithStore(container, root, store);

      const backgroundBefore = container.querySelector<HTMLElement>(".marble-group-node__background")!.style
        .backgroundColor;

      const toggle = container.querySelector<HTMLButtonElement>(".marble-group-node__toolbar-color-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      const preset = container.querySelector<HTMLButtonElement>(".marble-toolbar-color-preset");
      await act(async () => {
        preset!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const newColor = store.getState().canvas?.groups[0]?.color;
      expect(newColor).toBeTruthy();
      expect(newColor).not.toBe("#4287f5");
      // jsdom's CSSOM normalizes a hex color to `rgb(...)` for the standalone
      // `backgroundColor` property (matching the pre-existing border-color
      // test's own convention above) but leaves it as the literal hex it was
      // given inside the unparsed `color-mix(...)` argument of the shorthand
      // `background` property -- each assertion below normalizes (or not)
      // the same way the property itself does.
      const probe = document.createElement("div");
      probe.style.color = newColor!;
      const normalizedNewColor = probe.style.color;

      // Re-render leg: the fill/title actually re-rendered off the new
      // store value, not just the store having changed underneath a stale UI.
      const background = container.querySelector<HTMLElement>(".marble-group-node__background")!;
      const title = container.querySelector<HTMLElement>(".marble-group-node__title")!;
      expect(background.style.backgroundColor).not.toBe(backgroundBefore);
      expect(background.style.backgroundColor).toContain(`color-mix(in srgb, ${normalizedNewColor}`);
      expect(title.style.background).toContain(`color-mix(in srgb, ${newColor}`);
    });
  });

  it("the full color picker also applies via setGroupColor", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const toggle = container.querySelector<HTMLButtonElement>(".marble-group-node__toolbar-color-toggle");
      await act(async () => {
        toggle!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      const picker = container.querySelector<HTMLInputElement>(".marble-group-node__toolbar-color");
      // A controlled `<input>`'s DOM `.value` must go through the native
      // setter (bypassing React's own value tracker) for a subsequent
      // "change" event to actually carry the new value through to `onChange`
      // -- matches this repo's existing convention for driving a controlled
      // input in tests (e.g. Composer.test.tsx, SettingsForm.test.tsx).
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(picker, "#123456");
        picker!.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(store.getState().canvas?.groups[0]?.color).toBe("#123456");
    });
  });

  it("Ask AI on the group toolbar pins a context pill for the group selection", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroupWithStore(container, root, store);

      const askAiButton = container.querySelector<HTMLButtonElement>(".marble-selection-toolbar__ask-ai");
      await act(async () => {
        askAiButton!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().chat.pills).toHaveLength(1);
      expect(store.getState().chat.pills[0]?.context).toMatchObject({ type: "group", id: "group-1" });
    });
  });

  it("renders no toolbar for an unselected group", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <GroupHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      expect(container.querySelector(".marble-group-node__toolbar")).toBeNull();
    });
  });
});

describe("GroupNode fill/border (CLIENT-089, docs/client/Canvas.md, 'Groups')", () => {
  it("renders the fill as a translucent wash of the group's color, not a solid/opaque block", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup({ color: "#4287f5" });
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <GroupHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      const background = container.querySelector<HTMLElement>(".marble-group-node__background");
      const backgroundColor = background!.style.backgroundColor;
      // Never the flat, fully-opaque group color itself -- a wash mixed
      // toward transparency (color-mix), not a solid block.
      expect(backgroundColor).not.toBe("");
      expect(backgroundColor).not.toBe("#4287f5");
      expect(backgroundColor).not.toBe("rgb(66, 135, 245)");
      expect(backgroundColor).toContain("color-mix");
      expect(backgroundColor).toContain("transparent");
    });
  });

  it("keeps the border fully opaque (the group's own plain color) so it stays legible against the translucent fill", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup({ color: "#4287f5" });
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <GroupHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      const background = container.querySelector<HTMLElement>(".marble-group-node__background");
      // jsdom's CSSOM normalizes a hex color assigned via inline style to
      // `rgb(...)` -- compare against that same normalization (a scratch
      // element assigned the identical hex) rather than hardcoding the
      // conversion, so this doesn't hardcode jsdom's own internal format.
      const probe = document.createElement("div");
      probe.style.borderColor = "#4287f5";
      expect(background!.style.borderColor).toBe(probe.style.borderColor);
      // Never mixed toward transparency, unlike the fill -- this is what
      // "stays clearly legible against" the translucent fill actually means.
      expect(background!.style.borderColor).not.toContain("color-mix");
      expect(background!.style.borderStyle).toBe("solid");
    });
  });
});

describe("GroupNode visual restyle (CLIENT-220, docs/client/Canvas.md, 'Groups')", () => {
  it("keeps the border thin (1px, comparable to a Card's own base border weight), not a heavy outline", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <GroupHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      const background = container.querySelector<HTMLElement>(".marble-group-node__background");
      expect(background!.style.borderWidth).toBe("1px");
    });
  });

  it("gives the Group container a non-zero border-radius matching CardNode's own corner-radius scale (CLIENT-259)", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <GroupHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      const background = container.querySelector<HTMLElement>(".marble-group-node__background");
      expect(background!.style.borderRadius).toBe("12px");
    });
  });

  it("resets @xyflow/react's own reserved 'group' default node styling (dark border/padding/background) that the node wrapper's name otherwise collides with", () => {
    // @xyflow/react's own base stylesheet (never loaded into jsdom in this
    // suite) is what actually applies the colliding default in production --
    // the meaningful assertion here is that Marble's own authored stylesheet
    // carries an explicit override strong enough to beat it, not a
    // computed-style check (jsdom's UA default for these three properties on
    // a bare `<div>` already coincides with the override's own values, so a
    // getComputedStyle assertion would still pass even if this rule were
    // deleted -- it would only ever fail against the untested real
    // stylesheet).
    const css = marbleCss;
    const match = css.match(/\.react-flow__node-group\s*{([^}]*)}/);
    expect(match).not.toBeNull();
    const rule = match![1];
    expect(rule).toContain("border: none");
    expect(rule).toContain("padding: 0");
    expect(rule).toContain("background-color: transparent");
  });

  it("renders the title as a small pill positioned outside the group, above its top-left corner -- not a full-width banner spanning the top edge", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup({ title: "Cell Biology" });
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <GroupHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      const title = container.querySelector<HTMLElement>(".marble-group-node__title")!;
      // Lifted fully above the box (bottom: 100% = level with the top edge,
      // then pushed further clear by marginBottom) -- outside the border,
      // not an in-flow banner occupying the box's own top slice.
      expect(title.style.position).toBe("absolute");
      expect(title.style.bottom).toBe("100%");
      expect(Number.parseFloat(title.style.marginBottom)).toBeGreaterThan(0);
      // No `right` set -- sizes to its own content (a pill), never stretched
      // to the group's full width the way a banner would be.
      expect(title.style.right).toBe("");
      expect(title.style.left).toBe("0px");
      // Pill shape, not a flat rectangular bar.
      expect(title.style.borderRadius).toBe("999px");
      expect(title.textContent).toBe("Cell Biology");
    });
  });
});
