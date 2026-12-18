// Thin pass-through over storage/settings.ts (docs/client/Client.md:
// "Never calls SQLite or the backend directly; everything goes through
// services") — the sanctioned way for view/SettingsTab.tsx and
// view/CanvasView.tsx to read/write the full settings.json object.
import type { App, Plugin } from "obsidian";
import { loadSettings, saveSettings, type PluginSettings } from "../storage/settings.js";

export type { PluginSettings };

export async function fetchSettings(app: App, plugin: Plugin): Promise<PluginSettings> {
  return loadSettings(app, plugin);
}

/** Merges `patch` onto the freshest settings.json on disk (not a caller-held
 * snapshot), so a concurrent write from another sanctioned caller is never
 * clobbered. */
export async function updateSettings(app: App, plugin: Plugin, patch: Partial<PluginSettings>): Promise<void> {
  const latest = await loadSettings(app, plugin);
  await saveSettings(app, plugin, { ...latest, ...patch });
}
