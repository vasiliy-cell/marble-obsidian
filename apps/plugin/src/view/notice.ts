// The real Obsidian `Notice` class as a *value*, isolated in its own file
// for the same reason obsidianMarkdownRuntime.ts documents: the "obsidian"
// npm package ships types only (`"main": ""`, no runtime JS), so a file that
// imports it as a value fails to resolve under vitest. Callers reach this
// file only via a dynamic `import()`, mirroring AddSourceModal.tsx's own
// "never imported directly by a test" convention — most callers' own test
// files mock this module wholesale instead.
import { Notice } from "obsidian";

/** CLIENT-202: a visible, always-on-screen error surface for failures that
 * must not be missed inside the Chat panel's collapsed-by-default messages
 * (docs/client/Chat.md's `chatCollapsed` default) — e.g. a dead backend on
 * Generate/Improve Map. Mirrors main.ts's existing `new Notice(...)`
 * convention for review-session outcomes. `durationMs` matches Obsidian's
 * own `Notice` constructor (`0` = stays until manually dismissed instead of
 * auto-hiding) — omit it for the default auto-dismiss timing. */
export function showErrorNotice(message: string, durationMs?: number): void {
  new Notice(message, durationMs);
}

/** Generic (non-error) `Notice`, same isolation as `showErrorNotice` above —
 * used for transient progress messages (e.g. local-server bootstrap steps)
 * that aren't failures. */
export function showNotice(message: string, durationMs?: number): void {
  new Notice(message, durationMs);
}
