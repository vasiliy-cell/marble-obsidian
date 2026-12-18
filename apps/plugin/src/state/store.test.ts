import { describe, expect, it, vi } from "vitest";
import { Store } from "./store.js";

describe("Store", () => {
  it("getState returns the initial state", () => {
    const store = new Store({ count: 0 });
    expect(store.getState()).toEqual({ count: 0 });
  });

  it("setState with a partial object merges into the current state", () => {
    const store = new Store({ a: 1, b: 2 });
    store.setState({ b: 3 });
    expect(store.getState()).toEqual({ a: 1, b: 3 });
  });

  it("setState with an updater function computes from the previous state", () => {
    const store = new Store({ count: 1 });
    store.setState((state) => ({ count: state.count + 1 }));
    expect(store.getState()).toEqual({ count: 2 });
  });

  it("notifies subscribed listeners on every setState call", () => {
    const store = new Store({ count: 0 });
    const listener = vi.fn();
    store.subscribe(listener);

    store.setState({ count: 1 });
    store.setState({ count: 2 });

    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("stops notifying a listener after it unsubscribes", () => {
    const store = new Store({ count: 0 });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.setState({ count: 1 });
    unsubscribe();
    store.setState({ count: 2 });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("supports multiple independent subscribers", () => {
    const store = new Store({ count: 0 });
    const a = vi.fn();
    const b = vi.fn();
    store.subscribe(a);
    store.subscribe(b);

    store.setState({ count: 1 });

    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});
