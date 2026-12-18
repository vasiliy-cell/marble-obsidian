// Framework-agnostic pub/sub store. React (state/context.tsx) subscribes to
// this via useSyncExternalStore — the store itself has no React dependency,
// so it stays testable in isolation and could back other layers (Plugin,
// services) without pulling React in (docs/client/Client.md, "Application
// State" layer).

export type Listener = () => void;
export type Unsubscribe = () => void;

export class Store<T> {
  private state: T;
  private readonly listeners = new Set<Listener>();

  constructor(initialState: T) {
    this.state = initialState;
  }

  getState(): T {
    return this.state;
  }

  setState(update: Partial<T> | ((state: T) => Partial<T>)): void {
    const partial = typeof update === "function" ? update(this.state) : update;
    this.state = { ...this.state, ...partial };
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: Listener): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}
