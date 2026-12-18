// Obsidian Modal hosting the Add-source form (CHAT-007, docs/client/Chat.md,
// "Adding a source": "a large centered modal"). Mounts a React root and
// nothing else, same pattern as other Modal wrappers in this directory: the
// Modal is the only place
// that touches `app.vault` (listing/reading Vault Notes) and the store
// (state/actions.ts's `addSource`) directly; AddSourceForm itself stays pure.
//
// CLIENT-093: also the one place allowed to size the modal itself (`modalEl`
// has no React-visible props) ~50% larger, plus read the running source
// count straight off the store.
//
// CLIENT-124/CLIENT-190: the Vault Note dialog went from Obsidian's own
// `AbstractInputSuggest` note-search (CLIENT-093/CLIENT-108) to a native-OS
// file picker scoped to the vault's own folder (project-owner interim
// decision, Chat.md 2026-07-23).
//
// CLIENT-203 (project-owner decision 2026-08-29, reversing that interim):
// back to a real vault-scoped suggester, this time the `[[`-identical
// pattern already built for the wikilink popup (`VaultNoteSuggest.tsx`).
// `onSubmitVaultNote` now receives an already-vault-scoped path straight from
// that component (there's nothing outside `app.vault.getMarkdownFiles()` to
// pick), so it resolves a `TFile` directly off `app.vault` instead of
// validating a picked `File`'s on-disk path (`vaultScopedFile.ts`, now
// unused by any caller and removed).
import { App, Modal, type Plugin, type TFile } from "obsidian";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AppStore } from "../state/appStore.js";
import { addSource } from "../state/actions.js";
import { AddSourceForm } from "./AddSourceForm.js";
import { notifyMarbleModalOpened } from "./modalEvents.js";

export class AddSourceModal extends Modal {
  private root: Root | null = null;
  private readonly plugin: Plugin;
  private readonly store: AppStore;

  constructor(app: App, plugin: Plugin, store: AppStore) {
    super(app);
    this.plugin = plugin;
    this.store = store;
    // CLIENT-093: "sized roughly 50% larger than a bare default modal" --
    // scales whatever the active theme's own modal width/height variables
    // are (falling back to Obsidian's documented defaults if a theme leaves
    // them unset) rather than hardcoding a fixed pixel size.
    this.modalEl.addClass("marble-add-source-modal-host");
    // CLIENT-214: styles.ts's `.marble-add-source-modal-host .modal-close-
    // button { display: none }` rule (CLIENT-132) assumed Obsidian's own
    // default close button is always a descendant of `modalEl` -- live
    // testing found a second "×" still rendering on this modal, which is
    // also consistent with that button actually living as `containerEl`'s
    // own direct child (a sibling of `modalEl`, not inside it). Adding the
    // same host class to `containerEl` too makes the existing selector match
    // either structural placement, without touching any other modal (the
    // class stays scoped to this one).
    this.containerEl.addClass("marble-add-source-modal-host");
    // CLIENT-128: lightens Obsidian's own default `.modal-bg` dim to "a
    // modest darkening, not a heavy blackout" (styles.ts). Goes on
    // `containerEl`, not `modalEl` -- `.modal-bg` is `modalEl`'s sibling,
    // not its descendant.
    this.containerEl.addClass("marble-modal-scrim");
  }

  onOpen(): void {
    // modalEvents.ts: tells Canvas.tsx to close its own context menu if one
    // happened to be open (the two are otherwise unaware of each other).
    notifyMarbleModalOpened();
    // CLIENT-214 (first attempt) assumed Obsidian's own default close
    // control was `.modal-close-button` -- live testing on Obsidian 1.13.7
    // found it's actually `div.modal-header-button.mod-raised.clickable-icon`
    // (an SVG-icon `<div>`, not a text "×" `<button>` at all), so that
    // selector never matched anything and both close controls kept
    // rendering. Removing both selectors' matches covers the older and
    // current shape without guessing which one a given Obsidian release
    // uses. AddSourceForm renders its own corner "×" (CLIENT-132), so there
    // is always exactly one close control either way.
    this.containerEl.querySelector(".modal-close-button")?.remove();
    this.containerEl.querySelector(".modal-header-button.mod-raised.clickable-icon")?.remove();

    const sourceCount = this.store.getState().sources.items.length;
    const vaultNoteFiles = this.app.vault
      .getMarkdownFiles()
      .map((file) => ({ path: file.path, basename: file.basename }));

    this.root = createRoot(this.contentEl);
    this.root.render(
      <StrictMode>
        <AddSourceForm
          sourceCount={sourceCount}
          vaultNoteFiles={vaultNoteFiles}
          onDialogStepChange={(isDialogStep) =>
            this.modalEl.toggleClass("marble-add-source-modal-host--dialog", isDialogStep)
          }
          onClose={() => this.close()}
          onSubmitVaultNote={async (path) => {
            const note = this.app.vault.getAbstractFileByPath(path) as TFile | null;
            if (!note) throw new Error(`Note not found: ${path}`);
            const content = await this.app.vault.cachedRead(note);
            await addSource(this.store, this.app, this.plugin, { kind: "markdown", content });
            this.close();
          }}
          onSubmitUrl={async (url) => {
            await addSource(this.store, this.app, this.plugin, { kind: "url", url });
            this.close();
          }}
          onSubmitText={async (content) => {
            await addSource(this.store, this.app, this.plugin, { kind: "text", content });
            this.close();
          }}
          onSubmitFile={async (file) => {
            const content = await file.text();
            const kind = file.name.toLowerCase().endsWith(".md") ? "markdown" : "text";
            await addSource(this.store, this.app, this.plugin, { kind, content });
            this.close();
          }}
        />
      </StrictMode>,
    );
  }

  onClose(): void {
    this.root?.unmount();
    this.root = null;
    this.contentEl.empty();
  }
}
