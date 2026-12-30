// Auto-layout engine (docs/client/Canvas.md, "Auto-layout (AI-generated
// cards)": "MVP uses elkjs (ELK force or layered algorithm), which clusters
// by group container and prevents overlaps... On generation done (and on an
// 'Auto-arrange' action) — a full elkjs pass tidies the Pending Canvas:
// cluster by group, honor edges, no overlaps."). The LLM's/temp-grid's
// positions are never trusted — this module recomputes every Card's
// position (and every populated Group's bounds) from scratch.
//
// Pure and framework-agnostic, mirroring services/pendingCanvas.ts's shape:
// no Obsidian, no store — state/actions.ts wraps this for the app store.
import ELK, { type ElkNode } from "elkjs/lib/elk.bundled.js";
import type { Canvas, Card, Group } from "@marble/types";
import { resolveCardFootprint, GROUP_PADDING } from "@marble/shared";

const CARD_SPACING = 60;

const elk = new ELK();

/** One populated Group's real member Card ids — Cards whose `groupId`
 * points at a Group that no longer exists, or a Group with no live
 * members, are treated as ungrouped rather than crashing the layout. */
function memberIdsByGroup(canvas: Canvas): Map<string, string[]> {
  const cardIds = new Set(canvas.cards.map((card) => card.id));
  const map = new Map<string, string[]>();
  for (const group of canvas.groups) {
    const members = group.cardIds.filter((id) => cardIds.has(id));
    if (members.length > 0) map.set(group.id, members);
  }
  return map;
}

function buildElkGraph(canvas: Canvas, membersByGroup: Map<string, string[]>): ElkNode {
  const groupedCardIds = new Set([...membersByGroup.values()].flat());
  const cardsById = new Map<string, Card>(canvas.cards.map((card) => [card.id, card]));

  const groupNodes: ElkNode[] = canvas.groups
    .filter((group) => membersByGroup.has(group.id))
    .map((group) => ({
      id: group.id,
      // Uniform on every side (live-testing report 2026-09-10): `top` used to
      // add an extra `GROUP_HEADER_HEIGHT` for a header band that rendered
      // *inside* the group's own border -- CLIENT-220 moved the title to a
      // pill floating above the border instead, so that reservation has been
      // pure asymmetric dead space (a visibly bigger gap above members than
      // on the other three sides) ever since.
      layoutOptions: {
        "elk.padding": `[top=${GROUP_PADDING},left=${GROUP_PADDING},bottom=${GROUP_PADDING},right=${GROUP_PADDING}]`,
      },
      children: (membersByGroup.get(group.id) ?? []).map((id) => ({
        id,
        ...resolveCardFootprint(cardsById.get(id)?.size),
      })),
    }));

  const ungroupedCardNodes: ElkNode[] = canvas.cards
    .filter((card) => !groupedCardIds.has(card.id))
    .map((card) => ({ id: card.id, ...resolveCardFootprint(card.size) }));

  // Every id actually present as a node somewhere in the graph below (a
  // populated Group container counts via its own id, same as any of its
  // member Cards or an ungrouped Card). An Edge whose fromId/toId isn't in
  // here -- e.g. an AI-generated Edge that targets an *empty* Group's id
  // instead of calling update_card/groupId the documented way, so that
  // Group was just excluded above -- would otherwise make elk's JSON import
  // throw (`Referenced shape does not exist`) and abort the ENTIRE layout
  // pass for the whole Canvas, not just the one bad Edge. Same "don't crash
  // the layout over one dangling reference" principle `memberIdsByGroup`
  // already applies to Group membership, extended to cover Edges too.
  const graphNodeIds = new Set([
    ...groupNodes.flatMap((node) => [node.id, ...(node.children ?? []).map((child) => child.id)]),
    ...ungroupedCardNodes.map((node) => node.id),
  ]);
  const validEdges = canvas.edges.filter(
    (edge) => graphNodeIds.has(edge.fromId) && graphNodeIds.has(edge.toId),
  );

  return {
    id: "root",
    layoutOptions: {
      // CLIENT-257 (live-testing report 2026-12-28, screenshots of a real
      // generated map: cards sat in flat undifferentiated rows, no visible
      // "start here"/hierarchy): `layered`'s Sugiyama-style layer stacking
      // reads as a grid, not a root branching into sub-concepts -- `mrtree`
      // is a literal tree layout (one node's children fan out from it
      // directly, confirmed by experiment: siblings land at the same
      // depth-coordinate along `elk.direction` but spread across the cross
      // axis, exactly the "root at one end, children branching outward"
      // shape asked for) and tolerates the same non-tree-shaped graphs
      // `layered` had to (an AI-generated graph is never guaranteed to be a
      // strict tree -- cycles/diamonds/disconnected nodes all still laid
      // out without crashing, confirmed by experiment). `elk.layered.*`
      // options are `layered`-only and silently inert under a different
      // algorithm -- dropped rather than left as dead config.
      "elk.algorithm": "mrtree",
      "elk.direction": "RIGHT",
      "elk.hierarchyHandling": "INCLUDE_CHILDREN",
      "elk.spacing.nodeNode": String(CARD_SPACING),
    },
    children: [...groupNodes, ...ungroupedCardNodes],
    edges: validEdges.map((edge) => ({
      id: edge.id,
      sources: [edge.fromId],
      targets: [edge.toId],
    })),
  };
}

/** Every populated Group's laid-out bounds, keyed by id, so member Card
 * positions (relative to their container) can be turned absolute. */
function collectGroupBounds(laidOut: ElkNode): Map<string, ElkNode> {
  const bounds = new Map<string, ElkNode>();
  for (const child of laidOut.children ?? []) {
    if (child.children && child.children.length > 0) bounds.set(child.id, child);
  }
  return bounds;
}

/** Recomputes every Card's position and every populated Group's
 * position/size with a full elkjs pass (docs/client/Canvas.md,
 * "Auto-layout"): Cards in the same Group are laid out inside that Group's
 * own ELK container (visual clustering), Edges are honored as the graph's
 * connections, and elk's own node/layer spacing prevents overlaps. A no-op
 * on an empty Canvas — nothing to lay out.
 */
export async function computeAutoLayout(canvas: Canvas): Promise<Canvas> {
  if (canvas.cards.length === 0) return canvas;

  const membersByGroup = memberIdsByGroup(canvas);
  const graph = buildElkGraph(canvas, membersByGroup);
  const laidOut = await elk.layout(graph);
  const groupBounds = collectGroupBounds(laidOut);
  const topLevelById = new Map((laidOut.children ?? []).map((child) => [child.id, child]));

  const cards = canvas.cards.map((card) => {
    const containerId = card.groupId && membersByGroup.has(card.groupId) ? card.groupId : undefined;
    const container = containerId ? groupBounds.get(containerId) : undefined;
    const node = container
      ? (container.children ?? []).find((child) => child.id === card.id)
      : topLevelById.get(card.id);
    if (!node || node.x === undefined || node.y === undefined) return card;
    const originX = container?.x ?? 0;
    const originY = container?.y ?? 0;
    return { ...card, position: { x: originX + node.x, y: originY + node.y } };
  });

  const groups: Group[] = canvas.groups.map((group) => {
    const bounds = groupBounds.get(group.id);
    if (!bounds || bounds.x === undefined || bounds.y === undefined || bounds.width === undefined || bounds.height === undefined) {
      return group;
    }
    return {
      ...group,
      position: { x: bounds.x, y: bounds.y },
      size: { width: bounds.width, height: bounds.height },
    };
  });

  return { ...canvas, cards, groups };
}
