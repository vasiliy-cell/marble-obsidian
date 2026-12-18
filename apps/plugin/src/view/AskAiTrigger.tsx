// Ask AI trigger (CHAT-011, docs/client/Chat.md, "Context Pills": "The 'Ask
// AI' affordance is visible whenever a selection context exists, including
// when the chat panel is collapsed; invoking it with the panel collapsed
// opens the panel with the new pill already attached."). Lives at the
// Canvas-view level (AppLayout.tsx), reachable without opening Chat, rather
// than inside ContextPills/the chat panel body, since the whole point is that it
// must stay reachable even when that panel isn't mounted at all. `onInvoke`
// lets AppLayout expand its own local `collapsed` state without this
// component needing to own or duplicate it.
//
// Anchored to the current selection (CLIENT-060, docs/client/Chat.md,
// "Context Pills": the trigger "is anchored to the current selection itself
// (positioned right above/over whatever is selected on the Canvas), not a
// fixed position elsewhere in the view") rather than the previous hardcoded
// `{top:8,left:96}`, which sat wherever the button happened to be first
// placed regardless of what was actually selected. `computeAskAiTriggerPosition`
// (canvasAdapter.ts) reuses CLIENT-052's hand-applied pan/zoom screen
// projection to find the selected object's on-screen top-left corner; this
// component reads the Pending Canvas while a generation is active, same as
// Canvas.tsx's own `activeCanvas`, so the trigger keeps tracking a card
// that's moving as tool calls stream in.
//
// CLIENT-135 (docs/client/Chat.md, "Context Pills": the trigger "renders a
// clear ~15px above whatever is selected ... never glued flush to it, the
// same spacing principle as the Selection toolbar, client/Canvas.md"): the
// ~15px gap is baked into the translate distance below (`GAP_PX`), the same
// approach SelectionToolbar.tsx uses and for the same reason -- `top` (not
// `bottom`) drives this element's position, so a CSS margin on the opposite
// edge would never actually move it (SelectionToolbar.tsx's own top comment
// has the full box-model explanation).
import { useAppState, useAppStore } from "../state/context.js";
import { addContextPillForSelection } from "../state/actions.js";
import { computeAskAiTriggerPosition } from "./canvasAdapter.js";

const GAP_PX = 15;

export function AskAiTrigger({ onInvoke }: { onInvoke: () => void }): React.JSX.Element | null {
  const store = useAppStore();
  const context = useAppState((state) => state.selection.context);
  const viewport = useAppState((state) => state.viewport);
  const activeCanvas = useAppState((state) =>
    state.pending.active && state.pending.canvas ? state.pending.canvas : state.canvas,
  );

  // CLIENT-085/088/089: a selected Card, Edge, or Group now carries its own
  // Ask AI action, as the first action in its own floating toolbar
  // (CardNode.tsx's CardToolbar / MarbleEdge.tsx's EdgeToolbar / GroupNode
  // .tsx's GroupToolbar, all via the shared SelectionToolbar shell) —
  // rendering this trigger too for that same selection would be exactly the
  // "two floating things anchored to the same object" overlap bug docs/
  // client/Canvas.md's "Selection toolbars" section calls out. Still covers
  // "text" selection, which has no toolbar of its own to migrate onto.
  if (
    context.type === "none" ||
    context.type === "card" ||
    context.type === "edge" ||
    context.type === "group"
  )
    return null;

  const position = computeAskAiTriggerPosition(
    activeCanvas?.cards ?? [],
    activeCanvas?.groups ?? [],
    activeCanvas?.edges ?? [],
    context,
    viewport,
    activeCanvas?.notes ?? [],
  );
  if (!position) return null;

  return (
    <button
      type="button"
      className="marble-button marble-button--primary marble-ask-ai-trigger"
      // Keeps focus wherever it already is (e.g. a card's inline Markdown
      // editor mid text-selection) so a native mousedown-driven blur never
      // fires and clears the very selection this click is about to pin —
      // the click still fires as normal on mouseup.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        addContextPillForSelection(store);
        onInvoke();
      }}
      style={{
        position: "absolute",
        left: position.x,
        top: position.y,
        transform: `translateY(calc(-100% - ${GAP_PX}px))`,
        zIndex: 10,
      }}
    >
      Ask AI
    </button>
  );
}
