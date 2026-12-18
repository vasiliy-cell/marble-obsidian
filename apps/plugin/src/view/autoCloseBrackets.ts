// CLIENT-184 (project-owner report 2026-08-03, live testing: typing an
// opening `(`/`[`/`{` inside a normal Obsidian note auto-inserts the
// matching close character and drops the caret between them -- standard
// editor auto-pairing, present in Obsidian's own CodeMirror-based editor via
// its "Auto pair brackets" setting; CardEditor's plain `<textarea>`
// (CardNode.tsx) has none of it). This is the pure, DOM-free half -- given a
// value/selection/pressed key, decides the resulting value + selection, if
// any -- same "pure module, wire it up separately" split
// wikilinkSuggest.ts/caretCoordinates.ts already established for CLIENT-183.
//
// Scope: only `(`/`[`/`{` and their closers, matching this task's own
// acceptance wording verbatim ("Typing (, [, or { ..."). The task's
// description also floats quote characters ("and possibly quote characters,
// matching whatever Obsidian's own core editor pairs by default") but
// doesn't list them in acceptance -- left out here rather than guessed at,
// since a quote is its own open *and* close character, which needs its own
// (not-yet-specified) rule for when typing one should pair versus when it
// should type literally. See progress.txt for this cycle's note on that.

export interface BracketPairResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

const OPEN_TO_CLOSE: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
const CLOSE_CHARS = new Set(Object.values(OPEN_TO_CLOSE));

// Decides what a keypress of `key` should do to `value` (current selection
// `[selectionStart, selectionEnd)`), or returns `null` when this module has
// no opinion -- i.e. every key that isn't one of the three open/close
// characters above, which the caller should let the textarea handle as
// normal. Three cases:
//
// 1. An open character (`(`/`[`/`{`) typed with an active (non-collapsed)
//    selection wraps that selection in the pair -- standard CodeMirror
//    `closeBrackets` behavior (the extension Obsidian's own editor is built
//    on), confirmed from CodeMirror's own documented behavior rather than
//    live-verified in a real Obsidian instance this cycle (progress.txt
//    flags this as an open thread for human confirmation, per CLAUDE.md
//    reserving live Obsidian testing for the separate integration-testing
//    phase). The wrapped text stays selected afterward, shifted by one
//    character each side, matching that same behavior.
// 2. An open character typed with a collapsed caret (no selection) inserts
//    the pair and places the caret between the two characters.
// 3. A close character (`)`/`]`/`}`) typed with a collapsed caret that
//    already sits immediately before that exact same close character moves
//    the caret past it instead of inserting a duplicate -- the standard
//    "type through" companion behavior.
export function computeBracketPairKeydown(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  key: string,
): BracketPairResult | null {
  const close = OPEN_TO_CLOSE[key];
  if (close !== undefined) {
    if (selectionStart !== selectionEnd) {
      const before = value.slice(0, selectionStart);
      const selected = value.slice(selectionStart, selectionEnd);
      const after = value.slice(selectionEnd);
      return {
        value: `${before}${key}${selected}${close}${after}`,
        selectionStart: selectionStart + 1,
        selectionEnd: selectionEnd + 1,
      };
    }
    const before = value.slice(0, selectionStart);
    const after = value.slice(selectionStart);
    const caret = selectionStart + 1;
    return { value: `${before}${key}${close}${after}`, selectionStart: caret, selectionEnd: caret };
  }

  if (CLOSE_CHARS.has(key) && selectionStart === selectionEnd && value[selectionStart] === key) {
    const caret = selectionStart + 1;
    return { value, selectionStart: caret, selectionEnd: caret };
  }

  return null;
}

// CLIENT-186: the companion to case 2 above -- Backspace with a collapsed
// caret sitting directly between an empty, adjacent pair (nothing typed
// inside it since it was auto-inserted, or otherwise; the check is purely
// positional, matching this task's acceptance) removes both characters
// together instead of leaving the dangling close character behind.
// Standard CodeMirror `closeBrackets` `deleteBracketPair` behavior. Returns
// `null` (let the textarea handle Backspace natively) for every other case:
// no selection collapse, caret not directly between a pair, or a
// non-empty/non-matching pair.
export function computeBracketPairBackspace(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): BracketPairResult | null {
  if (selectionStart !== selectionEnd) return null;
  if (selectionStart === 0) return null;
  const before = value[selectionStart - 1];
  const after = value[selectionStart];
  if (after === undefined || OPEN_TO_CLOSE[before] !== after) return null;
  const caret = selectionStart - 1;
  return {
    value: value.slice(0, caret) + value.slice(selectionStart + 1),
    selectionStart: caret,
    selectionEnd: caret,
  };
}
