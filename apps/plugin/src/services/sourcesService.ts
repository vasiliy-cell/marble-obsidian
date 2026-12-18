// Network + storage-layer service for the Knowledge Panel (CHAT-005,
// docs/client/Chat.md "Knowledge Panel"): the only sanctioned caller of
// api/client.ts's listSources/deleteSource and storage/settings.ts for the
// client-local enabled/disabled + Global Knowledge state (docs/client/
// Client.md: "Never calls SQLite or the backend directly; everything goes
// through services"). No backend PATCH endpoint exists for source status
// (docs/backend/API.md's Source API lists only upload/list/delete), so
// enable/disable and Global Knowledge never touch the network — only
// removal (a real DELETE) does.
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
import { loadSettings, saveSettings } from "../storage/settings.js";

export interface KnowledgeSourcesSnapshot {
  sources: KnowledgeSource[];
  globalKnowledgeEnabled: boolean;
}

/** Fetches the user's persistent sources (API-004's GET /sources) and layers
 * the client-local enabled/disabled + Global Knowledge state on top
 * (settings.json). Sources are user-scoped, not per-canvas — this is not
 * called per Chat Session the way `fetchChatSession` is. Reads `apiBaseUrl`
 * from settings.json itself rather than taking it as a parameter (CLIENT-024:
 * the Settings tab's "API endpoint" field must actually redirect requests). */
export async function fetchKnowledgeSources(app: App, plugin: Plugin): Promise<KnowledgeSourcesSnapshot> {
  const settings = await loadSettings(app, plugin);
  const items = await listSources(null, settings.apiBaseUrl);
  const disabled = new Set(settings.disabledSourceIds);
  return {
    sources: items.map((item) => ({ ...item, enabled: !disabled.has(item.id) })),
    globalKnowledgeEnabled: settings.globalKnowledgeEnabled,
  };
}

/** Removes a source (API-004's DELETE /sources/:id; docs/client/Chat.md:
 * "deletes it ... never touches the Canvas"). Also drops any leftover
 * disabled-state entry for it, so a later source reusing the same id
 * (unlikely, but ids are backend-minted) doesn't inherit a stale disable.
 * Reads `apiBaseUrl` from settings.json (CLIENT-024), same as
 * `fetchKnowledgeSources`. */
export async function removeKnowledgeSource(app: App, plugin: Plugin, sourceId: string): Promise<void> {
  const settings = await loadSettings(app, plugin);
  await deleteSource(sourceId, null, settings.apiBaseUrl);
  if (settings.disabledSourceIds.includes(sourceId)) {
    await saveSettings(app, plugin, {
      ...settings,
      disabledSourceIds: settings.disabledSourceIds.filter((id) => id !== sourceId),
    });
  }
}

/** Uploads a new source via the endpoint matching `input.kind`
 * (docs/backend/API.md's Source API: /sources/upload for text|markdown,
 * /sources/url; docs/client/Chat.md, "Adding a source").
 * `canvasId` is required by /sources/upload's request shape but not by
 * /sources/url (API.md's request examples). Doesn't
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
  const settings = await loadSettings(app, plugin);
  switch (input.kind) {
    case "text":
    case "markdown":
      if (!canvasId) {
        throw new Error("Cannot add a source with no open Canvas.");
      }
      return uploadTextSource(canvasId, input.kind, input.content, null, settings.apiBaseUrl);
    case "url":
      return uploadUrlSource(input.url, null, settings.apiBaseUrl);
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

/** Persists a source's enabled/disabled state (docs/client/Chat.md:
 * "disabling takes the source out of AI context but keeps it in the panel,
 * so re-enabling later is one click"). Client-local only. */
export async function setSourceEnabledInSettings(app: App, plugin: Plugin, sourceId: string, enabled: boolean): Promise<void> {
  const settings = await loadSettings(app, plugin);
  const withoutId = settings.disabledSourceIds.filter((id) => id !== sourceId);
  const disabledSourceIds = enabled ? withoutId : [...withoutId, sourceId];
  await saveSettings(app, plugin, { ...settings, disabledSourceIds });
}

/** Persists the Global Knowledge toggle (docs/client/Chat.md: "Pinned at the
 * top of the panel is a Global Knowledge toggle ... It toggles like any
 * source."). Client-local only. */
export async function setGlobalKnowledgeEnabledInSettings(app: App, plugin: Plugin, enabled: boolean): Promise<void> {
  const settings = await loadSettings(app, plugin);
  await saveSettings(app, plugin, { ...settings, globalKnowledgeEnabled: enabled });
}
