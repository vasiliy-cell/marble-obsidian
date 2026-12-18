// View type identifiers, kept in their own module with no Obsidian runtime
// import so non-view code (e.g. activateCanvasView.ts) can reference them
// without pulling in CanvasView.tsx's `import { ItemView } from "obsidian"`
// (obsidian's package has no runtime build outside the Obsidian app itself —
// vitest can only import it for types, never as a value).
export const VIEW_TYPE_CANVAS = "marble-canvas-view";
