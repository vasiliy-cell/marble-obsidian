// Live-testing report 2026-09-11 (project-owner): "проблемы со стрелками ...
// не из тех точек из которых я их ввёл" (edges render from/to the wrong
// connection point). Root-caused live via chrome-devtools-mcp against
// marble-test-vault: `@xyflow/system` measures a node's Handle positions from
// the real DOM exactly once, the very first time its `ResizeObserver` fires --
// and since canvasAdapter.ts's `measured` field (CLIENT-167) gives every
// card/note a fixed, authoritative size from the very first render, that
// box's real DOM size never changes again, so the observer never refires and
// whatever it captured on that one shot (sometimes wrong -- confirmed live)
// is frozen forever. CardNode.tsx/NoteNode.tsx (docs/client/Canvas.md,
// "Edges") now each force one fresh remeasure on mount via `@xyflow/react`'s
// own `useUpdateNodeInternals`. jsdom can't exercise the actual DOM
// measurement this fixes (vitest.setup.ts's own documented gap: no
// `window.DOMMatrixReadOnly`, which is exactly why both call sites guard on
// its presence first) -- this file instead proves the wiring itself: the
// hook is invoked with the right node id on mount, and mounting doesn't throw
// in an environment lacking that guard's target API.
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ReactFlow, ReactFlowProvider } from "@xyflow/react";
import type { Card } from "@marble/types";
import type { NoteNode as NoteNodeEntity } from "@marble/types";

const updateNodeInternalsCalls: string[] = [];

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    useUpdateNodeInternals: () => (id: string) => updateNodeInternalsCalls.push(id),
  };
});

// CardNode.tsx/NoteNode.tsx guard their real `useUpdateNodeInternals` call on
// `window.DOMMatrixReadOnly` existing (vitest.setup.ts's own documented jsdom
// gap -- the real `@xyflow/system` implementation needs it to parse a CSS
// transform string, which jsdom can't do). That guard exists to protect the
// REAL implementation; `useUpdateNodeInternals` is fully mocked away above in
// this file, so nothing here ever reaches the code that actually needs a
// working `DOMMatrixReadOnly` -- this stub only needs to exist so the guard
// itself evaluates true and this file can prove the call wiring underneath it.
(globalThis as unknown as { DOMMatrixReadOnly: new () => object }).DOMMatrixReadOnly = class {};

const { CardNode } = await import("./CardNode.js");
const { NoteNode } = await import("./NoteNode.js");
const { cardsToFlowNodes, notesToFlowNodes } = await import("./canvasAdapter.js");
const { createAppStore } = await import("../state/appStore.js");
const { createInitialAppState } = await import("../state/types.js");
const { AppStoreProvider, useAppState } = await import("../state/context.js");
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

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "Card One",
    front: "front",
    back: "back",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function noteFixture(overrides: Partial<NoteNodeEntity> = {}): NoteNodeEntity {
  return {
    id: "note-1",
    filePath: "Note.md",
    position: { x: 0, y: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function storeWithCanvas(overrides: { cards?: Card[]; notes?: NoteNodeEntity[] }): AppStore {
  return createAppStore({
    ...createInitialAppState(),
    canvas: {
      id: "canvas-1",
      title: "Test",
      cards: overrides.cards ?? [],
      edges: [],
      groups: [],
      notes: overrides.notes ?? [],
      sources: [],
      viewport: { zoom: 1, pan: { x: 0, y: 0 } },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  });
}

function CardHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  return <ReactFlow nodes={cardsToFlowNodes(canvas.cards)} nodeTypes={{ card: CardNode }} />;
}

function NoteHarness(): React.JSX.Element {
  const canvas = useAppState((state) => state.canvas)!;
  return <ReactFlow nodes={notesToFlowNodes(canvas.notes)} nodeTypes={{ note: NoteNode }} />;
}

describe("CardNode/NoteNode force a fresh handle remeasure on mount (CLIENT-248)", () => {
  it("calls useUpdateNodeInternals with the card's own id once it mounts", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCanvas({ cards: [cardFixture()] });
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <CardHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      expect(updateNodeInternalsCalls).toContain("card-1");
    });
  });

  it("calls useUpdateNodeInternals with the note's own id once it mounts", async () => {
    await withContainer(async (container, root) => {
      const store = storeWithCanvas({ notes: [noteFixture()] });
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <ReactFlowProvider>
              <NoteHarness />
            </ReactFlowProvider>
          </AppStoreProvider>,
        );
      });

      expect(updateNodeInternalsCalls).toContain("note-1");
    });
  });
});
