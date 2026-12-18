// Assumed Card footprint + Group chrome, in canvas pixels
// (docs/client/Canvas.md, "Auto-layout (AI-generated cards)"). Every Card
// minted since CLIENT-049 carries its own real, independently variable
// `size` — this fixed footprint is now only a *fallback* for a Card with no
// `size` set (pre-CLIENT-049 data, or a brand-new streaming placeholder that
// hasn't been resized yet): state/actions.ts's group-membership/bounds math,
// view/camera.ts's focus framing, services/layoutEngine.ts's elkjs node
// sizing, and services/pendingCanvas.ts's temp-grid origin all route through
// `resolveCardFootprint` below so a resized Card's real size wins wherever
// one is available (CLIENT-056 — CLIENT-049 shipped real per-Card size but
// left every one of these still assuming the fixed default). Single source
// of truth so those call sites can't drift out of sync with each other.
export const ASSUMED_CARD_WIDTH = 240;
export const ASSUMED_CARD_HEIGHT = 120;

// Group container chrome: uniform padding on every side, used by
// state/actions.ts's `createManualGroup` (via `computeGroupBounds` below)
// and services/layoutEngine.ts (elkjs padding for a Group's own container)
// to size a Group's bounds consistently.
//
// Halved 40 -> 20 (project-owner decision 2026-09-10, live testing: member
// Cards should sit noticeably closer to the Group's own border than the
// prior padding read). Still uniform on every side -- this isn't the
// asymmetric top-heavy gap CLIENT-220/the GROUP_HEADER_HEIGHT removal below
// already fixed, just an across-the-board tightening of the one remaining
// (symmetric) padding value.
export const GROUP_PADDING = 20;
// Removed 2026-09-10 (live-testing report: a freshly-grouped selection
// showed a much bigger gap above its member Cards than on the other three
// sides, despite the project owner never touching its size): a
// `GROUP_HEADER_HEIGHT` constant used to add extra *interior* space at the
// top only, for a header band that used to render inside the Group's own
// border. CLIENT-220 (2026-09-09) moved the title to a pill floating above
// the border instead (GroupNode.tsx), so that reservation had been pure
// leftover dead space in `computeGroupBounds` below, `layoutEngine.ts`'s
// elkjs padding, and GroupNode.tsx's `GROUP_MIN_HEIGHT` resize floor ever
// since -- all three now use `GROUP_PADDING` uniformly on every side.

// Content-fit sizing for AI-generated Cards (docs/client/Canvas.md,
// "Auto-layout (AI-generated cards)", project-owner decision 2026-07-24: "A
// generated card's own footprint (size) is sized to fit its front/back
// content rather than always landing at the fixed assumed default... this
// applies to AI-generated cards only"). These tokens approximate
// view/styles.ts's actual rendered card body (`.marble-card-node__content`'s
// `line-height: 1.5`, `CardNode.tsx`'s content inset padding, and the
// side-label header band above it) closely enough to estimate a footprint
// without an actual DOM measurement — `estimateGeneratedCardSize` below is
// the only place that reads them.
//
// Live-testing report 2026-12-13: generated cards consistently came out a
// touch too short for their own content — the last line needed an internal
// scroll to read, never dramatically clipped, just enough to be annoying on
// almost every card. Root cause: `CONTENT_FONT_SIZE` assumed 14px, but
// nothing in `.marble-card-node__content`'s own CSS sets an explicit
// font-size (`CardNode.tsx`'s editor textarea even says so directly: `font:
// inherit`) — it inherits Obsidian's own workspace text size, which
// defaults to 16px, not 14px. That alone made every line-height and
// char-width estimate here read as ~12% smaller than what actually renders,
// compounding across a multi-line card into a real, visible shortfall.
// Corrected to the real default, plus a modest deliberate over-estimate
// (`CONTENT_CHAR_WIDTH`'s `0.6` ratio, up from a literal `0.55`) since this
// is still a monospace-ish approximation of a proportional font over mixed
// Cyrillic/Latin/punctuation content — erring toward "a hair roomier than
// necessary" is the safe direction (per the project owner: a little extra
// padding is fine, a clipped last line is not), while `MAX_CARD_WIDTH`/
// `MAX_CARD_HEIGHT` below still cap how far that can go for a genuinely
// long card (project owner, same report: must never grow to fill the whole
// viewport — overflow scrolls internally past the cap, same as before).
const CONTENT_FONT_SIZE = 16;
const CONTENT_LINE_HEIGHT = CONTENT_FONT_SIZE * 1.5;
const CONTENT_CHAR_WIDTH = CONTENT_FONT_SIZE * 0.6;
const CONTENT_PADDING_X = 32;
const CONTENT_PADDING_Y = 48;
// See `estimateSideFootprint`'s own comment: a flat extra-lines allowance,
// not folded into `CONTENT_LINE_HEIGHT` itself, so it reads as what it is
// (a safety margin on top of the per-line math) rather than a change to the
// line-height assumption.
const SAFETY_LINE_BUFFER = 1.5;

// The maximum footprint a content-fit Card can reach (docs/client/Canvas.md:
// "still respects a maximum footprint... so one long-winded card can't
// dominate the map... a card whose content would exceed that cap scrolls
// internally instead of growing past it"). A generous multiple of the fixed
// assumed default, not unbounded.
export const MAX_CARD_WIDTH = ASSUMED_CARD_WIDTH * 2;
export const MAX_CARD_HEIGHT = ASSUMED_CARD_HEIGHT * 3;

export interface GroupBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CardFootprint {
  width: number;
  height: number;
}

/**
 * A Card's real on-canvas footprint if it has one (CLIENT-049's `size`),
 * falling back to the fixed assumed footprint otherwise — e.g. a Card
 * minted before `size` existed, or a streaming placeholder not yet resized.
 * The one place every group-bounds/camera/layout call site should read a
 * Card's footprint from, so none of them can drift back to the fixed
 * default alone.
 */
export function resolveCardFootprint(size?: CardFootprint): CardFootprint {
  return { width: size?.width ?? ASSUMED_CARD_WIDTH, height: size?.height ?? ASSUMED_CARD_HEIGHT };
}

/**
 * A bounding box around a set of Card positions + footprints, used by
 * state/actions.ts's `createManualGroup` to seed a manually-created Group's
 * bounds from its selected members. Groups render from their own
 * independently stored `position`/`size` everywhere else (docs/client/
 * Canvas.md, "Groups have their own independent bounds"; CLIENT-050) — this
 * recompute-from-scratch formula only applies when a Group's bounds are
 * actually being (re)seeded from members, not on every render. Each
 * member's `size` is optional and falls back to the fixed assumed footprint
 * (`resolveCardFootprint`) — same as any other Card with no real size yet.
 * `null` when there are no member positions to bound (nothing to compute
 * from — e.g. an empty Group).
 */
export function computeGroupBounds(
  members: { x: number; y: number; size?: CardFootprint }[],
): GroupBounds | null {
  if (members.length === 0) return null;
  const xs = members.map((member) => member.x);
  const ys = members.map((member) => member.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...members.map((member) => member.x + resolveCardFootprint(member.size).width));
  const maxY = Math.max(...members.map((member) => member.y + resolveCardFootprint(member.size).height));
  return {
    x: minX - GROUP_PADDING,
    y: minY - GROUP_PADDING,
    width: maxX - minX + GROUP_PADDING * 2,
    height: maxY - minY + GROUP_PADDING * 2,
  };
}

/** One side's (front's or back's) own footprint estimate: width grows with
 * its longest line (up to the max), then height is however many lines that
 * width actually wraps the whole text into (up to the max) — never below
 * the fixed assumed default, so short content still reads as "the same size
 * as before." */
function estimateSideFootprint(text: string): CardFootprint {
  const trimmed = text.trim();
  if (trimmed.length === 0) return { width: ASSUMED_CARD_WIDTH, height: ASSUMED_CARD_HEIGHT };

  const lines = trimmed.split(/\r?\n/);
  const longestLine = Math.max(...lines.map((line) => line.length));

  const width = Math.min(
    Math.max(ASSUMED_CARD_WIDTH, CONTENT_PADDING_X + longestLine * CONTENT_CHAR_WIDTH),
    MAX_CARD_WIDTH,
  );
  const charsPerLine = Math.max(1, Math.floor((width - CONTENT_PADDING_X) / CONTENT_CHAR_WIDTH));
  const wrappedLines = lines.reduce((total, line) => total + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);

  // Live-testing report 2026-12-13, round two: even after correcting
  // CONTENT_FONT_SIZE (14 -> 16, see that constant's own comment), generated
  // cards still came out "one line, maybe one and a half" short -- a
  // char-count-based wrap estimate over a genuinely proportional font (and,
  // in this project's primary working language, Cyrillic, whose glyphs
  // render wider on average than the Latin alphabet the 0.6 ratio was
  // tuned against) is inherently an approximation, not a measurement, and
  // the project owner's own direction is explicit: err roomier, never
  // tighter. `SAFETY_LINE_BUFFER` adds exactly the reported shortfall as a
  // flat extra allowance on top of the estimate, same reasoning as the
  // width ratio's own deliberate rounding-up.
  const height = Math.min(
    Math.max(ASSUMED_CARD_HEIGHT, CONTENT_PADDING_Y + (wrappedLines + SAFETY_LINE_BUFFER) * CONTENT_LINE_HEIGHT),
    MAX_CARD_HEIGHT,
  );

  return { width, height };
}

/**
 * A newly generated Card's content-fit footprint (docs/client/Canvas.md,
 * "Auto-layout (AI-generated cards)") — used by services/pendingCanvas.ts's
 * `applyCreateCard`, the one place a `create_card` tool call (AI-generated
 * Cards only; `state/actions.ts`'s `createManualCard` never calls this)
 * first gives a Card a real `size`. Sized to fit whichever of `front`/`back`
 * needs more room, since the Card keeps one footprint across a flip
 * (`resolveCardFootprint` above still wins for any Card this doesn't apply
 * to, e.g. one predating this decision). Never smaller than the fixed
 * assumed default and never larger than `MAX_CARD_WIDTH`/`MAX_CARD_HEIGHT`.
 */
export function estimateGeneratedCardSize(front: string, back: string): CardFootprint {
  const frontFootprint = estimateSideFootprint(front);
  const backFootprint = estimateSideFootprint(back);
  return {
    width: Math.max(frontFootprint.width, backFootprint.width),
    height: Math.max(frontFootprint.height, backFootprint.height),
  };
}
