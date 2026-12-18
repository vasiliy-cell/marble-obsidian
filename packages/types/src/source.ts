// Canonical: docs/data-model/Source.md

import type { Timestamp } from "./learning.js";

/** Canonical Source types — each parsed differently, but all become plain text. */
export type SourceType = "TEXT" | "MARKDOWN" | "URL";

/**
 * Per-type Source metadata (e.g. a URL's origin).
 * Source.md references `SourceMetadata` but does not pin a concrete shape
 * per type — left open-ended here rather than inventing fields the doc
 * never specifies. Flagged in progress.txt for a future cycle/human call.
 */
export type SourceMetadata = Record<string, unknown>;

/**
 * A chunk of a Source's normalized text. Exists only on the backend;
 * `index` preserves ordering (docs/data-model/Source.md).
 */
export interface Chunk {
  id: string;
  sourceId: string;
  index: number;
  text: string;
  embeddingId?: string;
}

/**
 * Raw external information used for AI-assisted generation. Not part of
 * the Canvas — the Canvas only holds a `SourceReference`
 * (docs/data-model/Canvas.md).
 */
export interface Source {
  id: string;
  type: SourceType;
  title: string;
  content: string;
  metadata: SourceMetadata;

  chunks: Chunk[];
  embeddingsReady: boolean;

  createdAt: Timestamp;
}
