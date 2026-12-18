// Client-side Markdown rendering for Card content (docs/client/Client.md:
// "Markdown | Client-side rendering | Both sides of every card, same syntax
// coverage as Obsidian's own note editor (including $...$/$$...$$ math)").
// Card content may originate from AI generation, so raw HTML is stripped
// before it ever reaches the DOM.
import { marked, type Tokens, type TokenizerAndRendererExtension } from "marked";
import DOMPurify from "dompurify";
import katex from "katex";

// CLIENT-070: math via KaTeX, wired in as real `marked` tokenizer/renderer
// extensions (marked's own supported extension point) rather than a
// pre/post-processing regex pass over the raw Markdown string. That
// alternative was considered and rejected: a regex pass can't tell "$" that
// starts math apart from "$" sitting inside a fenced/inline code block
// (e.g. a card showing shell output like `` `$PATH` ``) without
// reimplementing marked's own code-span/fence detection. Registering as
// marked extensions instead means our tokenizer only ever runs where
// marked's own lexer is looking for a *new* token — i.e. never inside a
// code span/fence, which marked's built-in tokenizers already consume
// whole before our lower-priority extension gets a turn at that position.
function renderMath(tex: string, displayMode: boolean): string {
  try {
    // `output: "html"` (rather than KaTeX's default `"htmlAndMathml"`) skips
    // generating the parallel MathML tree: DOMPurify deliberately strips
    // MathML's `<semantics>`/`<annotation>` wrapper (past real-world XSS
    // bypasses smuggled markup through `<annotation-xml>`), which unwraps
    // rather than removes them — the raw TeX source (e.g. any macro
    // argument, including something like a `\href` URL) would otherwise
    // leak into the DOM as a bare, if visually hidden, text node. The
    // KaTeX-rendered HTML span tree already carries the full visual
    // typesetting on its own.
    return katex.renderToString(tex, { throwOnError: false, displayMode, output: "html" });
  } catch {
    // Genuinely malformed TeX that still throws even with throwOnError:
    // false (KaTeX documents a few such cases) — fall back to showing the
    // raw source rather than dropping the content or crashing card render.
    const escaped = tex.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return displayMode ? `<pre>${escaped}</pre>` : `<code>${escaped}</code>`;
  }
}

// Block math: a `$$...$$` pair starting its own block, so it renders as its
// own display element instead of getting wrapped in a `<p>`.
const blockMath: TokenizerAndRendererExtension = {
  name: "blockMath",
  level: "block",
  start(src) {
    return src.indexOf("$$") === -1 ? undefined : src.indexOf("$$");
  },
  tokenizer(src) {
    const match = /^\$\$([\s\S]+?)\$\$/.exec(src);
    if (!match) return undefined;
    return { type: "blockMath", raw: match[0], text: match[1].trim() } as Tokens.Generic;
  },
  renderer(token) {
    return renderMath(token.text as string, true);
  },
};

// Inline math: checks `$$...$$` first (display math written mid-line rather
// than as its own block, e.g. "the formula $$x^2$$ above") before the
// single-`$` inline form, so a block delimiter's pair of `$` is never
// mistaken for two separate inline-math delimiters.
const inlineMath: TokenizerAndRendererExtension = {
  name: "inlineMath",
  level: "inline",
  start(src) {
    return src.indexOf("$") === -1 ? undefined : src.indexOf("$");
  },
  tokenizer(src) {
    const block = /^\$\$([\s\S]+?)\$\$/.exec(src);
    if (block) return { type: "blockMath", raw: block[0], text: block[1].trim() } as Tokens.Generic;
    // No newlines inside inline math — an unterminated "$" shouldn't
    // silently swallow the rest of the paragraph.
    const inline = /^\$((?:\\\$|[^$\n])+?)\$(?!\$)/.exec(src);
    if (!inline) return undefined;
    return { type: "inlineMath", raw: inline[0], text: inline[1].trim() } as Tokens.Generic;
  },
  renderer(token) {
    return renderMath(token.text as string, false);
  },
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// CLIENT-181: DOMPurify's own default `ALLOWED_URI_REGEXP` only allows a
// fixed protocol allowlist (http(s), mailto, tel, etc.) for URI-bearing
// attributes like `<img src>` -- `app.vault.getResourcePath` (a caller's own
// `resolveEmbed`, below) resolves a vault image through Obsidian's own
// custom `app://` protocol
// (its Electron-registered scheme for reading local vault files inside a
// webview), which DOMPurify's default list doesn't recognize and would
// otherwise silently strip the whole `src` attribute, leaving a real but
// blank `<img>`. This is DOMPurify's own documented default regex
// (https://github.com/cure53/DOMPurify) with `app` added to the same
// protocol group -- everything else it already allowed/rejected is
// unchanged.
const SANITIZE_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|app):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

// CLIENT-181: what a `![[target]]` embed resolves to. `renderMarkdown`'s
// caller (CardNode.tsx) owns the actual vault lookup -- this module stays
// Obsidian-free (same reasoning CLIENT-173 already established for plain
// links: "this module stays a pure string renderer, no Obsidian `app`
// dependency") -- so a resolution is just the *result* of that lookup,
// synchronous by the time it reaches here (vault reads are async; CardNode
// pre-fetches every reachable embed target before this ever runs). `path` on
// the "note" case is the resolved file's own vault path, not the (possibly
// aliased/relative) link text that was typed -- it's what the recursion
// guard below actually keys its visited-set on, so two different spellings
// of a link to the *same* file still collide into one cycle-guard entry.
export type EmbedResolution =
  | { type: "note"; content: string; path: string }
  | { type: "image"; src: string }
  | { type: "missing" };

export type ResolveEmbed = (target: string) => EmbedResolution;

interface EmbedRenderContext {
  resolve: ResolveEmbed;
  visited: Set<string>;
  depth: number;
}

// Backup alongside the visited-path check below, for the (not realistically
// reachable given that check, but cheap to guard anyway) case of a very deep
// embed chain that never repeats an exact path.
const MAX_EMBED_DEPTH = 8;

// `marked.use({ extensions })` (below) registers the wikilink tokenizer/
// renderer once, globally, on this module's shared `marked` instance -- its
// `renderer(token)` callback has no per-call parameter for context like
// "which resolver, which recursion guard state" beyond the token itself.
// Since `marked.parse(..., { async: false })` runs fully synchronously (no
// interleaving with any other `renderMarkdown` call), a module-level "current
// call's context" set immediately before `parse` and cleared immediately
// after (try/finally, so a throw mid-parse can't leak it into the next call)
// is safe and is what the embed renderer below actually reads.
let activeEmbedContext: EmbedRenderContext | null = null;

function renderMissingEmbedPlaceholder(target: string): string {
  return `<span class="marble-embed-missing">Missing embed: ${escapeHtml(target)}</span>`;
}

function renderEmbedCyclePlaceholder(target: string): string {
  return `<span class="marble-embed-cycle">Embed cycle: ${escapeHtml(target)}</span>`;
}

function renderEmbed(target: string, raw: string): string {
  const ctx = activeEmbedContext;
  // No resolver supplied at all -- CLIENT-173's original no-regression
  // placeholder (raw source, unchanged) for callers that render outside a
  // vault context (e.g. this module's own no-context unit tests, or any
  // future render path that never had a live Obsidian `app` to begin with).
  if (!ctx) return escapeHtml(raw);

  const resolution = ctx.resolve(target);
  if (resolution.type === "missing") return renderMissingEmbedPlaceholder(target);
  if (resolution.type === "image") {
    return `<img class="marble-embed-image" src="${escapeHtml(resolution.src)}" alt="${escapeHtml(target)}" />`;
  }

  // Note embed: recursively render the target's own Markdown content
  // through this exact same pipeline (so a nested wikilink/embed/math inside
  // it renders too), guarded against re-entering a note already in this
  // recursion chain -- directly (a note embedding itself) or via a longer
  // cycle (A -> B -> A).
  if (ctx.visited.has(resolution.path) || ctx.depth >= MAX_EMBED_DEPTH) {
    return renderEmbedCyclePlaceholder(target);
  }
  const nextVisited = new Set(ctx.visited);
  nextVisited.add(resolution.path);
  const previous = activeEmbedContext;
  activeEmbedContext = { resolve: ctx.resolve, visited: nextVisited, depth: ctx.depth + 1 };
  try {
    const innerHtml = marked.parse(resolution.content, { async: false }) as string;
    return `<div class="marble-embed-note">${innerHtml}</div>`;
  } finally {
    activeEmbedContext = previous;
  }
}

// CLIENT-181: raw-text scan (not the `marked` lexer -- there's no parse tree
// to walk yet at this point) for every `![[...]]` embed target a piece of
// Markdown references, so CardNode can pre-fetch the whole reachable embed
// graph (this note's own embeds, and *their* embeds, ...) before ever
// calling `renderMarkdown` -- vault reads are async, `renderMarkdown` itself
// is not. Mirrors the wikilink tokenizer's own target-extraction (alias/
// heading stripped) so the strings this returns match exactly what the
// tokenizer will later ask `resolveEmbed` to resolve.
export function extractEmbedTargets(markdown: string): string[] {
  const targets = new Set<string>();
  const pattern = /!\[\[([^\]\n]+)\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(markdown)) !== null) {
    const inner = match[1];
    const pipeIndex = inner.indexOf("|");
    const linkPart = pipeIndex === -1 ? inner : inner.slice(0, pipeIndex);
    const hashIndex = linkPart.indexOf("#");
    const target = (hashIndex === -1 ? linkPart : linkPart.slice(0, hashIndex)).trim();
    if (target) targets.add(target);
  }
  return [...targets];
}

// CLIENT-173: Obsidian's own wikilink syntax ([[Note]], [[Note|Alias]],
// [[Note#Heading]]) and embeds (![[Note]]) are an Obsidian-specific
// extension to CommonMark that `marked` has no concept of on its own — same
// "register a tokenizer extension" pattern as blockMath/inlineMath above.
// `start` matches an optional leading "!" together with "[[" (not just
// "[[") so the lexer's own text fallback never splits an embed's "!" off
// as a separate literal character before this tokenizer gets a turn — that
// split would otherwise make "![[Note]]" render as a bare "!" followed by
// a real link, silently losing the fact that it was an embed at all.
const wikilink: TokenizerAndRendererExtension = {
  name: "wikilink",
  level: "inline",
  start(src) {
    const match = /!?\[\[/.exec(src);
    return match ? match.index : undefined;
  },
  tokenizer(src) {
    const match = /^(!?)\[\[([^\]\n]+)\]\]/.exec(src);
    if (!match) return undefined;
    const [raw, bang, inner] = match;
    const pipeIndex = inner.indexOf("|");
    const linkPart = pipeIndex === -1 ? inner : inner.slice(0, pipeIndex);
    const alias = pipeIndex === -1 ? undefined : inner.slice(pipeIndex + 1).trim();
    const hashIndex = linkPart.indexOf("#");
    const target = (hashIndex === -1 ? linkPart : linkPart.slice(0, hashIndex)).trim();
    const heading = hashIndex === -1 ? undefined : linkPart.slice(hashIndex + 1).trim();
    return {
      type: "wikilink",
      raw,
      embed: bang === "!",
      target,
      heading,
      alias,
    } as Tokens.Generic;
  },
  renderer(token) {
    const t = token as unknown as {
      raw: string;
      embed: boolean;
      target: string;
      heading?: string;
      alias?: string;
    };
    // CLIENT-181: recursively render a note embed's own content, or an
    // <img> for an image embed -- see `renderEmbed` above.
    if (t.embed) return renderEmbed(t.target, t.raw);
    const linktext = t.heading ? `${t.target}#${t.heading}` : t.target;
    const label = t.alias ?? (t.heading ? `${t.target} > ${t.heading}` : t.target);
    return `<a href="#" class="marble-internal-link" data-linktext="${escapeHtml(linktext)}">${escapeHtml(label)}</a>`;
  },
};

// CLIENT-187: a bare `https://example.com` URL is GFM autolinking (`marked`'s
// own built-in inline tokenizer, enabled by default -- `gfm` defaults to
// `true`) and an explicit `[text](https://example.com)` link both parse down
// to the exact same `link` token; overriding this one shared renderer,
// rather than adding a further extension that scans for bare URLs itself, is
// what keeps a URL already inside explicit link syntax from ever being
// double-processed -- `marked`'s own tokenizer already never re-autolinks a
// URL sitting inside a link/reflink token to begin with, and there is only
// one token type here to intercept either way. Restricted to `http(s)` (not
// every href this renderer ever sees -- `mailto:`/relative/etc. links can
// still reach here from explicit link syntax) since those are the only
// schemes an "open in the external browser" treatment makes sense for.
// `target="_blank"` is what an Electron app's shell (Obsidian's own included)
// intercepts and hands to the OS's default browser instead of navigating the
// plugin's own window -- matching Obsidian's own reading view, which opens a
// bare or typed URL the same way, never inside the app itself. `rel` follows
// the same `noopener`/`noreferrer` convention Obsidian's own external links
// carry, so the opened page can't reach back into this window via
// `window.opener`. This module has no `cleanUrl`-style protocol check of its
// own (marked's stock `link` renderer does, but overriding it here drops
// that) -- unnecessary duplication, since `renderMarkdown`'s own
// `DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: SANITIZE_URI_REGEXP })`
// pass below already strips any `href` whose scheme isn't on that explicit
// allowlist (which excludes e.g. `javascript:`), the same single safety net
// every other href/src this module renders already relies on.
const EXTERNAL_LINK_PROTOCOL = /^https?:\/\//i;

marked.use({
  extensions: [blockMath, inlineMath, wikilink],
  renderer: {
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
      if (!EXTERNAL_LINK_PROTOCOL.test(href)) {
        return `<a href="${escapeHtml(href)}"${titleAttr}>${label}</a>`;
      }
      return `<a href="${escapeHtml(href)}" class="marble-external-link" target="_blank" rel="noopener noreferrer"${titleAttr}>${label}</a>`;
    },
  },
});

// CLIENT-181: `resolveEmbed` is optional and synchronous -- omitted
// entirely, every `![[...]]` embed renders as CLIENT-173's original literal-
// text placeholder (unchanged); supplied, it's expected to already have
// every reachable target resolved (CardNode's own pre-fetch, via
// `extractEmbedTargets` above) since a vault read can't happen mid-parse.
export function renderMarkdown(markdown: string, resolveEmbed?: ResolveEmbed): string {
  const previous = activeEmbedContext;
  activeEmbedContext = resolveEmbed ? { resolve: resolveEmbed, visited: new Set(), depth: 0 } : null;
  try {
    const html = marked.parse(markdown, { async: false }) as string;
    // CLIENT-187: DOMPurify's own default `ALLOWED_ATTR` list (like
    // `SANITIZE_URI_REGEXP` above, this is DOMPurify's own documented
    // default, https://github.com/cure53/DOMPurify) has no `target` at all
    // -- without `ADD_ATTR` it silently strips the external-link renderer's
    // `target="_blank"` above, leaving the link real but opening in-app on
    // click rather than in the system browser.
    return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: SANITIZE_URI_REGEXP, ADD_ATTR: ["target"] }).trim();
  } finally {
    activeEmbedContext = previous;
  }
}
