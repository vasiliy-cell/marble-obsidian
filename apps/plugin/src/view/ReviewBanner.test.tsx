import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, TFile } from "obsidian";
import type { Canvas } from "@marble/types";
import { ReviewBanner } from "./ReviewBanner.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";
import { startPendingGeneration, applyPendingToolCall, finishPendingGeneration } from "../state/actions.js";
import { createCanvasFile } from "../storage/reliefFile.js";

/** A `PendingSourceRequest` fixture (CLIENT-036) — seeded via
 * `startPendingGeneration`'s 3rd arg wherever a test needs Regenerate to be
 * offered/reissuable, mirroring a real `runPendingGeneration` call. */
const sourceRequestFixture = { path: "generate", token: "tok-1", body: { message: "map it" } };

/** Builds a `text/event-stream` Response from a fixed list of events
 * (mirrors state/actions.test.ts's own `sseResponse` helper) — used to prove
 * clicking Regenerate actually reissues a real request, not just resets Pending. */
function sseResponse(events: Array<{ type: string; payload: unknown }>): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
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

/** Minimal in-memory stand-in for the Vault APIs `services/canvasService.ts`
 * needs, mirroring state/actions.test.ts's own `fakeApp`. */
function fakeApp(): { app: App; disk: Map<string, string> } {
  const disk = new Map<string, string>();
  const app = {
    vault: {
      async read(file: TFile): Promise<string> {
        const data = disk.get(file.path);
        if (data === undefined) throw new Error(`no such file: ${file.path}`);
        return data;
      },
      async modify(file: TFile, data: string): Promise<void> {
        disk.set(file.path, data);
      },
      async create(path: string, data: string): Promise<TFile> {
        disk.set(path, data);
        return { path } as TFile;
      },
    },
  } as unknown as App;
  return { app, disk };
}

function renderBanner(
  container: HTMLElement,
  root: Root,
  store: AppStore,
  obsidian?: { app: App; getFile: () => TFile | null },
) {
  const content = obsidian ? (
    <ObsidianProvider app={obsidian.app} plugin={{} as never} getFile={obsidian.getFile}>
      <ReviewBanner />
    </ObsidianProvider>
  ) : (
    <ReviewBanner />
  );
  return act(async () => {
    root.render(<AppStoreProvider store={store}>{content}</AppStoreProvider>);
  }).then(() => container);
}

function canvasFixture(): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("ReviewBanner (CHAT-006)", () => {
  it("renders nothing when no Pending generation exists", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderBanner(container, root, store);
      expect(container.querySelector(".marble-review-banner")).toBeNull();
    });
  });

  it("shows Accept/Reject/Regenerate whenever Pending exists with a reissuable request (acceptance: banner shows when Pending exists)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      startPendingGeneration(store, false, sourceRequestFixture);
      await renderBanner(container, root, store);

      expect(container.querySelector(".marble-review-banner")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__accept")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__reject")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__regenerate")).not.toBeNull();
    });
  });

  it("does not offer Regenerate when no request can be reissued (acceptance: no silent no-op)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      startPendingGeneration(store, false); // no sourceRequest given
      await renderBanner(container, root, store);

      expect(container.querySelector(".marble-review-banner")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__accept")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__reject")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__regenerate")).toBeNull();
    });
  });

  it("does not label a normal (non-partial) generation as partial", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      startPendingGeneration(store, false);
      await renderBanner(container, root, store);

      expect(container.querySelector(".marble-review-banner__partial-label")).toBeNull();
    });
  });

  it("clearly labels a partial generation (acceptance: partial generations are labeled)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      startPendingGeneration(store, false, sourceRequestFixture);
      finishPendingGeneration(store, true);
      await renderBanner(container, root, store);

      expect(container.querySelector(".marble-review-banner__partial-label")).not.toBeNull();
      // Still reviewable — Accept/Reject/Regenerate stay available on a partial generation.
      expect(container.querySelector(".marble-review-banner__accept")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__reject")).not.toBeNull();
      expect(container.querySelector(".marble-review-banner__regenerate")).not.toBeNull();
    });
  });

  it("clicking Reject discards Pending and hides the banner", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      startPendingGeneration(store, false);
      await renderBanner(container, root, store);

      const rejectButton = container.querySelector<HTMLButtonElement>(".marble-review-banner__reject")!;
      await act(async () => {
        rejectButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().pending.active).toBe(false);
      expect(container.querySelector(".marble-review-banner")).toBeNull();
    });
  });

  it("clicking Regenerate reissues the stored request and streams a genuinely new Pending, banner stays visible (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const canvas = canvasFixture();
      const store = createAppStore({ ...createInitialAppState(), canvas });
      startPendingGeneration(store, false, sourceRequestFixture);
      applyPendingToolCall(store, {
        id: "tc-1",
        type: "create_card",
        payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
      });
      await renderBanner(container, root, store);

      const fetchMock = vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "Regenerated", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      );
      vi.stubGlobal("fetch", fetchMock);

      const regenerateButton = container.querySelector<HTMLButtonElement>(".marble-review-banner__regenerate")!;
      await act(async () => {
        regenerateButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(fetchMock).toHaveBeenCalledTimes(1); // a real request was sent, not just a Real-clone reset
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe("http://127.0.0.1:8000/api/v1/ai/generate");
      expect(JSON.parse(init.body as string)).toEqual(sourceRequestFixture.body);
      expect(store.getState().pending.active).toBe(true);
      expect(store.getState().pending.canvas?.cards.map((c) => c.title)).toEqual(["Regenerated"]);
      expect(container.querySelector(".marble-review-banner")).not.toBeNull();

      vi.unstubAllGlobals();
    });
  });

  it("clicking Accept replaces the Real Canvas with Pending, persists it, and clears Pending", async () => {
    await withContainer(async (container, root) => {
      const { app, disk } = fakeApp();
      const canvas = canvasFixture();
      const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
      const store = createAppStore({ ...createInitialAppState(), canvas });
      startPendingGeneration(store, false);
      applyPendingToolCall(store, {
        id: "tc-1",
        type: "create_card",
        payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
      });
      await renderBanner(container, root, store, { app, getFile: () => file });

      const acceptButton = container.querySelector<HTMLButtonElement>(".marble-review-banner__accept")!;
      await act(async () => {
        acceptButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().canvas?.cards).toHaveLength(1);
      expect(store.getState().pending.active).toBe(false);
      expect(container.querySelector(".marble-review-banner")).toBeNull();
      const onDisk = JSON.parse(disk.get("Marble/Physics.relief")!);
      expect(onDisk.nodes.filter((n: { type: string }) => n.type === "card")).toHaveLength(1);
    });
  });

  it("Accept is a no-op with no ObsidianProvider in scope (banner still renders outside Obsidian, e.g. tests)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      startPendingGeneration(store, false);
      await renderBanner(container, root, store); // no `obsidian` arg — no ObsidianProvider

      const acceptButton = container.querySelector<HTMLButtonElement>(".marble-review-banner__accept")!;
      await act(async () => {
        acceptButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(store.getState().pending.active).toBe(true);
    });
  });
});
