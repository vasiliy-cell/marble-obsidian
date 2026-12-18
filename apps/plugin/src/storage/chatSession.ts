// Chat Session JSON persistence via Obsidian's official plugin storage APIs
// (docs/storage/Storage.md, "Local Plugin Storage": "must use the official
// plugin storage APIs, never hardcoded paths"; "Chat history (JSON)": "Each
// Canvas owns one conversation file... JSON is chosen deliberately —
// human-readable, easy to debug, Git-friendly ... no DB queries needed.").
//
// Keyed by Canvas `id`, not `title` — a rename must never orphan or collide
// a conversation, and this matches how plugin.db already keys every other
// per-canvas record (FSRS state, undo log, review log) by id rather than
// title (docs/client/Chat.md: "Each Canvas owns exactly one Chat Session,
// independent from Canvas data").
import type { App, Plugin } from "obsidian";
import type { ChatMessage } from "../state/types.js";

const CHATS_DIRNAME = "chats";

function requireManifestDir(plugin: Plugin): string {
  const dir = plugin.manifest.dir;
  if (!dir) {
    throw new Error("Plugin manifest has no storage directory (plugin not installed in a vault).");
  }
  return dir;
}

/** Join plugin storage path segments, collapsing any doubled slash. */
function joinPluginPath(...parts: string[]): string {
  return parts.join("/").replace(/\/+/g, "/");
}

function chatsDir(dir: string): string {
  return joinPluginPath(dir, CHATS_DIRNAME);
}

function chatSessionPath(dir: string, canvasId: string): string {
  return joinPluginPath(chatsDir(dir), `${canvasId}.chat.json`);
}

/** A Chat Session's full persisted shape: conversation history plus the
 * Composer's selected model/effort (docs/client/Chat.md, "Model & effort
 * selection": "Both selections persist per-Canvas (same Chat Session scope
 * as conversation history)"). `null` means no explicit selection -- the
 * provider's own default applies. */
export interface ChatSessionData {
  messages: ChatMessage[];
  model: string | null;
  effort: string | null;
}

function emptySession(): ChatSessionData {
  return { messages: [], model: null, effort: null };
}

/** Load `canvasId`'s Chat Session. Returns an empty conversation (no model/
 * effort selection) if none has been saved yet (a brand-new Canvas has no
 * prior chat). A file saved before CLIENT-217 (a bare `ChatMessage[]`, no
 * model/effort) still loads cleanly -- treated as having no selection. */
export async function loadChatSession(app: App, plugin: Plugin, canvasId: string): Promise<ChatSessionData> {
  const path = chatSessionPath(requireManifestDir(plugin), canvasId);
  if (!(await app.vault.adapter.exists(path))) return emptySession();
  const raw = await app.vault.adapter.read(path);
  const parsed = JSON.parse(raw) as ChatMessage[] | ChatSessionData;
  if (Array.isArray(parsed)) return { messages: parsed, model: null, effort: null };
  return { messages: parsed.messages, model: parsed.model ?? null, effort: parsed.effort ?? null };
}

/** Persist `canvasId`'s Chat Session to its own file, isolated from every
 * other canvas's conversation (docs/client/Chat.md: "Each Canvas owns
 * exactly one Chat Session"). Creates the `chats/` folder on first write. */
export async function saveChatSession(app: App, plugin: Plugin, canvasId: string, session: ChatSessionData): Promise<void> {
  const dir = requireManifestDir(plugin);
  const dirPath = chatsDir(dir);
  if (!(await app.vault.adapter.exists(dirPath))) {
    await app.vault.adapter.mkdir(dirPath);
  }
  await app.vault.adapter.write(chatSessionPath(dir, canvasId), JSON.stringify(session, null, 2));
}

/** Deletes `canvasId`'s Chat Session file, if any. Only ever touches this one
 * chat file — the Canvas lives in a wholly separate `.relief` file that this
 * module never reads or writes (docs/client/Chat.md: "Deleting a
 * conversation never modifies the Canvas."). */
export async function deleteChatSession(app: App, plugin: Plugin, canvasId: string): Promise<void> {
  const path = chatSessionPath(requireManifestDir(plugin), canvasId);
  if (await app.vault.adapter.exists(path)) {
    await app.vault.adapter.remove(path);
  }
}
