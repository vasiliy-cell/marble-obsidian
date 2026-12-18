// Context Pills (docs/client/Chat.md, "Context Pills": "Chat shows every
// temporary local context attached to the next request"). CLIENT-092: renders
// directly above the Composer (AppLayout.tsx), not above the message list —
// "they describe what's about to be sent, immediately next to where the user
// is about to type and send it." Each pill's own label is a generic
// description of its kind ("Selected Card" / "Selected Group" / "Selected
// Text"), never the pinned object's own title/content (state/actions.ts's
// pillLabelFor). The "Ask AI" affordance itself lives at the Canvas-view
// level (view/AskAiTrigger.tsx, CHAT-011) rather than here — it must stay
// reachable even while this panel is collapsed/unmounted, which this
// component alone can't guarantee.
import { useAppState, useAppStore } from "../state/context.js";
import { removeContextPill } from "../state/actions.js";

export function ContextPills(): React.JSX.Element {
  const store = useAppStore();
  const pills = useAppState((state) => state.chat.pills);

  return (
    <div className="marble-context-pills">
      {pills.map((pill) => (
        <span key={pill.id} className="marble-context-pill" data-pill-id={pill.id}>
          <span className="marble-context-pill__label">{pill.label}</span>
          <button
            type="button"
            className="marble-context-pill__remove"
            aria-label={`Remove ${pill.label}`}
            onClick={() => removeContextPill(store, pill.id)}
          >
            ×
          </button>
        </span>
      ))}
    </div>
  );
}
