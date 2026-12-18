// Shared between CardNode.tsx (drives the JS timeouts that gate isFlipping/
// labelSide) and styles.ts (interpolated into the CSS transition duration)
// so the two can never drift out of sync with each other -- see CardNode.tsx's
// own comment on why the label itself lags to exactly half of this value.
//
// CLIENT-174 (project-owner report 2026-08-02, live testing: "it flips fast,
// I can't really tell if it's a genuine 3D rotation"): slowed from the
// original 260ms so the rotation reads clearly as a real 3D flip rather than
// a near-instant swap.
export const FLIP_DURATION_MS = 600;
