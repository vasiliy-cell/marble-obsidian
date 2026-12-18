// CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- see
// CardNode.resizeTransitionExclusion.test.tsx's identical CLIENT-161
// comment for the full rationale). `onResizeEnd` is the one NodeResizer
// prop with a real job on GroupNode.tsx -- committing the final size/
// position via resizeGroup -- which this file covers directly.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Group } from "@marble/types";

let latestResizerProps: { onResizeEnd?: (event: unknown, params: unknown) => void } = {};

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    NodeResizer: (props: { onResizeEnd?: (event: unknown, params: unknown) => void }) => {
      latestResizerProps = props;
      return null;
    },
  };
});

const { GroupNode } = await import("./GroupNode.js");
const { groupsToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, useAppState } = await import("../state/context.js");
const { selectGroup } = await import("../state/actions.js");
const { SelectionToolbarPortalContext } = await import("./SelectionToolbarPortal.js");
type AppStore = ReturnType<typeof createAppStore>;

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

function storeWithGroup(): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: [],
      edges: [],
      groups: [groupFixture()],
      notes: [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

function GroupHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  const selection = useAppState((state) => state.selection);
  return <ReactFlow nodes={groupsToFlowNodes(canvas.groups, selection)} nodeTypes={{ group: GroupNode }} />;
}

async function renderSelectedGroup(container: HTMLElement, root: Root, store: AppStore) {
  selectGroup(store, "group-1");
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

describe("GroupNode commits a resize's final size/position via onResizeEnd (CLIENT-063/161)", () => {
  it("commits the final size and position via the real resizeGroup action", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithGroup();
      await renderSelectedGroup(container, root, store);

      await act(async () => {
        latestResizerProps.onResizeEnd?.(undefined, { x: 0, y: 0, width: 400, height: 300 });
      });

      expect(store.getState().canvas?.groups[0]?.size).toEqual({ width: 400, height: 300 });
    });
  });
});
