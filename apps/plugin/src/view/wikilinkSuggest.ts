// CLIENT-183 (project-owner report 2026-08-03, live testing: typing `[[`
// inside a normal Obsidian note brings up Obsidian's own native
// link-suggestion popup, but CardEditor's textarea -- a plain HTML
// `<textarea>`, not Obsidian's CodeMirror-based editor -- has none of
// Obsidian's core editor-suggest extensions attached to it at all, so no
// popup ever appears while editing a card's front/back). Obsidian's own
// `EditorSuggest` API is built entirely around CodeMirror's editor
// interface (a `CodeMirror.Editor`-shaped object, line/ch positions, its own
// registered-extension lifecycle) -- there's no supported way to attach it
// to an arbitrary `<textarea>`, so this is a from-scratch popup instead
// (the task description's own option (a), after (b) turned out not to be
// viable). This module is the pure, Obsidian/DOM-free half of it -- query
// detection, filtering, and text insertion -- so it's unit-testable without
// a real textarea or vault, the same "pure module" split markdown.ts
// already established for CLIENT-173.

// Detects an in-progress, unclosed `[[query` immediately before `caret` in
// `value` -- the same trigger Obsidian's own native link suggester reacts
// to (typing `[[` or `![[`, the "!" itself is irrelevant to where the query
// starts). Returns `null` when the caret isn't inside such a span: no `[[`
// found before it at all, a `]]` already closes it before the caret (the
// link is already complete and the caret has moved past it), a newline
// intervenes (a wikilink can't span a paragraph break), or the in-progress
// text has already moved into alias (`|`) or heading (`#`) territory --
// this popup only ever suggests a note by name, matching the task's own
// acceptance ("live-filtered dropdown of vault file names"), not heading/
// alias completion.
export interface WikilinkQuery {
  // Raw-value index where the query text starts, i.e. immediately after the
  // opening "[[" -- this is also where a selected suggestion's replacement
  // text gets spliced back in (`applyWikilinkInsertion` below).
  start: number;
  query: string;
}

export function detectWikilinkQuery(value: string, caret: number): WikilinkQuery | null {
  const upToCaret = value.slice(0, caret);
  const openIndex = upToCaret.lastIndexOf("[[");
  if (openIndex === -1) return null;
  const between = upToCaret.slice(openIndex + 2);
  if (between.includes("]]") || between.includes("\n") || between.includes("|") || between.includes("#")) {
    return null;
  }
  return { start: openIndex + 2, query: between };
}

// A vault file, reduced to the two fields this module actually needs --
// callers (CardNode.tsx) build this from a real Obsidian `TFile` (`path`/
// `basename`), so this module itself stays Obsidian-free, same reasoning
// markdown.ts's own `EmbedResolution` comment gives for staying a "pure
// string renderer, no Obsidian `app` dependency".
export interface VaultFileOption {
  path: string;
  basename: string;
}

// Obsidian's own native suggester caps its visible list rather than dumping
// an entire (potentially huge) vault into the DOM at once -- this mirrors
// that, generously (the popup itself also scroll-caps at a fixed height,
// styles.ts).
const MAX_SUGGESTIONS = 20;

// Case-insensitive substring match on a file's basename, ranked by where the
// match starts (an earlier match reads as more relevant, matching Obsidian's
// own suggester ordering) and alphabetically thereafter. An empty query (the
// instant after typing a bare `[[`) matches every file at index 0 -- the
// same "show something immediately" behavior Obsidian's own suggester has --
// since `"".indexOf("")` is `0` for every basename, no special-casing needed.
export function filterVaultFiles(files: VaultFileOption[], query: string): VaultFileOption[] {
  const needle = query.trim().toLowerCase();
  return files
    .map((file) => ({ file, index: file.basename.toLowerCase().indexOf(needle) }))
    .filter(({ index }) => index !== -1)
    .sort((a, b) => a.index - b.index || a.file.basename.localeCompare(b.file.basename))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ file }) => file);
}

// Splices a chosen file's basename into `value` in place of the in-progress
// query (`[queryStart, caret)`), completing the link. If the caret is
// already immediately followed by a closing "]]" -- CLIENT-184's
// auto-closing brackets produces exactly this by auto-pairing each "["
// individually (typing "[[" leaves "[[|]]"), and a user can also type
// `[[Foo]]` by hand with the caret left before the existing "]]" -- the
// existing pair is reused rather than doubled; otherwise a fresh "]]" is
// appended. Either way the returned caret lands immediately after the
// link's closing "]]".
export function applyWikilinkInsertion(
  value: string,
  queryStart: number,
  caret: number,
  chosenBasename: string,
): { value: string; caret: number } {
  const alreadyClosed = value.slice(caret, caret + 2) === "]]";
  const insertion = alreadyClosed ? chosenBasename : `${chosenBasename}]]`;
  const nextValue = value.slice(0, queryStart) + insertion + value.slice(caret);
  const nextCaret = queryStart + chosenBasename.length + 2;
  return { value: nextValue, caret: nextCaret };
}
