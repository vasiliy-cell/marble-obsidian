// Storage-layer service: the only sanctioned caller of storage/chatSession.ts
// (docs/client/Client.md layers: React -> Application State -> ... ->
// Storage; "Never calls SQLite or the backend directly; everything goes
// through services"). Store actions call this module — never
// storage/chatSession.ts or the Vault API directly.
import type { App, Plugin } from "obsidian";
import { deleteChatSession, loadChatSession, saveChatSession, type ChatSessionData } from "../storage/chatSession.js";

export type { ChatSessionData };

export async function fetchChatSession(app: App, plugin: Plugin, canvasId: string): Promise<ChatSessionData> {
  return loadChatSession(app, plugin, canvasId);
}

export async function persistChatSession(app: App, plugin: Plugin, canvasId: string, session: ChatSessionData): Promise<void> {
  return saveChatSession(app, plugin, canvasId, session);
}

export async function removeChatSession(app: App, plugin: Plugin, canvasId: string): Promise<void> {
  return deleteChatSession(app, plugin, canvasId);
}
