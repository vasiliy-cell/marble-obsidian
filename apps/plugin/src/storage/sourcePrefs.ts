// Source Prefs JSON persistence via Obsidian's official plugin storage APIs
// (docs/storage/Storage.md, "Local Plugin Storage": "must use the official
// plugin storage APIs, never hardcoded paths"). Mirrors storage/
// chatSession.ts's own shape exactly -- same "one file per Canvas id"
// rationale (docs/client/Chat.md, "Knowledge Panel": project-owner decision
// 2026-12-24, live-testing report: a source enabled on one Canvas stayed
// enabled on every other Canvas too, including a brand-new one -- "у меня
// есть небольшое подозрение что не создается отдельный чат под каждую
// Холстину" turned out to be this, not Chat Session bleed. Which sources
// are enabled, and whether Global Knowledge is on, are now per-Canvas state,
// same scope as the Chat Session itself -- not a vault-wide settings.json
// field anymore).
//
// Keyed by Canvas `id`, not `title`, for the same reason chatSession.ts is:
// a rename must never orphan or collide a Canvas's own source selection.
import type { App, Plugin } from "obsidian";

const SOURCE_PREFS_DIRNAME = "source-prefs";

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

function sourcePrefsDir(dir: string): string {
  return joinPluginPath(dir, SOURCE_PREFS_DIRNAME);
}

function sourcePrefsPath(dir: string, canvasId: string): string {
  return joinPluginPath(sourcePrefsDir(dir), `${canvasId}.sources.json`);
}

/** A Canvas's own Knowledge Panel selection: which sources it has
 * individually disabled, and whether Global Knowledge (the LLM's own
 * pretrained knowledge, docs/client/Chat.md) is on for it. The available
 * sources list itself is still vault-wide (API-004's GET /sources) -- only
 * which of them are active for a given Canvas's own AI requests is scoped
 * here. */
export interface SourcePrefsData {
  disabledSourceIds: string[];
  globalKnowledgeEnabled: boolean;
}

function defaultPrefs(): SourcePrefsData {
  return { disabledSourceIds: [], globalKnowledgeEnabled: true };
}

/** Load `canvasId`'s source prefs. Returns the default (nothing disabled,
 * Global Knowledge on) if none has been saved yet -- a brand-new Canvas has
 * no prior selection, same "new Canvas starts clean" expectation as a new
 * Chat Session. */
export async function loadSourcePrefs(app: App, plugin: Plugin, canvasId: string): Promise<SourcePrefsData> {
  const path = sourcePrefsPath(requireManifestDir(plugin), canvasId);
  if (!(await app.vault.adapter.exists(path))) return defaultPrefs();
  const raw = await app.vault.adapter.read(path);
  const parsed = JSON.parse(raw) as Partial<SourcePrefsData>;
  return {
    disabledSourceIds: parsed.disabledSourceIds ?? [],
    globalKnowledgeEnabled: parsed.globalKnowledgeEnabled ?? true,
  };
}

/** Persist `canvasId`'s source prefs to its own file, isolated from every
 * other Canvas's selection. Creates the `source-prefs/` folder on first
 * write. */
export async function saveSourcePrefs(app: App, plugin: Plugin, canvasId: string, prefs: SourcePrefsData): Promise<void> {
  const dir = requireManifestDir(plugin);
  const dirPath = sourcePrefsDir(dir);
  if (!(await app.vault.adapter.exists(dirPath))) {
    await app.vault.adapter.mkdir(dirPath);
  }
  await app.vault.adapter.write(sourcePrefsPath(dir, canvasId), JSON.stringify(prefs, null, 2));
}

/** Deletes `canvasId`'s source prefs file, if any. Only ever touches this
 * one file -- the Canvas lives in a wholly separate `.relief` file this
 * module never reads or writes. */
export async function deleteSourcePrefs(app: App, plugin: Plugin, canvasId: string): Promise<void> {
  const path = sourcePrefsPath(requireManifestDir(plugin), canvasId);
  if (await app.vault.adapter.exists(path)) {
    await app.vault.adapter.remove(path);
  }
}
