// In-memory `.relief` path -> canvas id registry (CHAT-012). Lets
// view/canvasFileEvents.ts resolve which Chat Session (storage/chatSession.ts,
// keyed by canvas id) belongs to a `.relief` file Obsidian just told us was
// deleted. Obsidian's `Vault.on("delete", ...)` fires once the file is
// already gone from the adapter, so the id can't be read back from the file
// at that point — it has to be cached while the file is still readable.
// Populated by CanvasView.onLoadFile, the one place a `.relief` file's canvas
// id and Vault path are both known at once. A `.relief` file deleted without
// ever being opened this session has no entry — its Chat Session (if any) is
// left orphaned, same as every canvas's Chat Session was before CHAT-012.
const canvasIdByPath = new Map<string, string>();

/** Records that the `.relief` file at `path` holds Canvas `canvasId`. */
export function rememberCanvasId(path: string, canvasId: string): void {
  canvasIdByPath.set(path, canvasId);
}

/** Keeps a tracked canvas's entry alive across a Vault rename (main.ts's
 * "rename" listener) — otherwise a rename-then-delete would silently drop
 * the mapping and leave that canvas's Chat Session unreachable. */
export function renameCanvasPath(oldPath: string, newPath: string): void {
  const canvasId = canvasIdByPath.get(oldPath);
  if (canvasId === undefined) return;
  canvasIdByPath.delete(oldPath);
  canvasIdByPath.set(newPath, canvasId);
}

/** Looks up and forgets `path`'s canvas id (main.ts's "delete" listener) —
 * one-shot, since the file no longer exists once this is called. `undefined`
 * when `path` was never registered (see module doc comment). */
export function forgetCanvasPath(path: string): string | undefined {
  const canvasId = canvasIdByPath.get(path);
  canvasIdByPath.delete(path);
  return canvasId;
}

/** The path already registered as holding `canvasId`, if any (services/
 * canvasIdCollisionGuard.ts: two distinct `.relief` files must never share
 * one id — everything client-local keyed by canvas id, chat session,
 * source prefs, Pending-crash-recovery, would otherwise bleed between them).
 * `undefined` both when no path holds this id yet and when `canvasId` simply
 * isn't registered at all — same "unknown" meaning either way for this
 * lookup's one caller. */
export function findPathClaimingId(canvasId: string): string | undefined {
  for (const [path, id] of canvasIdByPath) {
    if (id === canvasId) return path;
  }
  return undefined;
}
