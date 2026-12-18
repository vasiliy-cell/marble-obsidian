import { describe, expect, it } from "vitest";
import { extractEmbedTargets, renderMarkdown, type EmbedResolution } from "./markdown.js";

describe("renderMarkdown", () => {
  it("renders Markdown to HTML", () => {
    expect(renderMarkdown("**bold** and _em_")).toBe("<p><strong>bold</strong> and <em>em</em></p>");
  });

  it("renders headings and lists", () => {
    const html = renderMarkdown("# Title\n\n- one\n- two");
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<li>two</li>");
  });

  it("strips raw script tags (untrusted/AI-generated Markdown must not execute)", () => {
    const html = renderMarkdown('<script>alert("x")</script>text');
    expect(html).not.toContain("<script");
    expect(html).toContain("text");
  });

  it("strips inline event handler attributes", () => {
    const html = renderMarkdown('<img src="x.png" onerror="alert(1)">');
    expect(html).not.toContain("onerror");
  });

  // CLIENT-070: GFM completeness — verified explicitly per task acceptance,
  // not assumed from `marked`'s defaults.
  it("renders GFM tables", () => {
    const html = renderMarkdown("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>a</th>");
    expect(html).toContain("<td>1</td>");
  });

  it("renders GFM strikethrough", () => {
    expect(renderMarkdown("~~gone~~")).toBe("<p><del>gone</del></p>");
  });

  it("renders GFM task list checkboxes", () => {
    const html = renderMarkdown("- [ ] todo\n- [x] done");
    expect(html).toContain('<input disabled="" type="checkbox">');
    expect(html).toContain('<input checked="" disabled="" type="checkbox">');
  });

  // CLIENT-070: math (docs/client/Client.md — "same syntax coverage as
  // Obsidian's own note editor, including $...$/$$...$$ math").
  describe("math (KaTeX)", () => {
    it("renders inline math ($...$) as a KaTeX span, not literal text", () => {
      const html = renderMarkdown("Euler's identity: $e^{i\\pi} + 1 = 0$ is famous.");
      expect(html).toContain('class="katex"');
      expect(html).not.toContain("$e^{i\\pi}");
    });

    it("renders block math ($$...$$) as KaTeX display math, matching the project owner's own reported case", () => {
      const html = renderMarkdown("$$\\frac{f(x+h)-f(x)}{h}$$");
      expect(html).toContain("katex-display");
      expect(html).toContain("mfrac");
      expect(html).not.toContain("\\frac{f(x+h)");
    });

    it("does not mangle underscores/asterisks inside math as Markdown emphasis", () => {
      const html = renderMarkdown("$a_i * b_j$");
      // If marked's own emphasis rules ran on the raw TeX before math
      // extraction, this would produce a stray <em>, which would break
      // KaTeX's own reading of the source. It shouldn't reach marked's
      // inline lexer as raw TeX at all.
      expect(html).not.toContain("<em>");
      expect(html).toContain('class="katex"');
    });

    it("leaves a literal, unpaired $ (e.g. a price) untouched", () => {
      expect(renderMarkdown("It costs $5 today.")).toContain("It costs $5 today.");
    });

    it("does not treat a $ inside inline code as math", () => {
      const html = renderMarkdown("Run `echo $PATH` in your shell.");
      expect(html).toContain("<code>echo $PATH</code>");
      expect(html).not.toContain('class="katex"');
    });

    it("does not treat a $ inside a fenced code block as math", () => {
      const html = renderMarkdown("```\nprice=$5\n```");
      expect(html).toContain("price=$5");
      expect(html).not.toContain('class="katex"');
    });

    it("sanitizes KaTeX output through the same DOMPurify pass — no new XSS surface from math source", () => {
      // \href/\url are disabled by KaTeX itself by default (its `trust`
      // option defaults to false, so these render as an inert error span
      // rather than a real <a href>), and `output: "html"` (see markdown.ts)
      // means no MathML `<annotation>` carries the raw TeX source as a
      // DOMPurify-unwrapped text node either — belt-and-suspenders, both
      // layers checked here so untrusted (e.g. AI-generated) card content
      // can never turn TeX source into a real `javascript:` URI anywhere in
      // the rendered output.
      const html = renderMarkdown("$\\href{javascript:alert(1)}{click}$");
      expect(html).not.toContain("javascript:");
      expect(html).not.toContain("<a ");
    });

    it("falls back to showing raw source instead of crashing on malformed TeX", () => {
      expect(() => renderMarkdown("$\\frac{1}{$")).not.toThrow();
    });

    // A real, plausible AI-generated math-heavy source rendering correctly
    // end to end (task acceptance's explicit AI-generated-content case).
    it("renders a math-heavy AI-generated card end to end", () => {
      const aiGenerated = [
        "## Derivative of $f(x) = x^2$",
        "",
        "By the limit definition:",
        "",
        "$$\\frac{f(x+h)-f(x)}{h} = \\frac{(x+h)^2 - x^2}{h} = 2x + h$$",
        "",
        "As $h \\to 0$, the derivative is $f'(x) = 2x$.",
        "",
        "| x | f'(x) |",
        "|---|---|",
        "| 1 | 2 |",
        "| 2 | 4 |",
      ].join("\n");
      const html = renderMarkdown(aiGenerated);
      expect(html).toContain("<h2>Derivative of");
      expect(html).toContain("katex-display");
      // Three separate inline/block math spans (title, the display
      // equation, and the closing sentence) all rendered, none left raw.
      expect(html.match(/class="katex"/g)?.length).toBeGreaterThanOrEqual(3);
      expect(html).toContain("<table>");
      expect(html).not.toContain("\\frac");
      expect(html).not.toContain("\\to");
    });
  });

  // CLIENT-173 (docs/client/Client.md, "Markdown": "same syntax coverage as
  // Obsidian's own note editor"). Plain-wikilink resolution and open-on-click
  // are wired in CardNode.tsx (this module stays a pure string renderer, no
  // Obsidian `app` dependency) -- these tests only cover what `renderMarkdown`
  // itself is responsible for: recognizing the syntax and emitting a real
  // anchor carrying enough data for a click handler to resolve later. Embed
  // rendering (`![[...]]`) is CLIENT-181, its own describe block below.
  describe("wikilinks", () => {
    it("renders [[Note Name]] as a real internal link carrying its target", () => {
      const html = renderMarkdown("See [[Note Name]] for more.");
      expect(html).toContain('class="marble-internal-link"');
      expect(html).toContain('data-linktext="Note Name"');
      expect(html).toContain(">Note Name</a>");
      expect(html).not.toContain("[[");
    });

    it("renders [[Note Name|Alias]] with the alias as the visible label but the real target as data-linktext", () => {
      const html = renderMarkdown("[[Note Name|Alias]]");
      expect(html).toContain('data-linktext="Note Name"');
      expect(html).toContain(">Alias</a>");
      expect(html).not.toContain(">Note Name</a>");
    });

    it("renders [[Note Name#Heading]] with the heading folded into data-linktext for openLinkText", () => {
      const html = renderMarkdown("[[Note Name#Heading]]");
      expect(html).toContain('data-linktext="Note Name#Heading"');
      expect(html).toContain(">Note Name &gt; Heading</a>");
    });

    it("renders [[Note Name#Heading|Alias]] — alias wins over the heading-derived label, target still carries the heading", () => {
      const html = renderMarkdown("[[Note Name#Heading|Alias]]");
      expect(html).toContain('data-linktext="Note Name#Heading"');
      expect(html).toContain(">Alias</a>");
    });

    it("escapes a malicious target/alias through the same sanitization every other card-content path gets", () => {
      const html = renderMarkdown('[[Note|<img src=x onerror=alert(1)>]]');
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    });

    // CLIENT-181: `renderMarkdown` is a pure, Obsidian-free module (no `app`
    // dependency) -- real vault resolution is any caller's own job, run
    // ahead of time and passed in as a synchronous `resolveEmbed`, since a
    // vault read is async and `marked.parse(..., {async:false})` cannot
    // await one mid-parse. (CLIENT-189: cards no longer go through this
    // pipeline at all -- `ChatMessages.tsx`, this module's only remaining
    // caller, never supplies a `resolveEmbed`.) These tests exercise
    // `renderMarkdown`'s own `resolveEmbed` contract directly with fake,
    // synchronous resolvers, without needing a real Obsidian `app`.
    describe("embeds (![[...]])", () => {
      it("with no resolver supplied, leaves ![[Note Name]] as literal text, not a link (no regression)", () => {
        const html = renderMarkdown("![[Note Name]]");
        expect(html).toContain("![[Note Name]]");
        expect(html).not.toContain('class="marble-internal-link"');
        expect(html).not.toContain("<a ");
      });

      it("with no resolver supplied, leaves ![[image.png]] as literal text, not an <img>", () => {
        const html = renderMarkdown("![[image.png]]");
        expect(html).toContain("![[image.png]]");
        expect(html).not.toContain("<img");
      });

      it("renders a note embed's own Markdown content inline, recursively through the same pipeline", () => {
        const resolve = (target: string): EmbedResolution => {
          if (target === "Other Note") {
            return { type: "note", content: "**Embedded** content with $x^2$ math.", path: "Other Note.md" };
          }
          throw new Error(`unexpected target: ${target}`);
        };
        const html = renderMarkdown("Before.\n\n![[Other Note]]\n\nAfter.", resolve);
        expect(html).toContain('class="marble-embed-note"');
        expect(html).toContain("<strong>Embedded</strong>");
        // Recursively rendered through the exact same pipeline -- inline
        // math inside the embedded note's own content renders too, not just
        // its plain Markdown.
        expect(html).toContain('class="katex"');
        expect(html).toContain("Before.");
        expect(html).toContain("After.");
        expect(html).not.toContain("![[Other Note]]");
      });

      it("recursively renders a nested embed (a note embedding another note)", () => {
        const resolve = (target: string): EmbedResolution => {
          if (target === "A") return { type: "note", content: "top ![[B]] bottom", path: "A.md" };
          if (target === "B") return { type: "note", content: "**nested content**", path: "B.md" };
          throw new Error(`unexpected target: ${target}`);
        };
        const html = renderMarkdown("![[A]]", resolve);
        expect(html.match(/class="marble-embed-note"/g)).toHaveLength(2);
        expect(html).toContain("<strong>nested content</strong>");
      });

      it("renders ![[image.png]] as a real <img> whose src comes from the resolver", () => {
        const resolve = (target: string): EmbedResolution => {
          expect(target).toBe("image.png");
          return { type: "image", src: "app://local/vault/image.png" };
        };
        const html = renderMarkdown("![[image.png]]", resolve);
        expect(html).toContain("<img");
        expect(html).toContain('src="app://local/vault/image.png"');
        expect(html).toContain('class="marble-embed-image"');
      });

      it("renders a distinct placeholder for an embed target that doesn't resolve to any vault file", () => {
        const resolve = (): EmbedResolution => ({ type: "missing" });
        const html = renderMarkdown("![[Does Not Exist]]", resolve);
        expect(html).toContain('class="marble-embed-missing"');
        expect(html).toContain("Does Not Exist");
        expect(html).not.toContain("![[Does Not Exist]]");
      });

      it("does not crash or infinite-loop on a note that embeds itself, and renders a cycle placeholder", () => {
        const resolve = (target: string): EmbedResolution => {
          if (target === "Self") return { type: "note", content: "recurse: ![[Self]]", path: "Self.md" };
          throw new Error(`unexpected target: ${target}`);
        };
        expect(() => renderMarkdown("![[Self]]", resolve)).not.toThrow();
        const html = renderMarkdown("![[Self]]", resolve);
        expect(html).toContain('class="marble-embed-cycle"');
      });

      it("does not crash or infinite-loop on a longer embed cycle (A -> B -> A)", () => {
        const resolve = (target: string): EmbedResolution => {
          if (target === "A") return { type: "note", content: "![[B]]", path: "A.md" };
          if (target === "B") return { type: "note", content: "![[A]]", path: "B.md" };
          throw new Error(`unexpected target: ${target}`);
        };
        expect(() => renderMarkdown("![[A]]", resolve)).not.toThrow();
        const html = renderMarkdown("![[A]]", resolve);
        expect(html).toContain('class="marble-embed-cycle"');
      });

      it("sanitizes an embedded note's own content through the same DOMPurify pass as everything else", () => {
        const resolve = (): EmbedResolution => ({
          type: "note",
          content: '<script>alert("x")</script>safe text',
          path: "Malicious.md",
        });
        const html = renderMarkdown("![[Malicious]]", resolve);
        expect(html).not.toContain("<script");
        expect(html).toContain("safe text");
      });
    });
  });

  // CLIENT-187 (docs/client/Canvas.md's Markdown coverage, and CLIENT-173's
  // own wikilink describe block above): a bare `https://`/`http://` URL
  // (marked's own GFM autolinking, `wikilink`'s renderer override above only
  // handles `[[...]]`) should render as a real clickable link, same as an
  // internal wikilink already does. `.marble-external-link` is deliberately
  // a distinct class from `.marble-internal-link` -- clicking one navigates
  // out to the system browser (no click-handler interception needed:
  // `target="_blank"` is what CardNode.tsx relies on Obsidian's own Electron
  // shell to route externally), while the other stays inside Obsidian via
  // CardNode.tsx's own `openLinkText` handler.
  describe("external links (CLIENT-187)", () => {
    it("renders a bare https:// URL as a real external link", () => {
      const html = renderMarkdown("Check https://example.com out.");
      expect(html).toContain('href="https://example.com"');
      expect(html).toContain('class="marble-external-link"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).not.toContain("marble-internal-link");
    });

    it("renders a bare http:// URL the same way", () => {
      const html = renderMarkdown("http://example.com");
      expect(html).toContain('href="http://example.com"');
      expect(html).toContain('class="marble-external-link"');
    });

    it("does not double-process a URL already inside explicit [text](url) link syntax", () => {
      const html = renderMarkdown("[my link](https://example.com)");
      // Exactly one anchor wraps the URL, not a nested/duplicated second one.
      expect(html.match(/<a /g)?.length).toBe(1);
      expect(html).toContain('href="https://example.com"');
      expect(html).toContain('class="marble-external-link"');
      expect(html).toContain(">my link</a>");
    });

    it("gives an explicit markdown link the same external-link treatment as a bare URL", () => {
      const html = renderMarkdown("[docs](https://example.com/docs)");
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
    });

    it("leaves a [[wikilink]] as an internal link, unaffected by external-link handling", () => {
      const html = renderMarkdown("See [[Note]] and https://example.com too.");
      expect(html).toContain('class="marble-internal-link"');
      expect(html).toContain('class="marble-external-link"');
    });

    it("does not treat a non-http(s) link (e.g. mailto:) as an external link", () => {
      const html = renderMarkdown("[email me](mailto:a@example.com)");
      expect(html).toContain('href="mailto:a@example.com"');
      expect(html).not.toContain("marble-external-link");
      expect(html).not.toContain('target="_blank"');
    });

    it("sanitizes a javascript: URL out entirely, same as any other href/src this module renders", () => {
      const html = renderMarkdown("[click me](javascript:alert(1))");
      expect(html).not.toContain("javascript:");
    });
  });

  describe("extractEmbedTargets", () => {
    it("extracts a plain embed target", () => {
      expect(extractEmbedTargets("See ![[Note Name]] here.")).toEqual(["Note Name"]);
    });

    it("strips alias and heading, matching the wikilink tokenizer's own target", () => {
      expect(extractEmbedTargets("![[Note Name#Heading|Alias]]")).toEqual(["Note Name"]);
    });

    it("dedupes repeated targets and ignores plain (non-embed) [[wikilinks]]", () => {
      const targets = extractEmbedTargets("![[Note A]] and [[Note B]] and ![[Note A]] again");
      expect(targets).toEqual(["Note A"]);
    });

    it("returns an empty list for content with no embeds", () => {
      expect(extractEmbedTargets("Just plain text, no embeds.")).toEqual([]);
    });
  });
});

