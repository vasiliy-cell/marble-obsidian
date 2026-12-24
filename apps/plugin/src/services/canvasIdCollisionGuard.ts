// Live-testing report 2026-12-24: two distinct Vault files ("Untitled.relief"
// and "Untitled 1.relief") carried the exact same embedded canvas `id` --
// confirmed root cause of chat history, Pending Canvas previews (state/
// actions.ts's `loadCanvasIntoStore` recovers a Pending Canvas by `canvas.id`
// alone), and Knowledge Panel sources all bleeding between two unrelated
// canvases -- none of those storage layers can tell two files with the same
// id apart. Obsidian's own native "Make a copy" duplicates a `.relief` file
// byte-for-byte, including this embedded id; Marble's own "New canvas" entry
// points (view/createCanvas.ts) always mint a fresh one via `mintId`, so this
// only happens via a path Marble doesn't control.
//
// Mitigation, not a full guarantee: `services/canvasIdRegistry.ts`'s registry
// is session-scoped (populated only as files are opened this session), so
// this only catches a collision once BOTH files have been opened at least
// once in the current Obsidian session -- a restart followed by opening only
// the never-before-seen duplicate alone would miss it until the original is
// also opened. Whichever file is opened SECOND in a session is the one
// rekeyed (deterministic, and never destructive: the file keeps all its own
// card content -- it just starts a fresh, empty chat/sources/pending history
// instead of inheriting the other file's).
import type { App, TFile } from "obsidian";
import { loadCanvas, saveCanvas } from "../storage/reliefFile.js";
import { findPathClaimingId } from "./canvasIdRegistry.js";
import { mintId } from "../state/actions.js";

/** If `file`'s own embedded canvas id is already claimed by a different,
 * currently-known `.relief` path, mints it a fresh id and persists the
 * rewrite immediately -- so every subsequent read this file open triggers
 * (loadCanvasIntoStore, chat session, source prefs, pending recovery) sees
 * the new, uncontaminated id instead. No-op if the id isn't claimed by
 * anything else yet. */
export async function resolveCanvasIdCollision(app: App, file: TFile): Promise<void> {
  const { canvas } = await loadCanvas(app, file);
  const claimedBy = findPathClaimingId(canvas.id);
  if (claimedBy === undefined || claimedBy === file.path) return;
  await saveCanvas(app, file, { ...canvas, id: mintId() });
}
