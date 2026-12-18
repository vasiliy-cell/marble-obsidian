# Canvas

Version: MVP v1

Canonical definition of the Canvas — the root spatial document that holds a knowledge map — plus the shared spatial types and the `.relief` file format.

## Logical model

The Canvas is the container the user works inside. Logically it owns:

```ts
Canvas {
  id: string
  title: string
  description?: string

  cards: Card[]          // see Card.md
  edges: Edge[]          // see Edge.md
  groups: Group[]        // see Group.md
  notes: NoteNode[]      // see NoteNode.md — parallel array, not folded into cards[]

  sources: SourceReference[]   // references only — see Source.md
  viewport: ViewportState

  createdAt: Timestamp
  updatedAt: Timestamp
}
```

The Canvas owns spatial layout, graph topology, source *references*, viewport, and metadata. It does **not** own source content, chat, embeddings, undo history, or review logs — those live elsewhere (`storage/Storage.md`). It also does not own vault-note *content* — a `NoteNode` is a reference to a real vault file, same non-duplication principle as `SourceReference` below (`NoteNode.md`).

## Shared spatial types

Defined here, used by Card and Group:

```ts
Position { x: number; y: number }
Size     { width: number; height: number }

ViewportState {
  zoom: number
  pan: Position
  focusedCardId?: string
}
```

## SourceReference

The Canvas references sources by id; it never duplicates their content.

```ts
SourceReference { sourceId: string }
```

If a source is deleted later, the Canvas and its cards are unchanged — AI simply loses that source for future generation (`data-model/Source.md`).

## `.relief` file format

Each Canvas is stored as one `.relief` file: a JSON document, and the **single source of truth** for that knowledge map. The on-disk format is intentionally aligned with the Obsidian / React Flow (XYFlow) shape so the structure stays familiar:

```json
{
  "nodes": [],
  "edges": [],
  "metadata": { "version": "1.0", "frontmatter": {} }
}
```

Mapping between the logical model and the file:

| Logical         | File          |
|-----------------|---------------|
| Card            | `node`        |
| Group           | container `node` |
| NoteNode        | `node`        |
| Edge            | `edge`        |
| viewport/title  | `metadata`    |

Unlike native Obsidian Canvas, node metadata is extended to carry bidirectional cards, learning state references, AI metadata, and source references. Otherwise the document stays as close to the native format as possible, so `.canvas ⇄ .relief` import/export/conversion stays feasible (future).

> **Custom format, on purpose.** Marble does not reuse the native `.canvas` format because it needs two-sided cards, AI metadata, and future learning features that the native format can't express.

## What `.relief` never stores

Chat history, FSRS/review data, AI cache, embeddings, uploaded sources, auth, billing, pending changes, undo history. Keeping these out keeps projects portable and Git/Sync-friendly (`storage/Storage.md`).
