// Storage-layer service: the only sanctioned caller of storage/pluginDb.ts
// (docs/client/Client.md: "Never calls SQLite or the backend directly;
// everything goes through services"). Components and store actions call
// this module — never storage/pluginDb.ts or the sql.js Database directly.
import type { App, Plugin } from "obsidian";
import { PluginDatabase } from "../storage/pluginDb.js";

export type { PluginDatabase } from "../storage/pluginDb.js";

export async function openPluginDatabase(app: App, plugin: Plugin): Promise<PluginDatabase> {
  return PluginDatabase.load(app, plugin);
}

export async function closePluginDatabase(db: PluginDatabase): Promise<void> {
  return db.close();
}
