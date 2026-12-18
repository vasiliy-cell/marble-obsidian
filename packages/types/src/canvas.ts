// Canonical: docs/data-model/Canvas.md

import type { ViewportState } from "./spatial.js";
import type { Timestamp } from "./learning.js";
import type { Card } from "./card.js";
import type { Edge } from "./edge.js";
import type { Group } from "./group.js";
import type { NoteNode } from "./note.js";

/**
 * The Canvas references sources by id only — it never duplicates their
 * content (docs/data-model/Canvas.md).
 */
export interface SourceReference {
  sourceId: string;
}

/**
 * The root spatial document that holds a knowledge map. Owns spatial
 * layout, graph topology, source references, viewport, and metadata —
 * not source content, chat, embeddings, undo history, or review logs
 * (docs/data-model/Canvas.md).
 */
export interface Canvas {
  id: string;
  title: string;
  description?: string;

  cards: Card[];
  edges: Edge[];
  groups: Group[];
  /** Parallel array to `cards`/`edges`/`groups`, not folded into `cards`
   * (docs/data-model/Canvas.md; docs/data-model/NoteNode.md). */
  notes: NoteNode[];

  sources: SourceReference[];
  viewport: ViewportState;

  createdAt: Timestamp;
  updatedAt: Timestamp;
}
