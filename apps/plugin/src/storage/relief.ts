// .relief file format — pure mapping to/from the canonical Canvas entity.
// No Obsidian dependency here; file I/O lives in reliefFile.ts.
// Canonical: docs/data-model/Canvas.md (".relief file format" + mapping table)
import type {
  Canvas,
  Card,
  CardLearningState,
  Edge as CanvasEdge,
  EdgeArrowStyle,
  EdgeSide,
  EdgeType,
  Group,
  NoteNode,
  Position,
  Size,
  SourceReference,
  ViewportState,
} from "@marble/types";

export interface ReliefCardNode {
  id: string;
  type: "card";
  position: Position;
  /** CLIENT-237 root cause: a resized Card's `size` was never written here
   * at all (unlike `ReliefGroupNode`/`ReliefNoteNode`, which both already
   * carry top-level `width`/`height`) — every save silently dropped it, so
   * every reload fell back to the renderer's default footprint
   * (`ASSUMED_CARD_WIDTH`/`ASSUMED_CARD_HEIGHT`), which read as "card sizes
   * reset after a reload" even with no race/timing bug involved at all.
   * Optional, mirroring `ReliefNoteNode`'s own optional pair — an
   * un-resized Card (the common case) still has no `size` of its own. */
  width?: number;
  height?: number;
  data: {
    title: string;
    front: string;
    back: string;
    groupId?: string;
    tags: string[];
    color?: string;
    defaultSide: "front" | "back";
    reviewEnabled: boolean;
    /** Legacy-only: `.relief` files written before REVIEW-008 embedded FSRS
     * scheduling directly on the card node (docs/data-model/Card.md now
     * forbids this — scheduling lives only in SQLite, keyed by card id).
     * Tolerated on read via `extractLegacyCardLearning` below for a
     * one-time SQLite import (storage/reliefFile.ts); `cardToNode` never
     * writes this field, so a resave drops it for good. */
    learning?: CardLearningState;
    createdAt: string;
    updatedAt: string;
  };
}

/** One card's legacy embedded learning blob, keyed by card id — the shape
 * `extractLegacyCardLearning` surfaces for a one-time SQLite import
 * (services/cardLearningService.ts). */
export interface LegacyCardLearning {
  cardId: string;
  learning: CardLearningState;
}

export interface ReliefGroupNode {
  id: string;
  type: "group";
  position: Position;
  width: number;
  height: number;
  data: {
    title: string;
    color: string;
    cardIds: string[];
    createdAt: string;
  };
}

/** A vault-note reference placed on the Canvas (INFRA-016, docs/data-model/
 * NoteNode.md) — no `front`/`back`/`learning`, since a NoteNode is one-sided
 * and never review-enabled. `filePath` is the only content this stores;
 * the referenced file's content itself never lives in `.relief`. */
export interface ReliefNoteNode {
  id: string;
  type: "note";
  position: Position;
  width?: number;
  height?: number;
  data: {
    filePath: string;
    sourceId?: string;
    color?: string;
    createdAt: string;
    updatedAt: string;
  };
}

export type ReliefNode = ReliefCardNode | ReliefGroupNode | ReliefNoteNode;

export interface ReliefEdge {
  id: string;
  source: string;
  target: string;
  /** Which connection point on `source`/`target` a manually-drawn edge was
   * dragged from/dropped on (CLIENT-064, docs/client/Canvas.md, "Manual
   * creation and deletion"). Top-level (not under `data`), mirroring how
   * XYFlow's own Edge type carries `sourceHandle`/`targetHandle` alongside
   * `source`/`target`. Absent for an AI-generated edge. */
  sourceHandle?: EdgeSide;
  targetHandle?: EdgeSide;
  type: EdgeType;
  data: {
    label?: string;
    weight?: number;
    description?: string;
    /** Arrowhead rendering (CLIENT-195, docs/data-model/Edge.md); absent on
     * a `.relief` file saved before this field existed, which
     * `reliefEdgeToEdge` below then leaves `undefined` on the in-memory
     * `Edge` too, so it renders/toggles exactly as if never set (defaults to
     * `"forward"` at the render/toolbar layer, not baked in here). */
    arrowStyle?: EdgeArrowStyle;
    createdAt: string;
  };
}

export interface ReliefMetadata {
  version: "1.0";
  frontmatter: {
    id: string;
    title: string;
    description?: string;
    sources: SourceReference[];
    viewport: ViewportState;
    createdAt: string;
    updatedAt: string;
  };
}

export interface ReliefFile {
  nodes: ReliefNode[];
  edges: ReliefEdge[];
  metadata: ReliefMetadata;
}

function cardToNode(card: Card): ReliefCardNode {
  return {
    id: card.id,
    type: "card",
    position: card.position,
    ...(card.size !== undefined ? { width: card.size.width, height: card.size.height } : {}),
    data: {
      title: card.title,
      front: card.front,
      back: card.back,
      ...(card.groupId !== undefined ? { groupId: card.groupId } : {}),
      tags: card.tags,
      ...(card.color !== undefined ? { color: card.color } : {}),
      defaultSide: card.defaultSide,
      reviewEnabled: card.reviewEnabled,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
    },
  };
}

function nodeToCard(node: ReliefCardNode): Card {
  const size: Size | undefined =
    node.width !== undefined && node.height !== undefined ? { width: node.width, height: node.height } : undefined;
  return {
    id: node.id,
    title: node.data.title,
    front: node.data.front,
    back: node.data.back,
    ...(node.data.groupId !== undefined ? { groupId: node.data.groupId } : {}),
    tags: node.data.tags,
    ...(node.data.color !== undefined ? { color: node.data.color } : {}),
    position: node.position,
    ...(size !== undefined ? { size } : {}),
    defaultSide: node.data.defaultSide,
    reviewEnabled: node.data.reviewEnabled,
    createdAt: node.data.createdAt,
    updatedAt: node.data.updatedAt,
  };
}

/** Collects legacy embedded learning blobs from a `.relief` file predating
 * REVIEW-008, for one-time import into SQLite (storage/reliefFile.ts calls
 * this alongside `reliefToCanvas`). Empty for any file that's already been
 * migrated (or never had review-enabled cards). */
export function extractLegacyCardLearning(relief: ReliefFile): LegacyCardLearning[] {
  return relief.nodes
    .filter((node): node is ReliefCardNode => node.type === "card" && node.data.learning !== undefined)
    .map((node) => ({ cardId: node.id, learning: node.data.learning as CardLearningState }));
}

function groupToNode(group: Group): ReliefGroupNode {
  return {
    id: group.id,
    type: "group",
    position: group.position,
    width: group.size.width,
    height: group.size.height,
    data: {
      title: group.title,
      color: group.color,
      cardIds: group.cardIds,
      createdAt: group.createdAt,
    },
  };
}

function nodeToGroup(node: ReliefGroupNode): Group {
  return {
    id: node.id,
    title: node.data.title,
    color: node.data.color,
    position: node.position,
    size: { width: node.width, height: node.height },
    cardIds: node.data.cardIds,
    createdAt: node.data.createdAt,
  };
}

function noteToNode(note: NoteNode): ReliefNoteNode {
  return {
    id: note.id,
    type: "note",
    position: note.position,
    ...(note.size !== undefined ? { width: note.size.width, height: note.size.height } : {}),
    data: {
      filePath: note.filePath,
      ...(note.sourceId !== undefined ? { sourceId: note.sourceId } : {}),
      ...(note.color !== undefined ? { color: note.color } : {}),
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
    },
  };
}

function nodeToNote(node: ReliefNoteNode): NoteNode {
  const size: Size | undefined =
    node.width !== undefined && node.height !== undefined ? { width: node.width, height: node.height } : undefined;
  return {
    id: node.id,
    filePath: node.data.filePath,
    ...(node.data.sourceId !== undefined ? { sourceId: node.data.sourceId } : {}),
    position: node.position,
    ...(size !== undefined ? { size } : {}),
    ...(node.data.color !== undefined ? { color: node.data.color } : {}),
    createdAt: node.data.createdAt,
    updatedAt: node.data.updatedAt,
  };
}

function edgeToReliefEdge(edge: CanvasEdge): ReliefEdge {
  return {
    id: edge.id,
    source: edge.fromId,
    target: edge.toId,
    ...(edge.fromSide !== undefined ? { sourceHandle: edge.fromSide } : {}),
    ...(edge.toSide !== undefined ? { targetHandle: edge.toSide } : {}),
    type: edge.type,
    data: {
      ...(edge.label !== undefined ? { label: edge.label } : {}),
      ...(edge.weight !== undefined ? { weight: edge.weight } : {}),
      ...(edge.description !== undefined ? { description: edge.description } : {}),
      ...(edge.arrowStyle !== undefined ? { arrowStyle: edge.arrowStyle } : {}),
      createdAt: edge.createdAt,
    },
  };
}

function reliefEdgeToEdge(edge: ReliefEdge): CanvasEdge {
  return {
    id: edge.id,
    fromId: edge.source,
    toId: edge.target,
    ...(edge.sourceHandle !== undefined ? { fromSide: edge.sourceHandle } : {}),
    ...(edge.targetHandle !== undefined ? { toSide: edge.targetHandle } : {}),
    type: edge.type,
    ...(edge.data.label !== undefined ? { label: edge.data.label } : {}),
    ...(edge.data.weight !== undefined ? { weight: edge.data.weight } : {}),
    ...(edge.data.description !== undefined ? { description: edge.data.description } : {}),
    ...(edge.data.arrowStyle !== undefined ? { arrowStyle: edge.data.arrowStyle } : {}),
    createdAt: edge.data.createdAt,
  };
}

/** Canvas (logical model) -> .relief file (XYFlow-aligned on-disk shape). */
export function canvasToRelief(canvas: Canvas): ReliefFile {
  return {
    nodes: [...canvas.cards.map(cardToNode), ...canvas.groups.map(groupToNode), ...canvas.notes.map(noteToNode)],
    edges: canvas.edges.map(edgeToReliefEdge),
    metadata: {
      version: "1.0",
      frontmatter: {
        id: canvas.id,
        title: canvas.title,
        ...(canvas.description !== undefined ? { description: canvas.description } : {}),
        sources: canvas.sources,
        viewport: canvas.viewport,
        createdAt: canvas.createdAt,
        updatedAt: canvas.updatedAt,
      },
    },
  };
}

/** .relief file -> Canvas (logical model). Inverse of `canvasToRelief`. */
export function reliefToCanvas(relief: ReliefFile): Canvas {
  const cards = relief.nodes.filter((n): n is ReliefCardNode => n.type === "card").map(nodeToCard);
  const groups = relief.nodes.filter((n): n is ReliefGroupNode => n.type === "group").map(nodeToGroup);
  // A `.relief` file predating INFRA-016 has no "note" nodes at all, so this
  // naturally resolves to `[]` for it — the same "old file loads with the
  // new field defaulted" pattern `extractLegacyCardLearning` etc. already
  // establish elsewhere in this module.
  const notes = relief.nodes.filter((n): n is ReliefNoteNode => n.type === "note").map(nodeToNote);
  const { frontmatter } = relief.metadata;

  return {
    id: frontmatter.id,
    title: frontmatter.title,
    ...(frontmatter.description !== undefined ? { description: frontmatter.description } : {}),
    cards,
    edges: relief.edges.map(reliefEdgeToEdge),
    groups,
    notes,
    sources: frontmatter.sources,
    viewport: frontmatter.viewport,
    createdAt: frontmatter.createdAt,
    updatedAt: frontmatter.updatedAt,
  };
}
