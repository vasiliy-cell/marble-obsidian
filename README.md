# Marble

**AI turns your sources into a knowledge map inside Obsidian, and you learn the material directly through that map.**

A knowledge map is a set of cards and the relationships between them that express the structure of a topic. Marble lets you quickly build one, understand a topic while inside it, and keep improving it over time:

```
Source → Knowledge Map → Learning inside the map
```

Load sources (notes, articles, pasted text), ask the built-in chat to turn them into cards, group related ideas, and connect them with meaningful relationships — then review the same cards in place with built-in spaced repetition (SRS). The map is not just AI output to read once; it's the environment you actually study in.

## Demo

![Marble demo](docs/media/demo.gif)

([Full-quality video](https://github.com/vasiliy-cell/marble-obsidian/releases/download/1.0.2/marble-demo.mp4), if you'd rather not wait on a GIF.)

## How it works

- **Canvas** — your knowledge map lives on an interactive canvas (cards, groups, and labeled relationships), built on React Flow.
- **AI generation is reviewable, never silent** — every AI-proposed change (new cards, edges, groups) lands as a Pending diff you Accept, Reject, or Regenerate before it touches your real map. The AI never edits your canvas directly.
- **Spaced repetition, in place** — cards you mark for review follow an FSRS-based schedule, reviewed right on the map instead of a separate flashcard deck.
- **Local-first** — your knowledge map is a plain file in your vault. Browsing, editing, and reviewing all work completely offline; only AI generation needs the backend running.
- **Self-hosted backend, your own API key** — Marble runs a small local server on your machine (it sets this up automatically on first use — no terminal required) and talks to an LLM provider using a key you supply. Nothing about your content is sent anywhere else.

## Requirements

- **Python 3.10+** on your system `PATH`. Marble's local backend needs this to bootstrap itself on first use — it doesn't bundle its own Python. **macOS note:** the Python Apple ships at `/usr/bin/python3` is years out of date (3.9) on a stock install and isn't enough — install a current Python via [python.org](https://www.python.org/downloads/) or Homebrew (`brew install python`) if you don't already have one. Marble looks for several possible versions and tells you exactly what it found if none qualify.
- **Windows and Linux** are supported the same way (Marble looks for a suitable Python there too), but see less real-world testing than macOS so far — if first-run setup fails, please open an issue with what it printed.

## Installation

### From Obsidian (recommended)

Community Plugins → Browse → search "Marble" → Install → Enable.

### Manually

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](../../releases/latest).
2. Copy them into `<your vault>/.obsidian/plugins/marble/`.
3. Reload Obsidian and enable Marble under Settings → Community plugins.

On first use of an AI feature, Marble bootstraps its own local backend automatically (a one-time setup, with progress shown in a notice). You'll need an API key from an LLM provider (e.g. Gemini) to generate cards — add it under the plugin's settings tab. Everything else (browsing your map, editing cards, reviewing) works without one.

**Already have [Claude Code](https://claude.com/product/claude-code) or [OpenAI's Codex CLI](https://developers.openai.com/codex/cli) installed and signed in?** Marble can use either one directly instead of a separate API key — it detects and runs the same CLI you already have on your machine, under your own existing login, entirely locally; nothing is proxied through Marble's own servers. Select "CLI agent (claude)" or "CLI agent (codex)" as the provider in Settings. This only works with the official, unmodified `claude`/`codex` binaries you install and log into yourself — Marble never touches your account credentials. (Whether this fits your Claude/OpenAI plan's own terms is worth checking yourself if you're unsure; Anthropic's policy in particular distinguishes between running the official Claude Code binary under your own login — allowed — and a third party intermediating your subscription on other users' behalf — not allowed. Marble's own use is strictly the former: it's exactly you, on your own machine, running the official tool with your own session.)

## Status

Marble is under active development. See [`docs/`](docs/) for the full product and architecture documentation.

## License

[MIT](LICENSE)
