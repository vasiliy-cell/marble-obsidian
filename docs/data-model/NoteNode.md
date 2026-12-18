# NoteNode

Version: MVP v1

Canonical definition of the NoteNode. Nothing else in the documentation may redefine it.

## Definition

A NoteNode places an existing **vault note** directly onto the Canvas (project-owner decision 2026-08-22 — matching classic Obsidian Canvas's "add an existing note" workflow). It is a distinct entity from Card: a Card is "not a note" (`data-model/Card.md`) — a self-contained, bidirectional knowledge object owned by the Canvas. A NoteNode is the opposite shape — a **reference** to a real file the user already owns and edits in their vault, rendered **one-sided** (no `front`/`back`, no flip). Content is never copied into `.relief`; the Canvas only stores the reference, the same non-duplication principle `SourceReference` already uses for Sources (`data-model/Canvas.md`).

## Structure

```ts
NoteNode {
  id: string
  filePath: string       // vault-relative path of the referenced note — reference only
  sourceId?: string       // the Source registered when this note was placed (see below)

  position: Position      // see Canvas.md
  size?: Size
  color?: string

  createdAt: Timestamp
  updatedAt: Timestamp
}
```

No `front`/`back`, no `defaultSide`, no `reviewEnabled` — a one-sided node has no meaning under any of these (Card-only concepts).

## Rendering

A NoteNode renders its referenced file's live content through Obsidian's native `MarkdownRenderer.render()` (`client/Client.md`) with the note's own `filePath` as `sourcePath` — full parity with opening that note normally in Obsidian, including community-plugin markdown post-processors. This is the one place in Marble that intentionally does **not** use the bespoke Card rendering pipeline.

## Placement registers a Source

Placing a vault note on the Canvas does two things in one gesture: (1) creates the NoteNode, and (2) registers the note as a `MARKDOWN`-type Source (`data-model/Source.md`) via the existing add-source flow, recorded as `sourceId` above — so the note both appears spatially on the map and becomes available to AI generation/retrieval, matching the classic Obsidian workflow the user already knows. If Source registration fails (offline, logged out), the NoteNode still places — placement must work offline (`01-Principles.md`, Principle 2); Source registration surfaces the existing login/offline-retry path instead of blocking placement.

**Content stays in sync.** Unlike an ordinary Source (a one-time content snapshot, `data-model/Source.md`), a NoteNode's Source re-syncs: editing the underlying vault note re-uploads and re-embeds its content (debounced, not per-keystroke) so retrieval never serves stale text for a note the user can see is current on their own Canvas. This is the one exception to Source's normal snapshot-once behavior, justified by the NoteNode's live reference.

## Editing (project-owner decision 2026-08-30)

A NoteNode is editable directly from the Canvas, not only by opening the vault note separately — clicking into it mounts the same embedded-editor seam a Card uses (`client/Client.md`'s Live Preview seam, feature-detected with the textarea fallback). Each edit debounce-writes back to the real vault file via `app.vault.modify()` (not per-keystroke). The existing vault→node watcher (`CLIENT-197`) that reloads a NoteNode's displayed content on external `modify` events must self-suppress for a write the node itself just made — tracking the last self-written content, the same pattern `CardNode` already uses for its own editor — so an in-Canvas edit doesn't race its own reload or double-fire. The Source re-sync described above ("Content stays in sync") already fires from any vault `modify` event, so an in-Canvas edit propagates to retrieval exactly like an edit made by opening the note normally in Obsidian — there is no separate sync path for Canvas-originated edits.

## Edges

A NoteNode is a full participant in the Edge graph — Card↔Note and Note↔Note edges are both valid (`data-model/Edge.md`). AI-generated edges may target a Note id the same way they target a Card id; the model is not specially prompted about Notes in v1.

## What a NoteNode does *not* do (v1)

- **Not reviewable.** A NoteNode never appears in the Review/SRS queue and carries no `reviewEnabled` — one-sided flip has no defined meaning under `client/Review.md`'s "flip to the side opposite `defaultSide`" semantics. Whether/how a one-sided node could ever be reviewable is a future product decision, not assumed here.
- **Not AI-writable.** AI tool calls cannot create, move, or delete NoteNodes via Pending in v1 — placement is a manual, user-driven action only. (AI-generated *edges* may still reference an existing NoteNode's id, per Edges above — read access to the id is not the same as write access to the node.)
- **No delete cascade.** Deleting a NoteNode removes it from the Canvas only; its registered Source is left in the Knowledge Panel untouched (consistent with `data-model/Source.md`'s existing "deleting a Source never touches the Canvas" rule, mirrored in the reverse direction).

## File lifecycle

- **Renamed:** the NoteNode follows the rename (Obsidian's `rename` vault event updates `filePath`), the same handling `main.ts` already applies elsewhere.
- **Deleted/missing:** the NoteNode renders a distinct "missing note" placeholder rather than empty/broken content (matching the existing missing-embed pattern, `client/Canvas.md`).
- **Edited:** the NoteNode re-renders live from the vault file, and its Source re-syncs per the section above — whether the edit came from outside (opening the note normally) or from the NoteNode's own in-Canvas editor (`Editing`, above).
