import { describe, expect, it } from "vitest";
import type { App, WorkspaceLeaf } from "obsidian";
import { findOtherLeavesWithSameFile } from "./duplicateCanvasGuard.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

/** Minimal in-memory stand-in for Obsidian's Workspace/leaf API. */
function fakeApp(leaves: WorkspaceLeaf[]) {
  return {
    workspace: {
      getLeavesOfType: (viewType: string) => (viewType === VIEW_TYPE_CANVAS ? leaves : []),
    },
  } as unknown as App;
}

function fakeLeaf(filePath: string | undefined): WorkspaceLeaf {
  return { view: { file: filePath === undefined ? undefined : { path: filePath } } } as unknown as WorkspaceLeaf;
}

describe("findOtherLeavesWithSameFile", () => {
  it("finds another open leaf already showing the same .relief file", () => {
    const currentLeaf = fakeLeaf("Marble/Physics.relief");
    const duplicateLeaf = fakeLeaf("Marble/Physics.relief");
    const app = fakeApp([currentLeaf, duplicateLeaf]);

    expect(findOtherLeavesWithSameFile(app, currentLeaf, "Marble/Physics.relief")).toEqual([duplicateLeaf]);
  });

  it("excludes the current leaf itself from the result", () => {
    const currentLeaf = fakeLeaf("Marble/Physics.relief");
    const app = fakeApp([currentLeaf]);

    expect(findOtherLeavesWithSameFile(app, currentLeaf, "Marble/Physics.relief")).toEqual([]);
  });

  it("ignores leaves open on a different file", () => {
    const currentLeaf = fakeLeaf("Marble/Physics.relief");
    const otherFileLeaf = fakeLeaf("Marble/Networking.relief");
    const app = fakeApp([currentLeaf, otherFileLeaf]);

    expect(findOtherLeavesWithSameFile(app, currentLeaf, "Marble/Physics.relief")).toEqual([]);
  });

  it("ignores a leaf with no file yet (e.g. still loading)", () => {
    const currentLeaf = fakeLeaf("Marble/Physics.relief");
    const emptyLeaf = fakeLeaf(undefined);
    const app = fakeApp([currentLeaf, emptyLeaf]);

    expect(findOtherLeavesWithSameFile(app, currentLeaf, "Marble/Physics.relief")).toEqual([]);
  });

  it("returns every other duplicate leaf when more than two are open on the same file", () => {
    const currentLeaf = fakeLeaf("Marble/Physics.relief");
    const duplicateA = fakeLeaf("Marble/Physics.relief");
    const duplicateB = fakeLeaf("Marble/Physics.relief");
    const app = fakeApp([currentLeaf, duplicateA, duplicateB]);

    expect(findOtherLeavesWithSameFile(app, currentLeaf, "Marble/Physics.relief")).toEqual([duplicateA, duplicateB]);
  });
});
