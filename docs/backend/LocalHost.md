# Local-Host Setup

Version: MVP v1

Marble launches as a **free, self-hosted product** (project-owner decision 2026-08-22, `02-Architecture.md` "Deployment model", `backend/Billing.md` "Deployment model"): the backend runs on your own machine, with your own LLM API key. This is not a stripped-down trial mode — it is the permanent free path. A company-hosted paid tier is a possible later addition on the same codebase, not a replacement.

## Automatic (default, project-owner decision 2026-08-30)

There is no manual setup script and no terminal step for the common case. The plugin manages the local backend itself:

1. **First use** — the first time an AI feature is invoked (or on plugin load, if a prior bootstrap already succeeded), the plugin bootstraps a local Python environment in the plugin's data directory: creates a venv, installs `apps/server`'s dependencies, runs `alembic upgrade head` against a local SQLite database (`DATABASE_URL=sqlite:///<plugin-data-dir>/marble.db` — SQLite is local-host's sanctioned store; see "Why SQLite, not Postgres" below), and pre-warms the zero-key local embedding model's one-time download (BACKEND-029, step 4 below) so it's ready before the first real AI request rather than silently stalling one. Each step's progress is shown in a Notice; failures in the venv/deps/migration steps fail the whole bootstrap and show the actual error, not a silent no-op, but the embedding-model pre-warm specifically is best-effort — a failure there (e.g. offline during setup) doesn't block Canvas/FSRS from working, and the download is simply retried lazily on first real use instead.
2. **Every subsequent load** — the plugin spawns `uvicorn` on `127.0.0.1:8000` (or the next free port, updating `apiBaseUrl` to match) automatically, health-checks it, and keeps it running for the life of the Obsidian process; it is stopped cleanly on plugin unload. An "Auto-start local server on launch" Settings toggle (default on) controls this.
3. **Manual control** — "Marble: Start local server" / "Marble: Stop local server" commands are available for anyone who wants to manage it by hand (e.g. to free the port for something else, or to restart after editing `.env`). Logs are written to a file under the plugin data directory for troubleshooting.
4. **Your API key** — the plugin still cannot supply this for you, but it is optional, not required, for the automatic path (project-owner decision 2026-09-07, `backend/AI.md` "Embedding provider (retrieval) is independent of the chat LLM provider"). A user chatting through an installed CLI agent (`claude-cli`/`codex-cli`) needs no key at all to get a working chat; adding a `GEMINI_API_KEY` or `OPENAI_API_KEY` in the Settings tab additionally unlocks that vendor's (typically higher-quality) semantic search over sources (`backend/RAG.md`) — without either, source retrieval still gets **real semantic search** by default (BACKEND-029: a small zero-key model, `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`, run locally in-process via `fastembed`, following Obsidian's own Smart Connections plugin precedent), not just a lower-quality keyword fallback. That local model's weights download once (during setup, with a visible progress Notice, step 1 above) and are cached under the plugin's own data directory (`MARBLE_LOCAL_EMBEDDING_CACHE_DIR`) — never re-downloaded on every launch. Only if that local model itself can't load on a given platform does retrieval fall back further, to a basic local keyword fallback, instead of failing closed. The Settings tab surfaces both API-key fields the same way any other provider key is entered (`client/Client.md`, `backend/AI.md`); there is no `.env` file to hand-edit in the common path.

Offline behavior is unchanged: per `01-Principles.md`, browsing existing Canvases, editing cards, and reviewing (FSRS) all work with the local server stopped or never having been started; only `/ai/*` calls need it up.

### First-run download of bundled assets (BACKEND-032)

A dev/manual install gets `apps/server`'s source (the `server/` folder step 1 above pip-installs from) and `sql-wasm.wasm` (the WASM binary `plugin.db`'s sql.js engine loads, `storage/Storage.md`'s "Implementation note (sql.js)") as sibling files next to `main.js`, copied there at build time (`esbuild.config.mjs`). **An install via Obsidian's own Community Plugins browser never gets either** — that installer downloads exactly `main.js`/`manifest.json`/`styles.css`, nothing else. Without a fallback, both local storage (`plugin.db`, needed for settings/Pending state/chat history — not only AI features) and the AI bootstrap above would fail outright on every single official-directory install.

`services/serverAssetsDownloader.ts` and `storage/sqlWasmDownloader.ts` are that fallback: the first time either asset isn't found locally, the plugin fetches it from this exact version's GitHub Release (`https://github.com/vasiliy-cell/marble-obsidian/releases/download/<version>/<asset>`), verifies its SHA-256 against a checksum embedded in that same Release's `manifest.json` (`serverAssetsSha256`/`sqlWasmSha256` — present only in a Release build's `manifest.json`, never the source-controlled one, since the hash depends on that exact build's own bytes), and only then writes it. A checksum mismatch, a missing checksum (a source checkout, not an official Release), or a failed download all fail with a readable error rather than silently extracting unverified bytes. `scripts/build-release.sh` is what produces a Release's assets (`main.js`/`manifest.json`/`styles.css`/`sql-wasm.wasm`/`server-assets.zip`) and computes both checksums; `.github/workflows/release.yml` runs it on every version-tag push.

### Why SQLite, not Postgres

The Postgres container (below) was the original interim path. It is no longer required for local-host: `apps/server`'s migrations and store code are already exercised against SQLite in the test suite (`apps/server/tests/test_migrations.py`, `test_db.py`, `test_vector_store.py`), and there is no Postgres-only extension in use (the vector store computes similarity in Python, not via pgvector). A single local user has no concurrent-writer problem SQLite can't handle, and it needs no separate container, port, or password to manage — the plugin can own the whole database file itself. Postgres remains the store for the future company-hosted tier, where multiple concurrent users and centralized backups actually matter (`02-Architecture.md` "Deployment model").

## Advanced: manual setup with Docker + Postgres

The original manual path still works, for anyone who wants to run the server outside the plugin's process management (e.g. on a separate machine, or for development on `apps/server` itself):

### Prerequisites

- Python 3.11+
- Docker (used only to run a local Postgres container — the server itself runs directly on your machine, not in a container)
- `openssl` (used by the setup script to generate secrets; present by default on macOS/Linux)
- A Gemini API key (`GEMINI_API_KEY`) — see `backend/API.md` and `llm_provider.py`'s default provider. Obtain one from Google's Gemini API developer console.

### 1. First-time setup

From the repo root:

```
bash scripts/setup-local-server.sh
```

This script (safe to re-run):

1. Creates `apps/server/.env` from `apps/server/.env.example` if it doesn't exist yet, auto-generating `POSTGRES_PASSWORD`, `JWT_SECRET_KEY`, and a matching `DATABASE_URL`. It leaves `GEMINI_API_KEY` empty — only you can supply that.
2. Starts a local Postgres container via `apps/server/docker-compose.yml`'s `postgres` service (its `api` service is a separate VPS quick-deploy path — unrelated to local-host).
3. Builds `apps/server/.venv` and installs dependencies.
4. Runs database migrations (`alembic upgrade head`).

### 2. Add your Gemini API key

Open `apps/server/.env` and set:

```
GEMINI_API_KEY=<your key>
```

Never commit this file — it's already covered by `.gitignore` (`.env`, `.env.*`).

### 3. Run the server

```
bash scripts/run-local-server.sh
```

This loads `apps/server/.env` and starts `uvicorn` on `http://127.0.0.1:8000` (the plugin's default `apiBaseUrl`).

### 4. Verify it's reachable

```
curl http://127.0.0.1:8000/health
```

Expect `{"status": "ok"}`.

### 5. Point the plugin at your server

In Obsidian, open **Settings → Marble → Connection**. Turn off "Auto-start local server on launch" so the plugin doesn't spawn its own instance alongside yours, and confirm **API endpoint** matches where your manually-run server is listening (`storage/settings.ts`'s `apiBaseUrl`, edited via `view/SettingsForm.tsx`; persists to `settings.json` across restarts).

### 6. End-to-end check

With the server running and the plugin pointed at it:

1. Add a source (Source Manager: paste text or a URL).
2. Run one AI generation (Generate a map from that source).

If generation fails with a clean `502`, the request reached the backend but embedding/LLM calls failed — check `GEMINI_API_KEY`. If the plugin can't reach the backend at all, re-check the API endpoint setting and that `scripts/run-local-server.sh` is still running.

### Configuration reference

All required/optional variables are documented in `apps/server/.env.example`:

| Variable            | Required | Notes                                                              |
|---------------------|----------|---------------------------------------------------------------------|
| `DATABASE_URL`       | yes      | Postgres connection string (manual path) or `sqlite:///...` (plugin-managed default) |
| `POSTGRES_PASSWORD`  | manual path only | Must match the password embedded in `DATABASE_URL`         |
| `JWT_SECRET_KEY`     | no       | Signs auth Bearer tokens (HS256); only used by the manual/hosted-auth path (`MARBLE_REQUIRE_AUTH=true`) — the setup script auto-generates it for convenience, but local-host's default (auth off) never calls `jwt_secret()` and works without it |
| `GEMINI_API_KEY`     | no       | Optional (project-owner decision 2026-09-07, step 4 above): a CLI-agent chat provider (`claude-cli`/`codex-cli`) needs no key, and BACKEND-029's zero-key local embedding model already gives real semantic search over sources by default; a Gemini/OpenAI key only unlocks that vendor's hosted chat or its higher-quality embedding path |
| `MARBLE_DAILY_LIMIT` | no       | Per-user daily AI-request cap (`backend/Billing.md`); default `50`  |

### Troubleshooting

- **Postgres port already in use** — something else is bound to `127.0.0.1:5432`; stop it or edit `apps/server/docker-compose.yml`'s port mapping (and `DATABASE_URL` to match).
- **`alembic upgrade head` fails** — confirm Postgres is actually up (`docker compose -f apps/server/docker-compose.yml ps`) and `DATABASE_URL` in `apps/server/.env` matches `POSTGRES_PASSWORD`.
- **AI generation returns `500` "AI provider is not configured"** — `GEMINI_API_KEY` is empty or invalid in `apps/server/.env`; restart `scripts/run-local-server.sh` after fixing it.
