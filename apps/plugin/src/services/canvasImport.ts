// Obsidian Canvas import (CLIENT-256, docs/client/Canvas.md "Importing an
// Obsidian Canvas"): converts a parsed JSON Canvas file (the open format
// Obsidian's own Canvas core plugin reads/writes -- https://jsoncanvas.org)
// into Marble's own Cards/Groups/NoteNodes/Edges. Pure and framework-
// agnostic, mirroring layoutEngine.ts's/pendingCanvas.ts's own shape: no
// Obsidian, no store, no DOM -- callers (the Obsidian-aware Modal) inject
// `mintId`/`resolveColor` so this stays testable without a real vault or a
// real document.
import type { Card, Edge, Group, NoteNode } from "@marble/types";
import { DEFAULT_MANUAL_GROUP_COLOR } from "../state/actions.js";

interface ObsidianCanvasBaseNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface ObsidianCanvasTextNode extends ObsidianCanvasBaseNode {
  type: "text";
  text: string;
}

export interface ObsidianCanvasFileNode extends ObsidianCanvasBaseNode {
  type: "file";
  file: string;
}

export interface ObsidianCanvasLinkNode extends ObsidianCanvasBaseNode {
  type: "link";
  url: string;
}

export interface ObsidianCanvasGroupNode extends ObsidianCanvasBaseNode {
  type: "group";
  label?: string;
}

export type ObsidianCanvasNode =
  | ObsidianCanvasTextNode
  | ObsidianCanvasFileNode
  | ObsidianCanvasLinkNode
  | ObsidianCanvasGroupNode;

export type ObsidianCanvasEdgeSide = "top" | "right" | "bottom" | "left";

export interface ObsidianCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: ObsidianCanvasEdgeSide;
  toNode: string;
  toSide?: ObsidianCanvasEdgeSide;
  color?: string;
  label?: string;
}

export interface ObsidianCanvasFile {
  nodes: ObsidianCanvasNode[];
  edges: ObsidianCanvasEdge[];
}

/** JSON Canvas's own six numbered color presets (spec intentionally leaves
 * the exact hex up to the host app/theme) -- anything else is already a
 * literal CSS color and passes through unchanged. */
const COLOR_PRESET_PATTERN = /^[1-6]$/;

/** Parses+validates a `.canvas` file's raw text into the minimal shape this
 * module needs. Never throws on a merely-unexpected node/edge shape (an
 * unknown `type`, a missing optional field) -- only on input that isn't a
 * JSON Canvas file at all, so one odd node can't abort the whole import. */
export function parseObsidianCanvas(raw: string): ObsidianCanvasFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("not a valid .canvas file (couldn't parse as JSON)");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("not a valid .canvas file (expected a JSON object with \"nodes\"/\"edges\")");
  }
  const obj = parsed as Record<string, unknown>;
  const nodes = Array.isArray(obj.nodes) ? (obj.nodes as ObsidianCanvasNode[]) : [];
  const edges = Array.isArray(obj.edges) ? (obj.edges as ObsidianCanvasEdge[]) : [];
  return { nodes, edges };
}

export interface ImportedCanvasContent {
  cards: Card[];
  groups: Group[];
  notes: NoteNode[];
  edges: Edge[];
}

export interface CanvasImportOptions {
  /** Mints a real id for every imported Card/Group/NoteNode/Edge
   * (02-Architecture.md: "the client... mints real UUIDs") -- the source
   * file's own node/edge ids are never reused as Marble ids, only as an
   * internal lookup key while resolving which Edge/Group-membership points
   * at which imported node. */
  mintId: () => string;
  /** Resolves one of JSON Canvas's six numbered presets ("1"-"6") to a real
   * CSS color -- real callers read the live Obsidian theme's own
   * `--canvas-color-N` custom properties so an imported map's colors match
   * what the file already looked like in native Canvas; tests pass a fixed
   * lookup table instead. Never called for an already-literal color. */
  resolveColor: (preset: string) => string;
  now?: Date;
}

function resolveNodeColor(color: string | undefined, resolveColor: (preset: string) => string): string | undefined {
  if (!color) return undefined;
  return COLOR_PRESET_PATTERN.test(color) ? resolveColor(color) : color;
}

/** A node sits inside a group when its bounds are fully contained by the
 * group's own bounds -- JSON Canvas expresses grouping purely spatially
 * (no explicit membership list), unlike Marble's own explicit `groupId`
 * (data-model/Group.md). When a node's bounds fit inside more than one
 * group (nested groups), the smallest (innermost) one wins. */
function findContainingGroup(
  node: ObsidianCanvasBaseNode,
  groups: ObsidianCanvasGroupNode[],
): ObsidianCanvasGroupNode | undefined {
  let best: ObsidianCanvasGroupNode | undefined;
  for (const group of groups) {
    const fits =
      node.x >= group.x &&
      node.y >= group.y &&
      node.x + node.width <= group.x + group.width &&
      node.y + node.height <= group.y + group.height;
    if (!fits) continue;
    if (!best || group.width * group.height < best.width * best.height) best = group;
  }
  return best;
}

/** First non-empty line of a Card's front, truncated -- used as the title
 * for an imported `text` node, which (unlike an AI-generated or manually
 * created Card) never has one supplied separately. */
function titleFromText(text: string): string {
  const firstLine = text.split("\n").find((line) => line.trim().length > 0);
  return (firstLine ?? "Untitled").trim().slice(0, 80);
}

/**
 * Converts a parsed JSON Canvas file into Marble entities, per docs/client/
 * Canvas.md's "Importing an Obsidian Canvas" conversion rules. Every
 * position/size carries over unchanged -- the caller must not run an
 * auto-layout pass over the result.
 */
export function convertObsidianCanvas(file: ObsidianCanvasFile, options: CanvasImportOptions): ImportedCanvasContent {
  const now = options.now ?? new Date();
  const timestamp = now.toISOString();

  const idMap = new Map<string, string>();
  for (const node of file.nodes) idMap.set(node.id, options.mintId());

  const groupNodes = file.nodes.filter((node): node is ObsidianCanvasGroupNode => node.type === "group");
  const nonGroupNodes = file.nodes.filter((node) => node.type !== "group");

  const cards: Card[] = [];
  const notes: NoteNode[] = [];
  const cardGroupObsidianId = new Map<string, string>(); // marble card id -> source group's own id

  for (const node of nonGroupNodes) {
    const marbleId = idMap.get(node.id);
    if (!marbleId) continue;
    const position = { x: node.x, y: node.y };
    const size = { width: node.width, height: node.height };
    const color = resolveNodeColor(node.color, options.resolveColor);
    const containingGroup = findContainingGroup(node, groupNodes);

    if (node.type === "file") {
      notes.push({ id: marbleId, filePath: node.file, position, size, color, createdAt: timestamp, updatedAt: timestamp });
      continue;
    }

    // "text" and "link" both become a Card -- neither has a second side,
    // same as every other imported node (a plain Canvas node has no "back").
    const front = node.type === "link" ? node.url : node.text;
    const title = node.type === "link" ? node.url : titleFromText(node.text);
    cards.push({
      id: marbleId,
      title,
      front,
      back: "",
      groupId: containingGroup ? idMap.get(containingGroup.id) : undefined,
      tags: [],
      color,
      position,
      size,
      defaultSide: "front",
      reviewEnabled: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    if (containingGroup) cardGroupObsidianId.set(marbleId, containingGroup.id);
  }

  const groups: Group[] = groupNodes.map((groupNode) => {
    const marbleId = idMap.get(groupNode.id)!;
    const cardIds = [...cardGroupObsidianId.entries()]
      .filter(([, sourceGroupId]) => sourceGroupId === groupNode.id)
      .map(([cardId]) => cardId);
    return {
      id: marbleId,
      title: groupNode.label ?? "",
      color: resolveNodeColor(groupNode.color, options.resolveColor) ?? DEFAULT_MANUAL_GROUP_COLOR,
      position: { x: groupNode.x, y: groupNode.y },
      size: { width: groupNode.width, height: groupNode.height },
      cardIds,
      createdAt: timestamp,
    };
  });

  // An Edge whose endpoint isn't a node this file actually declared (a
  // malformed/hand-edited .canvas) is dropped rather than crashing the
  // whole import -- the same "don't let one bad reference abort everything"
  // principle layoutEngine.ts's own buildElkGraph already applies.
  const edges: Edge[] = file.edges
    .filter((edge) => idMap.has(edge.fromNode) && idMap.has(edge.toNode))
    .map((edge) => ({
      id: options.mintId(),
      fromId: idMap.get(edge.fromNode)!,
      toId: idMap.get(edge.toNode)!,
      fromSide: edge.fromSide,
      toSide: edge.toSide,
      // JSON Canvas has no semantic edge-type equivalent -- every imported
      // Edge gets the default (data-model/Edge.md).
      type: "RELATED_TO",
      label: edge.label,
      color: resolveNodeColor(edge.color, options.resolveColor),
      createdAt: timestamp,
    }));

  return { cards, groups, notes, edges };
}
