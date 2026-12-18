// CLIENT-188 (docs/client/Client.md, "Markdown": Obsidian's native
// `MarkdownRenderer.render()`, project-owner decision 2026-08-22 -- "every
// markdown feature and every community-plugin post-processor works
// identically inside a Card as in a normal note"). This component owns the
// impedance mismatch between that API's contract -- async, and bound to an
// Obsidian `Component`'s load/unload lifecycle for its post-processor
// children (Dataview and friends) to attach to -- and React's render/effect
// lifecycle. Scope of this task is the seam only: a standalone, reusable
// host component. Wiring a real call site (CardNode's card content, in
// place of the existing `renderMarkdown`/markdown.ts pipeline) is a
// follow-up task's job, not this one's.
//
// Decision (acceptance item 5): the natural `sourcePath` for a card's
// content is its owning `.relief` file's own vault path (the same path
// `ObsidianEnv.getFile()?.path` already exposes, state/context.tsx) --
// relative wikilinks/embeds inside a card should resolve exactly as they
// would from a normal note living at that path. This component just takes
// `sourcePath` as a plain prop; it's each caller's job to pass that path.
import { useEffect, useRef } from "react";
import type { App, Component } from "obsidian";

export type RenderMarkdownFn = (
  app: App,
  markdown: string,
  el: HTMLElement,
  sourcePath: string,
  component: Component,
) => Promise<void>;

export interface ObsidianMarkdownProps {
  /**
   * `null` when no live Obsidian environment is available (e.g. a
   * presentation-only test fixture that renders CardNode without an
   * ObsidianProvider, `state/context.tsx`'s `useOptionalObsidian`) -- this
   * component renders nothing in that case rather than attempting
   * `MarkdownRenderer.render()` with no real `app` to call it on.
   */
  app: App | null;
  sourcePath: string;
  markdown: string;
  /**
   * Registers each render pass's fresh `Component` as a child of `owner`
   * (e.g. the owning CanvasView -- an Obsidian `ItemView` IS a `Component`)
   * via `addChild`/`removeChild` instead of calling `.load()`/`.unload()`
   * directly, so post-processor children are also guaranteed released if
   * `owner` itself unloads (e.g. the view closes) before this component's
   * own React cleanup gets a chance to run. Optional -- omit to have this
   * component manage the `Component`'s lifecycle entirely on its own.
   */
  owner?: Component | null;
  className?: string;
  /** Test/DI seam: overrides how a fresh `Component` is minted for each
   *  render pass. Defaults to the real Obsidian `Component` via
   *  obsidianMarkdownRuntime.ts, dynamically imported only when neither
   *  this nor `render` is supplied (see that file's own comment for why). */
  createComponent?: () => Component;
  /** Test/DI seam: overrides how a pass's markdown is actually rendered.
   *  Defaults to the real `MarkdownRenderer.render` via
   *  obsidianMarkdownRuntime.ts. Must be supplied together with
   *  `createComponent` -- both or neither. */
  render?: RenderMarkdownFn;
}

function releaseComponent(component: Component, owner: Component | null | undefined): void {
  if (owner) owner.removeChild(component);
  else component.unload();
}

export function ObsidianMarkdown({
  app,
  sourcePath,
  markdown,
  owner = null,
  className,
  createComponent,
  render,
}: ObsidianMarkdownProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const containerEl = containerRef.current;
    if (!containerEl) return undefined;
    // No live Obsidian environment (`app` is `null`, see its own doc
    // comment above) -- there is nothing to render through, and any
    // previously-rendered content (from a since-gone `app`) is now stale.
    if (!app) {
      containerEl.replaceChildren();
      return undefined;
    }

    // Per-pass abort flag (acceptance item 3's "epoch counter or abort
    // flag"): closed over by both the async render below and the cleanup
    // returned from this same effect run, so a pass whose render() resolves
    // *after* this same pass has already been torn down (deps changed, or
    // this component unmounted) can tell it's stale and must not touch the
    // live DOM or double-release its own Component.
    let cancelled = false;
    // The Component this specific pass minted, if it got that far -- `let`
    // rather than a ref because it's scoped to this one effect run, not
    // shared across passes; each pass's own cleanup releases exactly its
    // own Component, never a different pass's, so load/unload calls stay
    // 1:1 balanced no matter how the async work interleaves.
    let mounted: Component | null = null;

    // The whole pass -- including resolving `runtime` itself -- is one try
    // block: the dynamic `import("./obsidianMarkdownRuntime.js")` below can
    // itself reject (that file's own comment: the "obsidian" package ships
    // no runtime JS at all, so this specific import always fails under
    // vitest) just as easily as `runtime.render()` can, and an unhandled
    // rejection from a bare `void (async () => {...})()` would otherwise
    // escape this component entirely -- caught nowhere, unlike every other
    // failure mode this component already guards against.
    void (async () => {
      try {
        const runtime =
          createComponent && render ? { createComponent, render } : await import("./obsidianMarkdownRuntime.js");
        if (cancelled) return;

        const component = runtime.createComponent();
        mounted = component;
        component.load();
        if (owner) owner.addChild(component);

        // Renders into a detached scratch element, never the live container
        // directly -- MarkdownRenderer.render() writes progressively as it
        // parses, so two concurrent passes writing into one shared, visible
        // container could interleave their output. Rendering off-DOM and
        // only swapping the result in once this pass is confirmed still
        // current (below) means a stale pass can keep mutating its own
        // throwaway scratch element harmlessly after being superseded, and
        // never touches what's actually on screen.
        const scratch = containerEl.ownerDocument.createElement("div");
        await runtime.render(app, markdown, scratch, sourcePath, component);

        if (cancelled) return; // superseded -- this pass's own cleanup (below) already released `component`.
        containerEl.replaceChildren(...Array.from(scratch.childNodes));
      } catch (error) {
        if (!cancelled) console.error("ObsidianMarkdown: MarkdownRenderer.render() failed", error);
      }
    })();

    return () => {
      cancelled = true;
      if (mounted) {
        releaseComponent(mounted, owner);
        mounted = null;
      }
    };
  }, [app, sourcePath, markdown, owner, createComponent, render]);

  return <div ref={containerRef} className={className ?? "marble-obsidian-markdown"} />;
}
