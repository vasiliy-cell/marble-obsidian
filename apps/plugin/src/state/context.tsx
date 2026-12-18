// The only sanctioned way for a React component to read Application State
// (docs/client/Client.md: "React — ... Never calls SQLite or the backend
// directly; everything goes through services" / "Application State — ...
// Components subscribe; they never own important data themselves.").
//
// Components call `useAppState(selector)` to subscribe to a slice; they
// never hold core data in local useState/useReducer. Mutations go through
// store actions (state/actions.ts), which are the only code allowed to call
// into services/ for SQLite or network access.
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import type { App, Plugin, TFile } from "obsidian";
import type { AppStore } from "./appStore.js";
import type { AppState } from "./types.js";

const AppStoreContext = createContext<AppStore | null>(null);

export function AppStoreProvider({
  store,
  children,
}: {
  store: AppStore;
  children: ReactNode;
}): React.JSX.Element {
  return <AppStoreContext.Provider value={store}>{children}</AppStoreContext.Provider>;
}

export function useAppStore(): AppStore {
  const store = useContext(AppStoreContext);
  if (!store) {
    throw new Error("useAppStore/useAppState must be used within an AppStoreProvider");
  }
  return store;
}

/** Subscribe to a slice of Application State. */
export function useAppState<T>(selector: (state: AppState) => T): T {
  const store = useAppStore();
  return useSyncExternalStore(
    (onStoreChange) => store.subscribe(onStoreChange),
    () => selector(store.getState()),
  );
}

// Same as `useAppState`, but tolerates rendering with no `AppStoreProvider`
// ancestor (falling back to `fallback` instead of throwing) — for
// presentation components like CardNode that are sometimes mounted directly
// against a bare `<ReactFlow>` with no store in scope (see Canvas.test.tsx's
// edge-rendering tests).
export function useOptionalAppState<T>(selector: (state: AppState) => T, fallback: T): T {
  const store = useContext(AppStoreContext);
  return useSyncExternalStore(
    (onStoreChange) => (store ? store.subscribe(onStoreChange) : () => {}),
    () => (store ? selector(store.getState()) : fallback),
  );
}

// Same tolerate-no-provider fallback as `useOptionalAppState`, but returns
// the store itself (`null` with no provider) rather than a subscribed slice
// — for a component that only needs the store to dispatch an action from an
// event handler (CLIENT-037's CardNode title double-click, which can fire
// while Reading — i.e. before CardNode would otherwise ever need a store —
// and must still no-op harmlessly in the store-less rendering contexts
// above).
export function useOptionalAppStore(): AppStore | null {
  return useContext(AppStoreContext);
}

/**
 * The Obsidian `App`/`Plugin` handles, for the few components deep in the
 * store-provider tree that call actions needing them directly (CHAT-005's
 * KnowledgePanel: remove/disable-enable a source, toggle Global Knowledge —
 * all persist to settings.json via state/actions.ts). Most of the tree never
 * needs this: CanvasView is normally the one place with `app`/`plugin` in
 * scope, and it either calls actions itself (loadCanvasIntoStore et al.) or
 * injects bound callbacks into presentation components. KnowledgePanel
 * instead follows ContextPills' existing precedent of calling
 * state/actions.ts directly via
 * `useAppStore()` — this context is the `app`/`plugin` half of that same
 * pattern, rather than threading two more callback props through AppLayout
 * for every source action.
 *
 * `getFile` (CHAT-006's ReviewBanner: `acceptPendingGeneration` needs the
 * open `.relief` TFile to persist to) is a getter rather than the `TFile`
 * itself — CanvasView's `this.file` changes across file switches without
 * re-rendering the React root, so a plain value captured at Provider-render
 * time would go stale the moment the leaf switches files. The banner only
 * ever needs the current file at the instant Accept is clicked (an
 * imperative pull), never as a value to react to, so a stable closure over
 * `this.file` is enough — no extra Application State slot needed for it
 * (Client.md's canonical shape has no slot for view-level file identity).
 */
export interface ObsidianEnv {
  app: App;
  /** Optional `ensureLocalServerRunning` (main.ts's `MarblePlugin`, not part
   * of Obsidian's own `Plugin` type) lets an AI-invoking component bootstrap
   * the plugin-managed local backend on first use (docs/backend/LocalHost.md
   * "Automatic (default)") without this context needing a hard dependency on
   * the concrete plugin class. Optional so existing fixtures/tests that
   * construct a plain `Plugin`-shaped fake don't need updating -- callers
   * use `plugin.ensureLocalServerRunning?.(...) ?? true` and treat "not
   * present" the same as "already ready" (test doubles, not real usage). */
  plugin: Plugin & { ensureLocalServerRunning?: (onProgress?: (message: string) => void) => Promise<boolean> };
  getFile: () => TFile | null;
}

const ObsidianContext = createContext<ObsidianEnv | null>(null);

export function ObsidianProvider({
  app,
  plugin,
  getFile,
  children,
}: {
  app: App;
  plugin: Plugin;
  getFile: () => TFile | null;
  children: ReactNode;
}): React.JSX.Element {
  return <ObsidianContext.Provider value={{ app, plugin, getFile }}>{children}</ObsidianContext.Provider>;
}

export function useObsidian(): ObsidianEnv {
  const env = useContext(ObsidianContext);
  if (!env) {
    throw new Error("useObsidian must be used within an ObsidianProvider");
  }
  return env;
}

// Same tolerate-no-provider fallback as `useOptionalAppState`, for
// presentation components that can render outside an ObsidianProvider (e.g.
// Canvas.test.tsx's plain `<AppStoreProvider><Canvas /></AppStoreProvider>`
// fixtures, which never mount one) — see ReviewBanner.tsx.
export function useOptionalObsidian(): ObsidianEnv | null {
  return useContext(ObsidianContext);
}
