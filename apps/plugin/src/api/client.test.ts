import { describe, expect, it, vi } from "vitest";
import { authorizedFetch, checkHealth, fetchProviders, getBaseSystemPrompts, streamAiRequest, uploadTextSource } from "./client.js";
import type { StreamEventHandlers } from "./sse.js";

function sseResponse(events: Array<{ type: string; payload: unknown }>, headers?: HeadersInit): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers });
}

describe("checkHealth", () => {
  it("resolves with the parsed JSON body on a 200 response", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ status: "ok" }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(checkHealth("http://example.test")).resolves.toEqual({ status: "ok" });
    expect(fetchMock).toHaveBeenCalledWith("http://example.test/health");

    vi.unstubAllGlobals();
  });

  it("rejects when the response is not ok", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 503 }),
    );

    await expect(checkHealth("http://example.test")).rejects.toThrow("503");

    vi.unstubAllGlobals();
  });
});

describe("authorizedFetch", () => {
  it("attaches Authorization: Bearer <token> to the request", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await authorizedFetch("http://example.test/api/v1/ai/chat", "tok-123");

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://example.test/api/v1/ai/chat");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-123");

    vi.unstubAllGlobals();
  });

  it("sends the request without an Authorization header when there's no token (local-host's default unauthenticated mode)", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await authorizedFetch("http://example.test/api/v1/ai/chat", null);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("Authorization")).toBe(false);

    vi.unstubAllGlobals();
  });
});

describe("getBaseSystemPrompts", () => {
  it("GETs /ai/system-prompt with a bearer token and resolves with the three mode-labeled prompts", async () => {
    const body = { generate: "g", chat: "c", explain: "e" };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getBaseSystemPrompts("tok-123", "http://example.test")).resolves.toEqual(body);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://example.test/api/v1/ai/system-prompt");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-123");

    vi.unstubAllGlobals();
  });

  it("sends the request without an Authorization header when there's no token (local-host's default unauthenticated mode)", async () => {
    const body = { generate: "g", chat: "c", explain: "e" };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal("fetch", fetchMock);

    await expect(getBaseSystemPrompts(null, "http://example.test")).resolves.toEqual(body);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("Authorization")).toBe(false);

    vi.unstubAllGlobals();
  });

  it("rejects with a clear error when the response is not ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(getBaseSystemPrompts("tok-123", "http://example.test")).rejects.toThrow("500");

    vi.unstubAllGlobals();
  });
});

describe("fetchProviders (CLIENT-200, BACKEND-021's GET /providers)", () => {
  it("GETs /providers with a bearer token and resolves with the default + provider list", async () => {
    const body = {
      default: "gemini",
      providers: [
        { name: "gemini", label: "Gemini", configured: true },
        { name: "cli-agent", label: "CLI agent (claude)", configured: false },
      ],
    };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchProviders("tok-123", "http://example.test")).resolves.toEqual(body);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://example.test/api/v1/providers");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-123");

    vi.unstubAllGlobals();
  });

  it("rejects with a clear error when the response is not ok", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(fetchProviders("tok-123", "http://example.test")).rejects.toThrow("500");

    vi.unstubAllGlobals();
  });
});

describe("streamAiRequest", () => {
  it("posts to /api/v1/ai/<path> with a bearer token and dispatches the SSE response", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "connected", payload: {} },
        { type: "done", payload: { partial: false } },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const seen: string[] = [];
    const handlers: StreamEventHandlers = {
      onConnected: () => seen.push("connected"),
      onDone: (event) => seen.push(`done:${event.payload.partial}`),
    };

    await streamAiRequest(
      "generate",
      "tok-123",
      { canvas: {}, sources: [] },
      handlers,
      "http://example.test",
    );

    expect(seen).toEqual(["connected", "done:false"]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://example.test/api/v1/ai/generate");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ canvas: {}, sources: [] }));
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok-123");

    vi.unstubAllGlobals();
  });

  it("sends the request without an Authorization header when there's no token, and still dispatches the SSE response (local-host's default unauthenticated mode)", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "connected", payload: {} },
        { type: "done", payload: { partial: false } },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);
    const seen: string[] = [];

    await streamAiRequest("generate", null, {}, { onConnected: () => seen.push("connected") });

    expect(seen).toEqual(["connected"]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("Authorization")).toBe(false);

    vi.unstubAllGlobals();
  });

  // CLIENT-200 acceptance: "Selecting a provider in Settings changes which
  // provider the server uses for the next generation."
  it("merges a given provider onto the request body's `provider` field", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await streamAiRequest("generate", "tok-123", { canvas: {}, sources: [] }, {}, "http://example.test", "claude");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ canvas: {}, sources: [], provider: "claude" });

    vi.unstubAllGlobals();
  });

  // CLIENT-200 acceptance: "Unset preference sends no provider field (server
  // default applies) -- existing behavior preserved."
  it("sends the body untouched when no provider is given", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await streamAiRequest("generate", "tok-123", { canvas: {}, sources: [] }, {}, "http://example.test");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ canvas: {}, sources: [] });

    vi.unstubAllGlobals();
  });

  it("sends the body untouched when the provider is an empty string or null", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await streamAiRequest("generate", "tok-123", { canvas: {} }, {}, "http://example.test", "");
    await streamAiRequest("generate", "tok-123", { canvas: {} }, {}, "http://example.test", null);

    for (const call of fetchMock.mock.calls) {
      const [, init] = call as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({ canvas: {} });
    }

    vi.unstubAllGlobals();
  });

  // CLIENT-217 (docs/client/Chat.md, "Model & effort selection"): the
  // Composer's Model/Effort selectors send `model`/`effort` the same way
  // `provider` above already merges onto the request body.
  it("merges a given model/effort onto the request body, independently of provider", async () => {
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await streamAiRequest(
      "chat",
      "tok-123",
      { message: "hi" },
      {},
      "http://example.test",
      "claude",
      "claude-opus-5",
      "high",
    );

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      message: "hi",
      provider: "claude",
      model: "claude-opus-5",
      effort: "high",
    });

    vi.unstubAllGlobals();
  });

  it("sends the body untouched when model/effort are omitted, empty, or null", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await streamAiRequest("chat", "tok-123", { message: "hi" }, {}, "http://example.test");
    await streamAiRequest("chat", "tok-123", { message: "hi" }, {}, "http://example.test", null, "", null);

    for (const call of fetchMock.mock.calls) {
      const [, init] = call as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({ message: "hi" });
    }

    vi.unstubAllGlobals();
  });

  // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): Escape
  // aborts the request client-side. Fires `onAborted`, not `onStreamError`,
  // when the initial POST itself is what gets aborted (before any response
  // arrives) -- the mocked `fetch` here simulates that by rejecting with the
  // same `AbortError` a real aborted `fetch()` call rejects with.
  it("routes an aborted initial request to onAborted instead of onStreamError", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => {
        controller.abort();
        throw new DOMException("The operation was aborted", "AbortError");
      }),
    );
    const seen: string[] = [];

    await streamAiRequest(
      "chat",
      "tok-123",
      {},
      { onStreamError: () => seen.push("error"), onAborted: () => seen.push("aborted") },
      undefined,
      undefined,
      undefined,
      undefined,
      controller.signal,
    );

    expect(seen).toEqual(["aborted"]);

    vi.unstubAllGlobals();
  });

  // Once a response has arrived, an abort is `consumeSseStream`'s job
  // (api/sse.test.ts covers that directly) -- this just pins that the
  // `signal` actually reaches it.
  it("passes `signal` through to the SSE body consumer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }])));
    const controller = new AbortController();
    controller.abort();
    const seen: string[] = [];

    await streamAiRequest(
      "chat",
      "tok-123",
      {},
      { onDone: () => seen.push("done"), onAborted: () => seen.push("aborted") },
      undefined,
      undefined,
      undefined,
      undefined,
      controller.signal,
    );

    expect(seen).toEqual(["aborted"]);

    vi.unstubAllGlobals();
  });

  it("routes a non-ok response to onStreamError instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    const seen: unknown[] = [];

    await expect(
      streamAiRequest("generate", "tok-123", {}, { onStreamError: (error) => seen.push(error) }),
    ).resolves.toBeUndefined();

    expect(seen).toEqual([expect.objectContaining({ message: "POST /ai/generate returned 500" })]);

    vi.unstubAllGlobals();
  });

  it("routes a network failure to onStreamError instead of rejecting", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const seen: unknown[] = [];

    await expect(
      streamAiRequest("generate", "tok-123", {}, { onStreamError: (error) => seen.push(error) }),
    ).resolves.toBeUndefined();

    expect(seen).toEqual([expect.objectContaining({ message: "network down" })]);

    vi.unstubAllGlobals();
  });

  // CLIENT-215 acceptance: without a Gemini API key set, the existing clean
  // 500 "AI provider is not configured" failure must stay a clean failure,
  // but must now point the user at the new Settings field.
  it("surfaces the server's 'AI provider is not configured' detail with a Settings hint appended", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "AI provider is not configured" }), { status: 500 })),
    );
    const seen: unknown[] = [];

    await streamAiRequest("generate", "tok-123", {}, { onStreamError: (error) => seen.push(error) });

    expect(seen).toEqual([
      expect.objectContaining({
        message: expect.stringContaining("AI provider is not configured"),
      }),
    ]);
    expect((seen[0] as Error).message).toMatch(/Settings.*Marble/);

    vi.unstubAllGlobals();
  });

  // A 500 unrelated to a missing Gemini key must not get a misleading hint.
  it("surfaces an unrelated server detail message unchanged, with no Settings hint", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: "canvas is malformed" }), { status: 500 })),
    );
    const seen: unknown[] = [];

    await streamAiRequest("generate", "tok-123", {}, { onStreamError: (error) => seen.push(error) });

    expect(seen).toEqual([expect.objectContaining({ message: "canvas is malformed" })]);

    vi.unstubAllGlobals();
  });

  // BACKEND-026: `X-Marble-Retrieval-Degraded` on the response signals that
  // this request's retrieval used the local lexical fallback (no Gemini/
  // OpenAI key configured) instead of real semantic search.
  it("fires onRetrievalDegraded when the response carries X-Marble-Retrieval-Degraded, before any SSE event", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([{ type: "connected", payload: {} }, { type: "done", payload: { partial: false } }], {
          "X-Marble-Retrieval-Degraded": "true",
        }),
      ),
    );
    const seen: string[] = [];

    await streamAiRequest("chat", "tok-123", {}, {
      onRetrievalDegraded: () => {
        seen.push("degraded");
      },
      onConnected: () => seen.push("connected"),
      onDone: () => seen.push("done"),
    });

    expect(seen).toEqual(["degraded", "connected", "done"]);

    vi.unstubAllGlobals();
  });

  it("does not fire onRetrievalDegraded when the response has no X-Marble-Retrieval-Degraded header", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }])));
    const seen: string[] = [];

    await streamAiRequest("chat", "tok-123", {}, {
      onRetrievalDegraded: () => {
        seen.push("degraded");
      },
      onDone: () => seen.push("done"),
    });

    expect(seen).toEqual(["done"]);

    vi.unstubAllGlobals();
  });
});

describe("uploadTextSource (CLIENT-215)", () => {
  it("surfaces the server's 'failed to embed source content' detail with a Settings hint appended on a 502", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "failed to embed source content -- try again shortly" }), { status: 502 }),
      ),
    );

    await expect(uploadTextSource("canvas-1", "text", "hello", null)).rejects.toThrow(
      /failed to embed source content.*Settings.*Marble/s,
    );

    vi.unstubAllGlobals();
  });

  it("falls back to the generic status message when the error body has no detail", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 502 })));

    await expect(uploadTextSource("canvas-1", "text", "hello", null)).rejects.toThrow(
      "POST /sources/upload returned 502",
    );

    vi.unstubAllGlobals();
  });
});
