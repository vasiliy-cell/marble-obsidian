// The custom Card node (docs/client/Canvas.md, "Node rendering": "Every Card
// is a custom React component... The component decides everything visual").
// Renders the card's current side as Markdown at its Canvas position, plus
// the Reading/Selected/Editing interaction states (docs/data-model/Card.md)
// — `selected` is React Flow's built-in per-node flag (driven by
// Application State's selection, see canvasAdapter.ts), `data.editing` is
// Marble's own. Click/double-click are wired in Canvas.tsx (owns
// interaction -> store actions), not here, so this component stays
// presentation-only apart from the floating toolbar (CLIENT-010) and the
// inline editor (CLIENT-011) below, both of which need store access.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Handle,
  NodeResizer,
  Position,
  useUpdateNodeInternals,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import type { Card } from "@marble/types";
import { ASSUMED_CARD_WIDTH, ASSUMED_CARD_HEIGHT } from "@marble/shared";
import {
  useAppState,
  useAppStore,
  useOptionalAppState,
  useOptionalAppStore,
  useOptionalObsidian,
} from "../state/context.js";
import {
  addContextPillForSelection,
  setCardReviewEnabled,
  setCardColor,
  setCardSideMarkdown,
  setCardTitle,
  exitCardEditMode,
  enterCardTitleEditMode,
  exitCardTitleEditMode,
  deleteCard,
  resizeCard,
  selectText,
} from "../state/actions.js";
import { computeCardToolbarAnchor } from "./canvasAdapter.js";
import { ObsidianMarkdown } from "./ObsidianMarkdown.js";
import {
  createEmbeddedMarkdownEditor,
  isEmbeddedMarkdownEditorAvailable,
  type EmbeddedMarkdownEditorHandle,
} from "./embeddedMarkdownEditor.js";
import type { App } from "obsidian";
import { resizeFrameFromParams } from "./resizeFrame.js";
import {
  applyWikilinkInsertion,
  detectWikilinkQuery,
  filterVaultFiles,
  type VaultFileOption,
} from "./wikilinkSuggest.js";
import { computeBracketPairBackspace, computeBracketPairKeydown } from "./autoCloseBrackets.js";
import { extractPastedImageFile, savePastedImageAttachment } from "./pasteImageAttachment.js";
import { computeFixedScreenPosition, getCaretCoordinates } from "./caretCoordinates.js";
import { WikilinkSuggestPopup } from "./WikilinkSuggestPopup.js";
import { ColorPresetSwatches, SelectionToolbar, ToolbarSubmenu } from "./SelectionToolbar.js";
import { useSelectionToolbarPortalNode } from "./SelectionToolbarPortal.js";
import { ReviewGradeMenu } from "./ReviewGradeMenu.js";
import { ChangeColorIcon, FlipCardIcon } from "./icons.js";
import { FLIP_DURATION_MS } from "./flipConstants.js";

// CLIENT-086 (docs/client/Canvas.md, "Selection toolbars": Change Color's
// submenu offers "a handful of ready-made color presets (five is a
// reasonable starting set) for quickly matching cards, plus the existing
// full color picker for anything else"). The preset swatches themselves are
// CLIENT-157's shared `ColorPresetSwatches` (SelectionToolbar.tsx), used
// below.
// CLIENT-084's own "outer floating container" radius token (styles.ts). A
// named constant (rather than the literal "12px" repeated at each use site)
// so the card's own corner radius and the CLIENT-113 side-label nesting math
// below can never drift out of sync with each other.
const CARD_BORDER_RADIUS = 12;

// CLIENT-227 (docs/client/Canvas.md, "Card flip" -- live-testing report
// 2026-09-08: "the flip button currently floats outside/at the edge of the
// card", project owner wants it "inside the card's own bounds while still
// not covering/obstructing the card's actual content"): moved from CLIENT-
// 137's original just-outside-the-left-edge placement to inside the card,
// inset by `FLIP_BUTTON_GAP` from both edges. First tried the bottom-right
// corner; project owner asked it moved back up near the title instead
// (live-testing report 2026-09-11), so it now anchors top-left -- the side
// label strip below (CLIENT-113) centers its own text rather than left-
// aligning it specifically so the two don't collide there. Stays clear of a
// selected card's own NodeResizer corner handle (a small circle centered ON
// the border, `styles.ts`'s own CLIENT-231 comment) either way -- the inset
// keeps this button's own circle a few pixels further in than that handle
// ever reaches. Named constants (rather than the literal pixel values
// repeated below) so the button's own size and its gap from the card's
// edges can never drift out of sync.
const FLIP_BUTTON_SIZE = 24;
const FLIP_BUTTON_GAP = 8;

// CLIENT-165 (docs/client/Canvas.md, "Card flip", project-owner decision
// 2026-08-02, superseding CLIENT-134's 2D crossfade): must match the
// `.marble-card-node__flipper--animating` transition's own duration
// (styles.ts) -- this is how long `isFlipping` (below) stays true after a
// flip is triggered, which is exactly how long the `perspective`/
// `transform-style: preserve-3d` compositing cost the doc says must be
// "scoped to the single flipping card's own frame for the animation's
// duration only" actually gets applied for. Imported from flipConstants.ts
// (CLIENT-174) rather than declared here, so styles.ts's own CSS transition
// duration can never drift out of sync with this value.

// CLIENT-179 (docs/client/Canvas.md, "Card flip", project-owner decision
// 2026-08-03, reversing CLIENT-145's 2026-07-24 opposite call): the
// side-label strip is baked into each of the card's two faces (below) so it
// turns with the genuine 3D rotation, same as everything else painted on a
// face -- CLIENT-145 had instead pulled it out to live outside the
// (then-2D-crossfading) body, which the 3D flip since inherited even after
// the technique changed, and it read as "the label doesn't flip, it just
// swaps position" once CLIENT-176 made the rotation's own foreshortening
// real. Named constants (rather than repeating "16px"/"4px") so the label's
// own size stays in sync between this file and CLIENT-113's own nesting math
// (its top-corner radius, computed alongside `CARD_BORDER_RADIUS` above).
const SIDE_LABEL_HEIGHT = 16;
const SIDE_LABEL_MARGIN_BOTTOM = 4;

export type CardFlowNode = Node<
  {
    card: Card;
    editing: boolean;
    editingTitle: boolean;
    locked: boolean;
    pending: boolean;
    // CLIENT-085: invoked (alongside pinning this Card as a Context Pill,
    // below) once the toolbar's Ask AI action is clicked -- lets AppLayout
    // expand its own locally-owned collapsed Chat panel state without this
    // node/CardToolbar needing to own or duplicate it (same "onInvoke"
    // callback shape AskAiTrigger.tsx already uses). Optional: canvasAdapter
    // .ts's `cardsToFlowNodes` only sets this when its own caller (Canvas.tsx)
    // supplies one -- CardToolbar's Ask AI button still always renders and
    // still always pins the Context Pill without it, just without also
    // expanding the panel.
    onAskAi?: () => void;
    // CLIENT-118 (docs/client/Canvas.md, "A multi-card selection ... gets the
    // same kind of floating toolbar ... offering the Group action" -- ONE
    // toolbar for the whole selection, not one per card). Canvas.tsx sets
    // React Flow's own `selected` flag true on every card in the ad hoc
    // multi-select batch (`multiSelectedCardIds`) so each still renders its
    // usual Selected-state highlight border, but stamps this flag alongside
    // it so CardToolbar itself (this card's own full Ask AI/Review/Default
    // Side/Change Color/Delete menu) only renders for the single Local
    // Context selection -- the one case `selected` is true without this flag
    // -- rather than once per card swept into a 2+ card selection.
    multiSelected?: boolean;
  },
  "card"
>;

// CLIENT-076 (docs/client/Canvas.md, "Reading": "dropping the cursor at the
// position on the rendered content that was actually double-clicked"). The
// rendered content is native Markdown output (CLIENT-189, ObsidianMarkdown.tsx);
// the editor underneath is the raw Markdown source, so a double-click's pixel
// coordinates can't be mapped onto a source offset exactly wherever
// formatting (bold/italic/links/math) makes rendered text shorter than its
// source — an exact mapping would need a real source map threaded through
// `MarkdownRenderer.render()` itself. Instead this takes the rendered-text
// offset the click landed on (via `caretRangeFromPoint`, a real Chromium/
// Electron API — Obsidian always runs on Electron) and re-projects it
// proportionally onto the raw source by
// length ratio. For plain or lightly-formatted text (the common case for a
// flashcard's front/back) rendered length tracks source length closely
// enough that this lands at essentially the right character; for heavily
// marked-up text it's only approximate, which the doc explicitly allows.
// Always falls back to end-of-text (`rawLength`) if the browser lacks
// `caretRangeFromPoint` or the click didn't resolve to a text position at
// all — the same safe default CLIENT-067 already established.
export function computeClickedSourceOffset(
  contentEl: HTMLElement,
  clientX: number,
  clientY: number,
  rawLength: number,
): number {
  const doc = contentEl.ownerDocument;
  const caretRangeFromPoint = (
    doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }
  ).caretRangeFromPoint;
  if (!caretRangeFromPoint) return rawLength;
  const clicked = caretRangeFromPoint.call(doc, clientX, clientY);
  if (!clicked || !contentEl.contains(clicked.startContainer)) return rawLength;

  const renderedLength = contentEl.textContent?.length ?? 0;
  if (renderedLength === 0) return rawLength;

  const preClickRange = doc.createRange();
  preClickRange.selectNodeContents(contentEl);
  preClickRange.setEnd(clicked.startContainer, clicked.startOffset);
  const renderedOffset = preClickRange.toString().length;

  const ratio = renderedOffset / renderedLength;
  return Math.round(ratio * rawLength);
}

// Selected-state floating toolbar (docs/client/Canvas.md: "Selected —
// floating toolbar above the card. MVP actions, left to right: Ask AI,
// Enable/Disable Review, Change Color, Delete."). `locked` disables every
// control (docs/client/Canvas.md, "Editing lock during generation":
// "card/edge/group editing is locked... cannot mutate the Canvas") —
// Canvas.tsx already keeps a locked Card out of edit mode, but the
// toolbar's Enable/Disable Review and Change Color actions are reachable
// straight from Selected, not Editing, so they need their own guard.
//
// CLIENT-085: the background/blur/pill layout, propagation-stopping, the
// `nodrag` class, and the zoom-inverse scale (see `SelectionToolbar`'s own
// comment — CLIENT-079's own nodrag reasoning still applies unchanged by
// this migration) now all live in the shared `SelectionToolbar` shell —
// this component only supplies its own card-specific buttons as children,
// plus Ask AI as the shell's dedicated leftmost slot. Ask AI always renders
// here (docs/client/Canvas.md, "Selection toolbars": "Ask AI ... is always
// the first ... action in the menu, for whichever object is selected") —
// pinning the Context Pill (`addContextPillForSelection`, the same action
// AskAiTrigger.tsx's own click handler already uses) and, when Canvas.tsx
// has wired one through, expanding AppLayout's collapsed Chat panel too.
//
// CLIENT-233 (project-owner decision 2026-09-08, reiterated live
// 2026-09-10): the Default Side (Front/Back) toggle is removed from this
// toolbar entirely — the underlying `Card.defaultSide` field stays (Review
// Mode still reads it to decide which side to reveal, CardNode.tsx's own
// `reviewSide` computation below), it's just no longer user-settable from
// the UI. `setCardDefaultSide` (state/actions.ts) is removed too since this
// was its only caller.
//
// The plain `<input type="color">` swatch is behind a "Change Color" icon
// button's own submenu, which adds the 5 ready-made presets ahead of that
// same full picker. `openSubmenu` used to also track the now-removed
// Default Side submenu; a single boolean is enough now that Change Color is
// the only submenu this toolbar ever opens.
function CardToolbar({
  card,
  locked,
  onAskAi,
}: {
  card: Card;
  locked: boolean;
  onAskAi?: () => void;
}): React.JSX.Element {
  const store = useAppStore();
  const viewport = useAppState((state) => state.viewport);
  const [colorSubmenuOpen, setColorSubmenuOpen] = useState(false);

  return (
    <SelectionToolbar
      className="marble-card-node__toolbar"
      anchor={computeCardToolbarAnchor(card, viewport)}
      onAskAi={() => {
        addContextPillForSelection(store);
        onAskAi?.();
      }}
    >
      <button
        type="button"
        className="marble-button marble-card-node__toolbar-review"
        aria-pressed={card.reviewEnabled}
        disabled={locked}
        onClick={() => setCardReviewEnabled(store, card.id, !card.reviewEnabled)}
      >
        {card.reviewEnabled ? "Disable Review" : "Enable Review"}
      </button>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-button marble-card-node__toolbar-color-toggle"
          aria-label="Change color"
          aria-expanded={colorSubmenuOpen}
          disabled={locked}
          onClick={() => setColorSubmenuOpen((open) => !open)}
        >
          {/* CLIENT-117: a real monochrome SVG icon (icons.tsx) in place of
              CLIENT-100's "◧" Unicode stand-in -- see icons.tsx's own
              comment. */}
          <ChangeColorIcon />
        </button>
        {colorSubmenuOpen && (
          <ToolbarSubmenu>
            <ColorPresetSwatches
              locked={locked}
              onSelect={(preset) => {
                setCardColor(store, card.id, preset);
                setColorSubmenuOpen(false);
              }}
            />
            <input
              type="color"
              className="marble-card-node__toolbar-color"
              aria-label="Custom color"
              value={card.color ?? "#ffffff"}
              disabled={locked}
              onChange={(event) => setCardColor(store, card.id, event.target.value)}
            />
          </ToolbarSubmenu>
        )}
      </div>
      <button
        type="button"
        className="marble-button marble-button--destructive marble-card-node__toolbar-delete"
        disabled={locked}
        onClick={() => deleteCard(store, card.id)}
      >
        Delete
      </button>
    </SelectionToolbar>
  );
}

// Inline Markdown editor (docs/client/Canvas.md: "Editing — inline Markdown
// editing directly on the card; leaving the editor returns to Reading. There
// is no separate editor window."). Thin dispatcher between the two actual
// editor components below: `LivePreviewCardEditor` (CLIENT-199, native Live
// Preview via CLIENT-198's `embeddedMarkdownEditor`) and
// `FallbackCardEditorTextarea` (the original, unmodified-in-behavior plain
// textarea -- the permanent safety net). Deciding which to render happens
// *before* either ever mounts (below) rather than mounting one and swapping
// to the other after an effect settles -- each is its own component, so
// whichever one actually renders gets a genuine, one-time first mount of its
// own, and its own mount-time setup (cursor placement, etc.) only ever needs
// to run once, the same assumption `FallbackCardEditorTextarea`'s long-
// standing CLIENT-076 mount effect already made before this task.
function CardEditor({
  card,
  side,
  locked,
  cursorOffset,
  clickPoint,
}: {
  card: Card;
  side: "front" | "back";
  locked: boolean;
  // CLIENT-076: raw-Markdown-source character offset the double-click that
  // opened this editor landed on (see `computeClickedSourceOffset` below),
  // or `null` when no click position is known (e.g. a future non-pointer
  // entry into Editing) — falls back to end-of-text in that case only.
  // Used by the fallback textarea path only; the live-preview path
  // (CLIENT-199) uses `clickPoint` instead.
  cursorOffset: number | null;
  // CLIENT-199: the same double-click's raw viewport coordinates, or `null`
  // under the same conditions as `cursorOffset` above -- the live-preview
  // path maps these onto a document position via `EditorView.posAtCoords`
  // (through the embedded editor handle's own `posAtCoords`), superseding
  // `cursorOffset`'s proportional mapping there only.
  clickPoint: { x: number; y: number } | null;
}): React.JSX.Element {
  const obsidian = useOptionalObsidian();
  // Decided once, up front: `isEmbeddedMarkdownEditorAvailable` needs no
  // real target container (unlike `createEmbeddedMarkdownEditor` itself,
  // used by `LivePreviewCardEditor` below) and is backed by the same
  // plugin-load cache, so this lazy initializer costs nothing beyond the
  // very first call, ever, across every card any user ever edits.
  const [canAttemptEmbedded] = useState(() => (obsidian ? isEmbeddedMarkdownEditorAvailable(obsidian.app) : false));
  // Rare escape hatch: `isEmbeddedMarkdownEditorAvailable` above only checks
  // that the internal editor's *constructor* resolves -- a genuine
  // instantiation failure (an internal shape mismatch that only surfaces
  // once a real container/value are involved) can still make
  // `createEmbeddedMarkdownEditor` return `null` inside `LivePreviewCardEditor`
  // below. `onUnavailable` flips this so the very next render mounts a fresh
  // `FallbackCardEditorTextarea` instead -- a genuine first mount, so its own
  // cursor-placement effect still fires correctly, same reasoning as this
  // component's own up-front decision above.
  const [forceFallback, setForceFallback] = useState(false);

  if (obsidian && canAttemptEmbedded && !forceFallback) {
    return (
      <LivePreviewCardEditor
        app={obsidian.app}
        getFile={obsidian.getFile}
        card={card}
        side={side}
        locked={locked}
        cursorOffset={cursorOffset}
        clickPoint={clickPoint}
        onUnavailable={() => setForceFallback(true)}
      />
    );
  }

  return <FallbackCardEditorTextarea card={card} side={side} locked={locked} cursorOffset={cursorOffset} />;
}

// CLIENT-199 (docs/client/Client.md's Markdown table; docs/client/Canvas.md
// "Editing": native Live Preview via CLIENT-198's `embeddedMarkdownEditor`).
// Bespoke wikilink popup / autoCloseBrackets / caretCoordinates
// (`FallbackCardEditorTextarea`, below) are all bypassed here -- the internal
// Live Preview editor already gives real Obsidian suggest/auto-pairing for
// free; retro-fitting the bespoke versions on top would just be two
// competing implementations of the same thing.
function LivePreviewCardEditor({
  app,
  getFile,
  card,
  side,
  locked,
  cursorOffset,
  clickPoint,
  onUnavailable,
}: {
  app: App;
  // CLIENT-204: the currently open `.relief` file's vault path, if any --
  // used as `sourcePath` for `savePastedImageAttachment` below, the same
  // way Obsidian's own attachment-folder setting would use it. A getter
  // for the same reason `ObsidianEnv.getFile` (state/context.tsx) already
  // is one: the open file can change without this editor remounting.
  getFile: () => { path: string } | null;
  card: Card;
  side: "front" | "back";
  locked: boolean;
  cursorOffset: number | null;
  clickPoint: { x: number; y: number } | null;
  onUnavailable: () => void;
}): React.JSX.Element {
  const store = useAppStore();
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();
  const currentValue = side === "front" ? card.front : card.back;
  const lastEmittedValueRef = useRef(currentValue);

  // CLIENT-182's own "uncontrolled during local edits" rule (below,
  // `FallbackCardEditorTextarea`) doesn't literally apply here -- this editor
  // owns no React-controlled DOM value at all, the internal Live Preview
  // editor's own CodeMirror instance does -- but the same *shape* of guard
  // still matters: `locked` is read via a ref (kept fresh every render)
  // rather than closed over at mount, so a `locked` transition while this
  // exact editor instance happens to still be mounted doesn't leave a stale
  // guard in the `onChange` closure below -- belt-and-suspenders only, same
  // as the fallback textarea's own `if (locked) return`: Canvas.tsx already
  // keeps a locked Card out of edit mode in the first place, and
  // `startPendingGeneration` (state/actions.ts) exits any edit already in
  // progress the instant a generation starts.
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  const embedHostRef = useRef<HTMLDivElement | null>(null);
  const embedHandleRef = useRef<EmbeddedMarkdownEditorHandle | null>(null);

  useLayoutEffect(() => {
    if (!embedHostRef.current) {
      onUnavailable();
      return undefined;
    }
    const handle = createEmbeddedMarkdownEditor(app, embedHostRef.current, {
      value: currentValue,
      onChange: (value) => {
        lastEmittedValueRef.current = value;
        if (lockedRef.current) return;
        setCardSideMarkdown(store, card.id, side, value);
      },
      // Leaving the editor returns to Reading (Canvas.md), same rule as the
      // fallback textarea -- both blur and the internal editor's own Escape
      // handling exit edit mode outright.
      onBlur: () => exitCardEditMode(store),
      onEscape: () => exitCardEditMode(store),
    });
    embedHandleRef.current = handle;
    if (!handle) {
      onUnavailable();
      return undefined;
    }
    // CLIENT-076/CLIENT-199: drop the cursor at the double-click's actual
    // position -- `posAtCoords` (a real `EditorView.posAtCoords` lookup)
    // supersedes `cursorOffset`'s proportional rendered-text mapping here,
    // falling back to it (then to end-of-text) only if the coordinates are
    // unknown or don't resolve to a document position.
    const posFromClick = clickPoint ? handle.posAtCoords(clickPoint.x, clickPoint.y) : null;
    const offset = posFromClick ?? cursorOffset;
    const clamped = offset === null ? currentValue.length : Math.max(0, Math.min(offset, currentValue.length));
    handle.focusAt(clamped);
    return () => {
      handle.destroy();
      embedHandleRef.current = null;
    };
    // Mount only, deliberately -- this editor instance lives for exactly one
    // Editing session, same "no ongoing restoration needed" reasoning as the
    // fallback textarea's own CLIENT-076 mount effect.
  }, []);

  // CLIENT-204 (docs/client/Canvas.md, "Editing": image paste, live-preview
  // path). A real, capture-phase `addEventListener` directly on the host
  // div -- not a React `onPaste` prop -- so this runs and can
  // `stopPropagation()` *before* the internal Live Preview editor's own
  // native paste handling (attached directly to its own descendant DOM
  // node via `addEventListener`, same reasoning CLIENT-079's own
  // `nodrag`/d3-drag comment above already established for why a
  // React-level handler can't reliably preempt a sibling native listener
  // deeper in the tree) ever sees a paste that turns out to carry an
  // image. A non-image paste is left completely alone -- never
  // `preventDefault`ed -- so it still reaches the internal editor's own
  // native paste handling unchanged.
  useLayoutEffect(() => {
    const hostEl = embedHostRef.current;
    if (!hostEl) return undefined;
    function handlePaste(event: ClipboardEvent): void {
      if (lockedRef.current) return;
      const imageFile = extractPastedImageFile(event.clipboardData);
      if (!imageFile) return;
      event.preventDefault();
      event.stopPropagation();
      void savePastedImageAttachment(app, getFile()?.path ?? "", imageFile).then((embed) => {
        if (!embed) return;
        embedHandleRef.current?.insertAtCursor(embed);
      });
    }
    hostEl.addEventListener("paste", handlePaste, true);
    return () => hostEl.removeEventListener("paste", handlePaste, true);
  }, [app, getFile]);

  // CLIENT-182: same "only sync a genuinely external change" rule as the
  // fallback textarea's own layout effect, now against the embedded editor's
  // handle instead of a DOM `.value` -- `setValue` is never called for this
  // editor's own local typing, only when the store's `currentValue` diverges
  // from what this exact editor last emitted (undo, e.g.).
  useLayoutEffect(() => {
    const handle = embedHandleRef.current;
    if (!handle || currentValue === lastEmittedValueRef.current) return;
    handle.setValue(currentValue);
    lastEmittedValueRef.current = currentValue;
  }, [currentValue]);

  return (
    <div
      ref={embedHostRef}
      // CLIENT-079/CLIENT-199: identical `nodrag nowheel` reasoning as the
      // fallback textarea below -- a drag-select or scroll gesture inside the
      // live-preview editor must never also drag the card or pan the Canvas.
      className="marble-card-node__editor nodrag nowheel"
      aria-label={`Edit card ${side}`}
      style={{
        flex: "1 1 auto",
        width: "100%",
        minWidth: 0,
        minHeight: 0,
        boxSizing: "border-box",
        overflowY: "auto",
        // Live-testing report 2026-09-07: this embed-based editor never
        // got CLIENT-084's own 5px content inset (the fallback textarea
        // below and the reading-mode content div both already have it) --
        // typed text sat flush against the card's own left edge while
        // editing, an inconsistent inset between Reading and Editing.
        padding: "10px",
      }}
      onClick={stop}
      onDoubleClick={stop}
      onMouseDown={stop}
    />
  );
}

// Fallback inline Markdown editor -- a separate component (like CardToolbar
// above) so `useAppStore` is only called while actually editing — CardNode
// itself renders in contexts with no store (e.g. edge-rendering tests using
// raw React Flow), and `data.editing` is false there. Renders whenever the
// live-preview path above isn't usable -- no Obsidian environment, no
// internal Live Preview editor resolvable, or a genuine instantiation
// failure -- the permanent safety net CLIENT-198/199 both promise.
function FallbackCardEditorTextarea({
  card,
  side,
  locked,
  cursorOffset,
}: {
  card: Card;
  side: "front" | "back";
  locked: boolean;
  // CLIENT-076: raw-Markdown-source character offset the double-click that
  // opened this editor landed on (see `computeClickedSourceOffset` below),
  // or `null` when no click position is known (e.g. a future non-pointer
  // entry into Editing) — falls back to end-of-text in that case only.
  cursorOffset: number | null;
}): React.JSX.Element {
  const store = useAppStore();
  // CLIENT-183: vault file lookup for the suggest popup below needs a real
  // Obsidian `app` -- `useOptionalObsidian` (not `useObsidian`) for the same
  // reason `CardNode` above uses it: this component still has to render in
  // the store-less/provider-less test fixtures other tests in this file
  // rely on. No `obsidian` in scope simply means the popup never triggers
  // (`updateWikilinkSuggest` below no-ops), matching how CLIENT-173/181's
  // own Obsidian-dependent features degrade in the same fixtures.
  const obsidian = useOptionalObsidian();
  // CLIENT-185: the wikilink suggest popup below portals into this same node
  // and renders `position: absolute` -- its `top`/`left` need to be relative
  // to this node's own on-screen rect, not the true viewport (see
  // caretCoordinates.ts's own comment for why `position: fixed` couldn't be
  // trusted to mean "viewport" inside Obsidian's `contain: strict` panes).
  const wikilinkPortalNode = useSelectionToolbarPortalNode();
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const currentValue = side === "front" ? card.front : card.back;

  // CLIENT-182 (project-owner reports 2026-08-03, live testing: macOS
  // dictation garbled text repeatedly across two prior fix attempts on this
  // same textarea -- CLIENT-078/177/180 all tried to patch a *controlled*
  // textarea's own native "reset the caret to the end on every programmatic
  // `.value =` assignment" behavior after the fact, each time narrowing
  // which commits the restore should apply to (every commit, then only
  // non-composing commits, then only single-character commits). Each
  // narrowing fixed its own specific reproduction but not the underlying
  // problem: a controlled `value` prop round-trips *every* local edit
  // through the store and back into this same DOM node, and each of those
  // round-trips is one more opportunity for whatever native mechanism is
  // actually inserting the text (a keystroke, dictation's own multi-step
  // replace, paste, spellcheck) to have its in-progress state disturbed by
  // React reasserting some value/selection mid-edit -- no matter how
  // precisely that reassertion is scoped.
  //
  // The actual fix is architectural: this textarea is no longer a
  // controlled input at all (no `value` prop, `defaultValue` below instead)
  // -- its own `.value` is authoritative during a local edit, so whatever
  // native mechanism is live-editing it is never fought by a re-render
  // reasserting some other value/selection mid-edit, regardless of whether
  // that edit is one character or many, regardless of whether composition
  // events fire for it. `lastEmittedValueRef` is what keeps this correct
  // for a genuinely *external* change (undo, a remote AI edit in the
  // unlikely case this field is still mounted for one) -- it's this
  // component's own last self-reported value, updated synchronously in
  // `onChange` below, before the store round-trip that produces the next
  // `currentValue` prop even begins. The effect right after it only ever
  // forces the DOM back in sync when `currentValue` (from the store)
  // doesn't match what this exact textarea itself last emitted -- i.e. only
  // for a change that didn't originate from this textarea's own typing, at
  // which point restoring the caret to *some* value (`currentValue`'s own
  // length, since there's no more specific position to recover) is the
  // right call anyway. A local edit -- typing, dictation, paste, whatever
  // -- never sees this branch taken at all.
  const lastEmittedValueRef = useRef(currentValue);
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el || currentValue === lastEmittedValueRef.current) return;
    el.value = currentValue;
    lastEmittedValueRef.current = currentValue;
    el.setSelectionRange(currentValue.length, currentValue.length);
  }, [currentValue]);

  // CLIENT-076 (docs/client/Canvas.md, "Reading": "dropping the cursor at
  // the position ... actually double-clicked"): a genuine one-time mount
  // effect is sufficient now -- CLIENT-078's whole reason for *not* trusting
  // a plain mount effect (a controlled value re-render yanking the caret
  // back on every subsequent keystroke) no longer applies once this
  // textarea isn't controlled any more (above); ordinary typing/dictation
  // needs no ongoing restoration at all, since nothing here ever touches
  // `.value`/selection again unless `currentValue` diverges from this
  // component's own last-emitted value.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const pos = cursorOffset === null ? el.value.length : Math.max(0, Math.min(cursorOffset, el.value.length));
    el.focus();
    el.setSelectionRange(pos, pos);
    // Mount only, deliberately -- see the comment above.
  }, []);

  // CLIENT-183 (docs/client/Canvas.md ref via this task's own refs list;
  // project-owner report 2026-08-03): live-filtered `[[` suggest popup.
  // `null` means "not showing" -- `options`/`highlighted`/`position` are
  // only ever populated together, from `updateWikilinkSuggest` below, the
  // single place that (re)derives this whole slice of state from the
  // textarea's own current value/caret.
  const [wikilinkSuggest, setWikilinkSuggest] = useState<{
    start: number;
    options: VaultFileOption[];
    highlighted: number;
    position: { top: number; left: number };
  } | null>(null);

  function closeWikilinkSuggest(): void {
    setWikilinkSuggest(null);
  }

  // CLIENT-185: the popup's screen position is only ever valid for the
  // Canvas pan/zoom it was computed under (`computeFixedScreenPosition`
  // below folds the ambient zoom into the caret offset, but not a *live*
  // subscription to it -- the popup doesn't re-derive on every render).
  // Panning/zooming the Canvas while it's open must not leave it stranded
  // over whatever the caret's old screen position used to be; closing
  // outright (rather than re-deriving `getBoundingClientRect`/caret
  // coordinates on every pan/zoom frame) matches Obsidian's own native
  // suggester, which likewise never tracks a scrolling editor's suggestion
  // popup mid-scroll. `isFirstRender` skips the mount run so a Canvas that
  // merely loads at a non-1 zoom/pan doesn't spuriously "close" a popup
  // that was never open.
  const isFirstViewportEffectRun = useRef(true);
  const viewportZoom = useAppState((state) => state.viewport.zoom);
  const viewportPanX = useAppState((state) => state.viewport.pan.x);
  const viewportPanY = useAppState((state) => state.viewport.pan.y);
  useEffect(() => {
    if (isFirstViewportEffectRun.current) {
      isFirstViewportEffectRun.current = false;
      return;
    }
    closeWikilinkSuggest();
  }, [viewportZoom, viewportPanX, viewportPanY]);

  // Re-derives the popup's entire state from the textarea's own current
  // `.value`/`selectionStart` -- called after anything that can move the
  // caret or change the text (onChange/onSelect below; React's onSelect
  // already fires for a plain caret move too, per the existing comment on
  // the textarea's own onSelect handler), never itself mutates the
  // textarea. No `obsidian` (this component's own store-less/provider-less
  // test fixtures) or a `locked` (read-only) editor both simply never show
  // a popup. An active *range* selection (not a plain caret) also closes it
  // -- Obsidian's own suggester doesn't offer completions mid-selection
  // either, and `selectionStart` alone would otherwise read as an arbitrary
  // end of that range rather than a real caret position.
  function updateWikilinkSuggest(el: HTMLTextAreaElement): void {
    if (!obsidian || locked || el.selectionStart !== el.selectionEnd) {
      closeWikilinkSuggest();
      return;
    }
    const caret = el.selectionStart;
    const detected = detectWikilinkQuery(el.value, caret);
    if (!detected) {
      closeWikilinkSuggest();
      return;
    }
    const files = obsidian.app.vault.getFiles().map((file) => ({ path: file.path, basename: file.basename }));
    const options = filterVaultFiles(files, detected.query);
    if (options.length === 0) {
      closeWikilinkSuggest();
      return;
    }
    const caretCoords = getCaretCoordinates(el, caret);
    const rect = el.getBoundingClientRect();
    const origin = wikilinkPortalNode?.getBoundingClientRect() ?? { top: 0, left: 0 };
    setWikilinkSuggest({
      start: detected.start,
      options,
      highlighted: 0,
      // CLIENT-185: `rect` is already in real on-screen pixels (React
      // Flow's own zoom/pan folded in by the browser); `caretCoords` is not
      // (see its own comment) -- `computeFixedScreenPosition` reconciles
      // the two scales, then nets out `origin` (the portal node's own rect)
      // since the popup renders `position: absolute` inside that node, not
      // `position: fixed` against the viewport.
      position: computeFixedScreenPosition(rect, caretCoords, viewportZoom, origin),
    });
  }

  // Splices the chosen file's basename into the textarea in place of the
  // in-progress query and closes the popup -- follows the same "imperative
  // DOM write, then tell `lastEmittedValueRef` about it before the store
  // round-trip" shape as onChange below (CLIENT-182), since this is itself
  // a local edit, just one triggered by a click/Enter/Tab instead of a
  // keystroke.
  function selectWikilinkSuggestion(option: VaultFileOption): void {
    const el = textareaRef.current;
    if (!el || !wikilinkSuggest) return;
    const { value: nextValue, caret: nextCaret } = applyWikilinkInsertion(
      el.value,
      wikilinkSuggest.start,
      el.selectionStart,
      option.basename,
    );
    el.value = nextValue;
    el.setSelectionRange(nextCaret, nextCaret);
    lastEmittedValueRef.current = nextValue;
    setCardSideMarkdown(store, card.id, side, nextValue);
    closeWikilinkSuggest();
    el.focus();
  }

  return (
    <>
      <textarea
        ref={textareaRef}
        // CLIENT-079 (project owner, real-Obsidian testing): dragging inside
        // this textarea to select text — or Ctrl/Cmd+A, per the same
        // mechanism — was also starting a React Flow node-drag of the card
        // underneath, and any drag-select gesture collapsed almost instantly.
        // Root cause (traced through @xyflow/system and d3-drag source
        // directly, not inferred): a mousedown on this textarea was never
        // excluded from React Flow's own drag detection, so d3-drag's
        // `mousedowned` proceeded and called its own `nodrag()` helper, which
        // installs a capture-phase, document-wide listener that
        // `preventDefault`s every `selectstart` event for the duration of the
        // mouse-held gesture — exactly the event a real text-selection drag
        // needs to begin. `onMouseDown={stop}` below (a React-level
        // `stopPropagation`) cannot prevent any of this: d3-drag's own native
        // listener is attached directly to the DOM node via `addEventListener`
        // and already calls its own `stopImmediatePropagation` before the
        // event ever reaches React's root-delegated listener. `nodrag`
        // (React Flow's own default `noDragClassName`, unconfigured here so
        // it's still literally "nodrag") is checked by @xyflow/system's own
        // node-drag filter *before* d3-drag starts anything — the same
        // mechanism React Flow's own `NodeResizeControl` already relies on to
        // protect its resize handles from an identical conflict.
        //
        // `nowheel` (React Flow's own default `noWheelClassName`,
        // unconfigured here so it's still literally "nowheel") is likewise
        // required for scrolling: Canvas.tsx enables `panOnScroll`, so
        // without this class a plain scroll/trackpad gesture over this
        // textarea pans the whole canvas instead of scrolling this
        // textarea's own overflowed content (`overflowY: "auto"` below) --
        // 2026-08-23 live-vault report, "can't scroll while editing".
        className="marble-card-node__editor nodrag nowheel"
        aria-label={`Edit card ${side}`}
        // CLIENT-182: uncontrolled -- `defaultValue` only ever applies once,
        // at mount; every subsequent sync is imperative (the layout effect
        // above), only for a genuinely external change. See that effect's own
        // comment for why.
        defaultValue={currentValue}
        readOnly={locked}
        // CLIENT-057: fills the card's content area (the flex row below the
        // title, `cardStyle` below is now `display: flex; flexDirection:
        // column` for exactly this) instead of rendering as a separately
        // sized/colored box — `flex: 1 1 auto` + `minHeight: 0` (a flex item's
        // default min-height is its content size, which would otherwise let
        // this grow past the card's fixed height rather than filling only the
        // remaining space) makes it fill that row exactly; `background:
        // transparent` and `color: inherit` let the card's own `color`
        // (painted on `cardStyle`) show through instead of the textarea's
        // opaque UA default; `font: inherit` matches the rendered Markdown
        // content it replaces, which likewise sets no font of its own and so
        // inherits the same ambient value; `resize: none` disables the native
        // corner-drag handle, redundant with the card's own CLIENT-049
        // `NodeResizer`; `border: none`/`outline: none` remove the UA default
        // box so only `cardStyle`'s own border reads as the card's edge.
        style={{
          flex: "1 1 auto",
          width: "100%",
          // CLIENT-082: belt-and-suspenders alongside the explicit `width:
          // "100%"` above — see the reading-mode content div's own identical
          // fix for the full explanation of why a flex item's default
          // `min-width: auto` can let it size wider than its container.
          minWidth: 0,
          minHeight: 0,
          boxSizing: "border-box",
          margin: 0,
          // CLIENT-084 (docs/client/Canvas.md, "Visual design": the ~5px inset
          // padding applies while Editing too — the reading-mode content div
          // gets the identical value, so nothing visibly shifts when Editing
          // starts/stops).
          padding: "10px",
          border: "none",
          outline: "none",
          resize: "none",
          background: "transparent",
          color: "inherit",
          font: "inherit",
          // CLIENT-065: explicit, rather than relying on a textarea's UA-default
          // scroll behavior — content taller than this row's flexed height
          // (itself capped by `minHeight: 0` above) scrolls in place instead of
          // spilling past the card's own border (docs/client/Canvas.md:
          // "Content that overflows a card's current size scrolls internally
          // — it never escapes the card's visible bounds, at any side or on
          // either side").
          overflowY: "auto",
          // CLIENT-078: a textarea's UA default only wraps at whitespace/word
          // boundaries — a single long unbroken run of characters (no spaces)
          // overflows sideways forever instead of wrapping, which is exactly
          // what the project owner hit typing a test string with no spaces.
          // `overflow-wrap: break-word` is what lets a browser break *inside*
          // a word when it's the only way to keep a line within the box.
          overflowWrap: "break-word",
          whiteSpace: "pre-wrap",
        }}
        onChange={(event) => {
          // Belt-and-suspenders: Canvas.tsx already keeps a locked Card out of
          // edit mode in the first place, and `startPendingGeneration`
          // (state/actions.ts) exits any edit already in progress the moment a
          // generation starts — this guard only matters if a caller somehow
          // reaches Editing while locked anyway (docs/client/Canvas.md,
          // "Editing lock during generation").
          if (locked) return;
          // CLIENT-182: this is now the *only* place local edits touch
          // anything -- `lastEmittedValueRef` (see its own comment above)
          // records what this textarea itself just produced, synchronously,
          // before the store round-trip below even begins, so the layout
          // effect knows not to sync `currentValue` back into this DOM node
          // once it catches up. No caret/selection handling needed here at
          // all any more -- there's nothing to restore, since nothing here
          // ever displaces it.
          lastEmittedValueRef.current = event.target.value;
          setCardSideMarkdown(store, card.id, side, event.target.value);
          // CLIENT-183: recomputed after every edit -- typing "[" (the second
          // of a "[[" pair), narrowing/widening a query, or typing past a
          // closing "]]" all need to reflect immediately in the popup, exactly
          // like Obsidian's own native suggester does while typing in a real
          // note.
          updateWikilinkSuggest(event.target);
        }}
        // CLIENT-204 (docs/client/Canvas.md, "Editing": image paste,
        // textarea path). Only ever acts when the clipboard actually
        // carries an image (`extractPastedImageFile`, pasteImageAttachment
        // .ts) -- a plain-text paste is left entirely alone, so the
        // browser's own native paste still runs unmodified and reaches
        // `onChange` above exactly as before this task (acceptance:
        // "non-image paste behavior is unchanged"). `!obsidian` (this
        // component's own store-less/provider-less test fixtures) has
        // nowhere to save an attachment to, so it likewise no-ops rather
        // than half-handling the paste.
        onPaste={(event) => {
          if (locked || !obsidian) return;
          const imageFile = extractPastedImageFile(event.clipboardData);
          if (!imageFile) return;
          event.preventDefault();
          const insertStart = event.currentTarget.selectionStart;
          const insertEnd = event.currentTarget.selectionEnd;
          void savePastedImageAttachment(obsidian.app, obsidian.getFile()?.path ?? "", imageFile).then((embed) => {
            const el = textareaRef.current;
            if (!embed || !el) return;
            const nextValue = el.value.slice(0, insertStart) + embed + el.value.slice(insertEnd);
            const nextCaret = insertStart + embed.length;
            el.value = nextValue;
            el.setSelectionRange(nextCaret, nextCaret);
            lastEmittedValueRef.current = nextValue;
            setCardSideMarkdown(store, card.id, side, nextValue);
          });
        }}
        // Leaving the editor returns to Reading (Canvas.md) — blur covers
        // clicking away, tabbing out, and Escape (which blurs below).
        onBlur={() => exitCardEditMode(store)}
        // A Markdown range selected within this side (CHAT-011, docs/client/
        // Chat.md: "a text selection ... can be pinned as Local Context").
        // Only acts on an actual non-empty range — React's onSelect also fires
        // for a plain caret move (selectionStart === selectionEnd) and, via its
        // own keydown-based selection-change detection, can fire again right
        // after a Blur/Escape handler has already run on the same keydown; a
        // no-op there is what keeps this from re-entering edit mode and
        // clobbering that exit.
        onSelect={(event) => {
          const el = event.currentTarget;
          // CLIENT-183: a plain caret move (arrow keys, click without
          // dragging) doesn't go through onChange at all, but still needs to
          // open/close/re-scope the popup -- e.g. arrowing the caret out of an
          // in-progress "[[query" must close it, matching Obsidian's own
          // suggester. Runs unconditionally, ahead of the `locked`/range-select
          // early-returns below, since those are specific to the Local Context
          // pin action, not to this popup (`updateWikilinkSuggest` has its own
          // `locked` guard).
          updateWikilinkSuggest(el);
          if (locked) return;
          if (el.selectionStart === el.selectionEnd) return;
          selectText(store, card.id, side, el.value.slice(el.selectionStart, el.selectionEnd));
        }}
        onKeyDown={(event) => {
          // CLIENT-183: while the popup is showing, arrow keys/Enter/Tab/
          // Escape drive it instead of their usual textarea behavior (moving
          // the caret, inserting a newline/tab character, blurring) --
          // matching Obsidian's own native suggester, which the same way
          // intercepts the editor's keystrokes while it's open.
          if (wikilinkSuggest) {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setWikilinkSuggest((current) =>
                current ? { ...current, highlighted: (current.highlighted + 1) % current.options.length } : current,
              );
              return;
            }
            if (event.key === "ArrowUp") {
              event.preventDefault();
              setWikilinkSuggest((current) =>
                current
                  ? {
                      ...current,
                      highlighted: (current.highlighted - 1 + current.options.length) % current.options.length,
                    }
                  : current,
              );
              return;
            }
            if (event.key === "Enter" || event.key === "Tab") {
              event.preventDefault();
              selectWikilinkSuggestion(wikilinkSuggest.options[wikilinkSuggest.highlighted]);
              return;
            }
            if (event.key === "Escape") {
              // Closes only the popup, not the editor itself -- a second,
              // separate Escape (below) is what exits editing, matching
              // Obsidian's own native suggester (one Escape dismisses it,
              // another leaves the editor).
              event.preventDefault();
              closeWikilinkSuggest();
              return;
            }
          }
          if (event.key === "Escape") {
            event.currentTarget.blur();
            return;
          }
          // CLIENT-184: auto-close (/[/{ and skip-over of an auto-inserted
          // )/]/}. `locked` guard mirrors onChange's own belt-and-suspenders
          // reasoning above -- without it, this would splice text into a
          // read-only textarea by direct `.value` assignment, which bypasses
          // the browser's own native `readOnly` protection entirely. This
          // preempts the textarea's native insertion for the key (`.value`
          // is written imperatively instead, same CLIENT-182 "DOM leads, then
          // tell `lastEmittedValueRef` before the store round-trip" shape as
          // `selectWikilinkSuggestion` above), so nothing here ever reaches
          // `onChange` for this same keystroke.
          if (!locked) {
            const el = event.currentTarget;
            const result =
              event.key === "Backspace"
                ? // CLIENT-186: Backspace with the caret directly between an
                  // empty, adjacent pair deletes both characters together --
                  // the companion to CLIENT-184's auto-close, same
                  // `deleteBracketPair` family.
                  computeBracketPairBackspace(el.value, el.selectionStart, el.selectionEnd)
                : computeBracketPairKeydown(el.value, el.selectionStart, el.selectionEnd, event.key);
            if (result) {
              event.preventDefault();
              // The skip-over case (typing a close character that's already
              // there) leaves `value` unchanged -- no store write needed for
              // that one, only the caret actually moves.
              if (result.value !== el.value) {
                el.value = result.value;
                lastEmittedValueRef.current = result.value;
                setCardSideMarkdown(store, card.id, side, result.value);
              }
              el.setSelectionRange(result.selectionStart, result.selectionEnd);
              // Re-derives the wikilink popup the same way onSelect's own
              // plain-caret-move case does below -- e.g. auto-closing `[`
              // twice in a row produces `[[|]]`, an in-progress empty
              // wikilink query the popup should immediately react to, same
              // as if the user had typed `[[` by hand.
              updateWikilinkSuggest(el);
            }
          }
        }}
        onClick={stop}
        onDoubleClick={stop}
        onMouseDown={stop}
      />
      {wikilinkSuggest && (
        <WikilinkSuggestPopup
          options={wikilinkSuggest.options}
          highlightedIndex={wikilinkSuggest.highlighted}
          position={wikilinkSuggest.position}
          onSelect={selectWikilinkSuggestion}
          onHighlight={(index) =>
            setWikilinkSuggest((current) => (current ? { ...current, highlighted: index } : current))
          }
        />
      )}
    </>
  );
}

// Title editing (CLIENT-037, docs/client/Canvas.md: "A card's title is
// edited inline by double-clicking the title area, the same interaction as
// editing a side's Markdown"). A separate component, like CardEditor above,
// so `useAppStore` is only called while actually editing the title.
function CardTitleEditor({ card, locked }: { card: Card; locked: boolean }): React.JSX.Element {
  const store = useAppStore();
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();

  return (
    <input
      type="text"
      // CLIENT-079: same "nodrag" fix as CardEditor's own textarea above —
      // selecting/dragging within the title field must not also start a
      // React Flow node-drag of the card.
      className="marble-card-node__title-editor nodrag"
      aria-label="Edit card title"
      value={card.title}
      readOnly={locked}
      onChange={(event) => {
        // Same belt-and-suspenders as CardEditor's onChange above.
        if (locked) return;
        setCardTitle(store, card.id, event.target.value);
      }}
      // Leaving the editor returns to Reading, same rule as CardEditor.
      onBlur={() => exitCardTitleEditMode(store)}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.currentTarget.blur();
      }}
      onClick={stop}
      onDoubleClick={stop}
      onMouseDown={stop}
      // Entering title Editing (double-click) should drop the cursor
      // straight into the field, matching CardEditor's own autoFocus.
      autoFocus
      // CLIENT-084 (docs/client/Canvas.md, "Visual design": "While Editing,
      // the inline editor's own focus/resize chrome ... is not shown — the
      // editor should look like a natural continuation of the card, not a
      // separate framed box laid on top of it"). This `<input>` previously
      // had no style overrides at all, so it rendered with the browser's own
      // UA default text-field chrome (opaque background, inset border) —
      // exactly the "gray box appearing around the card while typing" the
      // project owner reported, and a much simpler explanation than
      // `NodeResizer` (which the task description flags as "almost
      // certainly" the cause but which, per CLIENT-037, doesn't even render
      // while `editingTitle` is true — `CardEditor`'s own textarea already
      // carries this identical override, unchanged here). `padding` matches
      // `CardTitle`'s own reading-mode inset below, so nothing visibly
      // shifts when title editing starts/stops.
      style={{
        display: "block",
        width: "100%",
        boxSizing: "border-box",
        margin: 0,
        padding: "0 5px",
        border: "none",
        outline: "none",
        background: "transparent",
        color: "inherit",
        font: "inherit",
      }}
    />
  );
}

// Reading-state title, rendered whenever the title isn't being edited —
// unlike CardToolbar/CardEditor above (which only ever mount once already
// Selected/Editing), this is the trigger *into* title Editing, so it has to
// render in plain Reading too. `useOptionalAppStore` (not `useAppStore`)
// keeps that safe in CardNode's own store-less rendering contexts
// (Canvas.test.tsx's edge-rendering tests, which mount CardNode against a
// bare `<ReactFlow>` with no `AppStoreProvider`) — double-click there simply
// has nothing to dispatch to and no-ops instead of throwing.
function CardTitle({ card, locked }: { card: Card; locked: boolean }): React.JSX.Element {
  const store = useOptionalAppStore();

  return (
    <div
      className="marble-card-node__title"
      // CLIENT-084 (docs/client/Canvas.md, "Visual design": a card's `title`
      // "renders as a single line, truncated with an ellipsis rather than
      // wrapping — a title is a short label, not a second content field,
      // even if the user pastes a long string into it"). `minWidth: 0`
      // matches the same flex-item fix CLIENT-082 already applied to the
      // content div/editor below — without it, `white-space: nowrap`'s huge
      // min-content width would grow this flex item (and the card) wider
      // instead of ever triggering the ellipsis. `padding` gives the title
      // row the same ~5px inset the content area gets below, so the title
      // text never touches the card's own edge either.
      style={{
        flex: "0 0 auto",
        alignSelf: "stretch",
        minWidth: 0,
        boxSizing: "border-box",
        padding: "0 5px",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
      onDoubleClick={(event) => {
        // Stop the double-click here — otherwise it bubbles to Canvas.tsx's
        // onNodeDoubleClick, which would also open front/back Editing on the
        // same interaction.
        event.stopPropagation();
        if (!store || locked) return;
        enterCardTitleEditMode(store, card.id);
      }}
    >
      {card.title}
    </div>
  );
}

// Card.md: "Changing mode never rewrites Card data. The renderer only
// changes which side it shows." The flip is this component's own ephemeral
// UI state, seeded from `defaultSide` — never written back to the Card.
export function CardNode({ data, selected }: NodeProps<CardFlowNode>): React.JSX.Element {
  const store = useOptionalAppStore();
  // CLIENT-173: resolving/opening a `[[wikilink]]` needs Obsidian's own
  // `app.workspace.openLinkText` (real vault-aware resolution, not a
  // reimplementation of it) plus the currently-open `.relief` file as the
  // link's source path -- `useOptionalObsidian` (not `useObsidian`) so
  // CardNode keeps rendering in the store-less/provider-less fixtures other
  // tests in this file already rely on (e.g. Canvas.test.tsx's bare
  // `<ReactFlow>` edge-rendering tests), same tolerance `store` above
  // already has.
  const obsidian = useOptionalObsidian();
  const reviewModeActive = useOptionalAppState((state) => state.review.active, false);
  // CLIENT-095 (docs/client/Review.md, "Rating": "the card currently being
  // reviewed is itself visually highlighted ... so it's unambiguous which
  // card the grade buttons apply to"). `queue[0]` is the current review
  // card (state/types.ts's own `ReviewState.queue` doc comment) — read here,
  // rather than only in ReviewGradeMenu, since both the highlight below and
  // the grade menu itself key off the exact same "am I the current card"
  // check.
  const currentReviewCardId = useOptionalAppState((state) => state.review.queue[0] ?? null, null);
  const isCurrentReviewCard = reviewModeActive && currentReviewCardId === data.card.id;
  // docs/client/Review.md, "Default side": Review Mode reveals the side
  // *opposite* `defaultSide` (back when defaultSide is front, the common
  // case) -- never a side hardcoded regardless of what defaultSide actually
  // is (CLIENT-149: this was hardcoded to "front", which showed the card's
  // own answer instead of the recall-testing question for nearly every
  // card, since defaultSide is front by default).
  const reviewSide = data.card.defaultSide === "front" ? "back" : "front";
  const [side, setSide] = useState<"front" | "back">(
    reviewModeActive && data.card.reviewEnabled ? reviewSide : data.card.defaultSide,
  );

  // Live-testing report 2026-09-11 (project-owner): "проблемы со стрелками
  // ... не из тех точек из которых я их ввёл" (edges render from/to the
  // wrong connection point). Root-caused live via chrome-devtools-mcp
  // against marble-test-vault: `@xyflow/system`'s own `getHandleBounds`
  // (the DOM measurement behind every edge's source/target coordinates)
  // only ever runs once per node, the very first time its ResizeObserver
  // fires -- and since canvasAdapter.ts's `measured` field (CLIENT-167)
  // gives every card a fixed, authoritative width/height from the very
  // first render, that box's real DOM size never changes again afterward,
  // so the observer never refires and the bounds it captured on that one
  // shot are frozen for the node's entire lifetime. Confirmed live that
  // this one shot sometimes lands wrong (every affected edge's Y
  // coordinate pinned to the card's raw top instead of the actual
  // top/right/bottom/left handle it's declared to use, while X stayed
  // correct) and never self-corrects -- forcing a single fresh remeasure
  // fixed it instantly, matching `@xyflow/react`'s own documented
  // `useUpdateNodeInternals` use case ("call this once you know handle
  // positions have changed"). One forced remeasure per mount is enough:
  // any *genuine* later resize (drag-resize, content growth) still goes
  // through the normal ResizeObserver path untouched by this. The
  // `DOMMatrixReadOnly` guard mirrors vitest.setup.ts's own documented
  // jsdom gap (no CSS transform-list parser) -- `updateNodeInternals`
  // bottoms out reading the viewport's transform through exactly that
  // constructor, uncaught, inside a `requestAnimationFrame` callback React
  // Flow itself schedules (opaque to a try/catch here); every real runtime
  // this plugin ships on (Obsidian's Electron/Chromium) has it.
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (typeof window.DOMMatrixReadOnly === "function") updateNodeInternals(data.card.id);
  }, [data.card.id, updateNodeInternals]);

  // CLIENT-194 (owner decision 2026-08-22, native parity: "holding Shift
  // while dragging any of a card's resize handles preserves the card's
  // aspect ratio at gesture start"). Unlike CLIENT-193's axis-lock (hand-
  // rolled because `onNodesChange`-driven dragging has no native equivalent),
  // `@xyflow/react`'s `NodeResizer` already ships exactly this behavior via
  // its own `keepAspectRatio` prop -- traced in the installed package
  // (`@xyflow/system`'s `XYResizer`): `getDimensionsAfterResize` captures
  // `aspectRatio` once from the node's own size at drag-start, then reads
  // `keepAspectRatio` fresh on every subsequent drag frame from the resizer
  // instance's own closure state, which `ResizeControl`'s effect reassigns
  // whenever this prop changes -- without recreating the underlying drag
  // handler, so a mid-gesture Shift toggle is picked up live, matching the
  // same "per-frame, never a release-time correction" rule CLIENT-193's own
  // gesture follows. It also folds the minimum-footprint clamp in for free:
  // the library's own clamp math re-derives the other dimension from the
  // locked ratio rather than clamping each dimension independently, so a
  // clamped edge can never leave a ratio-broken intermediate size. Reusing
  // the native prop here (rather than duplicating that clamp math ourselves,
  // the way CLIENT-193 had to for a gesture with no native equivalent) is
  // what "Ratio/clamp math" actually resolves to for this task -- see this
  // component's own resize block below and CardNode.test.tsx for the
  // regression-guard tests covering the wiring itself.
  //
  // Tracked as `useState` (not a ref, unlike CLIENT-193's Canvas.tsx-level
  // `shiftHeldRef`) because a ref wouldn't trigger the re-render needed for
  // the prop change above to reach `ResizeControl`'s effect. Gated on the
  // resizer actually being shown (rather than mounted unconditionally like
  // CLIENT-193's single Canvas-level listener) since this component renders
  // once per card -- an always-on `window` listener per card would pile up
  // across every card on the board for a modifier key that only matters
  // while that card's own resize handles are visible. Reset to `false` each
  // time the resizer (re)appears rather than trusting a stale value carried
  // over from before it was last hidden, since there's no synchronous way to
  // read the key's current state without an event.
  // CLIENT-? (docs/client/Canvas.md, "Resize a multi-selection", rewritten
  // 2026-12-11 to match native Obsidian Canvas, project-owner reference
  // recording): a 2+ card selection gets exactly *one* resize handle set,
  // on the selection's own bounding box (Canvas.tsx's own group-resize
  // overlay), not one per card -- so this card's own `NodeResizer` must
  // stay hidden whenever it's part of that batch, even though it's still
  // individually `selected`.
  const showResizer = selected && !data.multiSelected && !data.editing && !data.editingTitle && !data.locked;
  const [resizeKeepAspectRatio, setResizeKeepAspectRatio] = useState(false);
  useEffect(() => {
    if (!showResizer) return;
    setResizeKeepAspectRatio(false);
    function handleShiftDown(event: KeyboardEvent): void {
      if (event.key === "Shift") setResizeKeepAspectRatio(true);
    }
    function handleShiftUp(event: KeyboardEvent): void {
      if (event.key === "Shift") setResizeKeepAspectRatio(false);
    }
    window.addEventListener("keydown", handleShiftDown);
    window.addEventListener("keyup", handleShiftUp);
    return () => {
      window.removeEventListener("keydown", handleShiftDown);
      window.removeEventListener("keyup", handleShiftUp);
    };
  }, [showResizer]);

  // CLIENT-165 (docs/client/Canvas.md, "Card flip"): both faces (below) are
  // always mounted -- `side` alone decides which one `.marble-card-node__
  // flipper`'s own rotation reveals, via `--back`'s permanent `rotateY(180deg)`
  // (styles.ts). `isFlipping` is a separate, purely transient flag layered on
  // top: true for exactly `FLIP_DURATION_MS` after a flip is triggered, false
  // the rest of the time, and it exists *only* to scope the `perspective`/
  // `transform-style: preserve-3d`/`transition` compositing cost to that
  // window (styles.ts's `--animating` modifiers) -- never to decide which
  // face is showing, which `side` alone already does unconditionally.
  const [isFlipping, setIsFlipping] = useState(false);
  const flipTimeoutRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (flipTimeoutRef.current !== null) window.clearTimeout(flipTimeoutRef.current);
    };
  }, []);

  // CLIENT-179 (project-owner report 2026-08-03, live testing, docs/client/
  // Canvas.md "Card flip" reversing 2026-07-24's opposite call): the
  // Front/Back label used to be a single frame-level element (CLIENT-172's
  // `labelSide`, deliberately lagged to `FLIP_DURATION_MS / 2` so its text
  // swap lined up with the card's own 90° midpoint) sitting outside the
  // rotating flipper entirely. That made the label merely swap
  // position-in-place once the flip finished, rather than visibly turning
  // with the rest of the card the way the 3D rotation now genuinely does
  // for the card's own text (CLIENT-176 fixed the perspective wiring that
  // makes that turn real). The label is now baked directly into each face
  // (`renderCardFace`, below) instead -- a static "Front" on the front
  // face, a static "Back" on the back face -- so it inherits that face's
  // own `rotateY`/`backface-visibility: hidden` treatment for free and
  // turns/disappears in exact lockstep with everything else painted on
  // that face. No separate timing logic is needed any more: which label is
  // visible is now decided by the same 3D rotation that decides which
  // face's content is visible, not by a second, independently-timed piece
  // of state trying to approximate it.

  // Shared by the manual flip button and the Review Mode auto-flip effect
  // below, so neither path can drift out of sync on how a flip is actually
  // triggered/animated.
  function triggerFlip(nextSide: "front" | "back") {
    setSide(nextSide);
    setIsFlipping(true);
    if (flipTimeoutRef.current !== null) window.clearTimeout(flipTimeoutRef.current);
    flipTimeoutRef.current = window.setTimeout(() => {
      setIsFlipping(false);
      flipTimeoutRef.current = null;
    }, FLIP_DURATION_MS);
  }

  // CLIENT-161 (docs/client/Canvas.md, "Node rendering" — project-owner
  // decision 2026-07-25, live testing: a move/resize drag still lagged
  // behind the cursor then snapped into place on release, even after
  // CLIENT-150's `marble-node-dragging`/`marble-node-resizing` exclusion
  // classes). Root cause: those classes were driven by React state
  // (Canvas.tsx's `draggingNodeIds`, this component's own `isResizing`)
  // purely so a CSS transition on `.react-flow__node` could except itself
  // for the gesture's duration — but flipping that state re-renders
  // Canvas.tsx's `flowNodes`, handing `<ReactFlow>`'s *controlled* `nodes`
  // prop a new array reference mid-drag, which resyncs the library's
  // internal store back to that (still pre-drag) external position and
  // stomps on the live per-frame position the drag itself had already been
  // tracking. `layoutAnimation.ts` already carried this exact warning before
  // CLIENT-146 introduced the transition: "a blanket CSS transition ... would
  // also animate live drag/resize updates". The fix is to not have one —
  // styles.ts no longer puts any transition on `.react-flow__node`, so
  // there's nothing for a drag/resize to fight in the first place, and this
  // component no longer needs to track or flag either gesture at all; both
  // already track the cursor 1:1 via React Flow's own live-managed node
  // wrapper (CLIENT-063 comment below covers resize specifically).

  // CLIENT-076: the double-click that opens Editing fires on this content
  // div (captured below) *before* the store dispatch that flips
  // `data.editing` to true has re-rendered this component — a plain ref
  // (not state) is what survives that gap without itself triggering an
  // extra render. Read once by `<CardEditor>` below, then irrelevant until
  // the next double-click overwrites it.
  const pendingCursorOffsetRef = useRef<number | null>(null);
  // CLIENT-199: the same double-click's raw viewport coordinates, captured
  // alongside `pendingCursorOffsetRef` above -- the live-preview path (below,
  // `CardEditor`) maps these onto a document position via the embedded
  // editor's own `posAtCoords` instead of `pendingCursorOffsetRef`'s
  // proportional rendered-text-length mapping, which only ever applies to
  // the fallback textarea's raw-source `.value`.
  const pendingClickPointRef = useRef<{ x: number; y: number } | null>(null);

  // CLIENT-063 (docs/client/Canvas.md: "dragging a top or left handle grows/
  // shrinks the card in that direction ... never the reverse"): this
  // component does NOT track its own live resize size/position in local
  // state. An earlier attempt did (mirroring `data.card.size`/`position` into
  // `useState` and re-applying the delta as this div's own `transform`), on
  // the theory that React Flow's node wrapper only ever moves once
  // `resizeCard` commits a final position. That theory is wrong for
  // `@xyflow/react`'s actual `NodeResizer`: its `ResizeControl` (traced
  // directly in `@xyflow/react`'s installed source, not inferred) calls its
  // own internal `onChange` on *every* drag frame — independent of, and in
  // addition to, whatever `onResize` prop is passed in below — which
  // dispatches `triggerNodeChanges` and live-updates *this node's own*
  // `width`/`height`/`position` in React Flow's internal store. The node
  // wrapper (an ancestor this component doesn't render) already translates
  // to that live position every frame. Re-deriving and re-applying the same
  // delta again here, as the earlier attempt did, *added a second copy of
  // the same offset on top of the first* — the wrapper moves by the delta,
  // and this div moved by the delta a second time relative to the wrapper —
  // which is what actually produced the reported "grows the wrong way, then
  // flips" symptom: the box moved twice as far as the drag, then snapped
  // back to the correct single amount once `onResizeEnd`'s commit resynced
  // the (until-then doubled) local offset back to zero. The fix is to trust
  // React Flow's own live-managed wrapper entirely for the visual grow/move
  // during the drag (`width: "100%"`/`height: "100%"` below simply fills
  // whatever box the wrapper currently is) and use `onResizeEnd` only to
  // persist the final result to the store.

  // Review Mode rendering (docs/client/Review.md, "Default side": "Review
  // Mode changes only the rendering layer — it flips review-enabled cards
  // to reveal the side opposite defaultSide, leaves non-review cards
  // untouched, and restores normal rendering on exit"). Only reacts to
  // Review Mode starting/ending, not to `defaultSide` itself changing
  // mid-mode — matching Normal mode's existing behavior of not
  // live-updating an already-rendered side.
  useEffect(() => {
    if (!data.card.reviewEnabled) return;
    const target = reviewModeActive ? reviewSide : data.card.defaultSide;
    // Guards against animating a spurious flip on mount (or any other
    // re-run of this effect that lands on the side already showing) --
    // `useState`'s own initializer above already seeds the correct starting
    // side, so this effect only ever needs to *act* when Review Mode
    // actually starts/ends mid-render.
    if (target === side) return;
    triggerFlip(target);
  }, [reviewModeActive, data.card.reviewEnabled]);

  // CLIENT-189 (docs/client/Client.md, "Markdown": Obsidian's native
  // `MarkdownRenderer.render()`, project-owner decision 2026-08-22): both
  // faces render through the CLIENT-188 `ObsidianMarkdown` host (below,
  // `renderCardFace`) instead of this module's own bespoke marked/KaTeX/
  // DOMPurify pipeline (markdown.ts) -- native rendering resolves
  // `[[wikilinks]]`, `![[embeds]]`, external links, and community-plugin
  // post-processors itself, scoped to the `Component` each host instance
  // mints, so the CLIENT-173/181/187 pre-fetch/click-delegation machinery
  // that used to live here is gone, not merely unused. `sourcePath` is the
  // owning `.relief` file's own vault path (ObsidianMarkdown.tsx's own doc
  // comment) so relative wikilinks/embeds resolve exactly as they would
  // from a normal note living at that path; `null` when there's no open
  // file (or no `obsidian` context at all -- this component's own store-
  // less/provider-less test fixtures), which `ObsidianMarkdown` already
  // tolerates as "nothing to render" the same way a `null` `app` does.
  const sourcePath = obsidian?.getFile()?.path ?? "";

  const stateClass =
    data.editing || data.editingTitle
      ? "marble-card-node--editing"
      : selected
        ? "marble-card-node--selected"
        : "marble-card-node--reading";
  // "Changed objects are highlighted... visually marked as pending"
  // (docs/client/Canvas.md, "Pending Canvas (rendering)"); "locked" reflects
  // the editing lock ("Editing lock during generation") independently of
  // whether this particular Card changed, so a reader can tell "generation
  // in progress" apart from "this Card is one of the changes."
  //
  // CLIENT-165: both faces (below) are permanently mounted, so this is now a
  // function of which face it's building the class list for rather than a
  // single value keyed off the currently-shown `side` -- `faceSide` here
  // names which face this literally is (front's own content always renders
  // in the "--front" face, back's own content always in the "--back" face),
  // independent of which one the flipper's own rotation currently reveals.
  // Every other modifier (editing/selected/reading, pending, locked,
  // reviewing) is a Card-level status, not a per-side one, so it applies
  // identically to both faces -- only the visible one ever shows on screen.
  function cardFaceClassName(faceSide: "front" | "back"): string {
    return [
      "marble-card-node",
      "marble-card-node__flip-face",
      faceSide === "front" ? "marble-card-node--front" : "marble-card-node--back",
      faceSide === "back" && "marble-card-node__flip-face--back",
      stateClass,
      data.pending && "marble-card-node--pending",
      data.locked && "marble-card-node--locked",
      // CLIENT-095, docs/client/Review.md, "Rating": the currently-reviewing
      // card's own accent highlight, independent of Selected/Editing/Pending.
      isCurrentReviewCard && "marble-card-node--reviewing",
    ]
      .filter(Boolean)
      .join(" ");
  }

  // `card.color` is never read anywhere else — this is the only place a
  // Card's background actually gets painted (Canvas.md: "The component
  // decides everything visual"), falling back to an Obsidian theme variable
  // so an uncolored card still reads as a card, not floating text. Border
  // color/width (rather than background) carries the Selected/Editing/
  // Pending/Reviewing indicators so they stay visible regardless of
  // `card.color`.
  const highlighted = selected || data.editing || data.editingTitle || isCurrentReviewCard;
  // CLIENT-134: same gate CardToolbar itself renders under (below) — shared
  // so the flip button's own "give way to the toolbar" positioning (also
  // below) can never drift out of sync with when the toolbar is actually on
  // screen.
  const cardToolbarShowing = selected && !data.multiSelected && !data.editing && !data.editingTitle;
  const borderColor = data.pending
    ? "var(--text-warning, #e0a020)"
    : highlighted
      ? "var(--interactive-accent, #7c3aed)"
      : "var(--background-modifier-border, #444)";
  // CLIENT-113 (docs/client/Canvas.md, "Card flip"): the side-label strip
  // below needs its own top corners to nest concentrically inside the
  // card's rounded outline, which requires knowing the border's numeric
  // width (not just the CSS string) here.
  const cardBorderWidth = highlighted || data.pending ? 2 : 1;
  // CLIENT-095 (docs/client/Review.md, "Rating": "its own shadow/border
  // rendered in the theme's accent color"): the border above already turns
  // accent-colored, but a Selected non-reviewing card gets the exact same
  // border, so the current review card also gets its own accent glow
  // (box-shadow) layered onto the base shadow every card already has —
  // that's the part that stays unambiguous even when some other card is
  // simultaneously Selected (its own border also accent-colored, but no
  // glow) during the same session.
  // CLIENT-102: the base shadow used to hardcode `rgba(0, 0, 0, 0.15)`
  // (CLIENT-084's own comment below called this "fine to hardcode since it
  // must read correctly in both light and dark themes" — wrong in practice:
  // the project owner reported no shadow actually visible in real Obsidian).
  // A flat 15%-black shadow reads fine against a light theme's near-white
  // `--background-primary` but nearly disappears against a dark theme's
  // already-dark one, since the card's own background is that same
  // `--background-primary` — there's too little luminance gap left for a
  // translucent black to add. `--background-modifier-box-shadow` is
  // Obsidian's own native shadow-color variable, tuned per-theme (by the
  // theme author, light or dark) specifically so shadows built from it read
  // against that theme's own backgrounds — the same reasoning every other
  // color in this file already follows (Canvas.md: "every color... an
  // Obsidian theme CSS variable, never a hardcoded value"), just not
  // previously applied to this one. The `rgba(0, 0, 0, 0.15)` fallback
  // covers Obsidian versions/themes that don't define the variable at all.
  const boxShadow = isCurrentReviewCard
    ? "0 0 0 3px var(--interactive-accent, #7c3aed), 0 2px 8px var(--background-modifier-box-shadow, rgba(0, 0, 0, 0.15))"
    : "0 2px 8px var(--background-modifier-box-shadow, rgba(0, 0, 0, 0.15))";
  // Longhand border properties, not the `border` shorthand — jsdom's CSSOM
  // (cssstyle) fails to parse a shorthand value containing `var(..., fallback)`,
  // silently dropping it (leaving every longhand empty), which broke this in
  // tests despite rendering correctly in a real browser/Obsidian.
  //
  // `minWidth`/`minHeight` reuse `@marble/shared`'s `ASSUMED_CARD_WIDTH`/
  // `ASSUMED_CARD_HEIGHT` — the same fixed footprint the layout engine
  // (`services/layoutEngine.ts`), group-bounds math (`state/actions.ts`), and
  // camera framing (`view/camera.ts`) already assume every card occupies —
  // rather than a newly-invented size. Without this, an empty front/back
  // collapses the node to whatever its (empty) content measures, which can be
  // near-zero (CLIENT-048: "a card with empty front/back Markdown has no
  // min-width/min-height anywhere... so it collapses to an invisible
  // near-zero box").
  // Live-testing report 2026-09-11 (project-owner): "карточки должны быть
  // чуть светлее чем фон" (cards should read a bit lighter than the
  // Canvas background). The Canvas itself has no background override of
  // its own (React Flow's `<Background>` is a transparent fill, Canvas.tsx)
  // — it just shows Obsidian's own `--background-primary` behind it, the
  // exact same token a card's own surface used below, so a card and the
  // empty Canvas it sits on were, until this fix, literally the identical
  // color. `CARD_SURFACE` nudges the card's base surface a small, fixed
  // step lighter than that shared token via `color-mix` (never a hardcoded
  // color) — a small mix toward white reads as "elevated" the same
  // direction in both a light and a dark Obsidian theme (Material-style
  // elevation: a raised surface always lightens, regardless of the base
  // theme being light or dark), rather than needing a `.theme-dark`/
  // `.theme-light` branch to pick which direction "lighter" even means.
  const CARD_SURFACE = "color-mix(in srgb, white 6%, var(--background-primary))";
  // CLIENT-084 (docs/client/Canvas.md, "Visual design": "Assigning a card a
  // `color` tints its background with a light, partially-transparent wash
  // rather than a fully opaque fill — the card's own content and its base
  // surface color should still read through"). `color-mix` blends the
  // user-chosen color into the card's own base surface (`CARD_SURFACE`,
  // above) rather than, say, a raw alpha-transparent fill against whatever's
  // behind the card in the Canvas — which is exactly what "the base surface
  // color should still read through" describes — an uncolored card keeps
  // that plain elevated surface, unchanged from before this task other than
  // the lightening above.
  const backgroundColor = data.card.color
    ? `color-mix(in srgb, ${data.card.color} 25%, ${CARD_SURFACE})`
    : CARD_SURFACE;

  // CLIENT-145 (docs/client/Canvas.md, "Card flip", project-owner decision
  // 2026-07-24): the outermost node root -- NOT `.marble-card-node` itself
  // any more. Every previous sibling this file positions absolutely
  // (NodeResizer, the four Handles, the side label, CardToolbar/
  // ReviewGradeMenu's own portal-anchor math, the flip button) is anchored
  // against *this* box, which fills the React Flow node wrapper exactly the
  // same way `.marble-card-node` used to (CLIENT-063) -- so none of their
  // existing pixel math changes.
  // CLIENT-165: `.marble-card-node` (below) is now nested two levels down,
  // inside `.marble-card-node__flip-scene` > `.marble-card-node__flipper`
  // (styles.ts) -- both permanently mounted, never remounted on flip.
  const frameStyle: React.CSSProperties = {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
  };

  // The card's own visual body -- background, border, shadow, rounded
  // corners, title, and content/editor -- rendered twice, once per face
  // (`marble-card-node__flip-face`, styles.ts), so the *entire* card (not
  // merely its inner text/content) is what the 3D rotation reveals one side
  // of at a time. `position: absolute` + all-zero inset fills the flipper
  // exactly (matching `.marble-card-node`'s own old "fills the node
  // wrapper's own box exactly" CLIENT-063 behavior, two levels down);
  // `zIndex: 0` keeps it under the frame's other, still-exempt children
  // (CardToolbar/ReviewGradeMenu/NodeResizer/the flip button, further
  // below) that deliberately sit outside the card's own box.
  // CLIENT-179: no `paddingTop` reservation any more -- the side label
  // (below, rendered inside `renderCardFace`) is now a real first flex
  // child of this same column again, the same structural (not merely
  // z-index) "content can never render underneath it" guarantee CLIENT-066
  // established, just achieved via flex order instead of a padding
  // reservation for an element that used to live outside this box entirely.
  const cardStyle: React.CSSProperties = {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor,
    borderWidth: `${cardBorderWidth}px`,
    borderStyle: "solid",
    borderColor,
    // CLIENT-084 (docs/client/Canvas.md, "Visual design": "corners are
    // generously rounded (larger than a typical form control) and the card
    // carries a soft, subtle drop shadow, not a hard outline look"). 12px
    // reuses CLIENT-072's own "outer floating container" radius token
    // (styles.ts) rather than inventing a third value — a Card is exactly
    // that kind of floating surface. `boxShadow`'s offset/blur (`0 2px 8px`)
    // still matches the restrained shape the selection toolbar uses
    // (styles.ts), but its color now comes from Obsidian's own
    // `--background-modifier-box-shadow` theme variable rather than a
    // hardcoded rgba (see CLIENT-102 comment above `boxShadow`'s
    // definition) — the softened look stays consistent in shape across the
    // design system while actually reading against either theme.
    borderRadius: `${CARD_BORDER_RADIUS}px`,
    boxShadow,
    boxSizing: "border-box",
    minWidth: `${ASSUMED_CARD_WIDTH}px`,
    minHeight: `${ASSUMED_CARD_HEIGHT}px`,
    // Live-testing report 2026-09-07: the embedded editor (a real Obsidian
    // embed component, styles.ts's own `.marble-card-node__editor.markdown-
    // embed` comment) can carry its own square-cornered chrome despite that
    // rule neutralizing its background/border -- without clipping here, any
    // of it that doesn't perfectly conform to this box's own rounded corners
    // pokes out past them at the edges. `overflow: hidden` costs nothing for
    // the toolbar/resizer/flip button, all frame-level siblings of this
    // element (CLIENT-145), not descendants of it.
    overflow: "hidden",
  };

  // CLIENT-165: one face's title + content/editor -- called once for
  // "front" and once for "back" (below), both permanently mounted (unlike
  // the old single `key={side}`-remounted element) so the 3D flip has a real
  // second face to rotate into view rather than swapping content under a
  // single element. Only the face currently matching `side` is ever put
  // into Editing/title-Editing -- the other face (rotated away, backface-
  // hidden) always shows its own plain rendered Markdown, matching the
  // single-editable-side behavior the doc's acceptance carries over
  // unchanged from before this task.
  function renderCardFace(faceSide: "front" | "back"): React.JSX.Element {
    const isShownSide = faceSide === side;
    const rawMarkdown = faceSide === "front" ? data.card.front : data.card.back;
    return (
      <div
        key={faceSide}
        className={cardFaceClassName(faceSide)}
        style={cardStyle}
      >
        {/* Minimal Front/Back side label (CLIENT-062, docs/client/Canvas.md,
            "Card flip": "A minimal label on the card ... always indicates
            the currently-shown side ... small and unobtrusive"; "This label
            stays visibly on top of the card's own content and, while
            Editing, on top of the inline editor too — neither rendered
            Markdown nor typed text may cover it."). A real flex item
            (`flex: 0 0 auto`, a fixed `height`), rendered first among this
            face's own children (title, then content/editor, follow it) —
            the label occupies its own slice of the layout, so content can
            never reach it regardless of scroll position, card size, or
            content length (CLIENT-066).
            CLIENT-179 (docs/client/Canvas.md, "Card flip", project-owner
            decision 2026-08-03, reversing CLIENT-145's 2026-07-24 opposite
            call): the label is baked directly into each face now — a
            static "Front" here on the front face's own copy, a static
            "Back" on the back face's own copy — instead of being a single
            frame-level element outside the rotating flipper reading a
            separately-timed `labelSide` (CLIENT-172). Watching the old
            version, the label only ever swapped position-in-place once the
            flip finished — it never visibly *turned*, unlike the rest of
            the card, once CLIENT-176 fixed the 3D rotation to genuinely
            foreshorten. Living inside this face means it now inherits that
            exact same `rotateY`/`backface-visibility: hidden` treatment
            (styles.ts) for free, so it turns and vanishes in the same
            instant as everything else painted on this face — no separate
            timing logic needed to keep it in sync, because it isn't
            separate any more. `pointerEvents: "none"` is kept from
            CLIENT-062 — the label still must never intercept a click meant
            for the flip button (its own `position: absolute` corner
            control, CLIENT-048) even though it doesn't share pixels with
            it. */}
        <div
          className="marble-card-node__side-label"
          style={{
            flex: "0 0 auto",
            boxSizing: "border-box",
            height: `${SIDE_LABEL_HEIGHT}px`,
            lineHeight: `${SIDE_LABEL_HEIGHT}px`,
            marginBottom: `${SIDE_LABEL_MARGIN_BOTTOM}px`,
            padding: "0 8px",
            fontSize: "10px",
            textAlign: "center",
            borderRadius: `${CARD_BORDER_RADIUS - cardBorderWidth}px ${CARD_BORDER_RADIUS - cardBorderWidth}px 4px 4px`,
            opacity: 0.6,
            pointerEvents: "none",
          }}
        >
          {faceSide === "front" ? "Front" : "Back"}
        </div>
        {isShownSide && data.editingTitle ? (
          <CardTitleEditor card={data.card} locked={data.locked} />
        ) : (
          <CardTitle card={data.card} locked={data.locked} />
        )}
        {isShownSide && data.editing ? (
          <CardEditor
            card={data.card}
            side={faceSide}
            locked={data.locked}
            cursorOffset={pendingCursorOffsetRef.current}
            clickPoint={pendingClickPointRef.current}
          />
        ) : (
          <div
            className={["marble-card-node__content", (selected || data.editing) && "nowheel"].filter(Boolean).join(" ")}
            // CLIENT-065: same flex-row-fills-remaining-space shape as
            // CardEditor's textarea above (`flex: 1 1 auto` + `minHeight: 0`,
            // needed for the same reason — a flex item's default min-height is
            // its own content size, which would otherwise let rendered Markdown
            // grow this div past the card's fixed height instead of stopping at
            // the remaining row) plus `overflowY: auto` so content taller than
            // that scrolls internally instead of rendering outside the card's
            // border, on either side, at any card size (docs/client/Canvas.md:
            // "Content that overflows a card's current size scrolls internally
            // — it never escapes the card's visible bounds, at any side or on
            // either side"). CLIENT-213/live-testing follow-up (2026-08-31,
            // docs/client/Canvas.md "Node rendering"): `nowheel` (React
            // Flow's own default `noWheelClassName`) applies once the card
            // has been clicked into at all -- `selected` (single click) or
            // `data.editing` (double click) -- matching NoteNode.tsx's own
            // `selected && "nowheel"` gate; an untouched card still lets the
            // wheel gesture fall through to Canvas.tsx's own `panOnScroll`
            // instead of scrolling this div. This is the *other* (non-shown,
            // or shown-but-not-editing) face's content div -- it renders
            // whenever this card isn't in Editing at all, and, for the
            // currently-hidden face, even while the shown face *is* being
            // edited (`isShownSide && data.editing` above gates which face
            // swaps in `CardEditor`, not whether editing is happening at
            // all) -- `data.editing`/`selected` are whole-card flags, not
            // per-face, so both faces' read-mode content divs gate identically.
            style={{
              flex: "1 1 auto",
              minHeight: 0,
              // CLIENT-084 (docs/client/Canvas.md, "Visual design": "a card's
              // content has a small inset padding (roughly 5px) so text never
              // touches the card's own edge"). `CardEditor`'s own textarea gets
              // the identical value below, so nothing visibly shifts between
              // Reading and Editing.
              padding: "10px",
              // CLIENT-082 (project owner, real-Obsidian testing + DevTools):
              // a flex item's default `min-width` is `auto`, not `0` — same
              // underlying issue `minHeight: 0` above already exists to work
              // around for the vertical axis. Left unset, this div's own
              // "automatic minimum size" is governed by its content's
              // min-content width (rendered Markdown's longest unbreakable
              // run), which can exceed the card's actual available width even
              // with `overflowWrap: "break-word"` set below — `break-word`
              // only affects *where* a browser is willing to break a line, not
              // *how wide the box is allowed to be* in the first place; a flex
              // item with `min-width: auto` can still be sized wider than its
              // container before that wrapping ever gets a chance to apply.
              // The visible symptom was subtle: nothing overflows *visually*
              // (this div's own `overflow-y: auto` sets `overflow-x` to `auto`
              // too, per the CSS spec's "one axis non-visible forces the other
              // to auto" rule, so the oversized box is quietly clipped/
              // scrollable rather than spilling out) — but DevTools shows the
              // real element wider than the card. `min-width: 0` overrides
              // that default, letting this div actually shrink to the card's
              // real available width, which is what lets `overflowWrap`
              // below wrap at the right place instead of the content's own
              // oversized min-content width.
              minWidth: 0,
              overflowY: "auto",
              boxSizing: "border-box",
              // CLIENT-078: matches CardEditor's own overflow-wrap fix above —
              // rendered Markdown with a long unbroken run of characters (no
              // spaces) would otherwise overflow sideways forever instead of
              // wrapping.
              overflowWrap: "break-word",
            }}
            // CLIENT-076: captures the double-click's position (docs/client/
            // Canvas.md, "Reading") *before* Canvas.tsx's own `onNodeDoubleClick`
            // (which this bubbles up to unchanged — no `stopPropagation` here)
            // dispatches `enterCardEditMode` and re-renders this component with
            // `data.editing` true; by the time `<CardEditor>` above mounts,
            // `pendingCursorOffsetRef.current` already holds the right value.
            onDoubleClick={(event) => {
              // CLIENT-081: `computeClickedSourceOffset` calls real DOM Range
              // APIs (`caretRangeFromPoint`, `Range.setEnd`) that jsdom never
              // exercises (it has no `caretRangeFromPoint` at all, so every
              // existing test takes the early "unavailable" branch) — this is
              // genuinely untested against a real browser's behavior for every
              // possible click position. Project owner reported double-click
              // never enters Editing at all on a card whose content fully
              // fills its bounds (works reliably elsewhere) — a plausible
              // explanation is a real-Electron-only exception somewhere in
              // this call (e.g. an edge case in `Range.setEnd`'s bounds
              // checking this file's own tests can't reach), which, left
              // unguarded, would abort this handler entirely and — since
              // React dispatches bubble-phase listeners for one event as a
              // single sequence — could keep Canvas.tsx's own ancestor
              // `onNodeDoubleClick` (which actually dispatches
              // `enterCardEditMode`) from ever running, matching the reported
              // symptom exactly. This is unconfirmed (flagged as needing a
              // live check in CLIENT-081), but a `try`/`catch` here is a
              // strict safety improvement regardless of whether that specific
              // theory is right: it makes "where the cursor lands" a
              // best-effort nicety that can never block "entering Editing
              // works at all" — the one thing that must never fail.
              pendingClickPointRef.current = { x: event.clientX, y: event.clientY };
              try {
                pendingCursorOffsetRef.current = computeClickedSourceOffset(
                  event.currentTarget,
                  event.clientX,
                  event.clientY,
                  rawMarkdown.length,
                );
              } catch {
                pendingCursorOffsetRef.current = null;
              }
            }}
            // CLIENT-076: a double-click's second mousedown, left unchecked,
            // triggers the browser's own native "select the word under the
            // cursor" behavior over rendered text (never over empty padding,
            // since there's no word there to select) — that native selection's
            // own reflow/cursor handling is what made double-click-to-edit
            // reliably fire over empty padding but not over actual card content
            // (CLIENT-054/CLIENT-067 narrowed this to jitter past
            // `nodeDragThreshold`/`nodeClickDistance`, but evidently not
            // reliably enough in real use). `event.detail > 1` is true only for
            // the second (and later) click of a fast multi-click sequence —
            // suppressing its default there stops the native word-selection at
            // the source, rather than continuing to chase the jitter it causes
            // with an ever-larger threshold; a plain single click's own default
            // (e.g. focus behavior) is untouched.
            onMouseDown={(event) => {
              if (event.detail > 1) event.preventDefault();
            }}
          >
            {/* CLIENT-189: native `MarkdownRenderer.render()` (via the
                CLIENT-188 `ObsidianMarkdown` host) wires internal-link
                clicks, hover preview, and every other post-processor
                behavior itself, scoped to the `Component` this pass mints
                (the 5th argument `MarkdownRenderer.render` takes) -- the
                CLIENT-173 `.marble-internal-link` click delegation this face
                used to attach by hand is gone, not merely unused; there is
                no bespoke anchor markup left here for it to delegate to. */}
            <ObsidianMarkdown app={obsidian?.app ?? null} sourcePath={sourcePath} markdown={rawMarkdown} owner={obsidian?.plugin} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className={["marble-card-node-frame", data.editing && "marble-card-node-frame--editing"].filter(Boolean).join(" ")}
      style={frameStyle}
    >
      {/* Selected, not Editing — Editing is inline Markdown editing
          directly on the card (docs/client/Canvas.md), a distinct state
          from the toolbar's. Also not part of a multi-card selection
          (CLIENT-118) — that gets its own single toolbar (Canvas.tsx's
          multi-select Group toolbar), not one of these per card.
          CLIENT-145: already portaled elsewhere (SelectionToolbar.tsx) and
          rendered here only as a call site -- kept as a frame-level sibling
          of the card's own animated body (not nested inside it) so a flip
          can never remount it and reset its own `openSubmenu` state, per
          docs/client/Canvas.md's "Card flip": "the card toolbar ... is
          exempt from the crossfade itself." */}
      {cardToolbarShowing && <CardToolbar card={data.card} locked={data.locked} onAskAi={data.onAskAi} />}
      {/* CLIENT-095, docs/client/Review.md, "Rating": the grade menu attaches
          to this exact card only while it's the one currently being reviewed
          — independent of Selected (a user can still click-select a
          different card mid-session; Review.md: "the Canvas stays editable
          throughout"), so this is its own gate, not folded into the
          CardToolbar gate above. CLIENT-145: kept as a frame-level sibling
          alongside CardToolbar above, for the same remount-avoidance
          reason. */}
      {isCurrentReviewCard && !data.editing && !data.editingTitle && (
        <ReviewGradeMenu card={data.card} />
      )}
      {/* CLIENT-084 (docs/client/Canvas.md, "Node rendering": flipping
          "animates (a smooth transition — e.g. a rotation or cross-fade —
          never an instant hard swap)").
          CLIENT-165 (docs/client/Canvas.md, "Card flip", project-owner
          decision 2026-08-02, superseding CLIENT-145's key={side} crossfade):
          a genuine 3D rotateY/perspective flip needs both faces mounted at
          once (the standard two-face flip-card technique, styles.ts) rather
          than remounting a single element on every flip -- `renderCardFace`
          (above) renders each face's title + content/editor once per side,
          reused for both. `.marble-card-node__flip-scene` establishes the
          `perspective` (only while `isFlipping`, styles.ts's `--animating`
          modifier); `.marble-card-node__flipper`'s own rotation (`side ===
          "back"` -> permanent `rotateY(180deg)`) is what actually reveals one
          face or the other -- `backface-visibility: hidden` on each face
          (styles.ts) keeps the one rotated away from ever bleeding through. */}
      <div
        className={[
          "marble-card-node__flip-scene",
          // CLIENT-176 (project-owner report 2026-08-03, live testing: "is
          // this really 3D? it flips fast, doesn't look like real 3D flipping
          // cards"). Root cause: this modifier class -- the one that actually
          // carries `perspective` (styles.ts's `.marble-card-node__flip-
          // scene--animating`) -- was dead code. `isFlipping` was only ever
          // applied to the inner `.flipper` element's own `--animating`
          // (transition), never to this outer scene element, so `perspective`
          // never applied at all, at any point, including mid-flip. Without a
          // `perspective` ancestor, a browser renders `rotateY` as a flat
          // orthographic projection -- no foreshortening, so the card visibly
          // just scales down to a sliver and back rather than appearing to
          // turn in depth -- which is exactly "an imitation, not real 3D".
          isFlipping && "marble-card-node__flip-scene--animating",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <div
          className={[
            "marble-card-node__flipper",
            side === "back" && "marble-card-node__flipper--back",
            isFlipping && "marble-card-node__flipper--animating",
          ]
            .filter(Boolean)
            .join(" ")}
        >
          {renderCardFace("front")}
          {renderCardFace("back")}
        </div>
      </div>
      {/* Resize handles (CLIENT-049, docs/client/Canvas.md, "Node
          rendering": "resize handles are real, draggable handles on all four
          edges (and corners), matching Obsidian's native Canvas 'drag any
          edge to resize' — not deferred, not a placeholder"). Selected, not
          Editing, same gate as the toolbar above — a card being edited
          (Markdown or title) isn't also offering a resize gesture on the
          same interaction. Also hidden while `locked` (docs/client/Canvas.md,
          "Editing lock during generation": "cannot mutate the Canvas") —
          unlike the toolbar's per-control `disabled`, `NodeResizer` has no
          such prop, so not rendering it at all is this gesture's guard,
          matching `cardsToFlowNodes`' `draggable: !locked` for the move
          gesture. `minWidth`/`minHeight` reuse CLIENT-048's own minimum
          footprint so a resize can never shrink a card below the size that
          guarantees it stays visible. No `onResize` prop — the box already
          grows/shrinks live on every drag frame via React Flow's own node
          wrapper (see the CLIENT-063 comment above this component's body);
          `onResizeEnd` only commits the final `{ width, height, x, y }` via
          `resizeCard` once the drag ends — `x`/`y` are included because
          dragging a top/left handle moves the card's position to keep the
          opposite corner fixed, and that has to land in the same undo
          transaction as the size change (state/actions.ts's `resizeCard`).
          `keepAspectRatio` (CLIENT-194) is this same live-managed prop, just
          reactive to Shift instead of static -- see this component's own
          CLIENT-194 comment above for why the library's built-in prop
          already covers "per-frame, never a release-time correction" and the
          min-size clamp interaction without any math of our own to duplicate.
          CLIENT-145: a frame-level sibling of the card's own animated body
          (above), like the label/toolbar/flip button -- anchored against
          the frame's box, which fills the node wrapper exactly the same way
          `.marble-card-node` itself used to (CLIENT-063), so none of this
          control's own pixel math changes. */}
      {showResizer && (
        <NodeResizer
          minWidth={ASSUMED_CARD_WIDTH}
          minHeight={ASSUMED_CARD_HEIGHT}
          keepAspectRatio={resizeKeepAspectRatio}
          onResizeEnd={(_event, params) => {
            if (!store) return;
            // `showResizer` above hides this control entirely once
            // `data.multiSelected` is true, so this handler only ever fires
            // for a genuine single-card resize -- a 2+ selection's resize
            // goes through Canvas.tsx's own group-resize bounding-box
            // overlay instead (docs/client/Canvas.md, "Resize a
            // multi-selection").
            const frame = resizeFrameFromParams(params);
            resizeCard(store, data.card.id, frame.size, frame.position);
          }}
        />
      )}
      {/* Four-side connection points (CLIENT-045, docs/client/Canvas.md,
          "Edges": "connecting from any of a card's four connection points
          (top/right/bottom/left) to any of a target card's four connection
          points — matching Obsidian's native Canvas"). Every Handle is
          `type="source"` — Canvas.tsx pairs this with `connectionMode=
          "loose"`, under which React Flow's own connection validity ignores
          a handle's source/target type entirely (@xyflow/system's
          `isValidHandle`: loose mode only rejects landing back on the exact
          same node+handle a drag started from), so any handle can equally
          start or end a connection. `type="source"` (rather than "target")
          is required regardless of looseness: a rendered edge's *source*
          end always reads from the node's `source`-typed handle bounds
          (@xyflow/system's `getEdgePosition`, unconditionally), so every
          card needs at least one to ever originate an edge — making all
          four uniformly "source" is the simplest way to satisfy that for
          every side. Distinct `id`s (rather than the single default-id
          handle CLIENT-038 relied on) are required once a node has more
          than one handle, so React Flow can tell them apart.
          CLIENT-145: kept as frame-level siblings of the card's own animated
          body (like NodeResizer above) rather than nested inside it, so the
          hover-reveal styling below (styles.ts's `.marble-card-node-frame
          .react-flow__handle`) keeps resolving against the frame's own full
          footprint, unaffected by whichever side is currently flipped in. */}
      <Handle type="source" id="top" position={Position.Top} />
      <Handle type="source" id="right" position={Position.Right} />
      <Handle type="source" id="bottom" position={Position.Bottom} />
      <Handle type="source" id="left" position={Position.Left} />
      {!data.editing && (
        <button
          type="button"
          className="marble-card-node__flip-button"
          aria-label="Flip card"
          // CLIENT-227 (this file's own top-of-file comment on
          // `FLIP_BUTTON_SIZE`/`FLIP_BUTTON_GAP`): moved inside the card's
          // own bounds, top-left corner, inset by `FLIP_BUTTON_GAP` from
          // both edges -- supersedes both CLIENT-137's original just-
          // outside-the-left-edge placement and this task's own first
          // attempt at a bottom-right corner (live-testing report
          // 2026-09-11: "не надо его вниз ... в левый верхний угол" --
          // project owner wanted it back up near the title, not the
          // bottom). The side label below (CLIENT-113) now centers its own
          // text instead of left-aligning it specifically so it clears this
          // corner rather than sitting underneath it. The four connection
          // Handles (@xyflow/react's own
          // `.react-flow__handle.connectionindicator` CSS class) each center
          // on one edge *midpoint*, not a corner, so this button never shares
          // pixels with any of them regardless of card size; the explicit
          // `zIndex` above the handles' own stacking (they set none, so any
          // positive value wins) is a belt-and-braces guard against a Handle
          // ever intercepting a click aimed at this button.
          style={{
            position: "absolute",
            top: `${FLIP_BUTTON_GAP}px`,
            left: `${FLIP_BUTTON_GAP}px`,
            width: `${FLIP_BUTTON_SIZE}px`,
            height: `${FLIP_BUTTON_SIZE}px`,
            zIndex: 2,
          }}
          // The flip is purely visual (Canvas.md), so it must not select,
          // edit, or drag the card underneath it — stop the click here
          // before it reaches React Flow's node handlers in Canvas.tsx.
          onClick={(event) => {
            event.stopPropagation();
            triggerFlip(side === "front" ? "back" : "front");
          }}
          onDoubleClick={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.stopPropagation()}
        >
          {/* CLIENT-158: a real monochrome SVG icon (icons.tsx) in place of
              the old "⇄" Unicode stand-in. */}
          <FlipCardIcon />
        </button>
      )}
    </div>
  );
}
