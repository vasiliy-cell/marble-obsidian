// Knowledge Panel (docs/client/Chat.md, "Knowledge Panel (source panel)":
// "A small panel sits to the right of the chat and defines which persistent
// knowledge sources are available to the AI ... these stay active across all
// conversations until disabled or removed."). Fills the sibling slot next to
// `.marble-chat-panel` that AppLayout (CHAT-001) leaves for CHAT-005.
//
// The `+` button (CHAT-007) opens AddSourceModal via a dynamic `import()`
// rather than a static one: it pulls in Obsidian's real `Modal` class as a
// *value* (not just a type), and the "obsidian" package ships types only
// (esbuild.config.mjs marks it `external` -- Obsidian's own runtime supplies
// it) so a static import fails to resolve under vitest.
// KnowledgePanel.test.tsx exercises this path with `vi.mock`.
import { useAppState, useAppStore, useObsidian, type ObsidianEnv } from "../state/context.js";
import { removeSource, setGlobalKnowledgeEnabled, setSourceEnabled } from "../state/actions.js";
import type { AppStore } from "../state/appStore.js";
import { CloseIcon, sourceTypeIcon } from "./icons.js";

async function openAddSourceModal(store: AppStore, app: ObsidianEnv["app"], plugin: ObsidianEnv["plugin"]): Promise<void> {
  const { AddSourceModal } = await import("./AddSourceModal.js");
  new AddSourceModal(app, plugin, store).open();
}

export function KnowledgePanel(): React.JSX.Element {
  const store = useAppStore();
  const { app, plugin } = useObsidian();
  const sources = useAppState((state) => state.sources.items);
  const globalKnowledgeEnabled = useAppState((state) => state.sources.globalKnowledgeEnabled);

  return (
    <div className="marble-knowledge-panel">
      <div className="marble-knowledge-panel__add-row">
        <button
          type="button"
          className="marble-button marble-knowledge-panel__add"
          onClick={() => void openAddSourceModal(store, app, plugin)}
        >
          + Add source
        </button>
      </div>
      <div className="marble-knowledge-panel__header">
        <label className="marble-knowledge-panel__global-toggle">
          <input
            type="checkbox"
            checked={globalKnowledgeEnabled}
            onChange={(event) => void setGlobalKnowledgeEnabled(store, app, plugin, event.target.checked)}
          />
          Global Knowledge
        </label>
      </div>
      <ul className="marble-knowledge-panel__sources">
        {sources.map((source) => (
          <li
            key={source.id}
            className="marble-knowledge-source"
            data-source-id={source.id}
            data-enabled={source.enabled}
          >
            <span
              className={`marble-knowledge-source__icon marble-knowledge-source__icon--${source.type.toLowerCase()}`}
            >
              {sourceTypeIcon(source.type)}
            </span>
            <span className="marble-knowledge-source__title">{source.title}</span>
            <input
              type="checkbox"
              aria-label={`Enable ${source.title}`}
              checked={source.enabled}
              onChange={(event) => void setSourceEnabled(store, app, plugin, source.id, event.target.checked)}
            />
            <button
              type="button"
              className="marble-button marble-button--destructive marble-knowledge-source__remove"
              aria-label={`Remove ${source.title}`}
              onClick={() => void removeSource(store, app, plugin, source.id)}
            >
              <CloseIcon />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
