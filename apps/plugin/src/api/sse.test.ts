import { describe, expect, it } from "vitest";
import { consumeSseStream, type StreamEventHandlers } from "./sse.js";

function responseFromChunks(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream);
}

function eventFrame(type: string, payload: unknown): string {
  return `data: ${JSON.stringify({ type, payload })}\n\n`;
}

function collectingHandlers(): { handlers: StreamEventHandlers; seen: string[] } {
  const seen: string[] = [];
  const handlers: StreamEventHandlers = {
    onConnected: () => seen.push("connected"),
    onGenerationStarted: () => seen.push("generation_started"),
    onToolCall: (event) => seen.push(`tool_call:${event.payload.type}`),
    onTextDelta: (event) => seen.push(`text_delta:${event.payload.text}`),
    onProgress: (event) => seen.push(`progress:${event.payload.completed}/${event.payload.total}`),
    onWarning: (event) => seen.push(`warning:${event.payload.message}`),
    onError: (event) => seen.push(`error:${event.payload.message}`),
    onDone: (event) => seen.push(`done:${event.payload.partial}`),
    onStreamError: (error) => seen.push(`stream_error:${String(error)}`),
    onAborted: () => seen.push("aborted"),
  };
  return { handlers, seen };
}

describe("consumeSseStream", () => {
  it("dispatches every event type to its matching handler, in order", async () => {
    const response = responseFromChunks([
      eventFrame("connected", {}),
      eventFrame("generation_started", {}),
      eventFrame("tool_call", {
        id: "tmp_1",
        type: "create_card",
        payload: { id: "tmp_1", title: "TCP", front: "What is TCP?", back: "A transport protocol." },
      }),
      eventFrame("text_delta", { text: "TCP is " }),
      eventFrame("progress", { completed: 1, total: 2 }),
      eventFrame("warning", { message: "retrying" }),
      eventFrame("error", { message: "card failed" }),
      eventFrame("done", { partial: true }),
    ]);
    const { handlers, seen } = collectingHandlers();

    await consumeSseStream(response, handlers);

    expect(seen).toEqual([
      "connected",
      "generation_started",
      "tool_call:create_card",
      "text_delta:TCP is ",
      "progress:1/2",
      "warning:retrying",
      "error:card failed",
      "done:true",
    ]);
  });

  it("dispatches text_delta events in order (chat-only, CLIENT-034)", async () => {
    const response = responseFromChunks([
      eventFrame("text_delta", { text: "TCP " }),
      eventFrame("text_delta", { text: "is a " }),
      eventFrame("text_delta", { text: "transport protocol." }),
      eventFrame("done", { partial: false }),
    ]);
    const { handlers, seen } = collectingHandlers();

    await consumeSseStream(response, handlers);

    expect(seen).toEqual(["text_delta:TCP ", "text_delta:is a ", "text_delta:transport protocol.", "done:false"]);
  });

  it("handles an event split across multiple chunks", async () => {
    const frame = eventFrame("done", { partial: false });
    const midpoint = Math.floor(frame.length / 2);
    const response = responseFromChunks([frame.slice(0, midpoint), frame.slice(midpoint)]);
    const { handlers, seen } = collectingHandlers();

    await consumeSseStream(response, handlers);

    expect(seen).toEqual(["done:false"]);
  });

  it("handles multiple events delivered in a single chunk", async () => {
    const response = responseFromChunks([
      eventFrame("connected", {}) + eventFrame("done", { partial: false }),
    ]);
    const { handlers, seen } = collectingHandlers();

    await consumeSseStream(response, handlers);

    expect(seen).toEqual(["connected", "done:false"]);
  });

  it("routes a missing response body to onStreamError instead of throwing", async () => {
    const response = new Response(null);
    const { handlers, seen } = collectingHandlers();

    await expect(consumeSseStream(response, handlers)).resolves.toBeUndefined();

    expect(seen).toEqual(["stream_error:Error: SSE response has no body"]);
  });

  it("routes malformed JSON in a data line to onStreamError instead of throwing", async () => {
    const response = responseFromChunks(["data: {not json\n\n"]);
    const { handlers, seen } = collectingHandlers();

    await expect(consumeSseStream(response, handlers)).resolves.toBeUndefined();

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^stream_error:/);
  });

  it("routes a reader failure mid-stream to onStreamError instead of throwing", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(eventFrame("connected", {})));
      },
      pull(controller) {
        controller.error(new Error("connection reset"));
      },
    });
    const response = new Response(stream);
    const { handlers, seen } = collectingHandlers();

    await expect(consumeSseStream(response, handlers)).resolves.toBeUndefined();

    expect(seen).toEqual(["connected", "stream_error:Error: connection reset"]);
  });

  it("does not require handlers for events the caller doesn't care about", async () => {
    const response = responseFromChunks([eventFrame("connected", {}), eventFrame("done", { partial: false })]);

    await expect(consumeSseStream(response, {})).resolves.toBeUndefined();
  });

  // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): Escape
  // aborts the request client-side via `AbortController`/`signal`. An
  // interrupted stream routes to `onAborted`, never `onStreamError` --
  // interrupting isn't a failure.
  describe("aborting via `signal` (CLIENT-217)", () => {
    it("fires onAborted, not onStreamError/onDone, when the signal aborts mid-stream (after some events already arrived)", async () => {
      let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controllerRef = controller;
          controller.enqueue(new TextEncoder().encode(eventFrame("text_delta", { text: "partial " })));
        },
      });
      const response = new Response(stream);
      const { handlers, seen } = collectingHandlers();
      const controller = new AbortController();

      const pending = consumeSseStream(response, handlers, controller.signal);
      // Let the first text_delta dispatch before aborting -- otherwise there's
      // nothing "already arrived" to distinguish this from an immediate abort.
      await Promise.resolve();
      await Promise.resolve();
      controller.abort();
      await pending;
      // Never actually closed/finished the stream -- if it had, `done` would
      // dispatch too, which this asserts against.
      void controllerRef;

      expect(seen).toEqual(["text_delta:partial ", "aborted"]);
    });

    it("fires onAborted immediately when the signal is already aborted before any event arrives", async () => {
      const response = responseFromChunks([eventFrame("connected", {}), eventFrame("done", { partial: false })]);
      const { handlers, seen } = collectingHandlers();
      const controller = new AbortController();
      controller.abort();

      await consumeSseStream(response, handlers, controller.signal);

      expect(seen).toEqual(["aborted"]);
    });

    it("never fires onAborted when the signal never aborts (ordinary completion)", async () => {
      const response = responseFromChunks([eventFrame("done", { partial: false })]);
      const { handlers, seen } = collectingHandlers();
      const controller = new AbortController();

      await consumeSseStream(response, handlers, controller.signal);

      expect(seen).toEqual(["done:false"]);
    });
  });
});
