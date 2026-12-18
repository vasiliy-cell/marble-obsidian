// CLIENT-198 (docs/client/Canvas.md "Card interaction states"/"Editing";
// docs/client/Client.md's Markdown table; owner decision 2026-08-28: Card
// edit mode becomes native Live Preview -- renders Markdown everywhere
// except the focused line/block, exactly like Obsidian's own editor -- for
// every card type). Resolves Obsidian's internal, no-`TFile`-backed Live
// Preview editor via the community "embeddable markdown editor" pattern:
// `app.embedRegistry.embedByExtension.md(...)` builds a throwaway markdown
// embed component; flipping it into edit mode lazily constructs a real
// internal editor instance (`.editMode`) via Obsidian's own `showEditor()`.
//
// CLIENT-207 (first fix): this module's original version (CLIENT-198)
// assumed the internal editor's constructor took a plain `{ value, onChange,
// onBlur, onEscape }` config bag -- it never did.
//
// CLIENT-207 (second fix, 2026-08-31, live-tested against a real Obsidian
// 1.13.7 process via chrome-devtools after the first fix still crashed live
// -- "Cannot read properties of undefined (reading 'workspace')"): the first
// fix's own replacement contract was *also* wrong. It assumed the resolved
// class's third constructor argument was a hand-built `MarkdownFileInfo`-
// shaped owner object (`{ app, file: null, getMode, onMarkdownScroll }`) and
// called `new Ctor(app, containerEl, owner)` directly. Live inspection of
// the actual resolved constructor's source found: (1) it takes exactly ONE
// argument, the owner; (2) that owner must be the real embed component
// itself, not a fabricated stand-in -- confirmed live via
// `embed.editMode.owner === embed`; (3) the owner needs far more than
// `getMode`/`onMarkdownScroll` (the constructor also reads `owner.editorEl`,
// `owner.useIframe`, and calls `owner.onMarkdownFold()`), all of which only
// the real embed component actually provides. Obsidian's own `showEditor()`
// already constructs a fully-correct `.editMode` using the embed as owner --
// this module now uses that instance directly instead of ever calling `new
// Ctor(...)` itself. Content still loads via `instance.set(data, clear)`
// (`MarkdownSubView.set`) and edits are still read by overriding
// `instance.onUpdate(update, changed)`, both confirmed live to behave
// exactly as CLIENT-207's first pass assumed -- only the construction step
// itself was wrong.
//
// None of this is public API: no exported class, no documented shape, no
// stability guarantee across Obsidian releases -- every internal-shape
// access below is feature-detected (`typeof x === "function"` before ever
// calling it); any missing/mismatched shape returns `null` rather than
// throwing, so a future Obsidian release that changes this internal widget
// degrades to `CardEditor`'s plain textarea (CardNode.tsx, the permanent
// fallback) -- never a crashed Canvas.
import type { App, Editor, TFile } from "obsidian";

export interface EmbeddedMarkdownEditorOptions {
  value: string;
  onChange?: (value: string) => void;
  onBlur?: () => void;
  onEscape?: () => void;
}

export interface EmbeddedMarkdownEditorHandle {
  getValue(): string;
  setValue(value: string): void;
  focusAt(offset: number): void;
  /** CLIENT-199 (docs/client/Canvas.md, "Reading": drop the double-click's
   *  cursor "at the position on the rendered content that was actually
   *  double-clicked"). Maps raw viewport coordinates onto a document
   *  character offset via CodeMirror's own `EditorView.posAtCoords` --
   *  feature-detected through the internal editor's public `.editor.cm`
   *  escape hatch (a real CodeMirror 6 `EditorView`, present whenever the
   *  internal editor is CM6-backed, which every internal Live Preview
   *  editor this module resolves is). Returns `null` when `.cm` or
   *  `.posAtCoords` isn't there, or the coordinates don't resolve to a
   *  document position -- same feature-detected, never-throws contract as
   *  every other access in this module; the caller's job is to fall back to
   *  whatever position estimate it already had. */
  posAtCoords(clientX: number, clientY: number): number | null;
  /** CLIENT-204 (CardNode.tsx's `LivePreviewCardEditor`, image paste):
   *  inserts (or replaces the current selection with) `text` at the
   *  editor's own cursor -- `Editor.replaceSelection`, real public Obsidian
   *  `Editor` API (unlike `.cm` above), so this needs no extra feature
   *  detection beyond the same try/catch every other handle method already
   *  uses. */
  insertAtCursor(text: string): void;
  destroy(): void;
}

/** The shape this module actually depends on for the lifetime of an editor:
 *  a public Obsidian `Editor` (`getValue`/`setValue`/`setCursor`/`focus`,
 *  all real `obsidian` public API) exposed on the internal editor instance
 *  as `.editor`, plus the real (`MarkdownSubView`/`MarkdownBaseView`)
 *  `.set()`/`.onUpdate()`/`.cm`/`.destroy()` members. Declared narrowly, and
 *  re-checked at the point of use anyway (below) -- this exists only so the
 *  rest of the file reads as ordinary TypeScript, not as documentation this
 *  code actually trusts. */
interface InternalMarkdownEditorInstance {
  editor?: Editor;
  /** Real CodeMirror 6 view (`MarkdownBaseView.cm`) -- `.dom` is the actual
   *  editable DOM node CM6 owns, the only place blur/Escape can be observed
   *  now that the real contract has no `onBlur`/`onEscape` constructor
   *  callbacks. */
  cm?: { dom?: HTMLElement };
  /** `MarkdownSubView.set(data, clear)` -- the real way to load content
   *  into this editor; there is no `value` constructor field. */
  set?: (data: string, clear: boolean) => void;
  /** `MarkdownBaseView`'s own CM6 update-listener hook -- overridden per
   *  instance (not subclassed, since this module never constructs the class
   *  itself -- see the header comment) to read the changed document back
   *  out via `.editor.getValue()` and forward it to the caller's
   *  `onChange`; there is no `onChange` constructor field. */
  onUpdate?: (update: unknown, changed: boolean) => void;
  destroy?: () => void;
  unload?: () => void;
}

/** The real embed component `app.embedRegistry.embedByExtension.md(...)`
 *  returns (Obsidian's own `EmbedMarkdownComponent`). CLIENT-207's second
 *  fix (2026-08-31): this component IS the internal editor's `owner` --
 *  confirmed live via `embed.editMode.owner === embed` -- once `editable =
 *  true` and `showEditor()` are called on it, Obsidian's own code
 *  constructs a fully-correct `.editMode` using itself as owner. This
 *  module never constructs that internal editor class directly; it only
 *  ever drives this real embed through its own public `showEditor()`. */
interface EditableMarkdownEmbed {
  editable?: boolean;
  showEditor?: () => void;
  editMode?: InternalMarkdownEditorInstance;
  destroy?: () => void;
  unload?: () => void;
}

/** The two fields `embedByExtension.md(...)` actually needs from its
 *  context argument -- the real (`obsidian-typings`) `EmbedContext` has
 *  several more, all optional. */
interface EmbedContextLike {
  app: App;
  containerEl: HTMLElement;
}

/** CLIENT-201: the community "embeddable markdown editor" pattern (and this
 *  module's own first version) calls `embedByExtension.md(context, file, subpath)`
 *  with `file: null` -- but `obsidian-typings`' real `EmbedCreator` signature
 *  requires a non-null `TFile`, and real Obsidian's internal
 *  `EmbedMarkdownComponent` dereferences `file.path`/`file.extension` and does
 *  a metadata-cache lookup keyed by that path while `showEditor()` builds
 *  `.editMode` -- all of which throws against a real vault. This throwaway,
 *  unsaved, TFile-shaped object survives that dereference chain -- no real
 *  vault write, no lingering file, just enough shape for an embed whose
 *  container is a real card's own editor host. Each call gets its own
 *  unique scratch path (a plugin can have several cards editing at once,
 *  each needing its own embed) so no two concurrently-open editors' probes
 *  ever collide in the metadata cache. */
interface ScratchFileLike {
  path: string;
  name: string;
  basename: string;
  extension: string;
  stat: { ctime: number; mtime: number; size: number };
  vault: unknown;
  parent: unknown;
}

let scratchFileCounter = 0;

function createScratchFile(app: App): ScratchFileLike {
  const basename = `__marble-embedded-editor-${scratchFileCounter++}__`;
  const path = `${basename}.md`;
  return {
    path,
    name: path,
    basename,
    extension: "md",
    stat: { ctime: 0, mtime: 0, size: 0 },
    vault: (app as unknown as { vault?: unknown }).vault,
    parent: null,
  };
}

/** CLIENT-201: every failure path below used to return `null` in complete
 *  silence, which is why the `file: null` contract violation this module
 *  fixes went undiagnosed until a live-vault pass. A single dev-visible
 *  `console.warn`, identifying which step failed, lets a future mismatch
 *  (e.g. a future Obsidian release changing this internal shape again) be
 *  diagnosed from the console instead of rediscovered the same way. */
function warnFallback(reason: string): null {
  console.warn(
    `Marble: embeddedMarkdownEditor could not use Obsidian's internal Live Preview editor (${reason}) -- falling back to the plain textarea editor.`,
  );
  return null;
}

/** Best-effort cleanup for a value whose exact shape is never trusted --
 *  every call here is itself feature-detected and swallows its own
 *  failures, since cleanup of a failed/probe embed must never be the thing
 *  that throws. Real Obsidian components expose `.unload()` (the `Component`
 *  API), not `.destroy()` -- both are tried since this module's own handle
 *  contract also calls this against the internal editor instance, which
 *  (per `obsidian-typings`) does carry a real `.destroy()`. */
function safelyDestroy(value: unknown): void {
  try {
    const candidate = value as { destroy?: unknown; unload?: unknown } | null | undefined;
    if (typeof candidate?.destroy === "function") (candidate.destroy as () => void)();
    else if (typeof candidate?.unload === "function") (candidate.unload as () => void)();
  } catch {
    // Feature-detected best-effort cleanup only -- a broken teardown must
    // never surface as a crash on top of whatever already went wrong.
  }
}

/** Resolves and creates one real markdown embed component against
 *  `containerEl` via `app.embedRegistry.embedByExtension.md(...)` -- the
 *  community "embeddable markdown editor" pattern's actual first step.
 *  Every internal-shape access is feature-detected; any missing piece
 *  returns `null` (with a dev-visible warning). Exported as the default half
 *  of `createEmbeddedMarkdownEditor`'s test/DI seam -- unit tests inject
 *  their own to exercise the rest of this module against a differently-
 *  shaped fake embed per case, without a real Obsidian `embedRegistry`. */
export function createMarkdownEmbed(app: App, containerEl: HTMLElement): EditableMarkdownEmbed | null {
  try {
    const embedRegistry = (app as unknown as { embedRegistry?: unknown }).embedRegistry as
      | { embedByExtension?: Record<string, unknown> }
      | undefined;
    const embedByExtension = embedRegistry?.embedByExtension;
    const createMarkdownEmbedFn = embedByExtension?.md;
    if (typeof createMarkdownEmbedFn !== "function") {
      return warnFallback("app.embedRegistry.embedByExtension.md is missing");
    }

    const context: EmbedContextLike = { app, containerEl };
    // CLIENT-201: a real (if throwaway) TFile-shaped object, not `null` --
    // see `createScratchFile`'s own doc comment for why `null` broke this
    // against a real vault.
    const embed = (
      createMarkdownEmbedFn as (context: EmbedContextLike, file: TFile, subpath: string) => unknown
    ).call(embedByExtension, context, createScratchFile(app) as unknown as TFile, "") as
      | EditableMarkdownEmbed
      | null
      | undefined;
    if (!embed || typeof embed !== "object") {
      return warnFallback("embedByExtension.md(...) returned no embed instance");
    }
    return embed;
  } catch (error) {
    return warnFallback(`embed creation threw: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isUsableEditorInstance(
  instance: InternalMarkdownEditorInstance | null | undefined,
): instance is InternalMarkdownEditorInstance & {
  editor: Editor;
  set: (data: string, clear: boolean) => void;
} {
  const editor = instance?.editor as Record<string, unknown> | undefined;
  return (
    !!editor &&
    typeof editor.getValue === "function" &&
    typeof editor.setValue === "function" &&
    typeof editor.setCursor === "function" &&
    typeof editor.focus === "function" &&
    // Content only loads via the real `set()` -- an instance missing it
    // can't ever show the caller's initial value, so it's no more "usable"
    // than one missing `.editor` itself.
    typeof instance?.set === "function"
  );
}

/** Flips `embed` into edit mode and returns its resulting `.editMode`
 *  instance, or `null` (with a dev-visible warning) if any step along the
 *  way is missing/throws/produces something unusable. Shared by
 *  `isEmbeddedMarkdownEditorAvailable`'s cached capability probe and
 *  `createEmbeddedMarkdownEditor`'s real per-card construction below -- both
 *  need the exact same "does showEditor() actually work here" logic, just
 *  against a throwaway vs. a real container. */
function showEditorAndGetInstance(
  embed: EditableMarkdownEmbed,
): (InternalMarkdownEditorInstance & { editor: Editor; set: (data: string, clear: boolean) => void }) | null {
  if (typeof embed.showEditor !== "function") {
    return warnFallback("embed has no showEditor()");
  }
  try {
    embed.editable = true;
    embed.showEditor();
  } catch (error) {
    return warnFallback(`showEditor() threw: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isUsableEditorInstance(embed.editMode)) {
    return warnFallback("embed.editMode after showEditor() is missing the expected .editor/.set API");
  }
  return embed.editMode;
}

// Whether the internal Live Preview editor is resolvable at all in this
// Obsidian process -- probed once and cached, since the answer cannot
// change without the plugin itself reloading.
let cachedAvailability: boolean | undefined;

/**
 * CLIENT-199 (CardNode.tsx's `CardEditor`): whether the internal Live
 * Preview editor is resolvable at all, without needing a real target
 * container the way `createEmbeddedMarkdownEditor` itself does -- lets a
 * caller decide up front (synchronously, before ever mounting a real
 * container) which editor surface to render, instead of mounting one and
 * swapping to the other only after an async/effect-timed attempt.
 */
export function isEmbeddedMarkdownEditorAvailable(app: App): boolean {
  if (cachedAvailability === undefined) {
    const probeContainer = document.createElement("div");
    const embed = createMarkdownEmbed(app, probeContainer);
    cachedAvailability = embed !== null && showEditorAndGetInstance(embed) !== null;
    if (embed) safelyDestroy(embed);
  }
  return cachedAvailability;
}

/** Test-only: clears the plugin-load cache so a test can exercise
 *  `isEmbeddedMarkdownEditorAvailable`'s own (cached) probe against a fresh
 *  fake `app` on each case, instead of the first result sticking for the
 *  rest of the run. Never called outside test files. */
export function __resetEmbeddedMarkdownEditorCacheForTests(): void {
  cachedAvailability = undefined;
}

/**
 * Creates a content-string-based Live Preview editor -- no backing `TFile`
 * required, works identically for every card's front/back. Returns `null`
 * (never throws) the instant any expected internal shape is missing or
 * behaves unexpectedly; the caller's job is to fall back to the plain
 * textarea in that case (`CardEditor`, CardNode.tsx -- unchanged by this
 * task).
 *
 * CLIENT-207 (second fix): creates a real embed component against
 * `containerEl`, flips it into edit mode via `showEditor()`, and uses the
 * resulting `.editMode` directly as the working editor instance -- see this
 * module's own header comment for why (the internal editor's real
 * constructor needs the embed itself as owner, not a hand-built stand-in).
 * Loads `options.value` via `.set()` once construction succeeds, and reads
 * edits back out through an `.onUpdate()` override.
 *
 * `createEmbed` is a test/DI seam: it defaults to the real, un-cached
 * `createMarkdownEmbed` above (a fresh embed per call -- each card editing
 * at once needs its own), and unit tests inject their own to exercise the
 * fallback/handle-contract behavior without a real Obsidian `embedRegistry`.
 */
export function createEmbeddedMarkdownEditor(
  app: App,
  containerEl: HTMLElement,
  options: EmbeddedMarkdownEditorOptions,
  createEmbed: (app: App, containerEl: HTMLElement) => EditableMarkdownEmbed | null = createMarkdownEmbed,
): EmbeddedMarkdownEditorHandle | null {
  try {
    const embed = createEmbed(app, containerEl);
    // Not warned here -- `createEmbed`'s default (the real `createMarkdownEmbed`)
    // already warns with the specific reason; a DI'd test resolver returning
    // `null` on purpose has nothing further to report.
    if (!embed) return null;

    // Real container classes so Obsidian's own theme CSS (syntax hiding,
    // active-line styling, etc.) actually applies -- the same classes a
    // genuine `MarkdownView`'s source-mode container carries.
    containerEl.classList.add("markdown-source-view", "mod-cm6", "is-live-preview");

    const usable = showEditorAndGetInstance(embed);
    if (!usable) {
      safelyDestroy(embed);
      return null;
    }

    // Content loads via the real `set(data, clear)` contract, not a
    // constructor config field.
    try {
      usable.set(options.value, true);
    } catch (error) {
      safelyDestroy(embed);
      return warnFallback(`instance.set(value) threw: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Edits flow out via overriding the real `onUpdate(update, changed)`
    // hook -- there is no `onChange` constructor callback on the real
    // class. Preserves whatever the resolved class's own `onUpdate` already
    // did (internal bookkeeping) before forwarding to the caller.
    const originalOnUpdate = typeof usable.onUpdate === "function" ? usable.onUpdate.bind(usable) : undefined;
    usable.onUpdate = (update: unknown, changed: boolean) => {
      originalOnUpdate?.(update, changed);
      if (!changed) return;
      try {
        options.onChange?.(usable.editor.getValue());
      } catch {
        // Feature-detected -- a read failure here must not crash CM's own
        // update cycle.
      }
    };

    // Blur/Escape have no constructor callback on the real class either --
    // observed as native DOM events on the real CodeMirror 6 view's own
    // `.cm.dom` node instead, the closest real analog to the old (wrong)
    // config-bag callbacks.
    let detachDomListeners: (() => void) | undefined;
    const cmDom = usable.cm?.dom;
    if (cmDom && typeof cmDom.addEventListener === "function") {
      const handleBlur = (): void => options.onBlur?.();
      const handleKeydown = (event: Event): void => {
        if ((event as KeyboardEvent).key === "Escape") options.onEscape?.();
      };
      cmDom.addEventListener("blur", handleBlur, true);
      cmDom.addEventListener("keydown", handleKeydown);
      detachDomListeners = () => {
        cmDom.removeEventListener("blur", handleBlur, true);
        cmDom.removeEventListener("keydown", handleKeydown);
      };
    } else if (options.onBlur || options.onEscape) {
      console.warn(
        "Marble: embeddedMarkdownEditor has no .cm.dom to observe blur/Escape on -- those callbacks will never fire for this editor instance.",
      );
    }

    return {
      getValue: () => {
        try {
          return usable.editor.getValue();
        } catch {
          return options.value;
        }
      },
      setValue: (value: string) => {
        try {
          usable.editor.setValue(value);
        } catch {
          // Feature-detected -- a write failure leaves the editor showing
          // its last-known-good content rather than throwing into React.
        }
      },
      focusAt: (offset: number) => {
        try {
          usable.editor.setCursor(offset);
          usable.editor.focus();
        } catch {
          // Feature-detected -- see setValue above.
        }
      },
      posAtCoords: (clientX: number, clientY: number) => {
        try {
          const cm = (usable.editor as unknown as { cm?: { posAtCoords?: (coords: { x: number; y: number }) => number | null } })
            .cm;
          if (!cm || typeof cm.posAtCoords !== "function") return null;
          const pos = cm.posAtCoords({ x: clientX, y: clientY });
          return typeof pos === "number" ? pos : null;
        } catch {
          return null;
        }
      },
      insertAtCursor: (text: string) => {
        try {
          usable.editor.replaceSelection(text);
        } catch {
          // Feature-detected -- see setValue above.
        }
      },
      destroy: () => {
        detachDomListeners?.();
        safelyDestroy(embed);
      },
    };
  } catch (error) {
    return warnFallback(`creating the embedded editor threw: ${error instanceof Error ? error.message : String(error)}`);
  }
}
