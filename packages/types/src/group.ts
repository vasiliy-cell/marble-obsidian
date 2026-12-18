// Canonical: docs/data-model/Group.md

import type { Position, Size } from "./spatial.js";
import type { Timestamp } from "./learning.js";

/**
 * A spatial + semantic cluster of Cards — a topic, domain, module, or
 * mental category. Organizes related Cards while preserving their
 * individual spatial arrangement (docs/data-model/Group.md).
 */
export interface Group {
  id: string;
  title: string;
  color: string;

  position: Position;
  size: Size;

  cardIds: string[];

  /** CLIENT-247 (project-owner decision 2026-09-11, "группа групп" —
   * merging 2+ selected Groups wraps them in a new containing Group rather
   * than flattening their Cards into one). The wrapped Groups every one of
   * which keeps its own independent identity — its own `cardIds`, color,
   * bounds — completely unaffected by being nested; nesting is purely this
   * back-reference, not a mutation of the child. A parent Group's own
   * `cardIds` stays empty — a Group holds *either* direct Cards *or* child
   * Groups, never a mix (docs/data-model/Group.md). Optional so every
   * existing Group (and every Group a non-nesting-aware caller still
   * constructs) is unaffected; absent/empty means "a plain Group," exactly
   * as before this field existed. */
  childGroupIds?: string[];

  createdAt: Timestamp;
}
