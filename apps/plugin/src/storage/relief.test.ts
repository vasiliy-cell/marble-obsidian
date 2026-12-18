import { describe, expect, it } from "vitest";
import type { Canvas } from "@marble/types";
import { canvasToRelief, extractLegacyCardLearning, reliefToCanvas, type ReliefFile } from "./relief.js";

function fullCanvas(): Canvas {
  return {
    id: "canvas-1",
    title: "Networking",
    description: "Notes on TCP/IP",
    cards: [
      {
        id: "card-1",
        title: "TCP",
        front: "What is TCP?",
        back: "A reliable, connection-oriented protocol.",
        groupId: "group-1",
        tags: ["networking", "transport"],
        color: "#ff0000",
        position: { x: 10, y: 20 },
        size: { width: 420, height: 260 },
        defaultSide: "front",
        reviewEnabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "card-2",
        title: "UDP",
        front: "What is UDP?",
        back: "A connectionless, unreliable protocol.",
        tags: [],
        position: { x: 100, y: 200 },
        defaultSide: "back",
        reviewEnabled: false,
        createdAt: "2026-01-03T00:00:00.000Z",
        updatedAt: "2026-01-03T00:00:00.000Z",
      },
    ],
    edges: [
      {
        id: "edge-1",
        fromId: "card-1",
        toId: "card-2",
        fromSide: "right",
        toSide: "left",
        type: "RELATED_TO",
        label: "compared to",
        weight: 0.8,
        description: "Both are transport-layer protocols.",
        arrowStyle: "both",
        createdAt: "2026-01-04T00:00:00.000Z",
      },
      {
        id: "edge-2",
        fromId: "card-2",
        toId: "card-1",
        type: "OPPOSITE_OF",
        createdAt: "2026-01-05T00:00:00.000Z",
      },
    ],
    groups: [
      {
        id: "group-1",
        title: "Transport Layer",
        color: "#00ff00",
        position: { x: 0, y: 0 },
        size: { width: 400, height: 300 },
        cardIds: ["card-1"],
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    notes: [
      {
        id: "note-1",
        filePath: "notes/existing.md",
        sourceId: "source-2",
        position: { x: 10, y: 20 },
        size: { width: 250, height: 180 },
        color: "#ff8800",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-06T00:00:00.000Z",
      },
    ],
    sources: [{ sourceId: "source-1" }],
    viewport: { zoom: 1.2, pan: { x: 5, y: 5 }, focusedCardId: "card-1" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-05T00:00:00.000Z",
  };
}

function minimalCanvas(): Canvas {
  return {
    id: "canvas-2",
    title: "Empty",
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 1, pan: { x: 0, y: 0 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("canvasToRelief / reliefToCanvas", () => {
  it("round-trips a fully populated canvas without data loss", () => {
    const canvas = fullCanvas();
    const relief = canvasToRelief(canvas);
    // Simulate the actual disk round-trip (JSON.stringify -> file -> JSON.parse).
    const onDisk = JSON.parse(JSON.stringify(relief));
    expect(reliefToCanvas(onDisk)).toEqual(canvas);
  });

  it("round-trips a canvas with no optional fields set", () => {
    const canvas = minimalCanvas();
    const relief = canvasToRelief(canvas);
    const onDisk = JSON.parse(JSON.stringify(relief));
    expect(reliefToCanvas(onDisk)).toEqual(canvas);
  });

  it("matches the .relief mapping from docs/data-model/Canvas.md", () => {
    const relief = canvasToRelief(fullCanvas());

    // File shape: { nodes, edges, metadata }
    expect(Object.keys(relief).sort()).toEqual(["edges", "metadata", "nodes"]);

    // Card -> node
    const cardNode = relief.nodes.find((n) => n.id === "card-1");
    expect(cardNode).toMatchObject({ type: "card", position: { x: 10, y: 20 }, width: 420, height: 260 });

    // Group -> container node
    const groupNode = relief.nodes.find((n) => n.id === "group-1");
    expect(groupNode).toMatchObject({ type: "group", width: 400, height: 300 });

    // Edge -> edge
    expect(relief.edges).toHaveLength(2);
    // CLIENT-064: fromSide/toSide persist top-level on the .relief edge
    // (mirroring XYFlow's own sourceHandle/targetHandle alongside
    // source/target), not just as a rendering-session artifact.
    expect(relief.edges[0]).toMatchObject({
      source: "card-1",
      target: "card-2",
      sourceHandle: "right",
      targetHandle: "left",
      type: "RELATED_TO",
    });
    // An edge with no recorded side (AI-generated, edge-2) writes neither key.
    expect(relief.edges[1]).not.toHaveProperty("sourceHandle");
    expect(relief.edges[1]).not.toHaveProperty("targetHandle");

    // viewport/title -> metadata
    expect(relief.metadata.version).toBe("1.0");
    expect(relief.metadata.frontmatter.title).toBe("Networking");
    expect(relief.metadata.frontmatter.viewport).toEqual(fullCanvas().viewport);
  });
});

describe("arrowStyle round-trip (CLIENT-195)", () => {
  it("writes arrowStyle onto the .relief edge's data and reads it back unchanged", () => {
    const relief = canvasToRelief(fullCanvas());
    expect(relief.edges[0]).toMatchObject({ data: { arrowStyle: "both" } });

    const onDisk = JSON.parse(JSON.stringify(relief));
    const canvas = reliefToCanvas(onDisk);
    expect(canvas.edges[0]?.arrowStyle).toBe("both");
  });

  it("omits the arrowStyle key entirely when unset, same as label/weight/description", () => {
    const relief = canvasToRelief(fullCanvas());
    // edge-2 (fullCanvas's second edge) never sets arrowStyle.
    expect(relief.edges[1]).not.toHaveProperty("arrowStyle");
    expect(relief.edges[1]?.data).not.toHaveProperty("arrowStyle");
  });

  it("a .relief file saved before arrowStyle existed loads with arrowStyle left undefined on the Edge", () => {
    const relief = canvasToRelief(fullCanvas());
    // Simulate a pre-CLIENT-195 file on disk: strip arrowStyle from data
    // entirely, exactly what an old save produced (the field didn't exist).
    const legacyRelief: ReliefFile = {
      ...relief,
      edges: relief.edges.map((edge) => {
        const data = { ...edge.data };
        delete data.arrowStyle;
        return { ...edge, data };
      }),
    };

    const canvas = reliefToCanvas(legacyRelief);
    expect(canvas.edges[0]).not.toHaveProperty("arrowStyle");
    expect(canvas.edges[1]).not.toHaveProperty("arrowStyle");
    // fromId/toId/type still load correctly -- arrowStyle is purely
    // additive, no other edge field is affected by its absence.
    expect(canvas.edges[0]?.fromId).toBe("card-1");
    expect(canvas.edges[0]?.toId).toBe("card-2");
    expect(canvas.edges[0]?.type).toBe("RELATED_TO");
  });
});

describe("Card size round-trip (CLIENT-237)", () => {
  it("writes a resized Card's size onto the .relief node's top-level width/height and reads it back unchanged", () => {
    const relief = canvasToRelief(fullCanvas());
    const cardNode = relief.nodes.find((n) => n.id === "card-1");
    expect(cardNode).toMatchObject({ type: "card", width: 420, height: 260 });

    const onDisk = JSON.parse(JSON.stringify(relief));
    const canvas = reliefToCanvas(onDisk);
    expect(canvas.cards.find((c) => c.id === "card-1")?.size).toEqual({ width: 420, height: 260 });
  });

  it("omits width/height entirely for a never-resized Card (the common case), same as NoteNode's own optional pair", () => {
    const canvas = fullCanvas();
    const relief = canvasToRelief(canvas);
    // card-2 (fullCanvas) has no `size` set.
    const cardNode = relief.nodes.find((n) => n.id === "card-2");
    expect(cardNode).not.toHaveProperty("width");
    expect(cardNode).not.toHaveProperty("height");

    const onDisk = JSON.parse(JSON.stringify(relief));
    expect(reliefToCanvas(onDisk).cards.find((c) => c.id === "card-2")?.size).toBeUndefined();
  });

  it("a .relief file saved before this fix (card nodes with no width/height at all) loads with size left undefined, not a crash or a wrong default", () => {
    const relief = canvasToRelief(fullCanvas());
    const legacyRelief: ReliefFile = {
      ...relief,
      nodes: relief.nodes.map((n) =>
        n.type === "card" ? { id: n.id, type: n.type, position: n.position, data: n.data } : n,
      ),
    };

    const canvas = reliefToCanvas(legacyRelief);

    expect(canvas.cards.every((c) => c.size === undefined)).toBe(true);
  });
});

describe("NoteNode round-trip (INFRA-016, docs/data-model/NoteNode.md)", () => {
  it("writes a NoteNode as a 'note' node and reads it back unchanged", () => {
    const relief = canvasToRelief(fullCanvas());
    const noteNode = relief.nodes.find((n) => n.id === "note-1");
    expect(noteNode).toMatchObject({
      type: "note",
      position: { x: 10, y: 20 },
      width: 250,
      height: 180,
      data: { filePath: "notes/existing.md", sourceId: "source-2", color: "#ff8800" },
    });

    const onDisk = JSON.parse(JSON.stringify(relief));
    const canvas = reliefToCanvas(onDisk);
    expect(canvas.notes).toEqual([
      {
        id: "note-1",
        filePath: "notes/existing.md",
        sourceId: "source-2",
        position: { x: 10, y: 20 },
        size: { width: 250, height: 180 },
        color: "#ff8800",
        createdAt: "2026-01-02T00:00:00.000Z",
        updatedAt: "2026-01-06T00:00:00.000Z",
      },
    ]);
  });

  it("a .relief file saved before NoteNode existed (no 'note' nodes at all) loads with notes: []", () => {
    const relief = canvasToRelief(fullCanvas());
    const legacyRelief: ReliefFile = { ...relief, nodes: relief.nodes.filter((n) => n.type !== "note") };

    const canvas = reliefToCanvas(legacyRelief);

    expect(canvas.notes).toEqual([]);
  });

  it("omits optional NoteNode fields (sourceId, size, color) when unset, same as Card/Edge's own optional-field pattern", () => {
    const canvas = {
      ...minimalCanvas(),
      notes: [
        {
          id: "note-bare",
          filePath: "notes/bare.md",
          position: { x: 0, y: 0 },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const relief = canvasToRelief(canvas);
    const noteNode = relief.nodes.find((n) => n.id === "note-bare");
    expect(noteNode).not.toHaveProperty("width");
    expect(noteNode).not.toHaveProperty("height");
    expect(noteNode && "data" in noteNode ? noteNode.data : undefined).not.toHaveProperty("sourceId");
    expect(noteNode && "data" in noteNode ? noteNode.data : undefined).not.toHaveProperty("color");

    const onDisk = JSON.parse(JSON.stringify(relief));
    expect(reliefToCanvas(onDisk).notes).toEqual(canvas.notes);
  });
});

describe("legacy embedded learning (REVIEW-008)", () => {
  /** A raw `.relief` file as written before REVIEW-008 removed `learning`
   * from the Card type — `cardToNode` no longer produces this shape, but a
   * file already on disk still has it. */
  function legacyRelief(): ReliefFile {
    const relief = canvasToRelief(fullCanvas());
    return {
      ...relief,
      nodes: relief.nodes.map((node) =>
        node.type === "card" && node.id === "card-2"
          ? {
              ...node,
              data: {
                ...node.data,
                learning: {
                  stability: 4,
                  difficulty: 2,
                  dueDate: "2026-09-01T00:00:00.000Z",
                  lastReview: "2026-08-01T00:00:00.000Z",
                  repetitions: 3,
                  lapses: 1,
                },
              },
            }
          : node,
      ),
    };
  }

  it("reliefToCanvas tolerates a legacy embedded learning blob without crashing, and drops it from the Card", () => {
    const relief = legacyRelief();
    const canvas = reliefToCanvas(relief);
    const card = canvas.cards.find((c) => c.id === "card-2");
    expect(card).toBeDefined();
    expect(card).not.toHaveProperty("learning");
  });

  it("extractLegacyCardLearning collects every card's embedded blob, keyed by card id", () => {
    const relief = legacyRelief();
    expect(extractLegacyCardLearning(relief)).toEqual([
      {
        cardId: "card-2",
        learning: {
          stability: 4,
          difficulty: 2,
          dueDate: "2026-09-01T00:00:00.000Z",
          lastReview: "2026-08-01T00:00:00.000Z",
          repetitions: 3,
          lapses: 1,
        },
      },
    ]);
  });

  it("extractLegacyCardLearning finds nothing in an already-migrated file", () => {
    const relief = canvasToRelief(fullCanvas());
    expect(extractLegacyCardLearning(relief)).toEqual([]);
  });

  it("cardToNode never writes learning back into the .relief file", () => {
    const canvas = reliefToCanvas(legacyRelief());
    const resaved = canvasToRelief(canvas);
    for (const node of resaved.nodes) {
      if (node.type === "card") expect(node.data).not.toHaveProperty("learning");
    }
  });
});
