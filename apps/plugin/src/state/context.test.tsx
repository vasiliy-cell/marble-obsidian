import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createAppStore } from "./appStore.js";
import { AppStoreProvider, useAppState, useAppStore } from "./context.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function CanvasTitle(): React.JSX.Element {
  // Reads through the store selector only — no local useState holding the title.
  const title = useAppState((state) => state.canvas?.title ?? "untitled");
  return <div data-testid="title">{title}</div>;
}

function Broken(): React.JSX.Element {
  useAppStore();
  return <div />;
}

describe("useAppState", () => {
  it("throws when used outside an AppStoreProvider", async () => {
    await withContainer(async (container, root) => {
      // A component reaching for state without a provider should fail loudly
      // rather than silently falling back to component-owned state.
      await expect(
        act(async () => {
          root.render(<Broken />);
        }),
      ).rejects.toThrow(/AppStoreProvider/);
    });
  });

  it("renders the current store slice on mount", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <CanvasTitle />
          </AppStoreProvider>,
        );
      });

      expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("untitled");
    });
  });

  it("re-renders when the store updates, without the component owning the data itself", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await act(async () => {
        root.render(
          <AppStoreProvider store={store}>
            <CanvasTitle />
          </AppStoreProvider>,
        );
      });

      await act(async () => {
        store.setState((state) => ({
          canvas: state.canvas
            ? { ...state.canvas, title: "Updated" }
            : ({ title: "Updated" } as never),
        }));
      });

      expect(container.querySelector('[data-testid="title"]')?.textContent).toBe("Updated");
    });
  });
});
