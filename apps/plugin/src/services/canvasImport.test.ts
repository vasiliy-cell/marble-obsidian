import { describe, expect, it } from "vitest";
import {
  convertObsidianCanvas,
  parseObsidianCanvas,
  type ObsidianCanvasFile,
} from "./canvasImport.js";

const FIXED_NOW = new Date("2026-12-28T00:00:00.000Z");

function fakeOptions(overrides: Partial<Parameters<typeof convertObsidianCanvas>[1]> = {}) {
  let counter = 0;
  return {
    mintId: () => `mock-id-${counter++}`,
    resolveColor: (preset: string) => `preset-${preset}-color`,
    now: FIXED_NOW,
    ...overrides,
  };
}

describe("parseObsidianCanvas", () => {
  it("parses a well-formed JSON Canvas file", () => {
    const result = parseObsidianCanvas(JSON.stringify({ nodes: [{ id: "a" }], edges: [] }));
    expect(result.nodes).toEqual([{ id: "a" }]);
    expect(result.edges).toEqual([]);
  });

  it("defaults nodes/edges to an empty array when either key is missing", () => {
    expect(parseObsidianCanvas("{}")).toEqual({ nodes: [], edges: [] });
  });

  it("throws a readable error on invalid JSON", () => {
    expect(() => parseObsidianCanvas("not json{{{")).toThrow(/not a valid \.canvas file/);
  });

  it("throws a readable error when the parsed value isn't an object", () => {
    expect(() => parseObsidianCanvas("[1,2,3]")).not.toThrow(); // arrays are typeof "object"
    expect(() => parseObsidianCanvas('"just a string"')).toThrow(/not a valid \.canvas file/);
    expect(() => parseObsidianCanvas("null")).toThrow(/not a valid \.canvas file/);
  });
});

describe("convertObsidianCanvas", () => {
  it("converts a text node into a Card with an empty back and review disabled", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "n1", type: "text", text: "Line one\nLine two", x: 10, y: 20, width: 250, height: 60 }],
      edges: [],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    expect(result.cards).toHaveLength(1);
    const [card] = result.cards;
    expect(card).toMatchObject({
      id: "mock-id-0",
      title: "Line one",
      front: "Line one\nLine two",
      back: "",
      groupId: undefined,
      position: { x: 10, y: 20 },
      size: { width: 250, height: 60 },
      defaultSide: "front",
      reviewEnabled: false,
      createdAt: FIXED_NOW.toISOString(),
      updatedAt: FIXED_NOW.toISOString(),
    });
  });

  it("derives a Card's title from the first non-blank line, truncated to 80 chars", () => {
    const longLine = "x".repeat(200);
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "n1", type: "text", text: `\n  \n${longLine}\nsecond line`, x: 0, y: 0, width: 10, height: 10 }],
      edges: [],
    };
    const [card] = convertObsidianCanvas(file, fakeOptions()).cards;
    expect(card.title).toBe(longLine.slice(0, 80));
  });

  it("falls back to 'Untitled' when a text node's content is entirely blank", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "n1", type: "text", text: "   \n  \n", x: 0, y: 0, width: 10, height: 10 }],
      edges: [],
    };
    const [card] = convertObsidianCanvas(file, fakeOptions()).cards;
    expect(card.title).toBe("Untitled");
  });

  it("converts a file node into a NoteNode, never auto-registering a Source", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "n1", type: "file", file: "Projects/Physics.md", x: 5, y: 5, width: 300, height: 80 }],
      edges: [],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    expect(result.notes).toEqual([
      {
        id: "mock-id-0",
        filePath: "Projects/Physics.md",
        position: { x: 5, y: 5 },
        size: { width: 300, height: 80 },
        color: undefined,
        createdAt: FIXED_NOW.toISOString(),
        updatedAt: FIXED_NOW.toISOString(),
      },
    ]);
    expect(result.cards).toHaveLength(0);
  });

  it("converts a link node into a Card whose front and title are the bare URL", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "n1", type: "link", url: "https://example.com/article", x: 0, y: 0, width: 200, height: 40 }],
      edges: [],
    };
    const [card] = convertObsidianCanvas(file, fakeOptions()).cards;
    expect(card.front).toBe("https://example.com/article");
    expect(card.title).toBe("https://example.com/article");
    expect(card.back).toBe("");
  });

  it("assigns a Card's groupId from spatial containment, not an explicit membership list", () => {
    const file: ObsidianCanvasFile = {
      nodes: [
        { id: "g1", type: "group", label: "Fundamentals", x: 0, y: 0, width: 500, height: 500 },
        { id: "n1", type: "text", text: "inside", x: 50, y: 50, width: 100, height: 50 },
        { id: "n2", type: "text", text: "outside", x: 1000, y: 1000, width: 100, height: 50 },
      ],
      edges: [],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    const inside = result.cards.find((c) => c.front === "inside")!;
    const outside = result.cards.find((c) => c.front === "outside")!;
    const group = result.groups[0]!;
    expect(inside.groupId).toBe(group.id);
    expect(outside.groupId).toBeUndefined();
    expect(group.cardIds).toEqual([inside.id]);
    expect(group.title).toBe("Fundamentals");
  });

  it("picks the smallest (innermost) group when a node's bounds fit inside nested groups", () => {
    const file: ObsidianCanvasFile = {
      nodes: [
        { id: "outer", type: "group", label: "Outer", x: 0, y: 0, width: 1000, height: 1000 },
        { id: "inner", type: "group", label: "Inner", x: 100, y: 100, width: 200, height: 200 },
        { id: "n1", type: "text", text: "nested card", x: 120, y: 120, width: 50, height: 50 },
      ],
      edges: [],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    const card = result.cards[0]!;
    const inner = result.groups.find((g) => g.title === "Inner")!;
    expect(card.groupId).toBe(inner.id);
  });

  it("defaults a group's title to an empty string when the source has no label", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "g1", type: "group", x: 0, y: 0, width: 100, height: 100 }],
      edges: [],
    };
    const [group] = convertObsidianCanvas(file, fakeOptions()).groups;
    expect(group.title).toBe("");
  });

  it("resolves a numbered color preset via the injected resolver, leaving a literal color untouched", () => {
    const file: ObsidianCanvasFile = {
      nodes: [
        { id: "n1", type: "text", text: "preset", x: 0, y: 0, width: 10, height: 10, color: "4" },
        { id: "n2", type: "text", text: "literal", x: 0, y: 0, width: 10, height: 10, color: "#abcdef" },
        { id: "n3", type: "text", text: "none", x: 0, y: 0, width: 10, height: 10 },
      ],
      edges: [],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    expect(result.cards.find((c) => c.front === "preset")?.color).toBe("preset-4-color");
    expect(result.cards.find((c) => c.front === "literal")?.color).toBe("#abcdef");
    expect(result.cards.find((c) => c.front === "none")?.color).toBeUndefined();
  });

  it("falls back a colorless group to Marble's own default manual-group color", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "g1", type: "group", x: 0, y: 0, width: 100, height: 100 }],
      edges: [],
    };
    const [group] = convertObsidianCanvas(file, fakeOptions()).groups;
    expect(group.color).toBe("#94a3b8");
  });

  it("converts an edge, carrying over fromSide/toSide/label/color and defaulting type to RELATED_TO", () => {
    const file: ObsidianCanvasFile = {
      nodes: [
        { id: "n1", type: "text", text: "a", x: 0, y: 0, width: 10, height: 10 },
        { id: "n2", type: "text", text: "b", x: 0, y: 0, width: 10, height: 10 },
      ],
      edges: [{ id: "e1", fromNode: "n1", fromSide: "right", toNode: "n2", toSide: "left", color: "2", label: "causes" }],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    const nodeA = result.cards.find((c) => c.front === "a")!;
    const nodeB = result.cards.find((c) => c.front === "b")!;
    expect(result.edges).toEqual([
      {
        id: "mock-id-2",
        fromId: nodeA.id,
        toId: nodeB.id,
        fromSide: "right",
        toSide: "left",
        type: "RELATED_TO",
        label: "causes",
        color: "preset-2-color",
        createdAt: FIXED_NOW.toISOString(),
      },
    ]);
  });

  it("drops an edge referencing a node id the file never declared, instead of crashing the whole import", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "n1", type: "text", text: "a", x: 0, y: 0, width: 10, height: 10 }],
      edges: [
        { id: "e1", fromNode: "n1", toNode: "ghost" },
        { id: "e2", fromNode: "ghost", toNode: "n1" },
      ],
    };
    const result = convertObsidianCanvas(file, fakeOptions());
    expect(result.edges).toEqual([]);
  });

  it("mints a fresh id for every imported entity rather than reusing the source file's own ids", () => {
    const file: ObsidianCanvasFile = {
      nodes: [{ id: "obsidian-node-id-123", type: "text", text: "a", x: 0, y: 0, width: 10, height: 10 }],
      edges: [],
    };
    const [card] = convertObsidianCanvas(file, fakeOptions()).cards;
    expect(card.id).not.toBe("obsidian-node-id-123");
    expect(card.id).toBe("mock-id-0");
  });

  it("produces no cards/groups/notes/edges for an empty file", () => {
    const result = convertObsidianCanvas({ nodes: [], edges: [] }, fakeOptions());
    expect(result).toEqual({ cards: [], groups: [], notes: [], edges: [] });
  });
});
