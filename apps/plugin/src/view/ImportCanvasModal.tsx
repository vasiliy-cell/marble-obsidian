// Obsidian Modal hosting the Import-an-Obsidian-Canvas picker (CLIENT-256,
// docs/client/Canvas.md "Importing an Obsidian Canvas"). Same shell pattern
// as AddSourceModal.tsx: the Modal is the only place that touches
// `app.vault` and the store directly; the picker itself is a single,
// already-built component (VaultNoteSuggest.tsx, the same `[[`-identical
// suggester AddSourceModal's own Vault Note type and ContextMenu's "Add
// note from vault" already use), just fed `.canvas` files instead of
// markdown ones -- no new suggester component needed.
import { App, Modal, TFile, type Plugin } from "obsidian";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppStore } from "../state/appStore.js";
import { importObsidianCanvas } from "../state/actions.js";
import { VaultNoteSuggest } from "./VaultNoteSuggest.js";
import { notifyMarbleModalOpened } from "./modalEvents.js";

/** Resolves one of JSON Canvas's six numbered color presets to a real CSS
 * color by reading the *live* Obsidian theme's own `--canvas-color-N`
 * custom property (docs/client/Canvas.md: "so an imported map's colors
 * match what the same file already looked like in native Canvas, under
 * whatever theme the user has active") -- falls back to Obsidian's own
 * stock default palette for a theme that happens to leave one of these
 * unset, rather than an empty/invisible color. */
const STOCK_PRESET_FALLBACK: Record<string, string> = {
  "1": "#e93147",
  "2": "#e0ac00",
  "3": "#d4b800",
  "4": "#44cf6e",
  "5": "#53dfdd",
  "6": "#a882ff",
};

function resolveCanvasColorPreset(preset: string): string {
  const fromTheme = getComputedStyle(document.body).getPropertyValue(`--canvas-color-${preset}`).trim();
  return fromTheme || STOCK_PRESET_FALLBACK[preset] || DEFAULT_FALLBACK_COLOR;
}
const DEFAULT_FALLBACK_COLOR = "#94a3b8";

export class ImportCanvasModal extends Modal {
  private root: Root | null = null;
  private readonly plugin: Plugin;
  private readonly store: AppStore;

  constructor(app: App, plugin: Plugin, store: AppStore) {
    super(app);
    this.plugin = plugin;
    this.store = store;
    this.modalEl.addClass("marble-add-source-modal-host");
    this.containerEl.addClass("marble-add-source-modal-host");
    this.containerEl.addClass("marble-modal-scrim");
  }

  onOpen(): void {
    notifyMarbleModalOpened();
    this.containerEl.querySelector(".modal-close-button")?.remove();
    this.containerEl.querySelector(".modal-header-button.mod-raised.clickable-icon")?.remove();

    const canvasFiles = this.app.vault
      .getFiles()
      .filter((file) => file.extension === "canvas")
      .map((file) => ({ path: file.path, basename: file.basename }));

    this.root = createRoot(this.contentEl);
    this.root.render(
      <StrictMode>
        <div className="marble-add-source-modal">
          <h2 className="marble-add-source-modal__title">Import an Obsidian Canvas</h2>
          <p className="marble-add-source-modal__count">
            Pick a <code>.canvas</code> file from this vault. Its cards, groups, and connections are added to this
            Canvas at the same positions, sizes, and colors — nothing is auto-arranged.
          </p>
          {canvasFiles.length === 0 ? (
            <p className="marble-add-source-modal__count">No .canvas files found in this vault.</p>
          ) : (
            <VaultNoteSuggest
              files={canvasFiles}
              placeholder="Search .canvas files…"
              onSelect={(file) => {
                void this.handleSelect(file.path);
              }}
            />
          )}
        </div>
      </StrictMode>,
    );
  }

  private async handleSelect(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return;
    const raw = await this.app.vault.cachedRead(file);
    importObsidianCanvas(this.store, raw, { resolveColor: resolveCanvasColorPreset });
    this.close();
  }

  onClose(): void {
    this.root?.unmount();
    this.root = null;
    this.contentEl.empty();
  }
}
