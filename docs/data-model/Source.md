# Source

Version: MVP v1

Canonical definition of the Source and its Chunks.

## Definition

A Source is raw external information used for AI-assisted generation. It is **not** part of the Canvas — the Canvas only holds a `SourceReference` (`data-model/Canvas.md`). Sources are the input layer for retrieval; their full content and derived data live on the backend (`storage/Storage.md`, `backend/RAG.md`).

**Ownership (project-owner decision 2026-12-24):** a Source belongs to exactly one Canvas — the one it was added from — recorded as a `canvasId` at creation (`backend/API.md`'s Source API). It is never shared with or visible from any other Canvas, even for the same user; `GET /sources` is always scoped by `canvas_id` (`client/Chat.md`, "Knowledge Panel").

## Structure

```ts
Source {
  id: string
  type: SourceType
  title: string
  content: string            // normalized plain text after parsing
  metadata: SourceMetadata

  chunks: Chunk[]
  embeddingsReady: boolean

  createdAt: Timestamp
}
```

## Source types

```ts
SourceType = "TEXT" | "MARKDOWN" | "URL"
```

Each type is parsed differently, but after parsing every source becomes plain text and the downstream pipeline is identical (`backend/RAG.md`).

## Chunk

```ts
Chunk {
  id: string
  sourceId: string
  index: number         // preserves ordering
  text: string
  embeddingId?: string
}
```

Chunks exist only on the backend. Their ordering is preserved. How they are produced and retrieved is defined in `backend/RAG.md`; where they are stored is defined in `storage/Storage.md`.

## Lifecycle note

Deleting a Source removes it from future retrieval (its chunks and embeddings go with it) but never touches existing Cards — knowledge already on the Canvas is never auto-removed.
