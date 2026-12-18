// Canonical: docs/data-model/Card.md

import type { Position, Size } from "./spatial.js";
import type { Timestamp } from "./learning.js";

/** A full Markdown document, rendered client-side. */
export type Markdown = string;

/**
 * The fundamental unit of knowledge — a bidirectional knowledge object
 * storing two equally important Markdown projections of one concept.
 * Neither `front` nor `back` is inherently primary; meaning depends on
 * the current interaction mode, not the data (docs/data-model/Card.md).
 */
export interface Card {
  id: string;
  title: string;

  front: Markdown;
  back: Markdown;

  groupId?: string;
  tags: string[];
  color?: string;

  position: Position;
  /** On-canvas footprint (CLIENT-049, `client/Canvas.md`, "Node rendering":
   * real, draggable resize handles on all four edges/corners). Optional so
   * a Card minted before this field existed, or loaded from a `.relief`
   * file predating it, still type-checks — renderers fall back to the same
   * fixed assumed footprint (`@marble/shared`'s `ASSUMED_CARD_WIDTH`/
   * `ASSUMED_CARD_HEIGHT`) they already used before resize existed. */
  size?: Size;
  defaultSide: "front" | "back";

  reviewEnabled: boolean;

  createdAt: Timestamp;
  updatedAt: Timestamp;
}
