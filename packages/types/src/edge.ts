// Canonical: docs/data-model/Edge.md

import type { Timestamp } from "./learning.js";

/**
 * Canonical relationship types. RELATED_TO is the generic default —
 * MVP rendering/toolbar treat all types the same (docs/data-model/Edge.md).
 */
export type EdgeType =
  | "RELATED_TO"
  | "USES"
  | "DEPENDS_ON"
  | "CAUSES"
  | "PART_OF"
  | "OPPOSITE_OF";

/** Default `EdgeType` for newly created Edges that don't specify one. */
export const DEFAULT_EDGE_TYPE: EdgeType = "RELATED_TO";

/**
 * One of a Card's four connection points (docs/client/Canvas.md, "Node
 * rendering": "connecting from any of a card's four connection points
 * (top/right/bottom/left)").
 */
export type EdgeSide = "top" | "right" | "bottom" | "left";

/**
 * Visual rendering style for an edge's line (docs/data-model/Edge.md);
 * unset defaults to `"default"`. Purely a rendering choice, distinct from
 * the semantic `type` below.
 */
export type EdgeLineStyle = "default" | "straight" | "step" | "dashed";

/**
 * Arrowhead rendering for an edge (docs/data-model/Edge.md); unset defaults
 * to `"forward"`. Purely a rendering choice — never alters `fromId`/
 * `toId`'s directional identity for AI context, tool-call validation, or
 * edge navigation.
 */
export type EdgeArrowStyle = "forward" | "none" | "both";

/**
 * A first-class semantic relationship between two Canvas nodes — a Card or
 * a Note (docs/data-model/NoteNode.md) — a knowledge assertion, not merely
 * a visual line (docs/data-model/Edge.md).
 */
export interface Edge {
  id: string;
  /** id of a Card or a Note node — endpoint identity is node-kind-agnostic
   * by design (docs/data-model/Edge.md). */
  fromId: string;
  toId: string;

  /** Which side of `fromId`/`toId` a manually-drawn edge was
   * dragged from/dropped on (docs/client/Canvas.md, "Manual creation and
   * deletion": "attached to the exact side dragged from and the exact side
   * dropped on"). Undefined for AI-generated edges, which don't specify a
   * side and keep the client's auto-chosen rendering. */
  fromSide?: EdgeSide;
  toSide?: EdgeSide;

  type: EdgeType;
  label?: string;
  weight?: number;
  description?: string;

  /** User-assigned display color; unset falls back to the theme's own
   * default edge color (docs/client/Canvas.md). */
  color?: string;
  /** Visual rendering style; unset defaults to `"default"`. */
  lineStyle?: EdgeLineStyle;
  /** Arrowhead rendering; unset defaults to `"forward"`. */
  arrowStyle?: EdgeArrowStyle;

  createdAt: Timestamp;
}
