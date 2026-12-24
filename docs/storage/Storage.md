# Storage

Version: MVP v1

Canonical definition of where every piece of data lives. One rule governs everything:

> **Every piece of data lives where it naturally belongs.**

Storage is split into three independent layers, each with a different job. No layer does another layer's job.

```
Vault Storage          ← the user's knowledge (portable files)
Local Plugin Storage   ← application state (makes the app feel instant, offline)
Backend Storage        ← AI infrastructure (never leaves the server)
```

## What lives where

| Data                     | Storage                     |
|--------------------------|-----------------------------|
| Knowledge maps           | Vault — `.relief`         |
| Plugin settings          | Local — `settings.json`     |
| User system prompt       | Local — `system_prompt.md`  |
| Chat history             | Local — `*.chat.json`       |
| FSRS / learning history  | Local — SQLite              |
| Pending changes          | Local — SQLite              |
| Undo / redo              | Local — SQLite              |
| Cache                    | Local — SQLite              |
| User account             | Backend                     |
| Uploaded sources         | Backend                     |
| Source chunks            | Backend                     |
| Source embeddings        | Backend                     |
| Billing                  | Backend                     |

## Vault Storage

The Vault stores the user's knowledge as ordinary files. This gives easy backups, Git compatibility, Obsidian Sync compatibility, and complete user ownership.

```
Vault/
  Marble/
    Networking.relief
    Machine Learning.relief
    Physics.relief
```

Only user-created canvases appear in the Vault. Everything else belongs to plugin storage — the Vault is the user's knowledge base and must not fill with cache or AI temp files.

The `.relief` file is the single source of truth for a knowledge map. Its format and what it does/doesn't store are defined in `data-model/Canvas.md`.

## Local Plugin Storage

The plugin keeps its own data in a private folder. The exact path depends on Obsidian and must use the official plugin storage APIs, never hardcoded paths.

```
Vault/
  .marble/
    settings.json
    system_prompt.md
    plugin.db
    chats/
      networking.chat.json
      machine-learning.chat.json
    source-prefs/
      networking.sources.json
      machine-learning.sources.json
```

`source-prefs/*.sources.json` holds each Canvas's own enabled/disabled source ids and Global Knowledge toggle (`client/Chat.md`, "Knowledge Panel") — one file per Canvas, same scope as `chats/*.chat.json`, since which persistent sources are *active* for a given Canvas is per-Canvas even though the underlying source list itself (upload, chunks, embeddings) stays vault-wide on the backend.

### settings.json

Human-readable user preferences: preferred model/provider, animation settings, default generation options, **Default Review Mode** (whether AI-generated cards start review-enabled — `client/Review.md`), **`reviewGraceDays`** (how long a disabled card's learning state is kept before being purged, default 2 — `data-model/Learning.md`), the canvas full-snapshot threshold override (`backend/AI.md`), API endpoint, UI preferences, auth token.

### system_prompt.md

The user's custom prompt only. The default base prompt is bundled with the app; the final prompt is `Base + User Overrides` (`backend/AI.md`). The prompt belongs to the user; the server never permanently modifies it. The user edits the override from the plugin's Settings tab (a multiline System Prompt field); the Settings tab is the canonical editing surface, and this file is its persistence, not the interface — the user should never need to open the vault's `.marble/` folder directly. The Settings tab's System Prompt section also shows the app's own current Base System Prompt directly above the override field, read-only (project-owner decision 2026-07-24: so the user can see the full "actually active" prompt — Base + their override together — rather than their override in isolation with no visibility into what it's being appended to). The Base text stays non-editable either way — `backend/AI.md`'s "Users never edit this directly" is about *editing*, not visibility. On a fresh install, before the user has ever saved an override, the field is seeded with real, immediately-editable starter text rather than shown empty with a placeholder-only example (project-owner decision 2026-07-25: live testing found a gray "e.g." placeholder easy to mistake for an override that's already active, when it isn't one at all until the user actually types something) — the user can edit or clear this starter text like any override they wrote themselves.

### Chat history (JSON)

Each Canvas owns one conversation file. JSON is chosen deliberately — human-readable, easy to debug, Git-friendly, trivially backed up, and no DB queries needed. SQLite is unnecessary for MVP chat.

```json
[
  { "role": "user", "content": "Explain TCP." },
  { "role": "assistant", "content": "..." }
]
```

Keeping each canvas's chat separate prevents unrelated topics from polluting context (`client/Chat.md`).

### plugin.db (SQLite)

SQLite holds application state that changes **frequently** and benefits from transactions, fast lookups, and efficient updates. It is intentionally small and never replaces `.relief`.

> **Implementation note (sql.js).** The MVP uses sql.js (SQLite compiled to WebAssembly), which runs **in memory** and does not write to disk on its own. Durability must be handled explicitly: on startup, load the saved database bytes into sql.js; on change, export the DB to a `Uint8Array` and write it to plugin storage. To stay fast and safe, flush on a short debounce (not on every write) **and** force a flush on plugin unload. Losing this flush = losing review/undo/pending state, so treat it as a hard requirement, not an optimization.

- **FSRS / learning history** — one `card_learning` row per review-enabled card, keyed by card id (scheduling fields from `data-model/Learning.md`), plus review sessions, recalls, streaks, difficult cards, time studied. A disabled card's row is tombstoned (not deleted) until `reviewGraceDays` elapses, so a quick disable/re-enable resumes rather than resets (`data-model/Learning.md`). Enables fully offline review.
- **Review log** — a bounded, append-only log of individual grading events (card id, grade, timestamp), capped to a fixed number of most-recent entries per card (pruned on write, no separate cleanup job). Kept deliberately small — it is not a full audit trail, just enough recent history to power analytics and to be the eventual replay substrate for multi-device sync (see Future extensions below). Current scheduling state (above) is the source of truth for "what happens next"; this log is the source of truth for "what happened."
- **Pending changes** — the current Pending Canvas and its operations, so a crash mid-generation can be recovered (`client/Canvas.md`).
- **Undo / redo** — transactional history for efficient rollback (`client/Client.md`).
- **Cache** — rendered/parsed markdown, thumbnails, parsed HTML, downloaded transcripts, temporary API responses. Safe to delete at any time.

Why not put this in `.relief`? Because it changes constantly (every review, every camera move, every edit). Rewriting the whole canvas file per keystroke would be wasteful; SQLite is built for this workload.

## Backend Storage

The backend stores everything AI needs and **never** the user's Canvas.

```
User → Sources → Parsed documents → Chunks → Embeddings → Vector index
```

- **Sources** — id, owner, type, metadata, status. Large content may be stored separately per implementation. Entity shape: `data-model/Source.md`.
- **Chunks** — id, source id, index, text, metadata. Ordering preserved.
- **Embeddings** — stored separately from raw chunks so they can be regenerated without touching the source. **Never sent to the client.**
- **Authentication** — email, password hash (never plaintext), subscription, usage.
- **Billing** — subscription tier, remaining quota, invoices, provider identifiers. Independent of AI.

Retrieval mechanics (Source RAG vs Canvas RAG, and why Canvas embeddings are ephemeral) are defined in `backend/RAG.md`.

## Storage principles

1. **User knowledge belongs to the user** — `.relief` is the source of truth.
2. **AI data belongs to the server** — embeddings never leave the backend.
3. **Performance data stays local** — SQLite exists to make the app feel instant.
4. **Everything recoverable is recoverable** — a crash must never destroy review state, pending generations, chat history, or settings (Principle 7).

## Offline mode

With no internet: open/edit canvases, edit cards/edges/groups, edit markdown, run FSRS reviews, undo/redo. Unavailable: AI generation, chat, source parsing, retrieval, embeddings.

## Backup

Knowledge maps are ordinary Vault files, so any backup solution works: Git, Obsidian Sync, Dropbox, iCloud, Syncthing. No special mechanism required.

## Multi-device learning sync (deferred, non-MVP)

`.relief` already syncs across devices for free, because it lives in the Vault and rides whatever sync tool the user already uses (Git, Obsidian Sync, iCloud, Syncthing). `plugin.db` — including FSRS/learning state — is local, per-device application state and does **not** sync. A card opened on a second device arrives with its `reviewEnabled` flag but no scheduling history: it behaves as new/due.

This is an intentional MVP boundary, not an oversight. A shared-state file (e.g. a single `learning.json` synced alongside `.relief`) does not merge safely: if two devices grade the same card while offline, every sync tool a user might bring either silently picks a winner (losing the other device's reviews — worse than losing data to a crash, which Storage principle 4 forbids) or produces an unresolvable manual-merge conflict. The correct design — each device appends to its own per-device log file inside the Vault, and every device deterministically rebuilds `card_learning` by replaying all devices' logs in timestamp order — is real, multi-cycle design work (device identity, clock skew, log compaction, replay performance, whether the chosen dot-folder even syncs under every tool). It is tracked as a deferred roadmap item rather than folded into the current storage-split fix; see `roadmap/`. The bounded review log above is deliberately the same shape this future design would replay, so deferring sync costs no history.

## Future extensions

Encrypted local storage, multi-device learning sync (see above), collaborative editing, shared workspaces, local embedding cache, local LLM support. See `roadmap/`.
