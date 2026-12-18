// SSE stream consumer (docs/backend/Streaming.md, docs/backend/API.md
// "AI API"). All generation endpoints respond with `text/event-stream`,
// one `data: <json>\n\n` line per event, in order, terminated by `done`.
// This module reads a fetch Response's body stream, frames it into raw
// SSE events, and dispatches each parsed `StreamEvent` to the matching
// handler. It does not interpret event contents (e.g. applying a
// `tool_call` to the Pending Canvas) — that is CLIENT-018's job; this
// layer only owns getting events out of the wire format safely.
import type {
  ConnectedEvent,
  DoneEvent,
  ErrorEvent,
  GenerationStartedEvent,
  ProgressEvent,
  StreamEvent,
  TextDeltaEvent,
  ToolCallEvent,
  WarningEvent,
} from "@marble/protocol";

export interface StreamEventHandlers {
  onConnected?: (event: ConnectedEvent) => void;
  onGenerationStarted?: (event: GenerationStartedEvent) => void;
  onToolCall?: (event: ToolCallEvent) => void;
  onTextDelta?: (event: TextDeltaEvent) => void;
  onProgress?: (event: ProgressEvent) => void;
  onWarning?: (event: WarningEvent) => void;
  onError?: (event: ErrorEvent) => void;
  onDone?: (event: DoneEvent) => void;
  /**
   * BACKEND-026: fired once, before any SSE event, if the response carried
   * `X-Marble-Retrieval-Degraded` -- the backend's signal that this request's
   * retrieval used the local lexical (keyword) fallback because no
   * embedding-capable key (Gemini/OpenAI) is configured, rather than real
   * semantic search (`docs/backend/AI.md`, "Embedding provider... independent
   * of the chat LLM provider"). Not an SSE event itself (the backend is
   * stateless and can't remember "already told this user" across requests,
   * so it signals every response instead) -- the caller decides how often to
   * actually surface it (CLIENT-215's Notice-on-first-use precedent).
   */
  onRetrievalDegraded?: () => void | Promise<void>;
  /**
   * Anything that goes wrong reading or parsing the stream itself (network
   * drop, malformed `data:` line, response with no body). Never thrown —
   * always routed here so a broken stream surfaces as a handled UI state
   * rather than an uncaught rejection.
   */
  onStreamError?: (error: unknown) => void;
  /**
   * CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): fired
   * instead of `onStreamError`/`onDone` when `consumeSseStream`'s `signal`
   * (below) aborts the request -- whether that happens before any event
   * arrives or mid-stream, after some `text_delta`/`tool_call` events already
   * landed. Never fired for a genuine network/parse failure; an interrupted
   * turn is not an error.
   */
  onAborted?: () => void;
}

function dispatchEvent(event: StreamEvent, handlers: StreamEventHandlers): void {
  switch (event.type) {
    case "connected":
      handlers.onConnected?.(event);
      return;
    case "generation_started":
      handlers.onGenerationStarted?.(event);
      return;
    case "tool_call":
      handlers.onToolCall?.(event);
      return;
    case "text_delta":
      handlers.onTextDelta?.(event);
      return;
    case "progress":
      handlers.onProgress?.(event);
      return;
    case "warning":
      handlers.onWarning?.(event);
      return;
    case "error":
      handlers.onError?.(event);
      return;
    case "done":
      handlers.onDone?.(event);
      return;
  }
}

/** Parses one `data: <json>` SSE record (blank lines and other fields are ignored). */
function parseSseRecord(record: string): StreamEvent | null {
  const dataLine = record.split("\n").find((line) => line.startsWith("data:"));
  if (!dataLine) {
    return null;
  }
  return JSON.parse(dataLine.slice("data:".length).trim()) as StreamEvent;
}

/**
 * Reads `response.body` as an SSE stream and dispatches each event to
 * `handlers` as it arrives. Resolves once the stream ends (normally via
 * `done`, or early if the connection drops). Never rejects — all failures
 * (missing body, network error, malformed event) go through
 * `handlers.onStreamError` instead, so a broken stream can never crash the
 * caller or leave a dangling unhandled rejection.
 *
 * `signal` (CLIENT-217, docs/client/Chat.md "Interrupting a response"): when
 * it aborts -- already aborted on entry, or fired while a `reader.read()` is
 * pending -- the reader is explicitly canceled and `handlers.onAborted`
 * fires instead of `onStreamError`/whatever `onDone` a late `done` record
 * might otherwise have produced. Explicit cancellation (rather than relying
 * on `fetch`'s own abort-to-body wiring) is what makes this reliably
 * testable against a hand-built stream that isn't actually linked to a real
 * `fetch` call.
 */
export async function consumeSseStream(
  response: Response,
  handlers: StreamEventHandlers,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) {
    handlers.onStreamError?.(new Error("SSE response has no body"));
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let aborted = false;

  function onAbort(): void {
    aborted = true;
    void reader.cancel().catch(() => {});
  }
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort);
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      let separatorIndex: number;
      while ((separatorIndex = buffer.indexOf("\n\n")) !== -1) {
        const record = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        const event = parseSseRecord(record);
        if (event) {
          dispatchEvent(event, handlers);
        }
      }
    }
  } catch (error) {
    if (!aborted) handlers.onStreamError?.(error);
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  if (aborted) handlers.onAborted?.();
}
