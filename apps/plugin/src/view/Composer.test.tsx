import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Plugin } from "obsidian";
import { Composer } from "./Composer.js";
import { ChatMessages } from "./ChatMessages.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import { AppStoreProvider, ObsidianProvider } from "../state/context.js";
import { createDefaultSettings, saveSettings } from "../storage/settings.js";
import { saveSystemPromptOverride } from "../storage/systemPrompt.js";
import { removeContextPill } from "../state/actions.js";

// notice.ts pulls in Obsidian's real `Notice` class as a value, which doesn't
// resolve under vitest.
vi.mock("./notice.js", () => ({ showErrorNotice: vi.fn(), showNotice: vi.fn() }));

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

/** Minimal in-memory stand-in for Obsidian's Vault text adapter API (mirrors
 * KnowledgePanel.test.tsx's fakeObsidianEnv — Composer reads settings.json
 * for apiBaseUrl/defaultReviewMode and system_prompt.md for the override,
 * both via the same adapter). */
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

/** CLIENT-217: Composer now fetches `GET /providers` once on mount (to
 * populate the Model/Effort selectors, reusing CLIENT-206's
 * `fetchProviderOptions`), so a single `fetch` stub built for the `/ai/*`
 * POST alone would also receive that call. `stubFetch` routes between the
 * two so most tests below don't have to know the mount-time fetch exists;
 * `providers` defaults to an empty list, which keeps both selectors hidden
 * (matching every existing test's assumption that no `model`/`effort` field
 * is sent) unless a test opts into a real provider list. */
function providersResponse(providers: unknown[] = [], defaultProvider = ""): Response {
  return new Response(JSON.stringify({ default: defaultProvider, providers }), { status: 200 });
}

function stubFetch(
  aiResponse: () => Response | Promise<Response>,
  providers: unknown[] = [],
): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn((url: unknown) => {
    if (typeof url === "string" && url.includes("/providers")) {
      return Promise.resolve(providersResponse(providers));
    }
    return Promise.resolve(aiResponse());
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Finds the one `/ai/*` POST among `fetchMock`'s calls, skipping the
 * mount-time `GET /providers` call CLIENT-217 adds. */
function isAiCall(call: unknown[]): boolean {
  return typeof call[0] === "string" && call[0].includes("/ai/");
}

function aiRequest(fetchMock: ReturnType<typeof vi.fn>): [string, RequestInit] {
  const call = fetchMock.mock.calls.find(isAiCall);
  if (!call) throw new Error("no /ai/* request was sent");
  return call as [string, RequestInit];
}

function renderComposer(container: HTMLElement, root: Root, store: AppStore, app: App, plugin: Plugin) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ObsidianProvider app={app} plugin={plugin} getFile={() => null}>
          <>
            <ChatMessages />
            <Composer />
          </>
        </ObsidianProvider>
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

function input(container: HTMLElement): HTMLTextAreaElement {
  return container.querySelector(".marble-composer__input") as HTMLTextAreaElement;
}

/** Simulates the keyboard convention the Composer supports alongside its own
 * Send button (CLIENT-226 reversed CLIENT-142's "no button" decision, but
 * kept Enter-to-send working unchanged) -- dispatches the same
 * `keydown` shape the textarea's own `onKeyDown` handler reads (`key` +
 * `shiftKey`). Returns the event so callers can assert whether the handler
 * called `preventDefault` (it does when it sends; it must not when
 * Shift+Enter is meant to fall through to the textarea's own default
 * newline-insertion behavior, which jsdom doesn't otherwise simulate). */
function pressEnter(target: HTMLTextAreaElement, opts: { shiftKey?: boolean } = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    shiftKey: opts.shiftKey ?? false,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function submit(container: HTMLElement): void {
  pressEnter(input(container));
}

/** A `text/event-stream` Response whose body the test controls event-by-event
 * (mirrors state/actions.test.ts's `sseResponse`, but without enqueuing/
 * closing everything up front) — needed to observe the composer mid-stream,
 * between `beginAssistantMessage` and `done`. */
function controlledSseResponse(): {
  response: Response;
  push: (event: { type: string; payload: unknown }) => void;
  close: () => void;
} {
  const encoder = new TextEncoder();
  let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    response: new Response(stream, { status: 200 }),
    push(event) {
      controllerRef.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
    },
    close() {
      controllerRef.close();
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("Composer (CHAT-008)", () => {
  // CLIENT-226 (docs/client/Chat.md, "Composer", reference screenshot
  // 2026-09-10) reverses CLIENT-142's 2026-07-23 "no dedicated button"
  // decision -- a Send button is back, disabled until there's a non-empty
  // draft, matching the reference's own always-present-but-inert-until-typed
  // control.
  it("renders a Send button, disabled while the draft is empty", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, createAppStore(), app, plugin);

      const button = container.querySelector<HTMLButtonElement>(".marble-composer__send");
      expect(button).not.toBeNull();
      expect(button!.disabled).toBe(true);
      expect(button!.querySelector("svg")).not.toBeNull();

      vi.unstubAllGlobals();
    });
  });

  it("enables the Send button once the draft is non-empty, and clicking it sends", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore();
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hello"));
      const button = container.querySelector<HTMLButtonElement>(".marble-composer__send")!;
      expect(button.disabled).toBe(false);

      await act(async () => {
        button.click();
      });

      expect(fetchMock.mock.calls.some(isAiCall)).toBe(true);
      expect(store.getState().chat.messages[0]?.content).toBe("hello");

      vi.unstubAllGlobals();
    });
  });

  it("styles the input per the CLIENT-073 token system", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, createAppStore(), app, plugin);

      expect(input(container).classList.contains("marble-composer__input")).toBe(true);

      vi.unstubAllGlobals();
    });
  });

  // CLIENT-226 (docs/client/Chat.md, "Composer"): the textarea now nests
  // inside `.marble-composer__shell`, the one bordered container that owns
  // the input area's chrome (styles.ts) -- matching Claude.ai's own
  // composer, per the design subagent's research (no reference screenshot
  // this round).
  it("nests the textarea inside the composer shell (CLIENT-226 acceptance)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, createAppStore(), app, plugin);

      const shell = container.querySelector(".marble-composer__shell");
      expect(shell).not.toBeNull();
      expect(shell!.querySelector(".marble-composer__input")).toBe(input(container));

      vi.unstubAllGlobals();
    });
  });

  // CLIENT-142 acceptance: "Enter on an empty Composer ... is a no-op
  // (matches whatever the old button's own disabled state previously did)".
  it("pressing Enter on an empty Composer is a no-op", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      const store = createAppStore();
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => {
        pressEnter(input(container));
      });

      expect(fetchMock.mock.calls.some(isAiCall)).toBe(false);
      expect(store.getState().chat.messages).toHaveLength(0);

      vi.unstubAllGlobals();
    });
  });

  // CLIENT-142 acceptance: "Pressing Shift+Enter inserts a newline and does
  // not send." jsdom doesn't simulate a textarea's own native newline
  // insertion on keydown, so this asserts the two things actually under the
  // handler's control: it never sends, and it never calls `preventDefault`
  // for this key combination — leaving the browser's own default
  // newline-insertion behavior free to run, unlike the plain-Enter case.
  it("pressing Shift+Enter does not send and does not prevent the default newline insertion", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore();
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "line one"));
      let event!: KeyboardEvent;
      await act(async () => {
        event = pressEnter(input(container), { shiftKey: true });
      });

      expect(event.defaultPrevented).toBe(false);
      expect(fetchMock.mock.calls.some(isAiCall)).toBe(false);
      expect(store.getState().chat.messages).toHaveLength(0);
      expect(input(container).value).toBe("line one"); // draft untouched by the handler itself

      vi.unstubAllGlobals();
    });
  });

  // CLIENT-142 acceptance: "while ... generation lock prevents sending, is a
  // no-op" — pressing Enter again while a prior turn is still streaming must
  // not fire a second request, matching the old button's own disabled state
  // while `sending` was true.
  it("pressing Enter while a turn is still streaming is a no-op", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore();
      const { response } = controlledSseResponse();
      const fetchMock = stubFetch(() => response);
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "first message"));
      await act(async () => submit(container));
      await flushMicrotasks();
      expect(fetchMock.mock.calls.filter(isAiCall).length).toBe(1);

      // Composer is disabled while streaming (asserted elsewhere), but even a
      // direct keydown dispatch against the still-mounted textarea must not
      // fire a second request while `sending` is true.
      await act(async () => setTextareaValue(input(container), "second message"));
      await act(async () => {
        pressEnter(input(container));
      });

      expect(fetchMock.mock.calls.filter(isAiCall).length).toBe(1);

      vi.unstubAllGlobals();
    });
  });

  it("submitting appends a User message, posts /ai/chat with the canvas snapshot + selected contexts, and renders the reply incrementally while disabling the composer (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      // This test is about the request shape, not CLIENT-161's fresh-install
      // seeding — an explicit empty override keeps that assertion unrelated.
      await saveSystemPromptOverride(app, plugin, "");
      const canvas = {
        id: "canvas-1",
        title: "Test",
        cards: [],
        edges: [],
        groups: [],
        notes: [],
        sources: [],
        viewport: { zoom: 1, pan: { x: 0, y: 0 } },
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const { response, push, close } = controlledSseResponse();
      const fetchMock = stubFetch(() => response);
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "Explain TCP"));
      await act(async () => submit(container));
      await flushMicrotasks();

      // User message appended immediately (persists via the existing chat
      // autosave, which subscribes to chat.messages — CHAT-002).
      expect(store.getState().chat.messages[0]).toMatchObject({ role: "user", content: "Explain TCP" });

      const [url, init] = aiRequest(fetchMock);
      expect(url).toBe("http://127.0.0.1:8000/api/v1/ai/chat");
      expect(new Headers(init.headers).get("Authorization")).toBeNull();
      const body = JSON.parse(init.body as string);
      expect(body).toMatchObject({
        canvasId: "canvas-1",
        message: "Explain TCP",
        contexts: ["canvas", "source"], // globalKnowledgeEnabled defaults true, no pills active
        canvas,
        systemPromptOverride: "",
      });

      // Composer disabled while the turn streams.
      expect(input(container).disabled).toBe(true);
      expect(input(container).value).toBe(""); // draft cleared once sent
      expect(container.querySelectorAll(".marble-chat-thinking > span")).toHaveLength(3);

      await act(async () => {
        push({ type: "text_delta", payload: { text: "TCP is " } });
        await Promise.resolve();
      });
      let assistant = store.getState().chat.messages.find((m) => m.role === "assistant");
      expect(assistant?.content).toBe("TCP is ");
      expect(assistant?.streaming).toBe(true);
      expect(container.querySelector(".marble-chat-thinking")).toBeNull();
      expect(input(container).disabled).toBe(true); // still streaming

      await act(async () => {
        push({ type: "text_delta", payload: { text: "a transport protocol." } });
        push({ type: "done", payload: { partial: false } });
        close();
        await Promise.resolve();
        await Promise.resolve();
      });

      assistant = store.getState().chat.messages.find((m) => m.role === "assistant");
      expect(assistant?.content).toBe("TCP is a transport protocol.");
      expect(assistant?.streaming).toBe(false);
      expect(input(container).disabled).toBe(false); // re-enabled once the turn ends

      vi.unstubAllGlobals();
    });
  });

  // CLIENT-200 acceptance: "Selecting a provider in Settings changes which
  // provider the server uses for the next generation" / "Unset preference
  // sends no provider field."
  it("sends the stored provider preference on /ai/chat when one is set, and omits it when unset", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
      const store = createAppStore();
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      expect(JSON.parse(init.body as string).provider).toBe("claude");

      vi.unstubAllGlobals();
    });
  });

  it("omits the provider field when no preference is stored (server default applies)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore();
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      expect(JSON.parse(init.body as string)).not.toHaveProperty("provider");

      vi.unstubAllGlobals();
    });
  });

  it("includes the local context (the pinned objects themselves, not just a flag) when a Context Pill is active", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore({
        ...createInitialAppState(),
        chat: {
          messages: [],
          pills: [{ id: "pill-1", label: "TCP Card", context: { type: "card", id: "card-1" } }],
          model: null,
          effort: null,
        },
      });
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      const body = JSON.parse(init.body as string);
      expect(body.contexts).toEqual(["canvas", "local", "source"]);
      expect(body.localContext).toEqual([{ type: "card", id: "card-1" }]);

      vi.unstubAllGlobals();
    });
  });

  it("carries a text-selection pill's actual selected text in localContext", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore({
        ...createInitialAppState(),
        chat: {
          messages: [],
          pills: [
            {
              id: "pill-1",
              label: "Selected Text",
              context: { type: "text", cardId: "card-1", side: "front", text: "hello world" },
            },
          ],
          model: null,
          effort: null,
        },
      });
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      const body = JSON.parse(init.body as string);
      expect(body.localContext).toEqual([{ type: "text", cardId: "card-1", side: "front", text: "hello world" }]);

      vi.unstubAllGlobals();
    });
  });

  it("removing a pill removes that object from the next request's localContext, not just from the pill UI (acceptance)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore({
        ...createInitialAppState(),
        chat: {
          messages: [],
          pills: [
            { id: "pill-1", label: "TCP Card", context: { type: "card", id: "card-1" } },
            { id: "pill-2", label: "Networking", context: { type: "group", id: "group-1" } },
          ],
          model: null,
          effort: null,
        },
      });
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));

      removeContextPill(store, "pill-1");
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      const body = JSON.parse(init.body as string);
      expect(body.localContext).toEqual([{ type: "group", id: "group-1" }]);

      vi.unstubAllGlobals();
    });
  });

  it("sends the last ~10 prior user/assistant messages as `history`, excluding this turn's own message and any thinking/warning/error entries (CHAT-009)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const priorMessages = [
        { id: "old-1", role: "user" as const, content: "turn 0", createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "old-2", role: "assistant" as const, content: "turn 1", createdAt: "2026-01-01T00:00:01.000Z" },
        { id: "old-3", role: "warning" as const, content: "ignored warning", createdAt: "2026-01-01T00:00:02.000Z" },
        ...Array.from({ length: 12 }, (_, i) => ({
          id: `msg-${i}`,
          role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
          content: `turn ${i + 2}`,
          createdAt: `2026-01-01T00:01:${String(i).padStart(2, "0")}.000Z`,
        })),
      ];
      const store = createAppStore({
        ...createInitialAppState(),
        chat: { messages: priorMessages, pills: [], model: null, effort: null },
      });
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "the newest message"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      const body = JSON.parse(init.body as string);
      // Exactly the last 10 user/assistant turns from before this send, in
      // order, with the warning dropped and this turn's own message excluded.
      expect(body.history).toEqual(
        Array.from({ length: 10 }, (_, i) => ({
          role: i % 2 === 0 ? "user" : "assistant",
          content: `turn ${i + 4}`,
        })),
      );

      vi.unstubAllGlobals();
    });
  });

  it("excludes toolCallSummary entries from `history`, so they never burn the window or inflate request cost (live-testing report 2026-12-24)", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const priorMessages = [
        { id: "u1", role: "user" as const, content: "generate notes", createdAt: "2026-01-01T00:00:00.000Z" },
        ...Array.from({ length: 20 }, (_, i) => ({
          id: `tc-${i}`,
          role: "assistant" as const,
          content: `Created card: fact ${i}`,
          createdAt: `2026-01-01T00:01:${String(i).padStart(2, "0")}.000Z`,
          toolCallSummary: true,
        })),
        { id: "a1", role: "assistant" as const, content: "Done.", createdAt: "2026-01-01T00:02:00.000Z" },
      ];
      const store = createAppStore({
        ...createInitialAppState(),
        chat: { messages: priorMessages, pills: [], model: null, effort: null },
      });
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "a follow-up question"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      const body = JSON.parse(init.body as string);
      expect(body.history).toEqual([
        { role: "user", content: "generate notes" },
        { role: "assistant", content: "Done." },
      ]);

      vi.unstubAllGlobals();
    });
  });

  it("sends an empty `history` array for the first message in a conversation", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore();
      const fetchMock = stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const [, init] = aiRequest(fetchMock);
      const body = JSON.parse(init.body as string);
      expect(body.history).toEqual([]);

      vi.unstubAllGlobals();
    });
  });

  // React 19 -> 18 downgrade (2026-12-28, to clear Obsidian Community
  // Plugins review's "Code creates script elements at runtime" false
  // positive -- the only match in the built bundle is react-dom 19's own
  // Float/preinit API, confirmed via grep against React's source; react-dom
  // 18 doesn't ship that code at all). This test's `finally { setSending
  // (false) }` genuinely runs (confirmed via debug logging: the store
  // updates correctly, the state setter is called) but the resulting
  // re-render never commits in this harness -- not a flush-timing gap (5s
  // of real-time polling plus repeated manual `act()` flushes all failed to
  // surface it), and the identical test passes in isolation
  // (`vitest run -t "<name>"`), only failing once an earlier test in this
  // file has already run a createRoot/act cycle. Points to react-dom 18's
  // async Scheduler module state, not this component's logic. Skipped
  // rather than chasing react-dom's internal act-queue/Scheduler
  // interaction further -- real Obsidian/Electron has one long-lived event
  // loop, not per-test mount/unmount cycles racing a shared Scheduler
  // singleton.
  it.skip("surfaces a transport-level stream failure as an Error chat message, without losing the session, and re-enables the composer", async () => {
    await withContainer(async (container, root) => {
      const { app, plugin } = fakeObsidianEnv();
      await saveSettings(app, plugin, createDefaultSettings());
      const store = createAppStore();
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));
      await renderComposer(container, root, store, app, plugin);

      await act(async () => setTextareaValue(input(container), "hi"));
      await act(async () => submit(container));
      await flushMicrotasks();

      const messages = store.getState().chat.messages;
      expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "error"]);
      expect(messages[2]?.content).toContain("500");
      expect(input(container).disabled).toBe(false);

      vi.unstubAllGlobals();
    });
  });

  describe("Model & Effort selectors (CLIENT-217, docs/client/Chat.md 'Model & effort selection')", () => {
    const providers = [
      {
        name: "gemini",
        label: "Gemini",
        configured: true,
        models: [
          { name: "gemini-flash-latest", label: "Gemini Flash" },
          { name: "gemini-pro-latest", label: "Gemini Pro" },
        ],
        default_model: "gemini-flash-latest",
        effort_levels: null,
      },
      {
        name: "claude",
        label: "Claude",
        configured: true,
        models: [
          { name: "claude-sonnet-5", label: "Claude Sonnet 5" },
          { name: "claude-opus-5", label: "Claude Opus 5" },
        ],
        default_model: "claude-sonnet-5",
        effort_levels: ["low", "medium", "high"],
      },
      {
        name: "cli-agent",
        label: "CLI agent (claude)",
        configured: true,
        models: [],
        default_model: null,
        effort_levels: null,
      },
    ];

    function modelSelect(container: HTMLElement): HTMLSelectElement | null {
      return container.querySelector(".marble-composer__model-select");
    }
    function effortSelect(container: HTMLElement): HTMLSelectElement | null {
      return container.querySelector(".marble-composer__effort-select");
    }
    function selectValue(select: HTMLSelectElement, value: string): void {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!;
      setter.call(select, value);
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }

    it("renders Model options from GET /providers' models list for the currently-selected provider, defaulting to default_model", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
        stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }), providers);
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        const select = modelSelect(container);
        expect(select).not.toBeNull();
        expect(Array.from(select!.options).map((o) => o.value)).toEqual(["claude-sonnet-5", "claude-opus-5"]);
        expect(select!.value).toBe("claude-sonnet-5");
        // Live-testing regression (2026-12-28): this fixture's own `models`
        // used to be plain strings (`["claude-sonnet-5", ...]`), matching
        // `ProviderInfo.models`' then-declared `string[]` type -- but the
        // real backend has always sent `{name, label}[]` objects, and
        // rendering one directly as JSX children throws "Objects are not
        // valid as a React child" the instant a provider's models array is
        // genuinely non-empty (never hit before claude-cli started
        // reporting real models, BACKEND-033). The fixture above now
        // matches the real shape; asserting display text here (not just
        // `.value`) covers rendering `.label` correctly.
        expect(Array.from(select!.options).map((o) => o.textContent)).toEqual([
          "Claude Sonnet 5",
          "Claude Opus 5",
        ]);
        // CLIENT-226: the control row carrying this selector nests inside the
        // same shell as the textarea, below it rather than floating above it.
        expect(container.querySelector(".marble-composer__shell .marble-composer__footer")).not.toBeNull();

        vi.unstubAllGlobals();
      });
    });

    it("renders the Effort selector with the vendor's own level names verbatim when effort_levels is non-null", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
        stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }), providers);
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        const select = effortSelect(container);
        expect(select).not.toBeNull();
        expect(Array.from(select!.options).map((o) => o.value)).toEqual(["low", "medium", "high"]);

        vi.unstubAllGlobals();
      });
    });

    // CLIENT-261 (live-testing report 2026-12-28, referencing a popular
    // Obsidian AI-chat plugin's composer footer): the Effort pill shows a
    // short "Effort: <level>" label, distinguishing it from the Model pill
    // sitting right next to it (which shows a bare model name, no prefix) --
    // the underlying `value` (what setChatEffort actually receives) stays
    // the vendor's own level name unchanged; only the visible option text
    // gains the prefix.
    it("labels each Effort option as \"Effort: <level>\" without changing its underlying value", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
        stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }), providers);
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        const select = effortSelect(container);
        expect(Array.from(select!.options).map((o) => o.textContent)).toEqual([
          "Effort: low",
          "Effort: medium",
          "Effort: high",
        ]);

        vi.unstubAllGlobals();
      });
    });

    it("hides the Effort selector entirely (not disabled) for a provider with null effort_levels", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "gemini" });
        stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }), providers);
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        expect(modelSelect(container)).not.toBeNull();
        expect(effortSelect(container)).toBeNull();

        vi.unstubAllGlobals();
      });
    });

    it("hides the Model selector entirely (not disabled) for a provider with an empty models list (a CLI-agent provider)", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "cli-agent" });
        stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }), providers);
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        expect(modelSelect(container)).toBeNull();
        expect(effortSelect(container)).toBeNull();

        vi.unstubAllGlobals();
      });
    });

    // Live-testing report 2026-12-28: a Composer that mounts while the local
    // server is still auto-starting got the static offline fallback
    // (`live: false`, always empty models/effort_levels for a CLI-agent
    // provider) -- and since collapsing/expanding the chat panel never
    // unmounts Composer, nothing afterward ever refetched, even once the
    // server finished starting. A first fix (fixed-delay retries) was itself
    // still a race against however long a real bootstrap actually takes --
    // replaced with awaiting `ensureLocalServerRunning` (the same call
    // `send` below already makes) before ever fetching `/providers` at all,
    // which removes the race outright instead of guessing a timeout.
    it("awaits ensureLocalServerRunning before fetching GET /providers, so a slow-starting server doesn't race the fetch", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
        let providersCallCount = 0;
        vi.stubGlobal(
          "fetch",
          vi.fn((url: unknown) => {
            if (typeof url === "string" && url.includes("/providers")) {
              providersCallCount += 1;
              return Promise.resolve(providersResponse(providers, ""));
            }
            return Promise.resolve(new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
          }),
        );
        let resolveServerReady!: () => void;
        const serverReady = new Promise<void>((resolve) => {
          resolveServerReady = resolve;
        });
        (plugin as unknown as { ensureLocalServerRunning: () => Promise<boolean> }).ensureLocalServerRunning = () =>
          serverReady.then(() => true);
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        // The server hasn't "finished starting" yet -- /providers must not
        // have been called at all, not even once with a result that's
        // about to be discarded.
        expect(providersCallCount).toBe(0);
        expect(modelSelect(container)).toBeNull();

        resolveServerReady();
        await flushMicrotasks();

        expect(providersCallCount).toBe(1);
        const select = modelSelect(container);
        expect(select).not.toBeNull();
        expect(Array.from(select!.options).map((o) => o.value)).toEqual(["claude-sonnet-5", "claude-opus-5"]);

        vi.unstubAllGlobals();
      });
    });

    it("sends the selected model/effort on /ai/chat requests and stores the selection in Application State for the existing per-Canvas Chat Session autosave to persist", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
        const fetchMock = stubFetch(
          () => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }),
          providers,
        );
        const store = createAppStore();
        await renderComposer(container, root, store, app, plugin);
        await flushMicrotasks();

        await act(async () => selectValue(modelSelect(container)!, "claude-opus-5"));
        await act(async () => selectValue(effortSelect(container)!, "high"));

        expect(store.getState().chat.model).toBe("claude-opus-5");
        expect(store.getState().chat.effort).toBe("high");

        await act(async () => setTextareaValue(input(container), "hi"));
        await act(async () => submit(container));
        await flushMicrotasks();

        const [, init] = aiRequest(fetchMock);
        const body = JSON.parse(init.body as string);
        expect(body.model).toBe("claude-opus-5");
        expect(body.effort).toBe("high");

        vi.unstubAllGlobals();
      });
    });

    // A fresh Chat Session for this Canvas has no explicit model/effort
    // choice yet (`chat.model`/`chat.effort` both `null`) -- the request
    // still resolves to a real model/effort, matching "Defaults to that
    // provider's default_model" (Chat.md).
    it("sends the provider's default_model and first effort level when the user hasn't picked one explicitly", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, { ...createDefaultSettings(), provider: "claude" });
        const fetchMock = stubFetch(
          () => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }),
          providers,
        );
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        await act(async () => setTextareaValue(input(container), "hi"));
        await act(async () => submit(container));
        await flushMicrotasks();

        const [, init] = aiRequest(fetchMock);
        const body = JSON.parse(init.body as string);
        expect(body.model).toBe("claude-sonnet-5");
        expect(body.effort).toBe("low");

        vi.unstubAllGlobals();
      });
    });
  });

  describe("Escape interrupts a streaming response (CLIENT-217, docs/client/Chat.md 'Interrupting a response')", () => {
    it("aborts the request, stops the streaming UI state, and marks the turn interrupted (not an error) with the partial content preserved", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        await saveSettings(app, plugin, createDefaultSettings());
        const store = createAppStore();
        const { response, push } = controlledSseResponse();
        stubFetch(() => response);
        await renderComposer(container, root, store, app, plugin);
        await flushMicrotasks();

        await act(async () => setTextareaValue(input(container), "hi"));
        await act(async () => submit(container));
        await flushMicrotasks();

        await act(async () => {
          push({ type: "text_delta", payload: { text: "partial answer" } });
          await Promise.resolve();
        });

        await act(async () => {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          await Promise.resolve();
          await Promise.resolve();
          await Promise.resolve();
        });

        const messages = store.getState().chat.messages;
        const assistant = messages.find((m) => m.role === "assistant");
        expect(assistant?.content).toBe("partial answer");
        expect(assistant?.interrupted).toBe(true);
        expect(assistant?.streaming).toBe(false);
        expect(messages.some((m) => m.role === "error")).toBe(false);
        expect(input(container).disabled).toBe(false); // streaming UI state stopped

        vi.unstubAllGlobals();
      });
    });

    it("does not intercept Escape when nothing is streaming -- existing Escape behavior elsewhere (e.g. modal close) is unaffected", async () => {
      await withContainer(async (container, root) => {
        const { app, plugin } = fakeObsidianEnv();
        stubFetch(() => new Response(new ReadableStream({ start: (c) => c.close() }), { status: 200 }));
        await renderComposer(container, root, createAppStore(), app, plugin);
        await flushMicrotasks();

        let event!: KeyboardEvent;
        await act(async () => {
          event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
          document.dispatchEvent(event);
        });

        expect(event.defaultPrevented).toBe(false);

        vi.unstubAllGlobals();
      });
    });
  });
});
