// Manual mock for the "obsidian" package (ships no runtime JS, only type
// declarations -- "main": "" in its package.json -- since the real
// implementation is injected by the Obsidian app itself). Vitest/Jest auto-
// apply a root-level __mocks__/<pkg>.ts for any node_modules package without
// an explicit vi.mock() call. Only value-level exports actually imported by
// tested code need a stand-in here; everything else in "obsidian" is used
// as `import type`, which is erased at compile time and never touches this.
export function sanitizeHTMLToDom(html: string): DocumentFragment {
  return document.createRange().createContextualFragment(html);
}
