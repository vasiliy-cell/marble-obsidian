// Canonical: docs/backend/ToolCalls.md

import type { Card, Edge, EdgeType, Group, Markdown, Position, Size } from "@marble/types";

/**
 * A real UUID (already on the Canvas) or a `tmp_`-prefixed placeholder
 * minted by the LLM for an object created earlier in the same ordered
 * tool-call stream. Both are plain strings on the wire — see the ID
 * scheme in docs/backend/ToolCalls.md.
 */
export type EntityId = string;

/** True for a `tmp_`-prefixed placeholder id, false for a real UUID. */
export function isTmpId(id: EntityId): boolean {
  return id.startsWith("tmp_");
}

// ---------------------------------------------------------------------------
// Card tools
// ---------------------------------------------------------------------------

export interface CreateCardPayload {
  id: EntityId;
  title: string;
  front: Markdown;
  back: Markdown;
  position?: Position;
}

/**
 * Every Card field the LLM may change via `update_card`, minus id/learning/
 * timestamps, `position` (the client owns layout — `move_card` is the only
 * sanctioned way to persist a position, and that's for manual moves, not AI
 * layout) and `reviewEnabled` (the backend never sets it; new/updated cards
 * inherit the user's Default Review Mode client-side) (`docs/backend/AI.md`,
 * `docs/backend/ToolCalls.md`).
 */
export type UpdatableCardFields = Omit<
  Card,
  "id" | "learning" | "createdAt" | "updatedAt" | "position" | "reviewEnabled"
>;

export interface UpdateCardPayload {
  id: EntityId;
  changes: Partial<UpdatableCardFields>;
}

export interface DeleteCardPayload {
  id: EntityId;
}

export interface MoveCardPayload {
  id: EntityId;
  position: Position;
}

export interface CreateCardToolCall {
  id: EntityId;
  type: "create_card";
  payload: CreateCardPayload;
}

export interface UpdateCardToolCall {
  id: EntityId;
  type: "update_card";
  payload: UpdateCardPayload;
}

export interface DeleteCardToolCall {
  id: EntityId;
  type: "delete_card";
  payload: DeleteCardPayload;
}

export interface MoveCardToolCall {
  id: EntityId;
  type: "move_card";
  payload: MoveCardPayload;
}

// ---------------------------------------------------------------------------
// Edge tools
// ---------------------------------------------------------------------------

export interface CreateEdgePayload {
  id: EntityId;
  from: EntityId;
  to: EntityId;
  type: EdgeType;
  label?: string;
  weight?: number;
  description?: string;
}

export type UpdatableEdgeFields = Pick<Edge, "type" | "label" | "weight" | "description">;

export interface UpdateEdgePayload {
  id: EntityId;
  changes: Partial<UpdatableEdgeFields>;
}

export interface DeleteEdgePayload {
  id: EntityId;
}

export interface CreateEdgeToolCall {
  id: EntityId;
  type: "create_edge";
  payload: CreateEdgePayload;
}

export interface UpdateEdgeToolCall {
  id: EntityId;
  type: "update_edge";
  payload: UpdateEdgePayload;
}

export interface DeleteEdgeToolCall {
  id: EntityId;
  type: "delete_edge";
  payload: DeleteEdgePayload;
}

// ---------------------------------------------------------------------------
// Group tools
// ---------------------------------------------------------------------------

export interface CreateGroupPayload {
  id: EntityId;
  title: string;
  color: string;
}

export type UpdatableGroupFields = Pick<Group, "title" | "size" | "color">;

export interface UpdateGroupPayload {
  id: EntityId;
  changes: Partial<UpdatableGroupFields>;
}

export interface DeleteGroupPayload {
  id: EntityId;
}

export interface CreateGroupToolCall {
  id: EntityId;
  type: "create_group";
  payload: CreateGroupPayload;
}

export interface UpdateGroupToolCall {
  id: EntityId;
  type: "update_group";
  payload: UpdateGroupPayload;
}

export interface DeleteGroupToolCall {
  id: EntityId;
  type: "delete_group";
  payload: DeleteGroupPayload;
}

// ---------------------------------------------------------------------------
// The MVP tool-call union — all 10 tools, discriminated on `type`.
// ---------------------------------------------------------------------------

export type ToolCall =
  | CreateCardToolCall
  | UpdateCardToolCall
  | DeleteCardToolCall
  | MoveCardToolCall
  | CreateEdgeToolCall
  | UpdateEdgeToolCall
  | DeleteEdgeToolCall
  | CreateGroupToolCall
  | UpdateGroupToolCall
  | DeleteGroupToolCall;
