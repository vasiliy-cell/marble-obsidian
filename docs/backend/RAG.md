# RAG

Version: MVP v1

Retrieval is intentionally split into **two independent systems** operating over two different knowledge spaces. This document is the single source of truth for both, plus the source-ingestion pipeline that feeds Source RAG. Data placement is in `storage/Storage.md`; entity shapes are in `data-model/Source.md`.

## Why two RAG systems

The two knowledge spaces have different natural units of retrieval:

| System      | Knowledge space          | Retrieval unit | Used for                                        |
|-------------|--------------------------|----------------|-------------------------------------------------|
| Source RAG  | uploaded material        | **Chunk**      | card generation, explanations, finding gaps     |
| Canvas RAG  | the existing knowledge map | **Card**     | reasoning over what the user already built       |

## Source ingestion pipeline

Source RAG is fed by the Source Service. Every source runs the same pipeline:

```
Upload → Parse → Normalize → Chunk → Embed → Store
```

### Parsing (per type)

| Source type | Parsing                                   |
|-------------|-------------------------------------------|
| TEXT        | none                                      |
| MARKDOWN    | structure preserved                       |
| URL         | HTML extraction → article text            |

After parsing, every source is plain text and the rest of the pipeline is identical.

### Chunking

Large documents are split into semantic chunks to improve retrieval, reduce token usage, and improve search quality. Chunk size is implementation-specific. Chunk ordering is preserved (`Chunk.index`, see `data-model/Source.md`).

### Embedding

Each chunk is embedded and stored in the vector index with its metadata (source id, chunk index). **Embeddings live only on the server and are never sent to the client** (`storage/Storage.md`).

Embeddings come from whichever embedding tier is actually available -- `gemini-embedding-001` (`GEMINI_API_KEY`) if present, else `text-embedding-3-small` (`OPENAI_API_KEY`), else (BACKEND-029) a zero-key local ONNX model run in-process via `fastembed` (`sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, downloaded once and cached under the plugin's data directory) -- this resolution is independent of which chat LLM provider is selected (`backend/AI.md`, "Embedding provider (retrieval) is independent of the chat LLM provider") since a CLI-agent chat provider has no embedding API of its own. Document chunks are embedded with task type `RETRIEVAL_DOCUMENT`, batched into a single provider call per source upload (not one call per chunk); queries are embedded with `RETRIEVAL_QUERY`. Stored vectors carry the embedding model that produced them; retrieval only ever considers rows matching the currently configured model, so a model change (including switching in or out of the local tier) never silently mixes incompatible vector spaces -- a maintenance re-embed upgrades old rows in place. Only if the zero-key local model itself fails to load/run (not merely "no vendor key configured") does retrieval fall back one level further, to local lexical (token-overlap) ranking over the stored chunk text, instead of failing closed -- lower quality, but zero-setup (`backend/AI.md`, same section).

## Source RAG (retrieval)

```
Query → Vector Search over chunks → top-k chunks → LLM
```

The retrieval unit is the Chunk. Metadata enables filtering (e.g. by source).

## Canvas RAG (retrieval)

The unit is always the **Card**, not an arbitrary fragment. Small cards get one embedding; very large cards may be internally chunked, and every such chunk stores its parent Card ID.

```
Card → (optional) chunks → embeddings → vector search → group by Card → reconstruct full Card → LLM
```

The model always reasons over **complete cards**, never isolated fragments.

### Where Canvas embeddings live

Canvas retrieval is computed per-request from the Canvas snapshot the client sends (Principle 4 — the backend never permanently stores the Canvas). The backend builds temporary chunks/embeddings for retrieval and discards them after the request:

```
Canvas snapshot → temporary chunks → temporary embeddings → similarity search → reconstruct cards
```

This is the key asymmetry: **Source** embeddings are persistent server-side; **Canvas** embeddings are ephemeral per-request.

## Vector storage

The vector index stores, per chunk: chunk id, embedding, text, source id, chunk index, and metadata. Embeddings are stored separately from raw chunks so embeddings can be regenerated without touching the original source. Full storage rules: `storage/Storage.md`.

## Interaction with the AI pipeline

RAG produces the **Retrieved Context** component of the prompt. The Prompt Builder combines it with the system prompt, user prompt, and conversation — it never performs retrieval itself (`backend/AI.md`).

## Future extensions

Multiple vector databases, background re-indexing. (A local embedding model with its own on-disk cache already shipped -- BACKEND-029, "Embedding" above.) See `roadmap/`.
