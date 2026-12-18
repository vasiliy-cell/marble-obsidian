// CLIENT-198/CLIENT-207: unit coverage for the two things this module's own
// acceptance asks for -- (1) every internal-shape mismatch along the
// resolution/construction chain returns `null`/`false` rather than
// throwing, and (2) the handle contract (getValue/setValue/focusAt/destroy,
// onChange/onBlur/onEscape) behaves correctly against a fake internal
// editor instance. Real Live Preview rendering against a genuine
// `embedRegistry`/internal editor class cannot run under vitest (no live
// Obsidian process) -- every fake app/embed/editor shape here now mirrors
// what CLIENT-207's second fix (2026-08-31) confirmed *live*, via
// chrome-devtools against a real Obsidian 1.13.7 process, rather than a
// guess from a community pattern: `embed.showEditor()` populates
// `embed.editMode` directly (with the embed itself as the internal editor's
// owner) -- this module never constructs that internal editor class itself.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import {
  __resetEmbeddedMarkdownEditorCacheForTests,
  createEmbeddedMarkdownEditor,
  createMarkdownEmbed,
  isEmbeddedMarkdownEditorAvailable,
} from "./embeddedMarkdownEditor.js";

function fakeApp(): App {
  return {} as unknown as App;
}

// Derived from `createEmbeddedMarkdownEditor`'s own DI param rather than a
// separately-exported type -- keeps the fake embed shape as an
// implementation detail of the module under test, not a second public
// export that only tests use.
type CreateEmbed = NonNullable<Parameters<typeof createEmbeddedMarkdownEditor>[3]>;
type FakeEmbed = NonNullable<ReturnType<CreateEmbed>>;

/** A minimal, behaviorally-real fake `Editor` (obsidian's own public
 *  `Editor` API) -- backed by a plain string so `getValue`/`setValue`
 *  round-trip like the real thing, with `setCursor`/`focus` spies so a test
 *  can assert `focusAt`'s call order. */
function fakeEditor(initialValue: string) {
  let value = initialValue;
  return {
    getValue: vi.fn(() => value),
    setValue: vi.fn((next: string) => {
      value = next;
    }),
    setCursor: vi.fn(),
    focus: vi.fn(),
  };
}

/** Builds a fake embed shaped like the *real* thing CLIENT-207's second fix
 *  confirmed live: `showEditor()` populates `.editMode` directly (Obsidian's
 *  own internal editor construction, with the embed itself as owner -- this
 *  module never constructs that class itself, so the fake doesn't need to
 *  model an `owner` argument at all). The resulting `.editMode` exposes
 *  `.set(data, clear)` (`MarkdownSubView.set`, the real way content loads),
 *  an overridable `.onUpdate(update, changed)` (the real way edits are
 *  observed), and `.cm.dom` (a real DOM node, the real place blur/Escape are
 *  observed). */
function fakeWorkingEmbedSetup(initialValue = "") {
  const editor = fakeEditor(initialValue);
  const cmDom = document.createElement("div");
  const embedUnload = vi.fn();
  let instanceRef: FakeEditMode | null = null;

  class FakeEditMode {
    editor = editor;
    cm = { dom: cmDom };
    set = vi.fn((data: string) => {
      editor.setValue(data);
    });
    // Real `MarkdownBaseView.onUpdate` -- undeclared until the module under
    // test overrides it per instance after construction, same as the real
    // class's own prototype method would look like before any override.
    onUpdate?: (update: unknown, changed: boolean) => void;

    constructor() {
      instanceRef = this;
    }
  }

  const embed = {
    editable: false,
    editMode: undefined as FakeEditMode | undefined,
    showEditor: vi.fn(function (this: { editMode?: FakeEditMode }) {
      this.editMode = new FakeEditMode();
    }),
    unload: embedUnload,
  };

  return {
    embed: embed as unknown as FakeEmbed,
    editor,
    cmDom,
    embedUnload,
    setSpy: () => instanceRef?.set as ReturnType<typeof vi.fn> | undefined,
    // Fires whatever `onUpdate` currently sits on the constructed instance --
    // the module under test overrides it post-construction, so this always
    // exercises the *current* (possibly overridden) behavior, exactly like a
    // real CM6 update dispatch would.
    fireOnUpdate: (changed: boolean) => instanceRef?.onUpdate?.({} as never, changed),
  };
}

describe("createMarkdownEmbed", () => {
  it("returns null when app has no embedRegistry at all", () => {
    expect(createMarkdownEmbed({} as unknown as App, document.createElement("div"))).toBeNull();
  });

  it("returns null when embedByExtension.md is missing", () => {
    const app = { embedRegistry: { embedByExtension: {} } } as unknown as App;
    expect(createMarkdownEmbed(app, document.createElement("div"))).toBeNull();
  });

  it("returns null when embedByExtension.md is not a function", () => {
    const app = { embedRegistry: { embedByExtension: { md: "nope" } } } as unknown as App;
    expect(createMarkdownEmbed(app, document.createElement("div"))).toBeNull();
  });

  it("returns null when embedByExtension.md returns nothing", () => {
    const app = {
      embedRegistry: { embedByExtension: { md: () => null } },
    } as unknown as App;
    expect(createMarkdownEmbed(app, document.createElement("div"))).toBeNull();
  });

  it("returns the embed instance embedByExtension.md produces", () => {
    const fakeEmbedInstance = { showEditor: () => {} };
    const app = {
      embedRegistry: { embedByExtension: { md: () => fakeEmbedInstance } },
    } as unknown as App;
    expect(createMarkdownEmbed(app, document.createElement("div"))).toBe(fakeEmbedInstance);
  });

  it("never throws even when embedByExtension.md itself throws", () => {
    const app = {
      embedRegistry: {
        embedByExtension: {
          md: () => {
            throw new Error("boom");
          },
        },
      },
    } as unknown as App;
    expect(() => createMarkdownEmbed(app, document.createElement("div"))).not.toThrow();
    expect(createMarkdownEmbed(app, document.createElement("div"))).toBeNull();
  });

  it("CLIENT-201: passes a real, non-null, unique file-shaped object to embedByExtension.md, surviving a fake that behaves like real Obsidian and throws on a null/invalid/duplicate file", () => {
    const seenPaths = new Set<string>();
    const md = vi.fn((_context: unknown, file: unknown) => {
      if (file === null || file === undefined) {
        throw new Error("Cannot read properties of null (reading 'path')");
      }
      const candidate = file as { path?: unknown; extension?: unknown };
      if (typeof candidate.path !== "string" || typeof candidate.extension !== "string") {
        throw new Error("invalid file shape");
      }
      if (seenPaths.has(candidate.path)) {
        throw new Error("duplicate scratch path -- metadata cache collision");
      }
      seenPaths.add(candidate.path);
      return { showEditor: () => {} };
    });
    const app = { embedRegistry: { embedByExtension: { md } } } as unknown as App;

    expect(createMarkdownEmbed(app, document.createElement("div"))).not.toBeNull();
    expect(createMarkdownEmbed(app, document.createElement("div"))).not.toBeNull();
    expect(md).toHaveBeenCalledTimes(2);
    const [, firstFile] = md.mock.calls[0] as [unknown, unknown];
    expect(firstFile).not.toBeNull();
    expect(firstFile).not.toBeUndefined();
  });

  it("warns (dev-visible) identifying the failed step when resolution falls back to null", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(createMarkdownEmbed({} as unknown as App, document.createElement("div"))).toBeNull();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain("embedRegistry.embedByExtension.md is missing");
    } finally {
      warnSpy.mockRestore();
    }
  });
});

describe("isEmbeddedMarkdownEditorAvailable", () => {
  afterEach(() => {
    __resetEmbeddedMarkdownEditorCacheForTests();
  });

  it("returns false when createMarkdownEmbed can't produce an embed at all", () => {
    expect(isEmbeddedMarkdownEditorAvailable({} as unknown as App)).toBe(false);
  });

  it("returns false when the embed has no showEditor()", () => {
    const app = {
      embedRegistry: { embedByExtension: { md: () => ({}) } },
    } as unknown as App;
    expect(isEmbeddedMarkdownEditorAvailable(app)).toBe(false);
  });

  it("returns false when showEditor() throws", () => {
    const app = {
      embedRegistry: {
        embedByExtension: {
          md: () => ({
            showEditor: () => {
              throw new Error("boom");
            },
          }),
        },
      },
    } as unknown as App;
    expect(isEmbeddedMarkdownEditorAvailable(app)).toBe(false);
  });

  it("returns false when showEditor() never populates a usable editMode", () => {
    const app = {
      embedRegistry: {
        embedByExtension: {
          md: () => ({
            showEditor: () => {
              /* deliberately leaves editMode unset */
            },
          }),
        },
      },
    } as unknown as App;
    expect(isEmbeddedMarkdownEditorAvailable(app)).toBe(false);
  });

  it("returns true when showEditor() populates a usable editMode", () => {
    const { embed } = fakeWorkingEmbedSetup("abc");
    const app = {
      embedRegistry: { embedByExtension: { md: () => embed } },
    } as unknown as App;
    expect(isEmbeddedMarkdownEditorAvailable(app)).toBe(true);
  });

  it("caches the result across repeated calls instead of re-probing every time", () => {
    const md = vi.fn(() => fakeWorkingEmbedSetup("abc").embed);
    const app = { embedRegistry: { embedByExtension: { md } } } as unknown as App;
    expect(isEmbeddedMarkdownEditorAvailable(app)).toBe(true);
    expect(isEmbeddedMarkdownEditorAvailable(app)).toBe(true);
    expect(md).toHaveBeenCalledTimes(1);
  });

  it("cleans up the throwaway probe embed", () => {
    const { embed, embedUnload } = fakeWorkingEmbedSetup("abc");
    const app = {
      embedRegistry: { embedByExtension: { md: () => embed } },
    } as unknown as App;
    isEmbeddedMarkdownEditorAvailable(app);
    expect(embedUnload).toHaveBeenCalledTimes(1);
  });
});

describe("createEmbeddedMarkdownEditor", () => {
  it("returns null (never throws) when no embed can be created", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "hello" }, () => null);
    expect(handle).toBeNull();
  });

  it("returns null when the embed has no showEditor()", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "hello" }, () => ({}) as unknown as FakeEmbed);
    expect(handle).toBeNull();
  });

  it("returns null when showEditor() throws", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(
      fakeApp(),
      container,
      { value: "hello" },
      () =>
        ({
          showEditor: () => {
            throw new Error("boom");
          },
        }) as unknown as FakeEmbed,
    );
    expect(handle).toBeNull();
  });

  it("returns null when showEditor() never populates a usable editMode", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(
      fakeApp(),
      container,
      { value: "hello" },
      () => ({ showEditor: () => {} }) as unknown as FakeEmbed,
    );
    expect(handle).toBeNull();
  });

  it("returns null when editMode has no .editor at all", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(
      fakeApp(),
      container,
      { value: "hello" },
      () =>
        ({
          showEditor: vi.fn(function (this: { editMode?: unknown }) {
            this.editMode = {};
          }),
        }) as unknown as FakeEmbed,
    );
    expect(handle).toBeNull();
  });

  it("returns null when editMode's .editor is missing a required method", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(
      fakeApp(),
      container,
      { value: "hello" },
      () =>
        ({
          showEditor: vi.fn(function (this: { editMode?: unknown }) {
            this.editMode = { editor: { getValue: () => "", setValue: () => {}, focus: () => {} }, set: vi.fn() }; // no setCursor
          }),
        }) as unknown as FakeEmbed,
    );
    expect(handle).toBeNull();
  });

  it("returns null when editMode has a usable .editor but no set()", () => {
    const container = document.createElement("div");
    const handle = createEmbeddedMarkdownEditor(
      fakeApp(),
      container,
      { value: "hello" },
      () =>
        ({
          showEditor: vi.fn(function (this: { editMode?: unknown }) {
            // deliberately no .set() -- content could never load without it.
            this.editMode = { editor: fakeEditor("hello") };
          }),
        }) as unknown as FakeEmbed,
    );
    expect(handle).toBeNull();
  });

  it("returns a working handle when the embed produces a usable editMode", () => {
    const container = document.createElement("div");
    const { embed } = fakeWorkingEmbedSetup("initial content");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "initial content" }, () => embed);
    expect(handle).not.toBeNull();
  });

  it("loads initial content via instance.set(value, true) after showEditor()", () => {
    const container = document.createElement("div");
    const { embed, setSpy } = fakeWorkingEmbedSetup("");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "hello world" }, () => embed)!;

    expect(setSpy()).toHaveBeenCalledWith("hello world", true);
    expect(handle.getValue()).toBe("hello world");
  });

  it("applies Obsidian's real Live Preview container classes", () => {
    const container = document.createElement("div");
    const { embed } = fakeWorkingEmbedSetup("abc");
    createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed);

    expect(container.classList.contains("markdown-source-view")).toBe(true);
    expect(container.classList.contains("mod-cm6")).toBe(true);
    expect(container.classList.contains("is-live-preview")).toBe(true);
  });

  it("getValue delegates to the internal editor's own getValue()", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;
    expect(handle.getValue()).toBe("abc");
    expect(editor.getValue).toHaveBeenCalled();
  });

  it("setValue delegates to the internal editor's own setValue()", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;
    handle.setValue("xyz");
    expect(editor.setValue).toHaveBeenCalledWith("xyz");
    expect(handle.getValue()).toBe("xyz");
  });

  it("focusAt sets the cursor to the given offset, then focuses", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;
    const calls: string[] = [];
    editor.setCursor.mockImplementation(() => calls.push("setCursor"));
    editor.focus.mockImplementation(() => calls.push("focus"));

    handle.focusAt(2);

    expect(editor.setCursor).toHaveBeenCalledWith(2);
    expect(calls).toEqual(["setCursor", "focus"]);
  });

  it("posAtCoords delegates to the internal editor's own .cm.posAtCoords()", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    const posAtCoords = vi.fn(() => 2);
    (editor as unknown as { cm: unknown }).cm = { posAtCoords };
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;

    expect(handle.posAtCoords(10, 20)).toBe(2);
    expect(posAtCoords).toHaveBeenCalledWith({ x: 10, y: 20 });
  });

  it("posAtCoords returns null when the internal editor has no .cm", () => {
    const container = document.createElement("div");
    const { embed } = fakeWorkingEmbedSetup("abc");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;

    expect(handle.posAtCoords(10, 20)).toBeNull();
  });

  it("posAtCoords returns null when .cm.posAtCoords isn't a function", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    (editor as unknown as { cm: unknown }).cm = { posAtCoords: "nope" };
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;

    expect(handle.posAtCoords(10, 20)).toBeNull();
  });

  it("posAtCoords returns null when .cm.posAtCoords itself resolves to no position", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    (editor as unknown as { cm: unknown }).cm = { posAtCoords: () => null };
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;

    expect(handle.posAtCoords(10, 20)).toBeNull();
  });

  it("posAtCoords swallows a throw from .cm.posAtCoords instead of throwing", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    (editor as unknown as { cm: unknown }).cm = {
      posAtCoords: () => {
        throw new Error("boom");
      },
    };
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;

    expect(() => handle.posAtCoords(10, 20)).not.toThrow();
    expect(handle.posAtCoords(10, 20)).toBeNull();
  });

  it("destroy delegates to the embed's own unload() (real embeds have no destroy())", () => {
    const container = document.createElement("div");
    const { embed, embedUnload } = fakeWorkingEmbedSetup("abc");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;
    handle.destroy();
    expect(embedUnload).toHaveBeenCalledTimes(1);
  });

  it("destroy prefers the embed's destroy() over unload() when both exist", () => {
    const container = document.createElement("div");
    const { embed, embedUnload } = fakeWorkingEmbedSetup("abc");
    const embedDestroy = vi.fn();
    (embed as unknown as { destroy: () => void }).destroy = embedDestroy;
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;
    handle.destroy();
    expect(embedDestroy).toHaveBeenCalledTimes(1);
    expect(embedUnload).not.toHaveBeenCalled();
  });

  it("onChange fires via the real onUpdate() override, reading the editor's current value -- not a passed-in onChange constructor callback", () => {
    const container = document.createElement("div");
    const { embed, editor, fireOnUpdate } = fakeWorkingEmbedSetup("abc");
    const onChange = vi.fn();
    createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc", onChange }, () => embed);

    editor.setValue("abc-edited");
    fireOnUpdate(true);

    expect(onChange).toHaveBeenCalledWith("abc-edited");
  });

  it("onChange does not fire when onUpdate reports no document change", () => {
    const container = document.createElement("div");
    const { embed, fireOnUpdate } = fakeWorkingEmbedSetup("abc");
    const onChange = vi.fn();
    createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc", onChange }, () => embed);

    fireOnUpdate(false);

    expect(onChange).not.toHaveBeenCalled();
  });

  it("onBlur fires from a real blur DOM event on the internal editor's .cm.dom, not a constructor callback", () => {
    const container = document.createElement("div");
    const { embed, cmDom } = fakeWorkingEmbedSetup("abc");
    const onBlur = vi.fn();
    createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc", onBlur }, () => embed);

    cmDom.dispatchEvent(new FocusEvent("blur"));

    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("onEscape fires from a real Escape keydown DOM event on .cm.dom, not a constructor callback", () => {
    const container = document.createElement("div");
    const { embed, cmDom } = fakeWorkingEmbedSetup("abc");
    const onEscape = vi.fn();
    createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc", onEscape }, () => embed);

    cmDom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(onEscape).toHaveBeenCalledTimes(1);
  });

  it("a non-Escape keydown on .cm.dom does not fire onEscape", () => {
    const container = document.createElement("div");
    const { embed, cmDom } = fakeWorkingEmbedSetup("abc");
    const onEscape = vi.fn();
    createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc", onEscape }, () => embed);

    cmDom.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

    expect(onEscape).not.toHaveBeenCalled();
  });

  it("destroy() detaches the blur/Escape DOM listeners from .cm.dom", () => {
    const container = document.createElement("div");
    const { embed, cmDom } = fakeWorkingEmbedSetup("abc");
    const onBlur = vi.fn();
    const onEscape = vi.fn();
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc", onBlur, onEscape }, () => embed)!;

    handle.destroy();
    cmDom.dispatchEvent(new FocusEvent("blur"));
    cmDom.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(onBlur).not.toHaveBeenCalled();
    expect(onEscape).not.toHaveBeenCalled();
  });

  it("getValue/setValue/focusAt swallow a throw from the underlying editor instead of throwing", () => {
    const container = document.createElement("div");
    const { embed, editor } = fakeWorkingEmbedSetup("abc");
    const handle = createEmbeddedMarkdownEditor(fakeApp(), container, { value: "abc" }, () => embed)!;
    editor.getValue.mockImplementation(() => {
      throw new Error("boom");
    });
    editor.setValue.mockImplementation(() => {
      throw new Error("boom");
    });
    editor.setCursor.mockImplementation(() => {
      throw new Error("boom");
    });

    expect(() => handle.getValue()).not.toThrow();
    expect(handle.getValue()).toBe("abc");
    expect(() => handle.setValue("x")).not.toThrow();
    expect(() => handle.focusAt(1)).not.toThrow();
  });

  it("warns (dev-visible) when showEditor() throws", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const container = document.createElement("div");
      const handle = createEmbeddedMarkdownEditor(
        fakeApp(),
        container,
        { value: "hello" },
        () =>
          ({
            showEditor: () => {
              throw new Error("boom");
            },
          }) as unknown as FakeEmbed,
      );
      expect(handle).toBeNull();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain("boom");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("warns (dev-visible) when editMode has no usable .editor", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const container = document.createElement("div");
      const handle = createEmbeddedMarkdownEditor(
        fakeApp(),
        container,
        { value: "hello" },
        () =>
          ({
            showEditor: vi.fn(function (this: { editMode?: unknown }) {
              this.editMode = {};
            }),
          }) as unknown as FakeEmbed,
      );
      expect(handle).toBeNull();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain("missing the expected .editor/.set API");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("uses the real (uncached, per-call) createMarkdownEmbed by default, against a broken app shape", () => {
    const container = document.createElement("div");
    const app = {} as unknown as App;
    expect(createEmbeddedMarkdownEditor(app, container, { value: "a" })).toBeNull();
    expect(createEmbeddedMarkdownEditor(app, container, { value: "b" })).toBeNull();
  });
});
