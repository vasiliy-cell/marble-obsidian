# AI

Version: MVP v1

The AI subsystem transforms information into structured knowledge. It understands sources, existing maps, user intent, and learning context, and turns that understanding into deterministic tool calls. It does **not** render the Canvas, schedule reviews, or handle user interaction.

This document defines AI philosophy, the request lifecycle, the Context Model, and the prompt architecture. Retrieval is in `backend/RAG.md`; the tool-call protocol is in `backend/ToolCalls.md`.

## Philosophy

The AI is an **assistant, not an author** (Principle 1). The map always belongs to the user; every AI change is a proposal until accepted. The AI never modifies the real Canvas — it emits tool calls that flow through Pending:

```
User request → AI → Tool Calls → Pending Canvas → Accept / Reject / Regenerate → Real Canvas
```

## Responsibilities

**Owns:** understanding sources; generating cards, edges, and groups; modifying existing maps via Chat; answering questions; finding missing concepts; suggesting improvements; explaining concepts; generating quizzes *(future)*.

**Does not own:** rendering, markdown editing, FSRS scheduling, viewport, animation, local persistence.

## Request lifecycle

Every request follows one pipeline, each stage with a single responsibility:

```
User request → Context Builder → Prompt Builder → LLM → Tool Calls → Validation → Streaming → Client
```

## Context Model

The AI never reasons over hidden state. Every request explicitly receives the context it needs. There are four independent context types; the Context Builder includes only what a given request requires, to minimize tokens.

| Context   | Purpose                              | Answers                                  |
|-----------|--------------------------------------|------------------------------------------|
| Source    | understand the original material     | "What's in the uploaded material?"       |
| Canvas    | understand the current map           | "What does the user already have?"       |
| Learning  | understand the user's progress       | "What does the user already know?"       |
| Local     | understand the user's current focus  | "What is the user pointing at right now?" |

- **Source Context** — uploaded text, markdown, articles, transcripts.
- **Canvas Context** — cards, edges, groups, content, relationships.
- **Learning Context** — review history, difficult/mastered cards, quiz results, stats.
- **Local Context** — the explicitly selected card / edge / group / text. It only attaches when the user invokes an AI action on the selection; a bare selection sends nothing (`client/Chat.md`).

### Which contexts each request needs

| Request              | Contexts                     |
|----------------------|------------------------------|
| Generate initial map | Source + Canvas              |
| Modify existing map (Chat) | Canvas + Source, client-picked (`client/Chat.md`) |
| Explain selected card| Local + Source               |
| Review questions     | Canvas + Learning            |
| Find missing topics  | Canvas + Source              |

**Removed, project-owner decision 2026-09-08**: the dedicated Improve Map request/endpoint (a one-off instruction against `/ai/improve`) is gone — modifying an existing map now goes exclusively through Chat, which already emits the same create/update/move/delete tool calls on any turn the user asks for a change.

### Canvas snapshot size threshold

`chat` and other Canvas-aware requests send the Canvas as context. Sending the **whole** Canvas is fine while it's small, but on large maps it blows up tokens and cost. A config value controls the switch:

```
config.canvas.fullSnapshotMaxCards = 40   // default
```

- At or below the threshold → send the full Canvas snapshot (cheap, simplest, most accurate).
- Above the threshold → use **Canvas RAG** (`backend/RAG.md`) to retrieve only the relevant cards.

Default is **40 cards** — chosen so a normal Canvas-modifying chat turn stays inexpensive. It is a single config knob; a smarter, cheaper large-map strategy is a post-MVP upgrade that will let this threshold rise.

### Source snapshot size threshold

`generate` sends Source context the same way a Canvas-aware `chat` turn sends Canvas context — same tradeoff, same shape of fix. A source is chunked (`backend/RAG.md`); sending **every** chunk is fine while the source is short, but on a long source it blows up tokens and cost the same way an unbounded Canvas snapshot would. A matching config value controls the switch:

```
config.source.fullReadMaxChunks = 20   // default
```

- At or below the threshold → send every chunk of the source (cheap for a typical short/medium source, and strictly more complete than an arbitrary top-k slice).
- Above the threshold → fall back to **Source RAG** (`backend/RAG.md`) top-k retrieval, ranked against a real query (the generation instruction, or a derived summary of it — never the empty string).

This mirrors the Canvas threshold on purpose: below the knob, correctness wins because it's cheap; above it, the existing bounded retrieval budget takes over so cost never grows with source length.

### Review state of generated cards

The AI does not decide whether a new card is reviewable. New AI-generated cards inherit the user's **Default Review Mode** setting, applied by the client when the generation is materialized (`client/Review.md`, `storage/Storage.md`). The backend never sets `reviewEnabled`.

## Generation strategy (MVP: single-pass)

MVP generation is **single-pass**, not an agentic tool loop. The model makes one planning pass and emits an ordered list of tool calls, which are validated and streamed into the Pending Canvas. The model does **not** observe intermediate Canvas state and react to it between calls.

- `generate` — a single planning pass → an ordered stream of operations.
- `chat` / `explain` — primarily text; may emit tool calls only if the user asks for changes.

This keeps behavior deterministic and replayable (`backend/ToolCalls.md`) and costs predictable — one inference per request. An agentic loop (model sees Canvas state between calls, iterates) is a deliberate post-MVP upgrade and must not be introduced without revisiting the tool-call determinism guarantees.

### Chat: interleaved text and tool calls

`chat` makes one call with the full canonical tool schema set attached (`backend/ToolCalls.md`) and lets the model's own response decide the mix — there is no separate "does this need tools" classification step. The model's output is itself the switch: plain conversation naturally produces only text, and "change the canvas" requests naturally produce tool calls interleaved with text, exactly per `backend/Streaming.md`'s chat event sequence. Every chat turn carries the full tool-schema overhead (roughly 1-2k input tokens) even for pure conversation — a deliberate simplicity-over-cost tradeoff for MVP, reversible later by conditionally omitting `tool_schemas` at the call site if usage costs warrant it (no protocol, provider-interface, or storage change required to do so).

**Fixed, project-owner decision 2026-09-11** (live-testing report: asking chat "generate me an ML roadmap" produced a reply that *narrated* `create_card {...}`/`create_edge {...}` calls as literal visible text, ending with ordinary prose — no cards were actually created). Root cause: no code path converts a real tool call into text or vice versa (verified directly in `streaming.py`/`llm_provider.py`/the frontend SSE consumer) — the model itself chose to describe its plan in prose instead of calling the functions, for a request that sits right on `CHAT_BASE_SYSTEM_PROMPT`'s own "explicitly asking to change the Canvas" boundary ("generate me a roadmap" reads as ambiguously "give me a roadmap as content" vs. "build this on the Canvas"), and the prompt itself hands the model the exact tool-name/id vocabulary needed to narrate a syntactically-plausible fake call. `CHAT_BASE_SYSTEM_PROMPT`/`EXPLAIN_BASE_SYSTEM_PROMPT` (`ai_router.py`) now explicitly instruct the model to prefer actually calling tools over describing them for exactly this "generate me a plan/structure/list" phrasing, and to never write out tool-call-looking syntax as part of a visible answer regardless of which way it decides. This is a prompt-only mitigation, not a hard guarantee — chat still runs in the provider's default (AUTO) function-calling mode, no forced `tool_config`/classification step (previous paragraph); a model can still choose prose. If this recurs, the next step is likely detecting tool-call-shaped text server-side and retrying the turn with tool use forced, not another prompt tweak.

**Partial (structural fix implemented, not yet fully live-confirmed), CHAT-013, 2026-12-11** (live-testing report: a third recurrence of the exact same symptom — `create_card Front: "..." Back: "..."` printed as literal chat text, nothing created — after both this paragraph's own prompt mitigation and CLIENT-252's MCP-startup-race fix below). This is the "next step" the paragraph above predicted: `generation.chat` no longer passes `provider.generate_reply`'s stream straight through. It buffers the first attempt's full `TextDelta` text and checks it against `tool_calls.looks_like_narrated_tool_call` — not a parser, since a *real* tool call never reaches this function as text at all, but a set of regex heuristics over the canonical tool names and their own declared argument names. Four independent signals, not one: a model dodged a different one of the first three on each of three separate live repro attempts in the same debugging session, which is exactly why there are four now — a bare tool name immediately followed by one of its own argument names labeled with a colon, an XML-style opening tag, a *distinctive* argument name (deliberately a curated subset, not every declared property — generic names like a bare `id`/`color` are too likely to appear twice in ordinary prose) repeated 2+ times with no tool name nearby at all, and a JSON-shaped fake call (`{"name": "create_card", "arguments": {...}}`) checked by the `"name"` key's own value. The first two signals also tolerate a field name written as a bare word or a quoted JSON key, added once the JSON-shaped repro showed both needed to handle a quote character between a name and its colon.

A clean attempt is replayed unchanged, same end result as before. A narrated attempt is discarded outright and retried exactly once with `force_tool_use=True` and a blunter, failure-referencing instruction appended to the system prompt. `force_tool_use` is a genuine API-level guarantee on the two SDK-backed providers — Gemini's `tool_config: {function_calling_config: {mode: "ANY"}}`, Claude's `tool_choice: {type: "any"}` (the latter backs off to unforced if extended thinking is enabled, since the Anthropic API rejects that combination) — but CLI-based providers (`CLIAgentProvider`, below) have no such parameter at all; they still get the retry and the strengthened prompt, just without the hard guarantee.

Trade-off accepted deliberately: buffering the first attempt before yielding anything means a chat turn no longer streams to the client incrementally the way a clean passthrough used to — the client only sees items once the whole (possibly-retried) attempt has finished. Preventing narrated garbage from ever reaching the user was judged worth that latency cost; restoring true incremental streaming for the common, non-narrated case is a separate, not-yet-scoped concern.

**Still outstanding, entangled with CHAT-019**: the detector itself was confirmed live against a real logged-in claude-cli to catch every narration shape this same debugging session produced, but a genuine end-to-end "the forced retry recovers a real card" confirmation is not done — live retesting kept surfacing a *different*, unrelated failure mode instead (CHAT-019: the model sometimes silently acknowledges a Canvas-change request — one short sentence, turn ends — with zero narrated text and zero real tool call, which this detector correctly does not flag, since there's nothing narration-shaped to flag). Further live claude-cli calls were deliberately stopped after hitting a real "session limit" error mid-investigation, rather than continuing to spend the project owner's own Claude usage on open-ended diagnostic retries overnight.

**BACKEND-031 (2026-12-12)** replaced the MCP mechanism this whole narration investigation was diagnosing entirely (see "CLI-agent providers" below) — the MCP-specific race and the "unfamiliar bespoke tool vocabulary" narration risk this section describes no longer apply in that form. This changes the *mechanism* tool calls travel through, not the fundamental limitation CHAT-019 is blocked on: no CLI exposes a real `tool_choice: required`/`force_tool_use` API-level lever, only a sterner prompt, so a model can in principle still narrate its intended operations as text instead of writing them to the operations file, or produce no usable output at all. That deeper reliability ceiling remains open — a separate, unresolved project-owner decision (`docs/roadmap/tasks.json`, CHAT-019).

## Prompt architecture

Every prompt is assembled from four components, each with a distinct job:

```
System Prompt  +  Retrieved Context  +  User Prompt  +  Conversation History  →  LLM
```

- **Base System Prompt** — bundled with the app: generation rules, card/edge/group design principles, writing style, tool-usage rules. Users never edit this directly.
- **User Prompt Overrides** — user customization (shorter cards, more detail, more relationships, terminology, style). Final prompt = `Base + User Overrides` (`storage/Storage.md`).
- **Retrieved Context** — assembled by RAG (`backend/RAG.md`). The Prompt Builder only combines inputs; it never performs retrieval.
- **Conversation History** — each Canvas owns an independent conversation; contexts are never mixed across canvases (`client/Chat.md`).

## LLM provider abstraction

The AI Service depends on an abstraction, never a specific vendor:

```
AI Service → LLM Provider → { Anthropic | Gemini | OpenAI | OpenRouter | CLI agent }
```

Gemini is the default production provider for MVP. Adding a provider means implementing the provider interface only.

| Provider    | `name`      | Auth                                            | Tool-calling mechanism                        |
|-------------|-------------|--------------------------------------------------|------------------------------------------------|
| Gemini      | `gemini`    | `GEMINI_API_KEY` (`backend/LocalHost.md`)        | native in-process function-calling              |
| Claude      | `claude`    | `ANTHROPIC_API_KEY`                              | native in-process function-calling              |
| CLI agent (claude) | `claude-cli` (`cli-agent` is a backward-compatible alias of this name) | an already-installed, already-logged-in `claude` CLI on the same host (bring-your-own, exactly like an API key — Marble never installs/launches/authenticates it) | native file-write tool, scoped to a scratch dir, through a subprocess (deviation below) |
| CLI agent (codex) | `codex-cli` | an already-installed, already-logged-in `codex` CLI on the same host (bring-your-own, same as `claude-cli`) | native file-write tool, scoped to a scratch dir, through a subprocess (deviation below) |

Each provider implementation includes a **tool-calling adapter** that isolates vendor differences: it translates the canonical tool schema (`packages/protocol`) into that vendor's native function/tool-calling format, and parses the vendor's tool-call responses back into canonical `ToolCall`s (`backend/ToolCalls.md`). Nothing above the adapter knows which vendor produced a tool call. This is what makes multi-provider support additive rather than a rewrite.

### Provider selection (BACKEND-021)

Which provider actually serves a request resolves in this order: the request body's own `provider` field, then the `MARBLE_LLM_PROVIDER` env var, then Gemini. `ai_router.resolve_llm_provider` is the one place that does this — it never branches on vendor name, only looks up a `ProviderSpec` in `llm_provider.py`'s registry (one entry per row of the table above) and asks it to build itself. An unknown name, an unconfigured one (missing API key / CLI binary not on `PATH`), or a CLI provider requested while `MARBLE_REQUIRE_AUTH=true`, all fail closed with the same clean `500` an unconfigured default already returns — never a crash, never a hang. CLI providers are listed/honored only when `require_auth()` is false, mirroring `backend/Billing.md`'s `UnlimitedUsageGate` split: a future hosted tier must not execute subprocesses on behalf of arbitrary authenticated users.

`GET /api/v1/providers` (`backend/API.md`) exposes the registry at runtime — `{default, providers: [{name, label, configured, install_hint, login_command}]}`, `configured` computed live on every call, never cached (the backend stays stateless, Principle 4) — so the client's Settings tab can populate its provider dropdown from what this deployment can actually serve instead of a hardcoded guess. `install_hint`/`login_command` are `null` for non-CLI providers and populated for `claude-cli`/`codex-cli`, so a disabled CLI entry can show *why* ("Install Claude Code" / run `claude login`) instead of a bare disabled state (BACKEND-023). Discovery never lists the `cli-agent` alias as a second, indistinguishable entry next to `claude-cli` — a `ProviderSpec.hidden` flag excludes it from `list_providers()` while `ai_router.resolve_llm_provider` still resolves it by name for any caller that already passes it.

Third-party/self-hosted deployments can register additional providers without touching this codebase's own files: `llm_provider.register_provider(ProviderSpec(...))` is the public extension point, and `MARBLE_EXTRA_PROVIDERS='module.path:function_name'` is an optional bootstrap hook (`app.py` calls it once at startup) that imports `module.path` and calls `function_name()`, which is expected to call `register_provider` itself. This is deliberately not a packaging-level plugin system — one dotted path, no discovery or scanning — premature for one deployment shape and four providers.

### CLI-agent providers (BACKEND-020, extended BACKEND-022, redesigned BACKEND-031): the one native-file-write deviation

Every other provider drives its vendor's native **in-process** function-calling API directly. The CLI-agent providers have no such API to call — they shell out to a coding-agent CLI as a subprocess instead of linking a vendor SDK, specifically so a self-hosted deployment can reuse a coding-agent subscription the user already pays for rather than a metered API key (`backend/Billing.md`'s free local-host model). The Claude Agent SDK was considered and rejected for `claude-cli`: Anthropic's own SDK terms disallow riding a claude.ai subscription through the SDK, which would just make this another metered key under a different name.

**Mechanism (BACKEND-031, project-owner decision 2026-12-12 — replaces the original MCP design below):** each invocation gets a fresh, throwaway scratch directory; the system prompt instructs the model to write a JSON array of `{"type": ..., "payload": {...}}` operations (the exact canonical `tool_calls.CANONICAL_TOOL_SCHEMAS` shapes) to a file named `operations.json` in that directory, using its own **native** file-write tool — not a bespoke MCP tool — scoped so it can touch nothing else (per-CLI flags below). After the subprocess exits, the adapter reads that file and converts each entry into a canonical `ToolCall`, then tears the scratch directory down. This is `backend/ToolCalls.md`'s own explicitly-sanctioned fallback ("if a future provider lacks reliable native tool-calling, its adapter may fall back to strict-JSON parsing") — the adapter fully absorbs the deviation, so `ai_router.py` and `backend/ToolCalls.md`'s validation pipeline still see nothing but canonical `ToolCall`/`ReplyItem`s, unchanged. Still single-pass: one CLI subprocess per request, no session reuse, no loop above the adapter (`docs/02-Architecture.md`'s generation invariant).

Replaced the original MCP design: a small stdio MCP server exposed the same 10 tools as real MCP tools, parsing the CLI's own `tool_use`/`mcp_tool_call` events back into `ToolCall`s. Proven unreliable live (2026-12-12): the model frequently narrated a fake tool call as plain chat text instead of invoking the unfamiliar MCP surface, even after CHAT-013's forced-retry mitigation. The project owner's own personal Obsidian vault never has this problem, because Claude Code there edits files with its own native Write/Edit tools — tools it is extremely reliably trained to invoke. This redesign gives CLI providers that same reliability advantage without abandoning Marble's safety invariants (Pending review, client-owned ID minting/layout, stateless backend) — see `docs/roadmap/tasks.json`'s `BACKEND-031` entry for the full rationale and risk analysis.

**Historical note** (describes a bug in the now-removed MCP mechanism, superseded by BACKEND-031 — kept for its own record value): **Fixed, project-owner decision 2026-09-11** (live-testing report, claude-cli: asking chat to create a card replied with `<create_card>...</create_card>`-style syntax narrated as plain text — no real tool call, nothing created). Root-caused live against a real logged-in `claude` CLI: the MCP server's own status stayed `"pending"` and `tools` stayed `[]` for the model's entire (fast) turn — the server lost the race to register its tools before the CLI dispatched the model's first turn, so the model had no real tool to call and narrated one instead. Traced to `marble_server/__init__.py` eagerly `from marble_server.app import app`, adding ~1 full second of pure import cost before the MCP server could even start reading stdin. Fixing `__init__.py` to do nothing dropped that import to ~8ms and made the same live CLI invocation register its tools correctly — but the underlying MCP mechanism remained unreliable enough in other ways (CHAT-013, CHAT-019) that it was replaced outright by BACKEND-031 rather than patched further.

What varies per CLI is isolated in an `AgentCLISpec` (`apps/server/src/marble_server/cli_agent_provider.py`) — the argv builder, the JSONL stream parser, and the not-logged-in matcher/login hint. Everything else (the scratch-directory lifecycle, the operations-file instruction/read/parse, the injected subprocess runner, the timeout, the clean-failure translation into `CLIAgentUnavailable`) is a single shared `CLIAgentProvider` implementation, never duplicated per CLI.

- **`claude-cli`** invokes `claude --print --output-format stream-json` with `--tools "Write"` (the *only* built-in tool enabled — no Bash/Edit/Read/WebFetch/etc.), the subprocess `cwd` set to the scratch directory, and `--add-dir` deliberately never passed (that's the flag that would widen `Write`'s access beyond `cwd`). `--permission-mode bypassPermissions` stays required (headless, no one to answer a permission prompt) — safe here because `Write`'s entire blast radius is a directory containing nothing of value, deleted immediately after the call.
- **`codex-cli`** invokes `codex exec --json` with `-C <scratch_dir>` (its own "working root" flag) and `--sandbox workspace-write` (upgraded from the original design's `read-only` — now the *only* lockdown lever codex has, since it has no `--allowedTools` equivalent), `--add-dir` never passed (confines `workspace-write` to `-C`'s directory), and `-c approval_policy=never` so a headless invocation can never hang on an unanswerable prompt. **This has not been live-verified** against a real logged-in `codex` CLI — `docs/roadmap/tasks.json`'s BACKEND-022/BACKEND-031 `_human_verification` entries require confirming `workspace-write` actually behaves as documented, and confirming the real JSONL event shapes (`_parse_codex_stream_json`'s docstring documents the assumed `item.*` shape), before this is trusted in production.

A missing or unauthenticated CLI, or a hard subprocess timeout, surfaces as a clean provider error (`CLIAgentUnavailable`), never a hang or silent fallback, for both CLI providers alike.

`_claude_cli_configured`/`_codex_cli_configured` and each provider's `from_env` locate the binary via `shutil.which`, which searches the server process's own `PATH` — a GUI-launched server (e.g. spawned by an app bundle rather than a terminal shell) may not inherit the same `PATH` a manual `which claude` would see. `MARBLE_CLAUDE_CLI_PATH` / `MARBLE_CODEX_CLI_PATH` (`.env.example`, BACKEND-023) let a deployment point directly at the binary, overriding the bare-name `PATH` lookup for both configuration-checking and the real invocation; unset (the common case) falls back to the by-name lookup unchanged.

### Embedding provider (retrieval) is independent of the chat LLM provider (project-owner decision 2026-09-07)

RAG retrieval (`backend/RAG.md`) needs a way to turn text into vectors; this is a **separate concern from the chat `LLM Provider` above** and is never resolved by the same `provider` field a chat request carries. A CLI-agent chat provider (`claude-cli`/`codex-cli`) has no embedding API at all — bringing only a CLI agent must still be a fully working, zero-extra-setup local-host install (`backend/LocalHost.md`), so retrieval cannot hard-depend on any one specific vendor key.

`embedding.py`'s `embedding_client_from_env` resolves an embedding client from whichever tier is actually available, in this priority order:

1. `GEMINI_API_KEY` (`gemini-embedding-001`, the original/highest-quality path).
2. `OPENAI_API_KEY` (`text-embedding-3-small`) — both vendor tiers are thin adapters behind the same `EmbeddingClient` protocol `_GeminiEmbeddingSDKClient` already establishes, so adding the OpenAI adapter was additive, not a rewrite.
3. **Zero-key local model (project-owner decision 2026-09-09, BACKEND-029)** — when **neither** vendor key is configured (e.g. a CLI-agent-only install, or simply someone who hasn't set one up), retrieval does not fall back to keyword search first; it runs a small embedding model **locally, in-process**, via `fastembed` (Qdrant's ONNX-runtime-based embedding library) — the same category of solution Obsidian's own Smart Connections plugin uses (a small model run client-side, no API key, no network call once its weights are cached), just implemented server-side in `apps/server`'s own Python process instead of a browser renderer. `fastembed` was chosen over `sentence-transformers`/raw PyTorch specifically because PyTorch is a large (100s of MB to 1+GB) hard dependency that would badly bloat the plugin-managed venv's install size/time for a feature whose whole point is "just works, no fuss" (`backend/LocalHost.md`); `fastembed` depends only on `onnxruntime` + `tokenizers` + `huggingface-hub`, no torch, no CUDA assumptions. Model: `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (384-dim, ~220MB, ~50 languages) — a **multilingual** model was a hard requirement, not a nice-to-have, since a user's own vault content is not guaranteed to be English (the project owner's own working language includes Russian). The original suggestion, `intfloat/multilingual-e5-small`, turned out not to be a concrete option: `fastembed`'s supported-model registry does not carry that model at all, only its much larger sibling `intfloat/multilingual-e5-large` (2.24GB — a poor fit for "just works, no fuss"), so the MiniLM model above was substituted as the closest fit that's actually installable. The model downloads once, on first use, and is cached under the plugin's own data directory (`MARBLE_LOCAL_EMBEDDING_CACHE_DIR`, `backend/LocalHost.md`) — never re-downloaded on every launch, same precedent as the venv/db themselves. In practice the plugin's own bootstrap (`backend/LocalHost.md` "Automatic (default)") pre-warms this download during setup itself, with a visible progress Notice, rather than lazily stalling a user's first real AI request with no explanation — but the lazy path (a fresh download attempt on first real use) is what actually runs if that pre-warm step failed (offline during setup, since it's best-effort) or never ran (e.g. a bare `apps/server` dev checkout).

If the local model itself fails to load or run (an unsupported platform, a corrupted cache, no network on a genuinely first-ever attempt) — **not** merely "no vendor key configured" — `retrieval.py`'s `search_chunks` falls back one level further, to `vector_store.py`'s lightweight local lexical ranking (token-overlap/substring scoring over the already-stored chunk text, no vector math, no network call, no extra dependency, BACKEND-026) instead of raising `EmbeddingError`. This is now a **deeper fallback**, not the first-line zero-key behavior it used to be — it is deliberately lower quality than real embeddings (no semantic matching, only literal term overlap) and is surfaced to the user as a one-time Notice (`X-Marble-Retrieval-Degraded` response header, `ai_router.py`) rather than silently degrading unnoticed. A vendor key that's configured but actually fails (offline, quota, invalid) is a different, louder failure mode — it still raises `EmbeddingError` (503) rather than silently degrading, since a paying user's broken key is a real error worth surfacing, not something to paper over.

Source uploads still store raw chunk text regardless of which tier embedded them, and every stored vector carries the exact model that produced it (`embedding.current_embedding_model_name()`, generalized from a single hardcoded constant to this 3-way choice) — so switching tiers (adding/removing a vendor key, or the local model recovering from a prior failure) is still just the same "model changed" maintenance re-embed `backend/RAG.md` already describes, not a new invariant.

This keeps the product promise intact across every combination: a fresh local-host install with no keys at all gets **real semantic search** from the very first upload, zero Settings configuration (the actual "you just enable it and it works" bar Smart Connections set); a user who also has a Gemini or OpenAI key gets that vendor's (typically higher) quality automatically, with no separate "embedding provider" setting to configure by hand; and even a local model that can't run on a given platform still degrades to keyword search rather than a hard failure.

## Generation principles

The goal is understanding, not node count. The AI should minimize unnecessary cards, maximize clarity and meaningful relationships, avoid duplicated concepts and isolated cards, and preserve readability.

- **Cards** — one coherent concept each; never encyclopedias, never one-line fragments. Each card's `front` states that one concept — a fact, a relationship, or a theory/explanation. What goes on `back` follows from what kind of concept it is (project-owner decision 2026-07-24): if it's something the user would plausibly want to recall on demand (a fact, a relationship, a theory), `back` is a **question that tests recall of the front's own content** — not a restatement of it, not an unrelated fact — so Review Mode (`client/Review.md`) can show the question first and the user can attempt recall before flipping to check. If instead the card is structural/organizational — something like a roadmap node, an outline heading, or anything else the user isn't meant to memorize through repetition — `back` is deliberately **left empty** rather than an invented question with nothing real behind it to test.
- **Edges** — represent real semantic relationships; not every pair should connect. Useful beats dense (`data-model/Edge.md`).
- **Groups** — logical topics that aid navigation; avoid dozens of tiny groups or one giant group.

## Safety constraints

The AI cannot: permanently modify the Canvas, bypass Pending, ignore validation, or overwrite user work silently. The user always has final authority. Validation and retry behavior are defined in `backend/ToolCalls.md`.
