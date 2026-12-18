// CLIENT-203 (docs/client/Chat.md, project-owner decision 2026-08-29): a
// real vault-scoped, Obsidian-styled suggester replacing the native-OS
// `<input type="file">` treatment CLIENT-124/CLIENT-190 used for the Vault
// Note source type and the Canvas's "Add note from vault" NoteNode
// placement. Reuses wikilinkSuggest.ts's own `filterVaultFiles`/
// `VaultFileOption` -- the identical `[[`-autocomplete filter/ranking logic
// -- and mirrors WikilinkSuggestPopup.tsx's list rendering (role=listbox/
// option, active-highlight class, the mousedown-preventDefault-then-click
// pattern that keeps a host input/button from losing focus on select).
//
// Unlike WikilinkSuggestPopup, this isn't a floating popup tracking a caret
// mid-typing -- both call sites (AddSourceModal's Vault Note dialog,
// ContextMenu's "Add note from vault" submenu) need a self-contained
// search box, so this component owns its own query text input rather than
// a host textarea driving `detectWikilinkQuery` externally. `files` is the
// full unfiltered list, supplied by each Obsidian-aware caller from
// `app.vault.getMarkdownFiles()` -- this module itself stays free of any
// Obsidian import, same "pure, testable without a real vault" split
// wikilinkSuggest.ts/WikilinkSuggestPopup.tsx already established.
import { useMemo, useState } from "react";
import { filterVaultFiles, type VaultFileOption } from "./wikilinkSuggest.js";

export function VaultNoteSuggest({
  files,
  onSelect,
  placeholder = "Search vault notes…",
}: {
  files: VaultFileOption[];
  onSelect: (file: VaultFileOption) => void;
  placeholder?: string;
}): React.JSX.Element {
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState(0);
  const options = useMemo(() => filterVaultFiles(files, query), [files, query]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((current) => Math.min(current + 1, options.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((current) => Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = options[highlighted];
      if (chosen) onSelect(chosen);
    }
  }

  return (
    <div className="marble-vault-note-suggest">
      <input
        type="text"
        className="marble-vault-note-suggest__input"
        placeholder={placeholder}
        value={query}
        autoFocus
        onChange={(event) => {
          setQuery(event.target.value);
          setHighlighted(0);
        }}
        onKeyDown={handleKeyDown}
      />
      <ul className="marble-vault-note-suggest__list" role="listbox" aria-label="Vault notes">
        {options.length === 0 ? (
          <li className="marble-vault-note-suggest__empty">No matching notes</li>
        ) : (
          options.map((option, index) => (
            <li
              key={option.path}
              role="option"
              aria-selected={index === highlighted}
              className={
                index === highlighted
                  ? "marble-vault-note-suggest__item marble-vault-note-suggest__item--active"
                  : "marble-vault-note-suggest__item"
              }
              // Same reasoning as WikilinkSuggestPopup.tsx's identical pair:
              // preventDefault on mousedown keeps focus (and this list) from
              // being torn down by a blur before the click handler can select.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setHighlighted(index)}
              onClick={() => onSelect(option)}
            >
              {option.basename}
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
