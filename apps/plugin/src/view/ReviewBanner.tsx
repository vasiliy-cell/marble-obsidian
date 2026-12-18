// Review banner (docs/client/Chat.md, "AI modifications": "Whenever pending
// changes exist, the Canvas shows a review banner with Accept / Reject /
// Regenerate. No AI modification may bypass this workflow." / "Error
// handling": "If generation stops early, the partial Pending Canvas remains
// reviewable (accept / reject / regenerate), and the UI clearly marks it as
// partial."). Rendered over the Canvas whenever `pending.active`
// (state/actions.ts's startPendingGeneration/clearPending), mirroring
// ReviewGradeMenu/ReviewSummary's own overlay pattern. Accept/Reject/
// Regenerate are direct 1:1 wiring into the CLIENT-020/CLIENT-021/CLIENT-036
// actions that already implement the Pending Canvas table — this component
// only supplies the UI and the current file `acceptPendingGeneration` needs
// to persist (via ObsidianProvider's `getFile`, the same precedent as
// KnowledgePanel's `app`/`plugin`). Regenerate itself is only offered when
// `pending.sourceRequest` is set (CLIENT-036, docs/client/Canvas.md: "If no
// request can be reissued, the Regenerate control is not offered") — never a
// silently-broken button.
//
// `useOptionalObsidian` (not `useObsidian`) so this still renders in
// contexts with no ObsidianProvider mounted (Canvas.test.tsx's bare
// `<AppStoreProvider><Canvas /></AppStoreProvider>` fixtures) — Reject and
// Regenerate need no Obsidian handle at all, and Accept simply no-ops
// without one instead of crashing the whole Canvas.
import { useAppState, useAppStore, useOptionalObsidian } from "../state/context.js";
import { acceptPendingGeneration, rejectPendingGeneration, regeneratePendingGeneration } from "../state/actions.js";

export function ReviewBanner(): React.JSX.Element | null {
  const store = useAppStore();
  const obsidian = useOptionalObsidian();
  const active = useAppState((state) => state.pending.active);
  const partial = useAppState((state) => state.pending.partial);
  const canRegenerate = useAppState((state) => state.pending.sourceRequest !== null);

  if (!active) return null;

  return (
    // Live-testing report 2026-09-11: "Сделай accept reject regenerate
    // покрасивее ... пусть кнопки будут снизу с отступами друг от друга
    // чтобы не липли друг на друга" (make Accept/Reject/Regenerate
    // prettier -- put them at the bottom, with gaps so they don't stick
    // together). Root cause of the "stuck together" look: `.marble-review-
    // banner` had no CSS of its own at all (styles.ts) -- three bare
    // `<button>`s with none of the shared `.marble-button` styling every
    // other control in this file already uses, laid out with the browser's
    // own inline-flow default (no gap). Moved from top-center to
    // bottom-center (styles.ts's own glass-pill shell, the same visual
    // language `.marble-selection-toolbar` already established) and each
    // button now carries `.marble-button`, with Accept/Reject picking up
    // the same `--primary`/`--destructive` treatment their equivalents use
    // elsewhere (CardToolbar's own Enable/Disable Review, Delete).
    <div className="marble-review-banner">
      {partial && <span className="marble-review-banner__partial-label">Partial generation</span>}
      <button
        type="button"
        className="marble-review-banner__accept marble-button marble-button--primary"
        onClick={() => {
          const file = obsidian?.getFile();
          if (!obsidian || !file) return;
          void acceptPendingGeneration(store, obsidian.app, file);
        }}
      >
        Accept
      </button>
      <button
        type="button"
        className="marble-review-banner__reject marble-button marble-button--destructive"
        onClick={() => rejectPendingGeneration(store)}
      >
        Reject
      </button>
      {canRegenerate && (
        <button
          type="button"
          className="marble-review-banner__regenerate marble-button"
          onClick={() => void regeneratePendingGeneration(store)}
        >
          Regenerate
        </button>
      )}
    </div>
  );
}
