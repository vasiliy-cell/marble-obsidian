import { afterEach, describe, expect, it, vi } from "vitest";
import { registerUnloadFlush } from "./unloadFlush.js";

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
}

describe("registerUnloadFlush", () => {
  afterEach(() => {
    setHidden(false);
  });

  it("calls flush on beforeunload", () => {
    const flush = vi.fn();
    registerUnloadFlush(window, document, flush);

    window.dispatchEvent(new Event("beforeunload"));

    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("calls flush when visibilitychange fires while hidden", () => {
    const flush = vi.fn();
    registerUnloadFlush(window, document, flush);

    setHidden(true);
    document.dispatchEvent(new Event("visibilitychange"));

    expect(flush).toHaveBeenCalledTimes(1);
  });

  it("does not call flush when visibilitychange fires while still visible", () => {
    const flush = vi.fn();
    registerUnloadFlush(window, document, flush);

    setHidden(false);
    document.dispatchEvent(new Event("visibilitychange"));

    expect(flush).not.toHaveBeenCalled();
  });

  it("the returned disposer stops both listeners", () => {
    const flush = vi.fn();
    const dispose = registerUnloadFlush(window, document, flush);

    dispose();
    window.dispatchEvent(new Event("beforeunload"));
    setHidden(true);
    document.dispatchEvent(new Event("visibilitychange"));

    expect(flush).not.toHaveBeenCalled();
  });
});
