// Canonical: docs/backend/Streaming.md

import type { ToolCall } from "./tool-calls.js";

/** Stream opened. */
export interface ConnectedEvent {
  type: "connected";
  payload: Record<string, never>;
}

/** The model has begun producing operations. */
export interface GenerationStartedEvent {
  type: "generation_started";
  payload: Record<string, never>;
}

/**
 * One validated, atomic operation. Payload is the same `ToolCall` shape
 * defined in docs/backend/ToolCalls.md (packages/protocol/tool-calls.ts)
 * — never redefined here.
 */
export interface ToolCallEvent {
  type: "tool_call";
  payload: ToolCall;
}

/**
 * Chat-only. One incremental fragment of assistant text, in emission order.
 * Emitted only by `/ai/chat` and `/ai/explain`; `/ai/generate` never emits
 * it. There is no separate "final assembled message" event — the full reply
 * is the in-order concatenation of a turn's `text_delta` payloads
 * (docs/backend/Streaming.md); the client (docs/client/Chat.md) accumulates
 * and persists that concatenation itself.
 */
export interface TextDeltaEvent {
  type: "text_delta";
  payload: {
    text: string;
  };
}

/** Optional progress signal. */
export interface ProgressEvent {
  type: "progress";
  payload: {
    completed: number;
    total: number;
  };
}

/** Non-fatal — e.g. an operation is being retried. Generation continues. */
export interface WarningEvent {
  type: "warning";
  payload: {
    message: string;
  };
}

/** A specific operation failed after retries. Generation may continue or stop. */
export interface ErrorEvent {
  type: "error";
  payload: {
    message: string;
  };
}

/**
 * Terminal event. `partial` reflects whether every requested operation
 * succeeded (docs/backend/ToolCalls.md, Partial completion).
 */
export interface DoneEvent {
  type: "done";
  payload: {
    partial: boolean;
  };
}

/** The full SSE event union for an AI generation stream. Append-only, in order. */
export type StreamEvent =
  | ConnectedEvent
  | GenerationStartedEvent
  | ToolCallEvent
  | TextDeltaEvent
  | ProgressEvent
  | WarningEvent
  | ErrorEvent
  | DoneEvent;
