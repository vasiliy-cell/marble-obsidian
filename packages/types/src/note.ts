// Canonical: docs/data-model/NoteNode.md

import type { Position, Size } from "./spatial.js";
import type { Timestamp } from "./learning.js";

/**
 * A reference to an existing vault note placed on the Canvas — the
 * opposite shape from Card: a one-sided pointer to a real file the user
 * already owns, never a copy of its content (docs/data-model/NoteNode.md).
 */
export interface NoteNode {
  id: string;
  /** Vault-relative path of the referenced note — reference only; note
   * content never lives on this type or in `.relief`. */
  filePath: string;
  /** The Source registered when this note was placed on the Canvas
   * (docs/data-model/NoteNode.md, "Placement registers a Source"). */
  sourceId?: string;

  position: Position;
  size?: Size;
  color?: string;

  createdAt: Timestamp;
  updatedAt: Timestamp;
}
