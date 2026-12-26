# Marble

**AI turns your sources into a knowledge map inside Obsidian, and you learn the material directly through that map.**

A knowledge map is a set of cards and the relationships between them that express the structure of a topic. Marble lets you quickly build one, understand a topic while inside it, and keep improving it over time:

```
Source → Knowledge Map → Learning inside the map
```

Load sources (notes, articles, pasted text), ask the built-in chat to turn them into cards, group related ideas, and connect them with meaningful relationships — then review the same cards in place with built-in spaced repetition (SRS). The map is not just AI output to read once; it's the environment you actually study in.

## Demo

[![Marble demo video](docs/media/demo-thumbnail.jpg)](https://github.com/vasiliy-cell/marble-obsidian/releases/download/1.0.2/marble-demo.mp4)

Click the image to watch (opens the video directly).

## How it works

- **Canvas** — your knowledge map lives on an interactive canvas (cards, groups, and labeled relationships), built on React Flow.
- **AI generation is reviewable, never silent** — every AI-proposed change (new cards, edges, groups) lands as a Pending diff you Accept, Reject, or Regenerate before it touches your real map. The AI never edits your canvas directly.
- **Spaced repetition, in place** — cards you mark for review follow an FSRS-based schedule, reviewed right on the map instead of a separate flashcard deck.
- **Local-first** — your knowledge map is a plain file in your vault. Browsing, editing, and reviewing all work completely offline; only AI generation needs the backend running.
- **Self-hosted backend, your own API key** — Marble runs a small local server on your machine (it sets this up automatically on first use — no terminal required) and talks to an LLM provider using a key you supply. Nothing about your content is sent anywhere else.

## Installation

### From Obsidian (recommended)

Community Plugins → Browse → search "Marble" → Install → Enable.

### Manually

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](../../releases/latest).
2. Copy them into `<your vault>/.obsidian/plugins/marble/`.
3. Reload Obsidian and enable Marble under Settings → Community plugins.

On first use of an AI feature, Marble bootstraps its own local backend automatically (a one-time setup, with progress shown in a notice). You'll need an API key from an LLM provider (e.g. Gemini) to generate cards — add it under the plugin's settings tab. Everything else (browsing your map, editing cards, reviewing) works without one.

## Status

Marble is under active development. See [`docs/`](docs/) for the full product and architecture documentation.

## License

[MIT](LICENSE)
