// Live-testing report 2026-12-24: clicking the Canvas's header title (the
// native `.view-header-title` element Obsidian renders above the content,
// not the tab label) did nothing -- Obsidian's own built-in click-to-rename
// behavior only applies to MarkdownView, not a custom FileView like this
// one, and there's no public ItemView API to opt into it. Patches the
// element directly via its well-known (if not formally typed/public) CSS
// class, matching the common Obsidian community-plugin convention for this
// exact gap.
import type { App, TFile } from "obsidian";

/** `newBasename`'s path in the same folder as `file`, keeping its
 * extension. A pure function so the renaming logic is testable without a
 * real DOM/click sequence. */
export function renamedPath(file: TFile, newBasename: string): string {
  const folder = file.parent && file.parent.path !== "/" ? `${file.parent.path}/` : "";
  return `${folder}${newBasename}.${file.extension}`;
}

/** Wires a click-to-rename interaction onto `titleEl` (the view's
 * `.view-header-title` element) for `getFile()`'s current file. Returns a
 * cleanup function (`Component.register`'s expected shape). A click while
 * already editing is ignored rather than nesting a second input. Renames
 * via `app.fileManager.renameFile` -- the same API Obsidian's own rename UI
 * uses, so links/backlinks update the normal way. */
export function wireTitleRename(titleEl: HTMLElement, app: App, getFile: () => TFile | null): () => void {
  let editing = false;

  const onClick = () => {
    const file = getFile();
    if (!file || editing) return;
    editing = true;

    const originalText = titleEl.textContent ?? "";
    const input = document.createElement("input");
    input.className = "marble-title-rename-input";
    input.value = file.basename;
    titleEl.textContent = "";
    titleEl.appendChild(input);
    input.focus();
    input.select();

    const finish = async (commit: boolean): Promise<void> => {
      if (!editing) return;
      editing = false;
      const newBasename = input.value.trim();
      input.remove();

      if (!commit || !newBasename || newBasename === file.basename) {
        titleEl.textContent = originalText;
        return;
      }
      titleEl.textContent = newBasename;
      try {
        await app.fileManager.renameFile(file, renamedPath(file, newBasename));
      } catch {
        titleEl.textContent = originalText;
      }
    };

    input.addEventListener("keydown", (evt) => {
      if (evt.key === "Enter") {
        evt.preventDefault();
        void finish(true);
      } else if (evt.key === "Escape") {
        evt.preventDefault();
        void finish(false);
      }
    });
    input.addEventListener("blur", () => void finish(true));
  };

  titleEl.addEventListener("click", onClick);
  return () => titleEl.removeEventListener("click", onClick);
}
