// Vault file-deletion hook (CHAT-012, docs/client/Chat.md, "Chat Session":
// "Deleting a Canvas may optionally remove its Chat Session (user setting, in
// the Settings tab, applied via a vault file-deletion hook)"). Extracted from
// main.ts, same "testable without a real Obsidian runtime" rationale as
// view/canvasCommands.ts, since main.ts itself is Obsidian-glue only
// (main.ts's own top comment: "no business logic"). Only ever *type*-imports
// "obsidian" (never `TFile`/`TFolder` as values) so this module needs no real
// Obsidian runtime under vitest — matches activateCanvasView.test.ts's own
// `{ path } as TFile` plain-object convention instead of `instanceof`.
import type { App, Plugin, TAbstractFile, TFile } from "obsidian";
import { fetchSettings } from "../services/settingsService.js";
import { removeChatSession } from "../services/chatSessionService.js";
import { removeSourcePrefs } from "../services/sourcePrefsService.js";
import { forgetCanvasPath, renameCanvasPath } from "../services/canvasIdRegistry.js";
import { VIEW_TYPE_CANVAS } from "./viewTypes.js";

const RELIEF_EXTENSION = "relief";

/** Structural check (not `instanceof` — see module doc comment): a `TFile`
 * is the only `TAbstractFile` subtype with an `extension` field. */
function isReliefFile(file: TAbstractFile): file is TFile {
  return "extension" in file && (file as TFile).extension === RELIEF_EXTENSION;
}

/** main.ts's `Vault.on("delete", ...)` listener body. No-op for anything
 * that isn't a tracked `.relief` file — `forgetCanvasPath` returns
 * `undefined` both for non-Canvas files and for a `.relief` file never
 * opened this session (services/canvasIdRegistry.ts's own doc comment) — or
 * when the setting is off (default; docs/storage/Storage.md's status quo,
 * "the .chat.json is left orphaned as today"). Always forgets the path
 * first regardless of the setting, since the file is gone either way and the
 * registry entry would otherwise dangle. */
export async function handleVaultDelete(app: App, plugin: Plugin, file: TAbstractFile): Promise<void> {
  if (!isReliefFile(file)) return;

  // Live-testing report 2026-12-24: deleting an open Canvas's `.relief` file
  // left its tab open, showing a now-pointless empty view over a file that
  // no longer exists. Every leaf still showing it (there may be more than
  // one -- duplicateCanvasGuard.ts's own scenario) gets closed; this always
  // runs, independent of `removeChatSessionOnCanvasDelete` below (a purely
  // visual tidy-up, not data cleanup).
  for (const leaf of app.workspace.getLeavesOfType(VIEW_TYPE_CANVAS)) {
    const view = leaf.view as { file?: { path?: string } };
    if (view.file?.path === file.path) leaf.detach();
  }

  const canvasId = forgetCanvasPath(file.path);
  if (!canvasId) return;

  const { removeChatSessionOnCanvasDelete } = await fetchSettings(app, plugin);
  if (!removeChatSessionOnCanvasDelete) return;
  await removeChatSession(app, plugin, canvasId);
  await removeSourcePrefs(app, plugin, canvasId);
}

/** main.ts's `Vault.on("rename", ...)` listener body. Keeps the registry
 * keyed by the file's current path across a rename/move, so a later delete
 * still resolves to the right Chat Session (services/canvasIdRegistry.ts's
 * `renameCanvasPath` doc comment). */
export function handleVaultRename(file: TAbstractFile, oldPath: string): void {
  if (!isReliefFile(file)) return;
  renameCanvasPath(oldPath, file.path);
}
