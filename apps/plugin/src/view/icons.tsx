import type { SourceType } from "@marble/types";

// CLIENT-117 (docs/client/Canvas.md, "Selection toolbars": Change Color "a
// button using a neutral, colorless icon (not a multi-colored palette
// glyph, which reads oddly against the rest of the icon set)"). The
// previous "◧" (U+25E7) Unicode glyph (CLIENT-100) was itself already a
// stand-in for a real icon -- this is the first actual SVG icon in the
// Card/Group/Edge selection toolbars, so it's factored out here once
// rather than duplicated inline across CardNode.tsx, GroupNode.tsx, and
// MarbleEdge.tsx, which all render the identical Change Color button.
// Stroke-based (`fill="none"`/`stroke="currentColor"`), matching the one
// other SVG icon control in the app (Composer.tsx's CLIENT-116 send
// arrow) -- the palette body is an outlined blob (never filled with an
// actual hue), and the three small paint-dot circles are filled but still
// `currentColor`, so the whole glyph stays single-color in both themes
// exactly like the doc calls for, while still reading as a palette rather
// than an abstract shape.
// Live-testing report 2026-09-07: a raw "x" text glyph (KnowledgePanel.tsx's
// remove-source button) doesn't sit visually centered in its own button box
// the way an SVG icon does -- glyph metrics vary per font/platform, so a
// button whose box is genuinely centered (verified via computed styles) can
// still read as "the x looks low" purely from where that font draws the
// character within its own em box. An SVG's viewBox is exact, so centering
// the box centers the glyph too, with no font-dependent guesswork.
export function CloseIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

// CHAT-018 (project-owner request: a per-message Copy button, the same
// convention "any normal AI chat UI" already has). Same stroke-based,
// single-color (`currentColor`) convention as every other icon in this
// file -- the standard "two overlapping rounded rectangles" copy glyph.
export function CopyIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

export function ChangeColorIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 3a9 9 0 1 0 8.94 10.11c-.1-.75-.75-1.11-1.5-1.11h-3.69a2.5 2.5 0 0 1 0-5h1.5a2.25 2.25 0 0 0 2.25-2.25c0-.4-.1-.78-.28-1.12A9 9 0 0 0 12 3Z" />
      <circle cx="7.5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="9" cy="16" r="1" fill="currentColor" stroke="none" />
      <circle cx="14" cy="16.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

// CLIENT-158 (architect review, 2026-07-24): CLIENT-117 replaced Change
// Color's Unicode stand-in with ChangeColorIcon above, but the flip button
// (still a raw "⇄" arrow glyph) was never migrated, leaving the toolbar
// visibly mixing one real icon with a placeholder. Same stroke-based,
// single-color treatment as every icon above.
//
// Flip keeps the same "swap" meaning the old ⇄ glyph conveyed (this side
// exchanges for the other), traced as two opposing single-headed arrows
// rather than a double-headed one, matching the chevron-based arrowhead
// style PanelToggleChevronIcon below already establishes for this icon set.
export function FlipCardIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 8h10" />
      <path d="M14 5l3 3-3 3" />
      <path d="M17 16H7" />
      <path d="M10 13l-3 3 3 3" />
    </svg>
  );
}

// CLIENT-226 (docs/client/Chat.md, "Composer"): a plain up-arrow, the
// button's own circular accent-colored fill (styles.ts's
// `.marble-composer__send`) supplies the "send" affordance's actual shape --
// this icon is intentionally just the glyph, same stroke-based single-color
// convention as every other icon in this file, so it reads correctly against
// the button's own background in both themes.
export function SendIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 19V5" />
      <path d="M5 12l7-7 7 7" />
    </svg>
  );
}

// CLIENT-139 (docs/client/Canvas.md, "Edges": the Line Style submenu "presents
// these four options as small visual glyphs that actually depict each line's
// shape ... rather than text labels"). Same stroke-based, single-color
// treatment as ChangeColorIcon above -- each icon traces the same anchor
// points (bottom-left to top-right, matching a real edge's two connection
// points) so only the routing between them differs, making the four glyphs
// directly comparable at a glance rather than four unrelated shapes.
export function LineStyleCurvedIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 18 C 12 18, 12 6, 20 6" />
    </svg>
  );
}

export function LineStyleStraightIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 18 L20 6" />
    </svg>
  );
}

export function LineStyleStepIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 18 L12 18 L12 6 L20 6" />
    </svg>
  );
}

export function LineStyleDashedIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeDasharray="4 3"
      aria-hidden="true"
    >
      <path d="M4 18 L20 6" />
    </svg>
  );
}

// CLIENT-144 (docs/client/Chat.md, "Layout": "Each panel's own collapse/
// expand toggle icon is a proper chevron/panel glyph from the app's
// existing icon set ... rather than a bare geometric triangle"). Live-
// testing report 2026-09-07 (project-owner reference): a bare chevron read
// as "just an arrow", not as a recognizable "this toggles a side panel"
// affordance -- lucide's own `panel-right` glyph (a rounded rectangle with
// a vertical divider marking off the panel's own section) is the icon most
// apps actually use for this action, so the caller no longer needs to
// rotate it per state (a divided rectangle looks identical under a 180deg
// rotation, unlike the chevron it replaces) -- AppLayout.tsx's own
// `--collapsed`/`--expanded` modifier classes stay in place for any future
// per-state visual difference, just without a rotation transform doing
// anything to this symmetric shape.
export function PanelToggleChevronIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
    </svg>
  );
}

// CLIENT-222 (live-testing report 2026-09-07, project-owner reference
// screenshot): a file-manager-style source list needs "a small colored
// file-type icon badge per row" -- Marble had no icon convention per
// `SourceType` (`@marble/types`) to reuse, so these are new, one per
// `SourceType` value ("TEXT" | "MARKDOWN" | "URL",
// `packages/types/src/source.ts`), each a visually distinct shape (not just
// a recolored duplicate) so the badge stays legible at a glance even
// without color. Same stroke-based, single-color (`currentColor`) treatment
// as every other icon in this file; `sourceTypeIcon` below is the one place
// that maps a `SourceType` to its icon, so KnowledgePanel.tsx never
// hardcodes the mapping itself.

/** Plain document + two body lines -- "TEXT" (Plain Text sources). */
function SourceTypeTextIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
      <path d="M14 2v6h6" />
      <path d="M8 13h8" />
      <path d="M8 17h8" />
    </svg>
  );
}

/** Open book -- "MARKDOWN" (Vault Notes and local `.md` files). */
function SourceTypeMarkdownIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z" />
    </svg>
  );
}

/** Chain link -- "URL" sources. */
function SourceTypeUrlIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 17H7a5 5 0 0 1 0-10h2" />
      <path d="M15 7h2a5 5 0 1 1 0 10h-2" />
      <path d="M8 12h8" />
    </svg>
  );
}

/** Maps a `SourceType` (`@marble/types`) to its Knowledge Panel row badge icon. */
export function sourceTypeIcon(type: SourceType): React.JSX.Element {
  switch (type) {
    case "MARKDOWN":
      return <SourceTypeMarkdownIcon />;
    case "URL":
      return <SourceTypeUrlIcon />;
    case "TEXT":
    default:
      return <SourceTypeTextIcon />;
  }
}
