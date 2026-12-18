import { describe, expect, it } from "vitest";
import {
  applyWikilinkInsertion,
  detectWikilinkQuery,
  filterVaultFiles,
  type VaultFileOption,
} from "./wikilinkSuggest.js";

describe("detectWikilinkQuery", () => {
  it("detects an in-progress query right after a bare [[", () => {
    expect(detectWikilinkQuery("See [[", 6)).toEqual({ start: 6, query: "" });
  });

  it("detects the query typed so far, caret at the end of it", () => {
    const value = "See [[Photo";
    expect(detectWikilinkQuery(value, value.length)).toEqual({ start: 6, query: "Photo" });
  });

  it("detects the query when the caret sits mid-query, not just at the end", () => {
    // "See [[Pho|to" -- caret between "Pho" and "to".
    expect(detectWikilinkQuery("See [[Photo", 9)).toEqual({ start: 6, query: "Pho" });
  });

  it("returns null when there is no [[ before the caret at all", () => {
    expect(detectWikilinkQuery("no link here", 5)).toBeNull();
  });

  it("returns null once the link is already closed and the caret has moved past it", () => {
    const value = "See [[Note]] and more";
    expect(detectWikilinkQuery(value, value.length)).toBeNull();
  });

  it("returns null when a newline intervenes between [[ and the caret", () => {
    const value = "[[Note\nmore text";
    expect(detectWikilinkQuery(value, value.length)).toBeNull();
  });

  it("returns null once an alias pipe has been typed", () => {
    const value = "[[Note|Alias";
    expect(detectWikilinkQuery(value, value.length)).toBeNull();
  });

  it("returns null once a heading hash has been typed", () => {
    const value = "[[Note#Heading";
    expect(detectWikilinkQuery(value, value.length)).toBeNull();
  });

  it("uses the most recent [[ when the text contains more than one", () => {
    const value = "[[First]] and [[Second";
    expect(detectWikilinkQuery(value, value.length)).toEqual({ start: 16, query: "Second" });
  });

  it("still triggers for an embed's ![[ (the query starts after the [[, the ! is irrelevant)", () => {
    const value = "See ![[Pho";
    expect(detectWikilinkQuery(value, value.length)).toEqual({ start: 7, query: "Pho" });
  });
});

describe("filterVaultFiles", () => {
  const files: VaultFileOption[] = [
    { path: "Photosynthesis.md", basename: "Photosynthesis" },
    { path: "folder/Photo Album.md", basename: "Photo Album" },
    { path: "Biology Notes.md", basename: "Biology Notes" },
  ];

  it("matches case-insensitively on a substring of the basename", () => {
    const matches = filterVaultFiles(files, "photo");
    expect(matches.map((f) => f.basename)).toEqual(["Photo Album", "Photosynthesis"]);
  });

  it("ranks an earlier match position ahead of a later one", () => {
    const matches = filterVaultFiles(files, "bio");
    // "Biology Notes" matches at index 0; nothing else matches "bio" at all.
    expect(matches.map((f) => f.basename)).toEqual(["Biology Notes"]);
  });

  it("returns every file, alphabetically, for an empty query", () => {
    const matches = filterVaultFiles(files, "");
    expect(matches.map((f) => f.basename)).toEqual(["Biology Notes", "Photo Album", "Photosynthesis"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(filterVaultFiles(files, "zzz")).toEqual([]);
  });

  it("caps results at 20", () => {
    const manyFiles: VaultFileOption[] = Array.from({ length: 30 }, (_, i) => ({
      path: `Note ${i}.md`,
      basename: `Note ${i}`,
    }));
    expect(filterVaultFiles(manyFiles, "Note")).toHaveLength(20);
  });
});

describe("applyWikilinkInsertion", () => {
  it("inserts the chosen basename and a closing ]], caret landing right after it", () => {
    const value = "See [[Pho";
    const result = applyWikilinkInsertion(value, 6, value.length, "Photosynthesis");
    expect(result.value).toBe("See [[Photosynthesis]]");
    expect(result.caret).toBe("See [[Photosynthesis]]".length);
  });

  it("preserves text after the caret", () => {
    const value = "See [[Pho more text";
    // caret right after "Pho", at index 9.
    const result = applyWikilinkInsertion(value, 6, 9, "Photosynthesis");
    expect(result.value).toBe("See [[Photosynthesis]] more text");
    expect(result.caret).toBe("See [[Photosynthesis]]".length);
  });

  it("reuses an already-present closing ]] instead of doubling it", () => {
    const value = "See [[Pho]] already closed";
    const result = applyWikilinkInsertion(value, 6, 9, "Photosynthesis");
    expect(result.value).toBe("See [[Photosynthesis]] already closed");
    expect(result.caret).toBe("See [[Photosynthesis]]".length);
  });
});
