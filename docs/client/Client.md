# Client

Version: MVP v1

The client is responsible for everything the user sees and interacts with. It performs **no AI reasoning**. It must stay responsive regardless of network latency (Principle 2).

Responsibilities: rendering, interaction, editing, animation, review, local persistence, and synchronization with the backend. This document covers the client as a whole; the Canvas, Chat, and Review subsystems have their own documents.

## Technology stack

| Concern    | Choice                    | Notes                                                        |
|------------|---------------------------|-------------------------------------------------------------|
| Runtime    | Obsidian plugin (Electron)| TypeScript                                                   |
| UI         | React                     | Highly interactive: cards, groups, menus, chat, sidebars    |
| Canvas     | React Flow (XYFlow)       | Used as a rendering engine only; the app owns business logic|
| Markdown   | Obsidian's native `MarkdownRenderer.render()` (Reading); native Live Preview via an internal-API seam (Editing) | Both sides of every card, plus vault-note cards (`Note.md`) — literal parity with Obsidian's own note editor, including community-plugin markdown post-processors (owner decision 2026-08-22). Editing a card is native Live Preview, not a plain textarea (owner decision 2026-08-28): `view/embeddedMarkdownEditor.ts` resolves Obsidian's own internal, undocumented Live Preview editor class (content-string-based, no backing `TFile`) via the community "embeddable markdown editor" pattern; every internal-shape access is feature-detected and falls back to a plain textarea (`CardEditor`, `view/CardNode.tsx`) if any expected shape is missing — this is a deliberate, owner-accepted internal-API risk, with the textarea as the permanent safety net, not a temporary stand-in. Chat messages are the one exception: they keep the earlier client-side `marked`/KaTeX/DOMPurify pipeline (`Chat.md`), since chat has no need for plugin parity and native rendering there would cost CI-testable coverage for no user-facing benefit. |
| Local DB   | SQLite                    | Review state, cache, settings, chat, pending, undo          |

React Flow renders nodes/edges/viewport; it is **not** the app's state manager. The application owns all business logic. SQLite never stores embeddings or parsed sources (`storage/Storage.md`).

## Layers

Each layer talks only to adjacent layers.

```
Obsidian → Plugin → React → Application State → Canvas Engine → Review Engine → Storage → API Client
```

- **Plugin** — Obsidian integration only: register views, commands, ribbon icons, settings tab, open `.relief` files. Stays tiny; no business logic.
- **ItemView** — the main interface is a custom view that mounts the React root and nothing else. Since a Marble view is always backed by a `.relief` file, it should be Obsidian's `FileView` (an `ItemView` subclass) rather than plain `ItemView` — `FileView` is what gives a view its built-in file-lifecycle wiring (tab title tracks the open file and stays in sync with rename, `onRename`/`onLoadFile`/`onUnloadFile` hooks), which a from-scratch `ItemView` has to reimplement piecemeal and easily misses (e.g. a tab that never refreshes its title after the file loads). Two gaps this built-in wiring does *not* cover, both added 2026-12-24 (live-testing reports): deleting an open Canvas's `.relief` file leaves its tab open over a now-nonexistent file unless the plugin explicitly closes every leaf still showing it (`view/canvasFileEvents.ts`'s `handleVaultDelete`); and clicking the view's header title (the native `.view-header-title` element, not the tab label) does nothing for a custom `FileView` the way it does for `MarkdownView`'s inline title — `view/titleRename.ts` wires that element to a click-to-rename input, calling the same `app.fileManager.renameFile` Obsidian's own rename UI uses.
- **React** — owns the UI (chat, canvas, toolbar, sidebar, source panel, review overlay, settings). Never calls SQLite or the backend directly; everything goes through services.
- **Application State** — a single source of truth: `{ canvas, chat, selection, review, pending, sources, viewport }`. Components subscribe; they never own important data themselves.
- **Canvas / Review Engines** — see `client/Canvas.md`, `client/Review.md`.
- **Storage / API Client** — see `storage/Storage.md`, `backend/API.md`.

## Source Manager

Uploads sources (files, URLs, pasted text) to the backend and tracks their status. **The client never parses sources** — it only uploads them (`backend/RAG.md`).

## Offline mode

Without internet the user can still: create, edit, delete, and move cards; review cards (FSRS); browse already-attached sources; and use undo/redo. Unavailable offline: AI generation, chat, explanations, quizzes, and any retrieval. See `storage/Storage.md` for why this split is possible.

## Undo / Redo

Every user action is a transaction recording operation, timestamp, affected objects, and previous/new values. Manual edits are individual transactions; an accepted AI generation is **one** transaction, so it undoes as a single action. Undo history is local (SQLite).

Undo and redo are exposed as Obsidian commands ("Marble: Undo" / "Marble: Redo") and respond to the platform-standard Cmd/Ctrl+Z and Shift+Cmd/Ctrl+Z keyboard shortcuts whenever the Marble view is focused. Undo/redo apply to Canvas-content transactions only; they are unavailable (no-ops) while a generation is streaming.

## Login / logout

Project-owner decision 2026-08-23 (`backend/Billing.md` "Deployment model"): local-host, the only shipped mode, requires **no login or registration at all**. A request with no stored token is simply sent unauthenticated (`api/client.ts`'s `authorizedFetch`) and the server runs it as a single auto-provisioned local user (`MARBLE_REQUIRE_AUTH` unset/false) — there is nothing to fail, and no login prompt appears anywhere in this mode. Every feature, including the Knowledge Panel's source list, works out of the box with zero account setup.

**Revised, project-owner decision 2026-08-29**: the login/register UI is removed from the plugin entirely for now, not left dormant — there is no Settings-tab Account section, no "Marble: Log in"/"Marble: Log out" commands, no login modal, and no client-side auth-token plumbing (`services/authService.ts`, `authToken` in `storage/settings.ts`, `register()`/`login()` in `api/client.ts`). The plugin never prompts for login under any condition while local-host is the only shipped mode. Server-side auth (JWT, `User` model, `/auth/register`, `/auth/login`) stays in `apps/server` untouched, inert behind `MARBLE_REQUIRE_AUTH` — reserved for the future, additive company-hosted paid tier (`02-Architecture.md` "Deployment model") — but the plugin will need this UI rebuilt from scratch when that tier actually ships; it is not just re-enabled.

## Settings

Obsidian's own plugin settings tab (`Plugin`, above — registered like any other Obsidian settings tab) is real, structured settings UI: grouped sections with their own headings, consistent spacing between rows, and properly centered/aligned controls — not one undifferentiated block of unstyled text and inputs run together.

Settings exposed there for MVP include (non-exhaustively): Login/logout (above), Default Review Mode (`client/Review.md`), the Chat-Session-deletion-on-Canvas-deletion toggle (`client/Chat.md`), and a toggle for whether double-clicking empty Canvas creates a new card (`client/Canvas.md`, "Manual creation and deletion") — off doesn't remove the capability, just that specific shortcut; right-click → Create Card stays available either way.

## Autosave

The client periodically saves the canvas, SQLite state, and settings. The user should almost never need to save manually.

## Performance goals

Responsiveness over visual complexity: smooth drag/zoom, instant editing and selection, minimal re-rendering. The UI must stay responsive even while AI generation streams into the Pending Canvas.

## Error isolation

Subsystem failures never crash the app (Principle 5). If chat fails, the Canvas keeps working. If AI fails, review keeps working. If review crashes, the Canvas stays editable.

## Future extensions

Multiple canvases, web version, collaborative editing, mobile optimization, additional node types, plugin ecosystem — all addable without major architectural change. Details in `roadmap/`.
