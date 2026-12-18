// CLIENT-188: unit coverage for the mockable shell only -- lifecycle
// ordering (a fresh `Component` per render pass, `.load()`/`.unload()`
// balanced 1:1, `owner.addChild`/`removeChild` used instead when an owner is
// supplied), and the stale-render race guard. `MarkdownRenderer.render()`
// itself cannot run under vitest/jsdom (needs a live Obsidian/Electron app)
// -- real rendering behavior (headings, code blocks, math, wikilinks,
// embeds, a community-plugin post-processor) is verified live in
// marble-test-vault, an accepted, owner-approved reduction in CI coverage
// for this component (project-owner decision 2026-08-22, see
// obsidianMarkdownRuntime.ts's own comment for why that file -- and
// therefore the real `Component`/`MarkdownRenderer` -- can never be
// imported from a test file at all, mocked or not).
import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { App, Component } from "obsidian";
import { ObsidianMarkdown, type RenderMarkdownFn } from "./ObsidianMarkdown.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

/** A minimal but behaviorally-real stand-in for Obsidian's `Component`: a
 * fresh instance per `createComponent()` call, `loadCalls`/`unloadCalls`
 * counted on the shared `counts` object so a test can assert 1:1 balance
 * across every instance minted during a run, not just the last one. */
function fakeComponentFactory(counts: { loads: number; unloads: number }): () => Component {
  return () =>
    ({
      load: () => {
        counts.loads += 1;
      },
      unload: () => {
        counts.unloads += 1;
      },
    }) as unknown as Component;
}

/** A minimal Obsidian owner (`Component`) stand-in: `addChild` records the
 * child, `removeChild` unloads it and records that too -- mirroring the real
 * `Component.removeChild`'s documented "Removes a child component, unloading
 * it" behavior. */
function fakeOwner(): { owner: Component; added: Component[]; removed: Component[] } {
  const added: Component[] = [];
  const removed: Component[] = [];
  const owner = {
    addChild: <T extends Component>(child: T): T => {
      added.push(child);
      return child;
    },
    removeChild: <T extends Component>(child: T): T => {
      removed.push(child);
      (child as unknown as { unload: () => void }).unload();
      return child;
    },
  } as unknown as Component;
  return { owner, added, removed };
}

function deferredRender(): {
  render: RenderMarkdownFn;
  resolve: () => void;
  reject: (error: unknown) => void;
} {
  let settle!: () => void;
  let fail!: (error: unknown) => void;
  const gate = new Promise<void>((res, rej) => {
    settle = res;
    fail = rej;
  });
  const render: RenderMarkdownFn = async (_app, markdown, el) => {
    await gate;
    el.textContent = markdown;
  };
  return { render, resolve: settle, reject: fail };
}

function immediateRender(): RenderMarkdownFn {
  return async (_app, markdown, el) => {
    el.textContent = markdown;
  };
}

const app = {} as App;

describe("ObsidianMarkdown", () => {
  it("renders through the injected render() into its own container, given app/sourcePath/markdown", async () => {
    await withContainer(async (container, root) => {
      const counts = { loads: 0, unloads: 0 };
      await act(async () => {
        root.render(
          <ObsidianMarkdown
            app={app}
            sourcePath="Cards/note.relief"
            markdown="# hi"
            createComponent={fakeComponentFactory(counts)}
            render={immediateRender()}
          />,
        );
        await Promise.resolve();
      });

      const host = container.querySelector(".marble-obsidian-markdown");
      expect(host).not.toBeNull();
      expect(host?.textContent).toBe("# hi");
      expect(counts).toEqual({ loads: 1, unloads: 0 });
    });
  });

  it("balances load/unload 1:1 across rapid content edits, and unloads on unmount", async () => {
    await withContainer(async (container, root) => {
      const counts = { loads: 0, unloads: 0 };
      const createComponent = fakeComponentFactory(counts);
      const render = immediateRender();

      for (const markdown of ["a", "b", "c", "d"]) {
        await act(async () => {
          root.render(
            <ObsidianMarkdown
              app={app}
              sourcePath="Cards/note.relief"
              markdown={markdown}
              createComponent={createComponent}
              render={render}
            />,
          );
          await Promise.resolve();
        });
      }

      // 4 passes so far: passes 1-3 already superseded (unloaded by the
      // next pass's cleanup), pass 4 still live.
      expect(counts).toEqual({ loads: 4, unloads: 3 });
      expect(container.querySelector(".marble-obsidian-markdown")?.textContent).toBe("d");

      await act(async () => {
        root.unmount();
      });
      // Unmounting releases the one still-live pass.
      expect(counts).toEqual({ loads: 4, unloads: 4 });
    });
  });

  it("registers each pass's Component with `owner` and releases via owner.removeChild, not a direct unload", async () => {
    await withContainer(async (container, root) => {
      const counts = { loads: 0, unloads: 0 };
      const { owner, added, removed } = fakeOwner();

      await act(async () => {
        root.render(
          <ObsidianMarkdown
            app={app}
            sourcePath="Cards/note.relief"
            markdown="first"
            owner={owner}
            createComponent={fakeComponentFactory(counts)}
            render={immediateRender()}
          />,
        );
        await Promise.resolve();
      });
      expect(added).toHaveLength(1);
      expect(removed).toHaveLength(0);

      await act(async () => {
        root.render(
          <ObsidianMarkdown
            app={app}
            sourcePath="Cards/note.relief"
            markdown="second"
            owner={owner}
            createComponent={fakeComponentFactory(counts)}
            render={immediateRender()}
          />,
        );
        await Promise.resolve();
      });
      // The first pass's Component was released through owner.removeChild
      // (which itself calls unload), never a bare component.unload() call.
      expect(added).toHaveLength(2);
      expect(removed).toHaveLength(1);
      expect(removed[0]).toBe(added[0]);
      expect(counts.unloads).toBe(1);
    });
  });

  it("a stale in-flight render finishing after newer content must not clobber it", async () => {
    await withContainer(async (container, root) => {
      const counts = { loads: 0, unloads: 0 };
      const stale = deferredRender();
      const fresh = deferredRender();

      await act(async () => {
        root.render(
          <ObsidianMarkdown
            app={app}
            sourcePath="Cards/note.relief"
            markdown="stale-content"
            createComponent={fakeComponentFactory(counts)}
            render={stale.render}
          />,
        );
        await Promise.resolve();
      });

      // Swap to new content before the stale pass's render() has resolved.
      await act(async () => {
        root.render(
          <ObsidianMarkdown
            app={app}
            sourcePath="Cards/note.relief"
            markdown="fresh-content"
            createComponent={fakeComponentFactory(counts)}
            render={fresh.render}
          />,
        );
        await Promise.resolve();
      });

      // Resolve the fresh (newer) pass first, then the stale one -- the
      // reverse resolution order is the whole point of the race.
      await act(async () => {
        fresh.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(container.querySelector(".marble-obsidian-markdown")?.textContent).toBe("fresh-content");

      await act(async () => {
        stale.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      // The stale pass's late resolution must not have overwritten the
      // already-committed fresh content.
      expect(container.querySelector(".marble-obsidian-markdown")?.textContent).toBe("fresh-content");
      // Both passes' Components still load/unload exactly once each -- the
      // stale one released by its own cleanup, not left dangling.
      expect(counts).toEqual({ loads: 2, unloads: 1 });

      await act(async () => {
        root.unmount();
      });
      expect(counts).toEqual({ loads: 2, unloads: 2 });
    });
  });

  it("a render() rejection is swallowed, not left as an unhandled rejection, and still releases its Component", async () => {
    await withContainer(async (container, root) => {
      const counts = { loads: 0, unloads: 0 };
      const failing: RenderMarkdownFn = async () => {
        throw new Error("post-processor exploded");
      };

      await act(async () => {
        root.render(
          <ObsidianMarkdown
            app={app}
            sourcePath="Cards/note.relief"
            markdown="boom"
            createComponent={fakeComponentFactory(counts)}
            render={failing}
          />,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(counts.loads).toBe(1);
      expect(container.querySelector(".marble-obsidian-markdown")?.textContent).toBe("");

      await act(async () => {
        root.unmount();
      });
      expect(counts.unloads).toBe(1);
    });
  });
});
