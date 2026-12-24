# Chat (client)

Version: MVP v1

The Chat is the primary interface between the user and the AI. It owns no knowledge — it only handles communication. Knowledge comes from the backend via the Context Model and RAG (`backend/AI.md`, `backend/RAG.md`).

Through Chat the user can ask questions, generate knowledge, modify the current Canvas, explain concepts, and interact with uploaded sources.

## Layout

A collapsible right-side panel, collapsed by default, resizable and hideable at any time. The Chat never blocks the Canvas — both remain usable simultaneously (Principle 3).

Visually, Chat and the Knowledge Panel (below) are two genuinely separate floating panels over the Canvas — not one merged surface — each with its own rounded-corner container, its own header, and its own collapse toggle in that header (collapsing one never affects the other). A visible gap separates the two panels from each other and from the view's edges. Both use the host Obsidian theme's own surface/border/text colors (no colors invented for Marble specifically) — Marble is a plugin, not a standalone app, and must look native to whatever theme the user already runs.

Both panels — collapsed toggle button and expanded panel alike — are floating overlays positioned directly on top of the Canvas (`client/Canvas.md`, Responsibilities): there is no separate wrapper element around either one that carries its own background color. Only the panel's own rounded container (or, collapsed, the toggle button itself) has a visible fill; nothing behind it does — a colored strip sitting behind the toggle buttons or bounding the panel area is exactly the "frame around the Canvas" look this must avoid.

Both panels render above every Canvas-level floating control, including a selected object's own toolbar (`client/Canvas.md`, "Selection toolbars") — a toolbar that happens to be positioned near a panel's on-screen location must never paint over it (project-owner decision 2026-07-24: found in live testing, the toolbar's own highest-in-the-view z-index was, at the time, literally higher than the panels' own unset one).

Each panel's own container fill is translucent with a backdrop blur (glass, not a solid opaque surface) — matching the same backdrop-blur treatment already used for the Canvas's selection toolbars and card flip label strip (`client/Canvas.md`) — so the Canvas keeps reading faintly through both panels rather than disappearing behind them (project-owner decision 2026-07-23). Still a theme-derived surface color (the same variable as before, just partially transparent), never an invented tint. Each panel's own collapse/expand toggle icon is a proper chevron/panel glyph from the app's existing icon set (matching Obsidian's own icon language, e.g. a lucide panel-collapse-style icon) rather than a bare geometric triangle (project-owner decision 2026-07-23).

Collapsed, a panel shrinks to nothing but its own toggle button — no leftover panel chrome, background, or reserved space sits behind it. Expanded, a panel is close to the view's full height (a small margin from the top/bottom edges, matching the gap already kept from the sides) with its own internal scroll for content taller than that — not artificially short/compact either; a panel that reads as "tiny" fails the same way an oversized opaque block does, just in the other direction. The Canvas's own background stays visible in the margin around the panel, not because the panel itself is small, but because it never claims the view's full bounds.

## Chat Session

Each Canvas owns exactly one Chat Session, independent from Canvas data. It stores conversation history, streamed assistant messages, and message metadata.

- Deleting a conversation never modifies the Canvas. MVP does not offer a manual Clear Conversation control (project-owner decision 2026-07-23: removed as unnecessary MVP scope — a session's history just persists for the life of its Canvas; a richer, non-MVP chat pass may reintroduce clearing/managing individual conversations later).
- Deleting a Canvas may optionally remove its Chat Session (user setting, in the Settings tab, applied via a vault file-deletion hook).

Storage: chat history is local JSON, one file per canvas (`storage/Storage.md`).

## Messages

An ordered list. Message types: `User`, `Assistant`, `Thinking`, `Warning`, `Error`. Messages may carry streamed content, source references, and tool-call summaries. Each Canvas tool call in a chat turn adds one compact, single-line assistant summary with its relevant text truncated. Message text is ordinary selectable/copyable text, same as any other text in Obsidian — nothing about the chat panel should block the browser's native text selection or copy. Message content renders Markdown (bold, headings, lists, rules, etc.), the same syntax coverage as card content (`client/Client.md`) — never raw, unparsed syntax characters.

Every message carrying real content (not the `Thinking` indicator above) also shows a small **Copy** button underneath it, matching the convention other AI chat UIs already have — it copies that message's own raw text (the same source the Markdown above renders from, not the rendered HTML), and briefly reads "Copied" as its own acknowledgment.

When a request is sent, Chat immediately shows a three-dot animated `Thinking` indicator while waiting for the response. The indicator is removed as soon as the first text delta or tool-call summary arrives, so it never appears alongside streamed response content. If the request ends before either arrives, the indicator is removed with the request.

Visually, a `User` message is a small rounded bubble in a distinct (theme-accent-derived) color, right-aligned against the panel — matching an ordinary messenger's own convention — with its text itself sitting flush to that bubble's own left edge (not centered or right-justified within the bubble). An `Assistant` message has no bubble/background of its own at all — it renders as plain text, left-aligned against the panel, reading as the panel's own voice rather than a reply-in-a-box.

## Context Pills

Chat shows every **temporary** local context attached to the next request, explicitly:

```
[TCP Card ×]   [Networking Group ×]   [Selected Text ×]
```

Pills are created automatically when the user invokes an AI action on a selected object (card, group, edge, or a text selection). Removing a pill removes that object from the next request. Multiple pills can be active at once. The user always knows exactly what Local Context is being sent — concretely, when a pill exists the request carries the pinned objects themselves (each pill's type and id, resolved to the referenced card/group/edge/text from the current Canvas), not merely a flag that local context exists. A pill's own label is a plain, generic description of what kind of thing it is — "Selected Card" / "Selected Group" / "Selected Text" — not the object's own title/content; MVP does not need to surface which specific card a pill refers to, just that something is pinned and what kind of thing it is.

Pills render directly above the Composer (below) — not at the top of the message list — since they describe what's about to be *sent*, immediately next to where the user is about to type and send it.

Typical flow:

```
Select card → "Ask AI" → [TCP Card ×] appears → type prompt → Send
```

The "Ask AI" affordance is visible whenever a selection context exists, including when the chat panel is collapsed; invoking it with the panel collapsed opens the panel with the new pill already attached. It is anchored to the current selection itself — positioned a clear ~15px above whatever is selected on the Canvas, never glued flush to it (the same spacing principle as the Selection toolbar, `client/Canvas.md`) — not a fixed position elsewhere in the view — the user should never have to look away from what they just selected to find it.

## Composer

The message input is a generously sized field (not a bare single-line default), with a real inset padding so its own text never touches its edges, matching the Canvas's own card-content padding. Its minimum height is roughly 100px (~40% taller than an earlier ~72px minimum — project-owner decision 2026-07-24: the field still read as too short/cramped relative to the rest of the composer's own generous padding) so at least a couple of lines of typed text stay visible before the field needs to scroll internally. Its own background reads as a calm, low-contrast surface relative to the panel behind it (blended toward the panel's own background rather than a stark, high-contrast fill) — still a theme-derived surface color, not an invented one, just a quieter one than pure `--background-primary`-on-`--background-secondary` full contrast.

The whole input area — textarea and its control row alike — sits inside one rounded, bordered shell (CLIENT-226, project-owner reference screenshot 2026-09-10 of their own Claude.ai composer), matching that reference's own overall shape: a tall input on top, a control row pinned to the bottom of the same shell carrying the Model/Effort selectors (below) on the left and **Send** on the right. This is a **reversal of the 2026-07-23 decision** that removed the earlier trailing-edge send button ("nobody used it in practice") — the project owner's own reference composer has one, so it's back, styled as a small circular accent-filled control. **Pressing Enter still sends the message; Shift+Enter still inserts a newline instead** — both the button and the keyboard convention work side by side, the same as most chat composers (including the reference itself). Not a literal copy of that reference beyond this shape: no attachment/"+" button or Chat/Cowork-style mode toggle exists, since Marble has no equivalent features to put behind them, and neither Model nor Effort options are ever hardcoded to match a reference screenshot's own labels — both keep coming live from `GET /providers` exactly as "Model & effort selection" below already specifies.

> Local Context only attaches when the user explicitly invokes an AI action on the selection. A bare selection with no AI action sends nothing (`backend/AI.md`, Local Context).

## Knowledge Panel (source panel)

A small panel sits to the right of the chat and defines which **persistent** knowledge sources are available to the AI. Unlike Context Pills, these stay active across all conversations within the same Canvas until disabled or removed.

**Scope, revised again (project-owner decision 2026-12-24, second live-testing pass).** A first fix made the enabled/disabled state and Global Knowledge toggle per-Canvas, but kept the underlying source *list* vault-wide — a further live-testing report showed this still wasn't enough: a source added from one Canvas showed up (merely pre-enabled) in every other Canvas's own panel, including a brand-new one. The model is now stricter: **a source belongs to exactly one Canvas, the one it was added from, full stop.** It is created with that Canvas's id (`backend/API.md`'s Source API, both `/sources/upload` and `/sources/url` require a `canvasId`) and `GET /sources?canvas_id=...` only ever returns that one Canvas's own sources — never another Canvas's, however similar. A freshly created Canvas starts with an empty source list and Global Knowledge on. Enabled/disabled state and the Global Knowledge toggle remain per-Canvas, client-local state on top of that list (`storage/Storage.md`'s `source-prefs/*.sources.json`, same one-file-per-Canvas scope as the Chat Session itself).

**Adding a source.** A full-width **+ Add source** button, pinned to the very top of the panel (above the source list, not mixed in among the rows) with its label horizontally centered inside it, opens a centered modal over a lightly dimmed background scrim (a modest overlay darkening, not a heavy blackout — just enough that the modal reads as focused/modal rather than the Canvas behind it looking exactly as bright as when nothing is open). Like the Chat and Sources panels themselves (`Layout`, above), the modal's own surface — both the type-picker step and each per-type dialog — is translucent with a backdrop blur rather than a fully opaque fill (project-owner decision 2026-07-23); the dimming scrim still darkens the Canvas behind it, but the modal itself is glass, not solid. The modal's first step (type picker: Vault Notes, URLs, Plain Text, Local Files as a row of large buttons, centered as a group) is modestly narrower than a bare default modal. Picking a type opens *that type's own dedicated dialog* (a distinct second step, not everything crammed into one shared form). That second step — the per-type dialog itself (Add a vault note / Add from a URL / Add a local file / etc.) — is narrower still: cut its **width** by roughly 40–50% from a bare default modal's width; its **height** is unaffected by this and stays set by content, not squeezed. Both steps' type-picker buttons and any other clickable row get a real hover state (a visible highlight/lift on pointer-over), not a flat static button. The modal's `+`/type-picker title ("Add source") is horizontally centered, not left-aligned. Each type's own text-entry fields (URL, Plain Text) are generously sized — noticeably larger than a bare default input/textarea, since this is the one place a user pastes or writes real content, not a short label — and that type's submit ("Add") button sits inline with its input, in the same row, matching the input's own height, rather than stacked on its own line below. The **Local Files** type's own file-picker control is styled consistently with the rest of the design system, not left as an unstyled browser-default button. **Revised, project-owner decision 2026-08-29**: the native-OS-file-picker interim (2026-07-23) is over. The **Vault Note** type, and the Canvas's own "Add note from vault" NoteNode-placement entry (`client/Canvas.md`), both use a real vault-scoped, Obsidian-styled suggester — the same `[[`-identical note-search/autocomplete pattern already built for the wikilink popup (`view/wikilinkSuggest.ts` + `view/WikilinkSuggestPopup.tsx`, ranked/capped over `app.vault.getMarkdownFiles()`), not a native OS file dialog. Nothing outside the vault is ever offered, and the list is styled consistently with Obsidian's own suggest UI, not a bare browser file input. A per-type dialog's own navigation back to the type-picker step is a plain `×` in its top-right corner (replacing a separate "← Back" text control) — the same corner control fully closes the modal when already on the root type-picker step, so it's one consistent, position-stable affordance rather than two different controls swapping in and out. The modal also shows a small running count of how many sources are already attached to the current Canvas, so the user has a sense of scale before adding more.

**Managing sources.** In the panel itself (not the modal) each source renders as a real row — a left/right inset padding, an enabled/disabled checkbox, and the source's own name truncated to a single line (not wrapping) — not a bare unstyled list with no spacing. Each source can be:

- **Removed** — deletes it (drops chunks + embeddings server-side; never touches the Canvas — `data-model/Source.md`).
- **Disabled / enabled** — disabling takes the source out of AI context but keeps it in the panel, so re-enabling later is one click. This is deliberately lighter than removal.

**Global Knowledge.** Directly below the **+ Add source** button (above, still ahead of the source list itself) sits a **Global Knowledge** toggle — the LLM's own pretrained knowledge. When on, the AI may use it in addition to the sources; when off, responses rely only on project sources. It toggles like any source.

## Model & effort selection (project-owner decision 2026-09-07)

The Composer's bottom control row (CLIENT-226: alongside **Send**, not a separate header above the textarea) carries two small selectors, both populated live from `GET /providers` (`backend/API.md`) — never a hardcoded model list, since a vendor renaming/adding a model must never require a client release to pick up:

- **Provider** — same dropdown `client/Client.md`'s Settings tab already builds from the same endpoint (CLIENT-206); the Composer's own copy defaults to whatever Settings has configured but can be switched per-conversation without leaving the panel.
- **Model** — populated from the selected provider's own `models` list; a provider with an empty list (a CLI-agent provider — the CLI itself picks its model, Marble has no say) hides this selector entirely rather than showing an empty/disabled one. Defaults to that provider's `default_model`.
- **Effort** — only rendered when the selected provider/model reports a non-null `effort_levels` (e.g. Claude's extended thinking); hidden entirely for a provider/model with none, never shown disabled. The label reads "Effort" with the provider's own level names verbatim (e.g. "low/medium/high") — Marble does not invent its own effort vocabulary on top of the vendor's.

Both selections persist per-Canvas (same Chat Session scope as conversation history, `Chat Session` above) so switching Canvases restores whatever was last picked there, and are sent as `model`/`effort` on every `/ai/chat` call alongside `provider` (`backend/API.md`).

## Sending a request

On submit, the client sends: the message, the active Context Pills (the user's explicit choice of which Context Models — Canvas / Source / Learning / Local — to attach, `backend/AI.md`), and a bounded **recent-history window** from the current Chat Session — not the whole session. The backend is stateless (`01-Principles.md`), so continuity across turns only exists if the client resends it; sending the entire session on every turn would make request cost grow unbounded with conversation length. The client does not pick RAG *pipelines* or retrieval internals within a chosen Context — that stays the backend's job (`backend/AI.md`, `backend/RAG.md`); it only picks which Context Models are in scope, via Context Pills.

**History window:** the client sends the last ~8–10 messages (not the full session) as `history` on every `/ai/chat` call (`backend/API.md`). No automatic summarization/compaction of older turns in MVP — once a conversation exceeds the window, earlier turns simply drop out of the model's view, same as most LLM chat products. A larger window or compaction is a possible post-MVP upgrade if this proves limiting in practice. **Revised, project-owner decision 2026-12-24** (live-testing report: a large generation's own "Created card: ...", "Updated card: ..." operation-log entries — see "AI modifications" below — could fill the entire window on their own, pushing out every real user/assistant turn and inflating every later request's token cost for no benefit): these tool-call summaries never count toward the window and are never resent as `history` at all — only real user/assistant conversational turns do.

## Streaming

Assistant responses stream incrementally and appear as tokens arrive; the UI never waits for the full response. Streaming stays responsive while the user keeps interacting with the Canvas. Wire format: `backend/Streaming.md`.

**Interrupting a response (project-owner decision 2026-09-07):** pressing **Escape** while a response is streaming aborts the request client-side (closing the SSE connection/`AbortController`, no new backend endpoint or protocol change needed — the backend is stateless and has nothing to "cancel" server-side beyond the client simply stopping reading) and keeps whatever partial text/tool-calls already arrived, marked as an interrupted turn rather than discarded. This mirrors `AI modifications`' own partial-generation handling below: an interrupted chat turn is not an error, and any pending Canvas changes already streamed in stay reviewable exactly like a naturally-partial generation (`Error handling` below). Escape only takes this meaning while a response is actively streaming; with nothing in flight it keeps its ordinary meaning elsewhere in the view (e.g. closing a modal).

## AI modifications

The AI may propose Canvas changes (create/update cards, create edges, create groups). These are **never applied directly** — they flow into the Pending Canvas, where changed objects are highlighted, animated, and marked pending (`client/Canvas.md`).

Whenever pending changes exist, the Canvas shows a review banner with **Accept / Reject / Regenerate**. No AI modification may bypass this workflow. While generation streams, Canvas editing is locked (pan/zoom stay available) to avoid lost updates — see `client/Canvas.md`. **Fixed, project-owner decision 2026-09-11** (live-testing report: the three buttons read as unstyled and stuck together): the banner now uses the same translucent glass-pill shell every other floating control in the app already carries (`client/Canvas.md`, "Selection toolbars"), anchored bottom-center rather than top-center so it stays clear of every top-anchored Canvas action button, with real spacing between Accept/Reject/Regenerate and each button styled consistently with its equivalent elsewhere (Accept: primary/accent, Reject: destructive, Regenerate: plain).

## Error handling

A generation failure must never corrupt the current Canvas. If generation stops early, the partial Pending Canvas remains reviewable (accept / reject / regenerate), and the UI clearly marks it as partial (`backend/ToolCalls.md`).

## UX principles

- **Transparency** — the user always knows what's selected, what's pending, and what the AI is doing.
- **Non-destructive** — every AI change is reversible until accepted.
- **Parallel interaction** — Chat never locks the Canvas.
- **Minimal cognitive load** — no RAG/context/prompt management is ever exposed to the user.
