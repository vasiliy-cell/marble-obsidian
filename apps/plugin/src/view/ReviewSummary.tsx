// Review session completion summary (docs/client/Review.md, "Session
// completion": "The user gets: completed-card count, a performance summary,
// and next-review info ... shown as a single, prominent, centered summary
// panel (not a small inline strip tucked to one side), matching the weight
// of finishing a whole study session"). Rendered over the Canvas once
// `gradeCurrentReviewCard` (state/actions.ts) empties the queue and sets
// `review.summary`; dismissing it (or starting another session) clears it
// back to `null`. The Canvas underneath stays fully editable the whole time
// (Review.md: "The Canvas stays fully editable before, during, and after a
// session.") — this is a non-blocking overlay, not a modal.
//
// CLIENT-095: previously a bare top-center strip with no panel chrome of its
// own (no background/border/shadow — just its four bits of plain text
// absolutely positioned over the Canvas). Centered both axes now
// (`top`/`left: 50%` + a matching `translate`, not just the horizontal half
// of that) inside a real card-like panel (`.marble-review-summary`,
// styles.ts) reusing the same token-scale background/border/shadow/radius
// every other floating panel in this codebase already uses (CLIENT-072's
// system) — so it reads with the same weight as, say, `ReviewSummary`'s
// sibling `SelectionToolbar` chrome, not a stray label. The count is its own
// large heading (`__completed-count`); the four grades render as a row of
// stat tiles (`__grade-counts`) instead of a plain `<ul>`, matching "a
// performance summary" more than a bare list would.
import { useAppState, useAppStore } from "../state/context.js";
import { dismissReviewSummary } from "../state/actions.js";
import { Rating, type Grade } from "../services/reviewEngine.js";

const GRADE_LABELS: { label: string; grade: Grade }[] = [
  { label: "Again", grade: Rating.Again },
  { label: "Hard", grade: Rating.Hard },
  { label: "Good", grade: Rating.Good },
  { label: "Easy", grade: Rating.Easy },
];

function formatNextReview(nextReviewDate: string | null): string {
  if (!nextReviewDate) return "No cards scheduled";
  return new Date(nextReviewDate).toLocaleString();
}

export function ReviewSummary(): React.JSX.Element | null {
  const store = useAppStore();
  const summary = useAppState((state) => state.review.summary);

  if (!summary) return null;

  return (
    <div
      className="marble-review-summary"
      style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%, -50%)" }}
    >
      <div className="marble-review-summary__title">Session complete</div>
      <div className="marble-review-summary__completed-count">{summary.completedCount} cards reviewed</div>
      <ul className="marble-review-summary__grade-counts">
        {GRADE_LABELS.map(({ label, grade }) => (
          <li
            key={label}
            className={`marble-review-summary__grade-counts-item marble-review-summary__grade-counts-item--${label.toLowerCase()}`}
          >
            <span className="marble-review-summary__grade-counts-item-label">{label}</span>
            <span className="marble-review-summary__grade-counts-item-value">{summary.gradeCounts[grade] ?? 0}</span>
          </li>
        ))}
      </ul>
      <div className="marble-review-summary__next-review">Next review: {formatNextReview(summary.nextReviewDate)}</div>
      <button
        type="button"
        className="marble-button marble-review-summary__close"
        onClick={() => dismissReviewSummary(store)}
      >
        Close
      </button>
    </div>
  );
}
