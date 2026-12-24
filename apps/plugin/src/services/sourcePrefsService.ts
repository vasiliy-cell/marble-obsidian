// Storage-layer service: the only sanctioned caller of storage/
// sourcePrefs.ts (docs/client/Client.md layers: React -> Application State
// -> ... -> Storage; "Never calls SQLite or the backend directly; everything
// goes through services"). Mirrors services/chatSessionService.ts's own
// shape exactly.
import type { App, Plugin } from "obsidian";
import { deleteSourcePrefs } from "../storage/sourcePrefs.js";

/** Deletes `canvasId`'s source prefs, if any (view/canvasFileEvents.ts's
 * `handleVaultDelete`, same gate as `removeChatSession` -- the
 * `removeChatSessionOnCanvasDelete` setting, since both are per-Canvas files
 * that would otherwise orphan when their Canvas is deleted). */
export async function removeSourcePrefs(app: App, plugin: Plugin, canvasId: string): Promise<void> {
  return deleteSourcePrefs(app, plugin, canvasId);
}
