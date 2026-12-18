import { Store } from "./store.js";
import { createInitialAppState, type AppState } from "./types.js";

export type AppStore = Store<AppState>;

export function createAppStore(initialState: AppState = createInitialAppState()): AppStore {
  return new Store(initialState);
}
