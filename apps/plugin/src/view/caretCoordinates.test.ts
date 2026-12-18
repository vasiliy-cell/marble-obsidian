import { describe, expect, it } from "vitest";
import { computeFixedScreenPosition, getCaretCoordinates } from "./caretCoordinates.js";

// jsdom has no real layout engine (vitest.setup.ts) -- `offsetTop`/
// `offsetLeft` are always 0 there regardless of content, so this can only
// ever verify the function runs against a real textarea without throwing
// and returns a well-shaped result; real pixel placement is only ever
// exercised live, in a real browser/Electron (same caveat this module's own
// top comment states).
describe("getCaretCoordinates", () => {
  it("returns a numeric top/left/height without throwing, for a caret at the start, middle, and end", () => {
    const textarea = document.createElement("textarea");
    textarea.value = "hello wikilink world";
    document.body.appendChild(textarea);

    for (const position of [0, 10, textarea.value.length]) {
      const coords = getCaretCoordinates(textarea, position);
      expect(typeof coords.top).toBe("number");
      expect(typeof coords.left).toBe("number");
      expect(typeof coords.height).toBe("number");
      expect(Number.isNaN(coords.top)).toBe(false);
      expect(Number.isNaN(coords.left)).toBe(false);
      expect(Number.isNaN(coords.height)).toBe(false);
    }

    document.body.removeChild(textarea);
  });

  it("does not leave the mirror element behind in the document", () => {
    const textarea = document.createElement("textarea");
    textarea.value = "leftover check";
    document.body.appendChild(textarea);

    getCaretCoordinates(textarea, 5);

    expect(document.body.children.length).toBe(1);
    expect(document.body.firstElementChild).toBe(textarea);

    document.body.removeChild(textarea);
  });
});

// CLIENT-185 (project-owner report 2026-08-08, live testing: the wikilink
// suggest popup rendered pinned near the bottom-right corner of the whole
// window instead of near the caret). `computeFixedScreenPosition` is the
// pure fix -- unlike `getCaretCoordinates` above, its math needs no real
// layout engine to verify, since it takes already-computed numbers as
// plain arguments.
describe("computeFixedScreenPosition", () => {
  it("at zoom 1, adds the caret offset directly onto the textarea's on-screen rect (pre-existing, correct behavior)", () => {
    const position = computeFixedScreenPosition({ top: 100, left: 50 }, { top: 20, left: 8, height: 16 }, 1);
    expect(position).toEqual({ top: 136, left: 58 });
  });

  it("scales the caret offset by the current Canvas zoom before adding it to the rect (CLIENT-185 fix)", () => {
    // A caret coordinate is measured off an out-of-tree mirror in unscaled,
    // authored CSS pixels (see getCaretCoordinates's own comment) -- it must
    // be scaled by zoom to land in the same on-screen-pixel space as `rect`
    // (a real getBoundingClientRect(), already shrunk by the ambient zoom).
    // Adding it unscaled (the CLIENT-183 bug) overshoots proportionally to
    // how far zoom is from 1 -- reproduced here with a 0.25 zoom, in the
    // same direction (further right/down) the live bug report described.
    const rect = { top: 100, left: 50 };
    const caret = { top: 200, left: 80, height: 16 };
    const zoom = 0.25;

    const position = computeFixedScreenPosition(rect, caret, zoom);

    expect(position).toEqual({
      top: rect.top + (caret.top + caret.height) * zoom,
      left: rect.left + caret.left * zoom,
    });
    // The old (buggy) unscaled math would have placed this at top: 316,
    // left: 130 -- more than 4x further from `rect` than the correct,
    // zoom-scaled result.
    expect(position).toEqual({ top: 154, left: 70 });
  });

  it("at zoom 0, collapses to exactly the textarea's own on-screen rect (no caret offset applied)", () => {
    const position = computeFixedScreenPosition({ top: 100, left: 50 }, { top: 20, left: 8, height: 16 }, 0);
    expect(position).toEqual({ top: 100, left: 50 });
  });
});
