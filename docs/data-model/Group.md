# Group

Version: MVP v1

Canonical definition of the Group.

## Definition

A Group is a **spatial + semantic cluster** of Cards. It represents a topic, domain, module, or mental category, and it organizes related Cards while preserving their spatial arrangement. A Group is visual and semantic simultaneously.

## Structure

```ts
Group {
  id: string
  title: string
  color: string

  position: Position     // see Canvas.md
  size: Size             // see Canvas.md

  cardIds: string[]
  childGroupIds?: string[]   // CLIENT-247, "Nesting" below

  createdAt: Timestamp
}
```

## Behavior

- Cards can move between groups.
- Deleting a Group removes only the grouping; its Cards remain on the Canvas.
- Groups may overlap in future versions (out of MVP scope). **Nesting (below) is the one MVP exception** — a parent Group deliberately overlaps every Group it contains; that overlap is the feature, not a future relaxation of this rule.

## Nesting ("a group of groups")

**Added, project-owner decision 2026-09-11** (live-testing correction: "он не должен их превращать в одну большую, а должен объединять несколько групп ещё одной группой" — merging 2+ selected Groups must wrap them in a new containing Group, not flatten their Cards into one). A Group holds **either** direct Cards (`cardIds`) **or** child Groups (`childGroupIds`), never a mix — a parent Group's own `cardIds` stays empty. Nesting is purely this back-reference: every child Group keeps its own independent identity — its own `cardIds`, `color`, `position`/`size` — completely unaffected by being nested. `childGroupIds` is optional; absent or empty means "a plain Group," exactly as before this field existed, so every pre-existing Group and every non-nesting-aware caller is unaffected. Manual-only for MVP — the AI never sets `childGroupIds` (`backend/ToolCalls.md`'s `create_group`/`update_group` schemas carry no such field); this is a user-driven Canvas action (`client/Canvas.md`, "Groups").

Deleting a Group that's nested inside a parent strips it from the parent's `childGroupIds` — if that leaves the parent with zero `cardIds` **and** zero `childGroupIds`, the now-empty parent is deleted too (cascading, the same "an emptied Group is pruned" principle `cardIds`-side deletion already follows, generalized to the Group side).

## Design intent

Groups exist to improve navigation. AI generation should avoid both extremes — dozens of tiny groups or one giant group (`backend/AI.md`, group design principles). For MVP, rendering uses React Flow's default container capabilities (`client/Canvas.md`).
