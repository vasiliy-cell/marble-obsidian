// Start Review control (REVIEW-011, docs/client/Review.md, "Review
// session": "The user starts a session from a visible Start Review control
// in the Marble view (also exposed as an Obsidian command). The control
// shows the number of currently due cards; with zero due cards it
// communicates that instead of starting an empty session."). Recomputes the
// due count directly (`dueReviewCount`, state/actions.ts) on every render
// rather than caching it in Application State — cheap for a Canvas-sized
// card list, and keeps it accurate the moment a session ends and this
// button reappears.
//
// CLIENT-095 (docs/client/Review.md, "Review session": "a visible End
// Session control ... occupying that same fixed position Start Review held
// before the session began ... swapping in place for it rather than
// appearing somewhere new"). Previously End Session lived inside
// ReviewRatingBar's own bottom-center bar; it now swaps in for Start Review
// at this same slot instead — the same component (not a second control
// fighting over the same position) so "swaps in place for it" is
// structurally guaranteed rather than two independently-positioned buttons
// that merely happen to match coordinates. It stays visually and
// structurally distinct from the four grade buttons below (ReviewGradeMenu.
// tsx, attached to the current review card, not this fixed position) — "not
// a fifth item in their menu."
//
// Live-testing report 2026-09-11: this control briefly sat at a fixed
// `top: 48` unconditionally, directly below GenerateMapButton's own fixed
// `top: 8` slot (CLIENT-098's shared-size stack) — CLIENT-232 later made
// GenerateMapButton render nothing once the Canvas has any cards, leaving
// this control alone with an empty 40px gap above it where its now-hidden
// sibling used to be. Fixed to a conditional `top: 8`/`48` mirroring
// GenerateMapButton's own `hasCards` read (CLIENT-246) — but the project
// owner then had GenerateMapButton removed entirely (CLIENT-250, live-
// testing report: "убери на хуй эту кнопку generate map ... пусть в чате
// спрашивает" — Generate Map is superseded by asking Chat directly, same
// reasoning that already retired Improve Map, CLIENT-232), so this control
// no longer has any sibling to ever share the top slot with — back to a
// single fixed `top: 8`, unconditionally.
import { useAppState, useAppStore } from "../state/context.js";
import { dueReviewCount, endReviewSessionEarly, startReviewSession } from "../state/actions.js";

const TOP = 8;

export function StartReviewButton(): React.JSX.Element {
  const store = useAppStore();
  const active = useAppState((state) => state.review.active);
  const canvas = useAppState((state) => state.canvas);

  if (active) {
    return (
      <button
        type="button"
        className="marble-button marble-button--destructive marble-start-review-button marble-start-review-button--end-session marble-canvas-action-button"
        onClick={() => endReviewSessionEarly(store)}
        style={{ position: "absolute", top: TOP, left: 8, zIndex: 10 }}
      >
        End Session
      </button>
    );
  }

  const dueCount = canvas ? dueReviewCount(store) : 0;
  const nothingDue = dueCount === 0;

  return (
    <button
      type="button"
      className="marble-button marble-button--primary marble-start-review-button marble-canvas-action-button"
      disabled={nothingDue}
      onClick={() => {
        if (nothingDue) return;
        startReviewSession(store);
      }}
      style={{ position: "absolute", top: TOP, left: 8, zIndex: 10 }}
    >
      {nothingDue ? "Nothing due" : `Start Review (${dueCount})`}
    </button>
  );
}
