import { describe, expect, it } from "vitest";
import { findPathClaimingId, forgetCanvasPath, rememberCanvasId, renameCanvasPath } from "./canvasIdRegistry.js";

describe("canvasIdRegistry (CHAT-012)", () => {
  it("forgets and returns a remembered canvas id", () => {
    rememberCanvasId("Physics.relief", "canvas-1");
    expect(forgetCanvasPath("Physics.relief")).toBe("canvas-1");
  });

  it("returns undefined for a path never remembered", () => {
    expect(forgetCanvasPath("Never/Opened.relief")).toBeUndefined();
  });

  it("is one-shot: forgetting the same path twice returns undefined the second time", () => {
    rememberCanvasId("Chemistry.relief", "canvas-2");
    expect(forgetCanvasPath("Chemistry.relief")).toBe("canvas-2");
    expect(forgetCanvasPath("Chemistry.relief")).toBeUndefined();
  });

  it("keeps a tracked canvas's entry alive across a rename", () => {
    rememberCanvasId("Old Name.relief", "canvas-3");
    renameCanvasPath("Old Name.relief", "New Name.relief");

    expect(forgetCanvasPath("Old Name.relief")).toBeUndefined();
    expect(forgetCanvasPath("New Name.relief")).toBe("canvas-3");
  });

  it("renaming an untracked path is a no-op, not an error", () => {
    expect(() => renameCanvasPath("Untracked.relief", "StillUntracked.relief")).not.toThrow();
    expect(forgetCanvasPath("StillUntracked.relief")).toBeUndefined();
  });

  it("findPathClaimingId finds the path already registered for an id", () => {
    rememberCanvasId("Biology.relief", "canvas-4");
    expect(findPathClaimingId("canvas-4")).toBe("Biology.relief");
  });

  it("findPathClaimingId returns undefined for an id nothing has claimed", () => {
    expect(findPathClaimingId("canvas-never-registered")).toBeUndefined();
  });
});
