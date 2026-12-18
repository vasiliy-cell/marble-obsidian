import { describe, expect, it } from "vitest";
import { computeBracketPairBackspace, computeBracketPairKeydown } from "./autoCloseBrackets.js";

describe("computeBracketPairKeydown", () => {
  it("auto-inserts the matching close and places the caret between them for (", () => {
    expect(computeBracketPairKeydown("foo ", 4, 4, "(")).toEqual({
      value: "foo ()",
      selectionStart: 5,
      selectionEnd: 5,
    });
  });

  it("auto-inserts the matching close and places the caret between them for [", () => {
    expect(computeBracketPairKeydown("foo ", 4, 4, "[")).toEqual({
      value: "foo []",
      selectionStart: 5,
      selectionEnd: 5,
    });
  });

  it("auto-inserts the matching close and places the caret between them for {", () => {
    expect(computeBracketPairKeydown("foo ", 4, 4, "{")).toEqual({
      value: "foo {}",
      selectionStart: 5,
      selectionEnd: 5,
    });
  });

  it("inserts the pair mid-string, not just at the end", () => {
    // "ab|cd" -- caret between "ab" and "cd".
    expect(computeBracketPairKeydown("abcd", 2, 2, "(")).toEqual({
      value: "ab()cd",
      selectionStart: 3,
      selectionEnd: 3,
    });
  });

  it("wraps an active selection in the pair instead of replacing it", () => {
    // "foo |bar| baz" -- "bar" selected.
    expect(computeBracketPairKeydown("foo bar baz", 4, 7, "(")).toEqual({
      value: "foo (bar) baz",
      selectionStart: 5,
      selectionEnd: 8,
    });
  });

  it("wraps a selection in [ and keeps the same text selected, shifted by one", () => {
    expect(computeBracketPairKeydown("bar", 0, 3, "[")).toEqual({
      value: "[bar]",
      selectionStart: 1,
      selectionEnd: 4,
    });
  });

  it("moves the caret past an existing ) instead of inserting a duplicate", () => {
    // "foo(bar|)" -- caret immediately before the existing ")".
    expect(computeBracketPairKeydown("foo(bar)", 7, 7, ")")).toEqual({
      value: "foo(bar)",
      selectionStart: 8,
      selectionEnd: 8,
    });
  });

  it("moves the caret past an existing ] instead of inserting a duplicate", () => {
    expect(computeBracketPairKeydown("[foo]", 4, 4, "]")).toEqual({
      value: "[foo]",
      selectionStart: 5,
      selectionEnd: 5,
    });
  });

  it("moves the caret past an existing } instead of inserting a duplicate", () => {
    expect(computeBracketPairKeydown("{foo}", 4, 4, "}")).toEqual({
      value: "{foo}",
      selectionStart: 5,
      selectionEnd: 5,
    });
  });

  it("inserts a normal ) when the caret isn't immediately before an existing one", () => {
    // No existing close character right at the caret at all -- typing ")"
    // here is just a literal character, not a skip-over.
    expect(computeBracketPairKeydown("foo(bar", 7, 7, ")")).toBeNull();
  });

  it("does not skip over a close character when a selection is active", () => {
    // Even if the char right after the selection is the same close char,
    // this isn't the skip-over case -- there's no collapsed caret sitting
    // immediately before it.
    expect(computeBracketPairKeydown("(bar)", 1, 3, ")")).toBeNull();
  });

  it("returns null for keys this module has no opinion on", () => {
    expect(computeBracketPairKeydown("foo", 3, 3, "a")).toBeNull();
    expect(computeBracketPairKeydown("foo", 3, 3, "Enter")).toBeNull();
    expect(computeBracketPairKeydown("foo", 3, 3, '"')).toBeNull();
  });

  it("supports nested auto-close: typing [ twice produces [[|]] with the caret in the middle", () => {
    const first = computeBracketPairKeydown("", 0, 0, "[");
    expect(first).toEqual({ value: "[]", selectionStart: 1, selectionEnd: 1 });
    const second = computeBracketPairKeydown(first!.value, first!.selectionStart, first!.selectionEnd, "[");
    expect(second).toEqual({ value: "[[]]", selectionStart: 2, selectionEnd: 2 });
  });
});

describe("computeBracketPairBackspace", () => {
  it("deletes an empty () pair together when the caret sits between them", () => {
    // "foo (|) bar" -- caret between "(" and ")".
    expect(computeBracketPairBackspace("foo () bar", 5, 5)).toEqual({
      value: "foo  bar",
      selectionStart: 4,
      selectionEnd: 4,
    });
  });

  it("deletes an empty [] pair together when the caret sits between them", () => {
    expect(computeBracketPairBackspace("[]", 1, 1)).toEqual({
      value: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
  });

  it("deletes an empty {} pair together when the caret sits between them", () => {
    expect(computeBracketPairBackspace("{}", 1, 1)).toEqual({
      value: "",
      selectionStart: 0,
      selectionEnd: 0,
    });
  });

  it("deletes an empty pair mid-string, leaving the caret where the pair used to start", () => {
    // "ab[|]cd" -- caret between "[" and "]".
    expect(computeBracketPairBackspace("ab[]cd", 3, 3)).toEqual({
      value: "abcd",
      selectionStart: 2,
      selectionEnd: 2,
    });
  });

  it("does nothing special for a non-empty pair -- caller falls back to native Backspace", () => {
    // "(bar|)" -- caret right before the close, but the pair isn't empty.
    expect(computeBracketPairBackspace("(bar)", 4, 4)).toBeNull();
  });

  it("does nothing special when the caret isn't between a matching pair", () => {
    expect(computeBracketPairBackspace("(]", 1, 1)).toBeNull();
    expect(computeBracketPairBackspace("a}", 1, 1)).toBeNull();
  });

  it("does nothing special when a selection is active, not a collapsed caret", () => {
    expect(computeBracketPairBackspace("()", 0, 2)).toBeNull();
  });

  it("does nothing special at the start of the value (no character before the caret)", () => {
    expect(computeBracketPairBackspace("]", 0, 0)).toBeNull();
  });

  it("does nothing special for an ordinary character before the caret", () => {
    expect(computeBracketPairBackspace("foo", 3, 3)).toBeNull();
  });
});
