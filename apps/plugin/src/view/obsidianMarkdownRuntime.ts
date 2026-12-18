// CLIENT-188: the real `Component`/`MarkdownRenderer` values, isolated in
// their own file. The npm "obsidian" package ships types only (package.json
// `"main": ""` -- no runtime JS at all; the real implementations only exist
// inside a live Obsidian process), so a file that imports these as *values*
// fails Vite's import-analysis at transform time -- even for a dynamic
// `import("obsidian")`, even when nothing ever calls the code path that
// contains it, even with `vi.mock("obsidian", ...)` in place (mocking
// replaces the module at execution time; it can't rescue a specifier Vite
// already failed to resolve while building the module graph). This mirrors
// why AddSourceModal.tsx (real `Modal` as a
// value) is always reached via `await import(...)` from its call site and
// never imported
// directly by a test. ObsidianMarkdown.tsx's default (no-props-override)
// path reaches this file the same way -- dynamically, only when actually
// rendering for real -- so unit tests that inject their own
// `createComponent`/`render` props never trigger the import and never pay
// this file's resolution cost.
import { Component, MarkdownRenderer } from "obsidian";
import type { App } from "obsidian";

export function createComponent(): Component {
  return new Component();
}

export function render(
  app: App,
  markdown: string,
  el: HTMLElement,
  sourcePath: string,
  component: Component,
): Promise<void> {
  return MarkdownRenderer.render(app, markdown, el, sourcePath, component);
}
