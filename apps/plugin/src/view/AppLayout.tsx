// Collapsible right-side Chat panel shell (docs/client/Chat.md, "Layout":
// "A collapsible right-side panel, collapsed by default, resizable and
// hideable at any time. The Chat never blocks the Canvas ... both remain
// usable simultaneously"). Chat's actual content — Chat Session, streamed
// messages, Context Pills, Knowledge Panel — is CHAT-002 through CHAT-007's
// job; this task only owns the shell those tasks fill in. CHAT-003's
// `ChatMessages` renders the message list; CHAT-004's `ContextPills` renders
// the pill row above it; the Knowledge Panel is CHAT-005/CHAT-007's slot.
// Collapsed/width are local UI chrome kept as component state rather than
// Application State: Client.md's canonical shape (`{ canvas, chat,
// selection, review, pending, sources, viewport }`) has no slot for it, and
// per "Components subscribe; they never own important data themselves,"
// panel chrome isn't "important data" any other component needs to read. The
// Canvas
// keeps filling the entire view the whole time — it is never unmounted or
// covered — so it stays interactive whether either panel is open, closed,
// or mid-resize; React Flow's own ResizeObserver picks up the container
// size change as the panel opens/closes/resizes.
//
// CLIENT-072 (docs/client/Chat.md, "Layout": "two genuinely separate
// floating panels ... each with its own rounded-corner container, its own
// header, and its own collapse toggle ... collapsing one never affects the
// other"): Chat and the Knowledge Panel each own an independent `collapsed`
// state and render their own `.marble-app-layout__panel` shell. This is what
// makes each panel read as its own floating container rather than the
// previous single shared `collapsed` state driving one shared toggle button
// for both.
//
// CLIENT-090 (docs/client/Chat.md, "Layout", new paragraph): collapsed must
// leave *nothing* behind but the toggle button itself — no title row, no
// panel background/border/shadow reserving space — so `PanelHeader` below
// only renders the full title+toggle header row while expanded; collapsed
// renders a bare toggle button, and the `--collapsed` modifier class strips
// the panel shell's own background/border/shadow so no residual chrome sits
// behind that button.
//
// CLIENT-099 (docs/client/Canvas.md, Responsibilities; docs/client/Chat.md,
// "Layout", revised): CLIENT-072's flex-row layout — Canvas / Chat / Sources
// as siblings sharing width inside a padded, gapped wrapper — read as a
// bordered frame around the Canvas (the wrapper's own edge padding exposed
// the view's background around the Canvas's own edges) and, combined with
// CLIENT-090's height cap, left the expanded panels reading as a short,
// compact box rather than "close to the view's full height." Both are fixed
// by the same restructure: the outer `.marble-app-layout` carries no padding
// or background of its own, the Canvas fills it completely edge-to-edge via
// `position: absolute; inset: 0`, and both panels become absolutely
// positioned overlays floating directly on top of the Canvas — `top` and
// `bottom` both pinned to `PANEL_GAP` while expanded (a small, symmetric
// margin from the view's top/bottom edges, matching the existing side gap)
// rather than a `maxHeight` percentage, so the panel's own internal scroll
// (unchanged) is the only thing bounding taller content. Sources sits at the
// view's right edge; Chat sits to its left, offset by Sources' current
// on-screen width (`TOGGLE_SIZE` collapsed, `KNOWLEDGE_PANEL_WIDTH`
// expanded) plus one more `PANEL_GAP`, so the two panels never overlap
// regardless of which is open.
import { useCallback, useRef, useState } from "react";
import { AskAiTrigger } from "./AskAiTrigger.js";
import { Canvas } from "./Canvas.js";
import { ChatMessages } from "./ChatMessages.js";
import { Composer } from "./Composer.js";
import { ContextPills } from "./ContextPills.js";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { PanelToggleChevronIcon } from "./icons.js";
import { ImportCanvasButton } from "./ImportCanvasButton.js";
import { KnowledgePanel } from "./KnowledgePanel.js";
import { ReviewSummary } from "./ReviewSummary.js";
import { StartReviewButton } from "./StartReviewButton.js";
import { FLIP_DURATION_MS } from "./flipConstants.js";

// Runs once per module load, not per render/mount -- harmless to repeat if
// more than one Marble view is open. Obsidian plugins can't inject a
// `<style>` tag at runtime (all CSS ships via the static styles.css,
// view/marble.css concatenated in at build time, esbuild.config.mjs), so
// the one genuinely dynamic value in that stylesheet --
// `.marble-card-node__flipper--animating`'s transition duration -- is set as
// a CSS custom property instead (`setCssProps`, Obsidian's own sanctioned
// mechanism for this). Keeps it in lockstep with the JS timeouts that gate
// isFlipping/labelSide (CardNode.tsx) -- see flipConstants.ts's own comment
// on why the two must never drift apart.
document.body.setCssProps({ "--marble-flip-duration": `${FLIP_DURATION_MS}ms` });

const DEFAULT_WIDTH = 320;
const MIN_WIDTH = 240;
const MAX_WIDTH = 640;
const KNOWLEDGE_PANEL_WIDTH = 220;
// SPACING scale (CLIENT-072 token system): margin from the view's edges and
// the gap between the Canvas and each floating panel, and between the two
// panels themselves.
const PANEL_GAP = 16;
// CLIENT-099: the collapsed toggle button's fixed on-screen size (also set
// as its CSS width/height in styles.ts, `.marble-app-layout__panel-toggle`
// base rule — CLIENT-221 made this shared with the expanded state too, to
// kill the collapse/expand toggle "jump") — Chat's `right` offset needs this
// exact number to sit just left of Sources without overlap, whichever state
// Sources is in.
const TOGGLE_SIZE = 32;

/** Shared shell for both floating panels' header/toggle (docs/client/Chat.md:
 * "its own header, and its own collapse toggle in that header"). Collapsed,
 * this renders *only* the bare toggle button (CLIENT-090: "shrinks to
 * nothing but its own toggle button — no leftover panel chrome, background,
 * or reserved space sits behind it") — no title row, so there's nothing left
 * to reserve space once the caller-supplied body is also gone. Expanded, it
 * renders the full title + toggle header row above the body. */
function PanelHeader({
  title,
  collapsed,
  toggleClassName,
  onToggle,
}: {
  title: string;
  collapsed: boolean;
  toggleClassName: string;
  onToggle: () => void;
}): React.JSX.Element {
  if (collapsed) {
    return (
      <button
        type="button"
        className={`marble-app-layout__panel-toggle marble-app-layout__panel-toggle--collapsed ${toggleClassName}`}
        aria-expanded={false}
        aria-label={`Open ${title} panel`}
        onClick={onToggle}
      >
        <span className="marble-app-layout__panel-toggle-icon marble-app-layout__panel-toggle-icon--collapsed">
          <PanelToggleChevronIcon />
        </span>
      </button>
    );
  }
  return (
    <div className="marble-app-layout__panel-header marble-app-layout__panel-header--expanded">
      <span className="marble-app-layout__panel-title">{title}</span>
      <button
        type="button"
        className={`marble-app-layout__panel-toggle ${toggleClassName}`}
        aria-expanded={true}
        aria-label={`Collapse ${title} panel`}
        onClick={onToggle}
      >
        <span className="marble-app-layout__panel-toggle-icon marble-app-layout__panel-toggle-icon--expanded">
          <PanelToggleChevronIcon />
        </span>
      </button>
    </div>
  );
}

export function AppLayout(): React.JSX.Element {
  const [chatCollapsed, setChatCollapsed] = useState(true);
  const [knowledgeCollapsed, setKnowledgeCollapsed] = useState(true);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const draggingRef = useRef(false);

  const handleResizeStart = useCallback(
    (event: React.PointerEvent) => {
      event.preventDefault();
      draggingRef.current = true;
      const startX = event.clientX;
      const startWidth = width;

      function onMove(moveEvent: PointerEvent): void {
        if (!draggingRef.current) return;
        // Panel sits on the right edge, so dragging left (negative delta)
        // must widen it — the sign is flipped relative to a left-edge panel.
        const delta = startX - moveEvent.clientX;
        setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + delta)));
      }
      function onUp(): void {
        draggingRef.current = false;
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      }
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [width],
  );

  // CLIENT-099: Sources sits flush against the view's right edge; Chat sits
  // just to its left, offset by however much horizontal space Sources
  // currently occupies (its collapsed toggle or its full expanded width)
  // plus one more gap — so the two panels never collide regardless of which
  // is open.
  const sourcesWidth = knowledgeCollapsed ? TOGGLE_SIZE : KNOWLEDGE_PANEL_WIDTH;
  const chatRight = PANEL_GAP + sourcesWidth + PANEL_GAP;

  return (
    <div className="marble-app-layout" style={{ width: "100%", height: "100%", position: "relative" }}>
      <div
        className="marble-app-layout__canvas"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
      >
        <Canvas onAskAi={() => setChatCollapsed(false)} />
        {/* CHAT-011, docs/client/Chat.md, "Context Pills": reachable (and
            visibly rendered) whenever a selection context exists, even while
            the chat panel below is collapsed — so it lives here, not inside
            `.marble-chat-panel__body`, and expands the panel via
            `setChatCollapsed(false)` on invoke. */}
        <ErrorBoundary label="Ask AI">
          <AskAiTrigger onInvoke={() => setChatCollapsed(false)} />
        </ErrorBoundary>
        {/* docs/client/Client.md, "Error isolation": "If review crashes, the
            Canvas stays editable" — mirrors Canvas.tsx's own ReviewBanner
            boundary. Positioned here rather than inside Canvas.tsx
            (CLIENT-031, docs/02-Architecture.md: "The Canvas Engine
            renders. It knows nothing about ... Review") — this wrapper is
            the same size as Canvas.tsx's own container div (both fill the
            view edge-to-edge; the chat/knowledge panels float on top as
            overlays, they don't carve out separate space), so the
            summary's `position: absolute` centering is unchanged.
            CLIENT-095: the four grade buttons no longer live in a bottom-
            center bar here — they're ReviewGradeMenu.tsx now, rendered by
            CardNode.tsx itself, attached directly to the current review
            card (docs/client/Review.md, "Rating"). Only Start Review/End
            Session (one control, swapping in place) and the completion
            summary remain view-level overlays. */}
        <ErrorBoundary label="Review">
          <StartReviewButton />
          <ReviewSummary />
        </ErrorBoundary>
        <ErrorBoundary label="Import Canvas">
          <ImportCanvasButton />
        </ErrorBoundary>
      </div>
      <div
        className={`marble-chat-panel marble-app-layout__panel${chatCollapsed ? " marble-app-layout__panel--collapsed" : ""}`}
        style={{
          position: "absolute",
          top: PANEL_GAP,
          right: chatRight,
          bottom: chatCollapsed ? undefined : PANEL_GAP,
          width: chatCollapsed ? undefined : width,
        }}
      >
        {!chatCollapsed && (
          <div
            className="marble-chat-panel__resize-handle"
            onPointerDown={handleResizeStart}
            style={{ position: "absolute", top: 0, bottom: 0, left: -3, width: 6, cursor: "col-resize" }}
          />
        )}
        <PanelHeader
          title="Chat"
          collapsed={chatCollapsed}
          toggleClassName="marble-chat-panel__toggle"
          onToggle={() => setChatCollapsed((current) => !current)}
        />
        {!chatCollapsed && (
          // docs/client/Client.md, "Error isolation": "If chat fails, the
          // Canvas keeps working" — a render error anywhere in Context
          // Pills, the message list, or the composer (CHAT-008) is caught
          // here, not left to unmount the whole app (React's default with
          // no boundary).
          <ErrorBoundary label="Chat">
            <div className="marble-chat-panel__body" style={{ flex: 1, overflow: "auto" }}>
              <ChatMessages />
            </div>
            <ContextPills />
            <Composer />
          </ErrorBoundary>
        )}
      </div>
      <div
        className={`marble-knowledge-panel-container marble-app-layout__panel${knowledgeCollapsed ? " marble-app-layout__panel--collapsed" : ""}`}
        style={{
          position: "absolute",
          top: PANEL_GAP,
          right: PANEL_GAP,
          bottom: knowledgeCollapsed ? undefined : PANEL_GAP,
          width: knowledgeCollapsed ? undefined : KNOWLEDGE_PANEL_WIDTH,
        }}
      >
        <PanelHeader
          title="Sources"
          collapsed={knowledgeCollapsed}
          toggleClassName="marble-knowledge-panel__toggle"
          onToggle={() => setKnowledgeCollapsed((current) => !current)}
        />
        {!knowledgeCollapsed && (
          <ErrorBoundary label="Knowledge panel">
            <div style={{ flex: 1, overflow: "auto" }}>
              <KnowledgePanel />
            </div>
          </ErrorBoundary>
        )}
      </div>
    </div>
  );
}
