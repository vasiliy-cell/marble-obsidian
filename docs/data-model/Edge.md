# Edge

Version: MVP v1

Canonical definition of the Edge.

## Definition

An Edge is a first-class **semantic relationship** between two Canvas nodes — a Card or a Note (`data-model/NoteNode.md`). It is not merely a visual line — it is a knowledge assertion inside the graph. Edges are what make the map reasonable-about: they power dependency discovery, graph-traversal learning, AI-generated reasoning questions, and knowledge-gap detection. Endpoint identity (`fromId`/`toId` below) is node-kind-agnostic by design (project-owner decision 2026-08-22) — the wire format (`.relief`, the AI tool-call protocol, React Flow) was already generic before Notes existed, so allowing Note endpoints required no format change, only widening the in-memory type and the endpoint-validity checks that assumed Card.

## Structure

```ts
Edge {
  id: string
  fromId: string          // id of a Card or a Note node
  toId: string

  type: EdgeType         // defaults to "RELATED_TO"
  label?: string
  weight?: number
  description?: string

  color?: string          // user-assigned display color; unset falls back to the
                           // theme's own default edge color (client/Canvas.md)
  lineStyle?: EdgeLineStyle // visual rendering style; unset defaults to "default"
  arrowStyle?: EdgeArrowStyle // arrowhead rendering; unset defaults to "forward"

  createdAt: Timestamp
}

EdgeLineStyle =
  | "default"    // React Flow's default bezier curve
  | "straight"
  | "step"       // angular, right-angle routing
  | "dashed"     // default (bezier) curve with a dashed stroke

EdgeArrowStyle =
  | "forward"    // default; arrowhead at toCardId's end only
  | "none"       // plain line, no arrowhead either end
  | "both"       // arrowhead at both ends
```

`color`/`lineStyle`/`arrowStyle` are purely a rendering choice, distinct from the semantic `type` below — an edge's meaning (`USES`, `DEPENDS_ON`, ...) never changes because the user picked a different line color, shape, or arrow style (`client/Canvas.md`, Edges). In particular, `arrowStyle` never alters `fromId`/`toId` — an edge with `arrowStyle: "none"` still has the same directional identity for AI context, tool-call validation, and edge navigation (`CLIENT-196`, "Go to target/source") as one rendered with an arrowhead.

## Edge types

```ts
EdgeType =
  | "RELATED_TO"     // default; generic association
  | "USES"
  | "DEPENDS_ON"
  | "CAUSES"
  | "PART_OF"
  | "OPPOSITE_OF"
```

> **MVP note.** Semantic `type` classification stays backend/reasoning-facing for MVP — `type` may be left at `RELATED_TO`; the field exists now so tool calls (`backend/ToolCalls.md`) and future graph reasoning don't require a schema migration later. `color`/`lineStyle`/`label`, by contrast, are user-facing display choices and are editable from the Canvas (`client/Canvas.md`, Edges) — these are not deferred.

## Example

```
HTTP  ──USES──▶ TCP
TLS   ──SECURES──▶ HTTP   (SECURES would be a future type)
```

## Rules

- `fromId` and `toId` must each reference an existing Card or Note node — same-kind (Card↔Card) or mixed (Card↔Note, Note↔Note) are all valid.
- Deleting a Card or Note removes its connected edges (client-side cleanup — see `client/Canvas.md`).
- Not every pair of nodes should be connected; meaningful relationships beat dense graphs (`backend/AI.md`, edge design principles).
- AI-generated edges may reference Note ids the same way they reference Card ids (`backend/ToolCalls.md`); the model is not specially prompted about Notes in v1 — this works because tool-call validation checks against the full set of known node ids, not a Card-only allowlist.
