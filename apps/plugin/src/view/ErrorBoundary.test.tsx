import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ErrorBoundary } from "./ErrorBoundary.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function Bomb(): React.JSX.Element {
  throw new Error("boom");
}

describe("ErrorBoundary", () => {
  it("renders children normally when nothing throws", async () => {
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <ErrorBoundary label="Chat">
            <div data-testid="ok">fine</div>
          </ErrorBoundary>,
        );
      });

      expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
      expect(container.querySelector(".marble-error-boundary")).toBeNull();
    });
  });

  it("catches a render error from a child and shows a labeled fallback instead of unmounting", async () => {
    // React logs the caught error to the console by default; keep the test
    // output clean since throwing-on-render is this test's whole point.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <ErrorBoundary label="Chat">
            <Bomb />
          </ErrorBoundary>,
        );
      });

      const fallback = container.querySelector(".marble-error-boundary");
      expect(fallback).not.toBeNull();
      expect(fallback?.getAttribute("data-boundary")).toBe("Chat");
      expect(fallback?.textContent).toContain("Chat isn't working right now.");
    });
    consoleError.mockRestore();
  });

  it("does not affect a sibling subtree rendered outside the boundary", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <div>
            <ErrorBoundary label="Chat">
              <Bomb />
            </ErrorBoundary>
            <div data-testid="sibling">still here</div>
          </div>,
        );
      });

      expect(container.querySelector(".marble-error-boundary")).not.toBeNull();
      expect(container.querySelector('[data-testid="sibling"]')?.textContent).toBe("still here");
    });
    consoleError.mockRestore();
  });

  it("recovers on Retry once the child stops throwing", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldThrow = true;
    function Flaky(): React.JSX.Element {
      if (shouldThrow) throw new Error("boom");
      return <div data-testid="recovered">back</div>;
    }

    await withContainer(async (container, root) => {
      await act(async () => {
        root.render(
          <ErrorBoundary label="Chat">
            <Flaky />
          </ErrorBoundary>,
        );
      });
      expect(container.querySelector(".marble-error-boundary")).not.toBeNull();

      shouldThrow = false;
      const retryButton = container.querySelector<HTMLButtonElement>(".marble-error-boundary__retry")!;
      await act(async () => {
        retryButton.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

      expect(container.querySelector('[data-testid="recovered"]')).not.toBeNull();
      expect(container.querySelector(".marble-error-boundary")).toBeNull();
    });
    consoleError.mockRestore();
  });
});
