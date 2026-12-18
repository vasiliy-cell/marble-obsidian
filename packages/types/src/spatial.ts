// Shared spatial primitives. Canonical: docs/data-model/Canvas.md

export interface Position {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Canvas camera state — zoom/pan plus which Card (if any) currently has focus. */
export interface ViewportState {
  zoom: number;
  pan: Position;
  focusedCardId?: string;
}
