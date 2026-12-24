// Network + storage-layer service for the Knowledge Panel (CHAT-005,
// docs/client/Chat.md "Knowledge Panel"): the only sanctioned caller of
// api/client.ts's listSources/deleteSource and storage/sourcePrefs.ts for the
// client-local, per-Canvas enabled/disabled + Global Knowledge state
// (docs/client/Client.md: "Never calls SQLite or the backend directly;
// everything goes through services"). No backend PATCH endpoint exists for
// source status (docs/backend/API.md's Source API lists only upload/list/
// delete), so enable/disable and Global Knowledge never touch the network —
// only removal (a real DELETE) does.
import type { App, Plugin } from "obsidian";
import {
  deleteSource,
  listSources,
  updateSourceContent,
  uploadTextSource,
  uploadUrlSource,
  type UploadSourceResponse,
} from "../api/client.js";
import type { AddSourceInput, KnowledgeSource } from "../state/types.js";
import { loadSettings } from "../storage/settings.js";
import { loadSourcePrefs, saveSourcePrefs } from "../storage/sourcePrefs.js";

export interface KnowledgeSourcesSnapshot {
  sources: KnowledgeSource[];
  globalKnowledgeEnabled: boolean;
}

/** Fetches `canvasId`'s own sources (API-004's GET /sources?canvas_id=...)
 * and layers its per-Canvas enabled/disabled + Global Knowledge state
 * (storage/sourcePrefs.ts) on top. **Revised, project-owner decision
 * 2026-12-24** (live-testing report: a source added from one Canvas showed
 * up in every other Canvas's own Knowledge Panel, not just enabled there by
 * default): a source belongs to exactly one Canvas, the one it was added
 * from -- it never appears in any other Canvas's list at all, not merely
 * disabled by default there. `canvasId: null` (no open Canvas) returns an
 * empty, all-defaults snapshot without calling the network, matching
 * `addKnowledgeSource`'s own Canvas-required guard (now true for every
 * source kind, not just text/markdown). Reads `apiBaseUrl` from
 * settings.json (CLIENT-024: the Settings tab's "API endpoint" field must
 * actually redirect requests). */
export async function fetchKnowledgeSources(app: App, plugin: Plugin, canvasId: string | null): Promise<KnowledgeSourcesSnapshot> {
  if (!canvasId) return { sources: [], globalKnowledgeEnabled: true };
  const settings = await loadSettings(app, plugin);
  const [items, prefs] = await Promise.all([
    listSources(canvasId, null, settings.apiBaseUrl),
    loadSourcePrefs(app, plugin, canvasId),
  ]);
  const disabled = new Set(prefs.disabledSourceIds);
  return {
    sources: items.map((item) => ({ ...item, enabled: !disabled.has(item.id) })),
    globalKnowledgeEnabled: prefs.globalKnowledgeEnabled,
  };
}

/** Removes a source (API-004's DELETE /sources/:id; docs/client/Chat.md:
 * "deletes it ... never touches the Canvas"). Doesn't clean up any per-
 * Canvas disabled-state entry for it (storage/sourcePrefs.ts) — a dangling
 * disabled-id for a now-deleted source is inert (it simply never matches
 * anything in its Canvas's own source list again) and isn't worth scanning
 * every Canvas's own prefs file to scrub. Reads `apiBaseUrl` from
 * settings.json (CLIENT-024), same as `fetchKnowledgeSources`. */
export async function removeKnowledgeSource(app: App, plugin: Plugin, sourceId: string): Promise<void> {
  const settings = await loadSettings(app, plugin);
  await deleteSource(sourceId, null, settings.apiBaseUrl);
}

/** Uploads a new source via the endpoint matching `input.kind`
 * (docs/backend/API.md's Source API: /sources/upload for text|markdown,
 * /sources/url; docs/client/Chat.md, "Adding a source"). `canvasId` is
 * required for every kind now (**revised, project-owner decision
 * 2026-12-24**: a source belongs to exactly one Canvas from creation --
 * /sources/url previously had no Canvas association at all, which is
 * exactly how a URL source ended up visible from every Canvas). Doesn't
 * update `sources.items` itself -- the caller (state/actions.ts's
 * `addSource`) re-fetches the list afterward so the panel shows the
 * server-derived title (the DB row has no title column of its own; GET
 * /sources derives a display title from the source's first chunk). Reads
 * `apiBaseUrl` from settings.json (CLIENT-024), same as
 * `fetchKnowledgeSources`. Returns the upload response (id + status) --
 * CLIENT-190 needs the freshly-minted source id back to record it as a
 * NoteNode's own `sourceId` (docs/data-model/NoteNode.md, "Placement
 * registers a Source"); every pre-existing caller (AddSourceModal.tsx, via
 * state/actions.ts's `addSource`) already discarded this return value, so
 * returning it now is additive, not a behavior change for them. */
export async function addKnowledgeSource(
  app: App,
  plugin: Plugin,
  input: AddSourceInput,
  canvasId: string | null,
): Promise<UploadSourceResponse> {
  if (!canvasId) {
    throw new Error("Cannot add a source with no open Canvas.");
  }
  const settings = await loadSettings(app, plugin);
  switch (input.kind) {
    case "text":
    case "markdown":
      return uploadTextSource(canvasId, input.kind, input.content, null, settings.apiBaseUrl);
    case "url":
      return uploadUrlSource(input.url, canvasId, null, settings.apiBaseUrl);
  }
}

/** Re-syncs a live-synced `NoteNode` source's content in place via
 * `PUT /sources/:id/content` (API-010, docs/data-model/NoteNode.md, "Content
 * stays in sync") — preserves the source's own id, unlike `addKnowledgeSource`,
 * which would mint a new one and break the NoteNode's `sourceId` link.
 * CLIENT-197's debounced vault-modify watcher (state/noteSourceSync.ts) is
 * the only caller. Reads `apiBaseUrl` from settings.json (CLIENT-024), same
 * as every other function here. Propagates a failed request (offline, 5xx) —
 * the caller is responsible for the "fail silently, retry next trigger"
 * behavior (docs/data-model/NoteNode.md's own offline-tolerant framing). */
export async function syncNoteSourceContent(app: App, plugin: Plugin, sourceId: string, content: string): Promise<void> {
  const settings = await loadSettings(app, plugin);
  await updateSourceContent(sourceId, content, null, settings.apiBaseUrl);
}

/** Persists a source's enabled/disabled state for `canvasId` (docs/client/
 * Chat.md: "disabling takes the source out of AI context but keeps it in the
 * panel, so re-enabling later is one click"). Per-Canvas, client-local only
 * (storage/sourcePrefs.ts) — project-owner decision 2026-12-24: this used to
 * be a single vault-wide list, which meant a source enabled on one Canvas
 * stayed enabled on every other one too, including a brand-new Canvas that
 * had never seen it. */
export async function setSourceEnabledInPrefs(app: App, plugin: Plugin, canvasId: string, sourceId: string, enabled: boolean): Promise<void> {
  const prefs = await loadSourcePrefs(app, plugin, canvasId);
  const withoutId = prefs.disabledSourceIds.filter((id) => id !== sourceId);
  const disabledSourceIds = enabled ? withoutId : [...withoutId, sourceId];
  await saveSourcePrefs(app, plugin, canvasId, { ...prefs, disabledSourceIds });
}

/** Persists the Global Knowledge toggle for `canvasId` (docs/client/Chat.md:
 * "Pinned at the top of the panel is a Global Knowledge toggle ... It
 * toggles like any source."). Per-Canvas, client-local only, same rationale
 * as `setSourceEnabledInPrefs`. */
export async function setGlobalKnowledgeEnabledInPrefs(app: App, plugin: Plugin, canvasId: string, enabled: boolean): Promise<void> {
  const prefs = await loadSourcePrefs(app, plugin, canvasId);
  await saveSourcePrefs(app, plugin, canvasId, { ...prefs, globalKnowledgeEnabled: enabled });
}
