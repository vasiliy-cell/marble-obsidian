// Review's four-grade menu (CLIENT-095, docs/client/Review.md, "Rating":
// "the four grade buttons attach directly to the current review card as one
// unified menu (the same 'Selection toolbars' treatment client/Canvas.md
// describes for a selected card/edge/group's own action menu) ... sitting
// neatly below the card, not loose elsewhere in the view"). Rendered by
// CardNode.tsx itself, exactly once per session — the one card whose id is
// `review.queue[0]` — mirroring CardToolbar's use of the same shared
// `SelectionToolbar` shell. `placement="below"` is what actually moves it
// under the card instead of above (SelectionToolbar.tsx's default, used by
// every other selection's own toolbar). CLIENT-100: like CardToolbar, this
// now needs its own hand-projected `anchor` (canvasAdapter.ts's
// `computeCardToolbarAnchor`, the exact same one CardToolbar uses — this is
// the same card) since `SelectionToolbar` portals out of the card's own node
// wrapper rather than positioning CSS-relatively inside it. Each button is
// direct 1:1 wiring into `gradeCurrentReviewCard` — the Review Engine
// (REVIEW-002) remains the only place FSRS math happens, this component only
// supplies which grade the user picked.
import type { Card } from "@marble/types";
import { useAppState, useAppStore } from "../state/context.js";
import { gradeCurrentReviewCard } from "../state/actions.js";
import { Rating, type Grade } from "../services/reviewEngine.js";
import { computeCardToolbarAnchor } from "./canvasAdapter.js";
import { SelectionToolbar } from "./SelectionToolbar.js";

const GRADES: { label: string; grade: Grade }[] = [
  { label: "Again", grade: Rating.Again },
  { label: "Hard", grade: Rating.Hard },
  { label: "Good", grade: Rating.Good },
  { label: "Easy", grade: Rating.Easy },
];

export function ReviewGradeMenu({ card }: { card: Card }): React.JSX.Element {
  const store = useAppStore();
  const viewport = useAppState((state) => state.viewport);

  return (
    <SelectionToolbar
      className="marble-review-grade-menu"
      placement="below"
      anchor={computeCardToolbarAnchor(card, viewport)}
    >
      {GRADES.map(({ label, grade }) => (
        <button
          key={label}
          type="button"
          className={`marble-button marble-review-grade-menu__button marble-review-grade-menu__button--${label.toLowerCase()}`}
          onClick={() => gradeCurrentReviewCard(store, grade)}
        >
          {label}
        </button>
      ))}
    </SelectionToolbar>
  );
}
