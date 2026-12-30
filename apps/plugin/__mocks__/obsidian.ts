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

// Minimal stand-in for Obsidian's real `Modal` base class -- enough for a
// subclass (AddSourceModal.tsx, ImportCanvasModal.tsx) to be *imported*
// without the module evaluation itself throwing ("Class extends value
// undefined is not a constructor") the moment any test transitively pulls
// one in (e.g. via AppLayout.tsx -> ImportCanvasButton.tsx). These Modal
// subclasses are themselves untested here, same established convention as
// AddSourceModal.tsx (their logic lives in plain, directly-tested functions
// -- state/actions.ts, services/canvasImport.ts -- not in the Modal glue
// itself), so this only needs to exist, not behave identically to the real
// Obsidian base class.
export class Modal {
  app: unknown;
  modalEl: HTMLElement = document.createElement("div");
  containerEl: HTMLElement = document.createElement("div");
  contentEl: HTMLElement = document.createElement("div");
  constructor(app: unknown) {
    this.app = app;
  }
  open(): void {
    this.onOpen();
  }
  close(): void {
    this.onClose();
  }
  onOpen(): void {}
  onClose(): void {}
}

// Minimal stand-in for Obsidian's real `TFile` -- only used via
// `instanceof` checks (e.g. ImportCanvasModal.tsx), never constructed
// directly by any plugin code this mock needs to support.
export class TFile {}
