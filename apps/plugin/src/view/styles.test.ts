import { describe, expect, it } from "vitest";
import { injectMarbleStyles, MARBLE_STYLE_ELEMENT_ID } from "./styles.js";

describe("injectMarbleStyles (CLIENT-072: a real authored stylesheet, not just inline styles)", () => {
  it("injects a single <style> tag into <head>", () => {
    injectMarbleStyles();
    const styleTags = document.head.querySelectorAll(`#${MARBLE_STYLE_ELEMENT_ID}`);
    expect(styleTags).toHaveLength(1);
  });

  it("is idempotent — calling it again never adds a second <style> tag", () => {
    injectMarbleStyles();
    injectMarbleStyles();
    injectMarbleStyles();
    expect(document.head.querySelectorAll(`#${MARBLE_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });

  // CLIENT-168 (project-owner report 2026-08-02, live testing: a shipped CSS
  // rewrite had no visible effect at all after the usual disable/enable
  // plugin reload). Root cause: this used to no-op entirely whenever an
  // element with this id already existed, so Obsidian's own reload path
  // (which never removes this tag in onunload) kept whatever styles.ts said
  // the *first* time this ever ran in a given Obsidian session frozen in
  // place forever, no matter how many newer builds shipped afterward.
  it("refreshes an already-existing element's content rather than leaving stale styles in place", () => {
    injectMarbleStyles();
    const style = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!;
    style.textContent = "/* stale content from a previous plugin load */";

    injectMarbleStyles();

    expect(document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent).not.toBe(
      "/* stale content from a previous plugin load */",
    );
    expect(document.head.querySelectorAll(`#${MARBLE_STYLE_ELEMENT_ID}`)).toHaveLength(1);
  });

  it("uses exactly the CLIENT-072 token system — panel-surface color, border/divider color, panel radius, and the specified shadow", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain("var(--background-secondary)"); // panel surface
    expect(css).toContain("var(--background-modifier-border)"); // border/divider
    expect(css).toContain("var(--text-normal)"); // primary text
    expect(css).toContain("var(--text-muted)"); // muted text
    expect(css).toContain("border-radius: 12px"); // outer floating-panel radius
    expect(css).toContain("border-radius: 6px"); // inner-control radius
    expect(css).toContain("box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15)");

    // Never a hardcoded hex color (Obsidian theme variables only).
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives a selected edge a distinct, theme-aware stroke (CLIENT-071)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".react-flow__edge.selected .react-flow__edge-path");
    expect(css).toContain("var(--interactive-accent)");
    expect(css).toContain("stroke-width: 2.5px");
  });

  it("gives every listed control a shared marble-button treatment with hover/active/disabled states (CLIENT-073)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-button {");
    expect(css).toContain("border-radius: 6px"); // inner-control radius, reused not redefined
    expect(css).toContain(".marble-button:hover:not(:disabled)");
    expect(css).toContain(".marble-button:active:not(:disabled)");
    expect(css).toContain(".marble-button:disabled");
    expect(css).toContain(".marble-button--primary");
    expect(css).toContain(".marble-button--destructive");
    expect(css).toContain("var(--text-error)"); // destructive token

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-160 (docs/client/Canvas.md, "Selection toolbars": Enable/Disable
  // Review's text label "carries a real horizontal inset from the button's
  // own edge" -- project-owner decision 2026-07-24: live testing found the
  // label pressed right up against the button's border). 12px -> 16px on the
  // shared base rule; verified both by reading the declared CSS value and by
  // a real rendered check (getComputedStyle on an actual `.marble-button`
  // element in the document), not just the source string.
  it("gives .marble-button more horizontal padding so a text label keeps a real inset from its own edge (CLIENT-160 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";
    expect(css).toMatch(/\.marble-button\s*{[^}]*padding: 4px 16px/);

    const button = document.createElement("button");
    button.className = "marble-button";
    button.textContent = "Enable Review";
    document.body.appendChild(button);
    try {
      const computed = getComputedStyle(button);
      expect(parseFloat(computed.paddingLeft)).toBeGreaterThanOrEqual(16);
      expect(parseFloat(computed.paddingRight)).toBeGreaterThanOrEqual(16);
    } finally {
      button.remove();
    }
  });

  it("gives the Composer input a defined border/focus state (CLIENT-073 acceptance, superseded 2026-09-08 by CLIENT-226's shell)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-composer__input {");
    expect(css).toContain("var(--background-modifier-form-field)"); // input/form-field surface token
    // CLIENT-226: the border/focus ring moved from the field itself onto the
    // shell wrapping it (see the input-shell test below) -- the field is now
    // borderless and clears Obsidian's own native textarea focus ring
    // instead of drawing its own.
    expect(css).toMatch(/\.marble-composer__input\s*{[^}]*border: none;/);
    expect(css).toMatch(/\.marble-composer__input:focus\s*{[^}]*outline: none;[^}]*box-shadow: none;/);
  });

  it("blends the Composer shell's background toward the panel's own background instead of a stark full-contrast fill (CLIENT-133 acceptance, moved onto the shell by CLIENT-226)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Still theme-derived (form-field surface), but blended toward the Chat
    // panel's own --background-secondary rather than a flat form-field fill.
    expect(css).toMatch(
      /\.marble-composer__shell\s*{[^}]*background: color-mix\(in srgb, var\(--background-modifier-form-field\) \d+%, var\(--background-secondary\) \d+%\);/,
    );
    // No longer a flat, undiluted form-field fill, and no longer on the
    // field itself.
    expect(css).not.toMatch(/\.marble-composer__(input|shell)\s*{[^}]*background: var\(--background-modifier-form-field\);/);
    expect(css).toMatch(/\.marble-composer__input\s*{[^}]*background: transparent;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-226 (docs/client/Chat.md, "Composer"; project-owner live-testing
  // report 2026-09-08): the header row (Model/Effort selectors) and the
  // textarea now nest inside one shared bordered "shell" -- the same
  // input-shell pattern already built for the Add Source modal / Improve
  // Instruction modal fields (project-owner reference: "a chat composer's
  // own input"), applied back onto the actual Composer this time.
  it("wraps the Composer's header + textarea in one bordered shell matching Claude.ai's own composer (CLIENT-226 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-composer__shell\s*{[^}]*display: flex;/);
    expect(css).toMatch(/\.marble-composer__shell\s*{[^}]*flex-direction: column;/);
    expect(css).toMatch(/\.marble-composer__shell\s*{[^}]*border: 1px solid var\(--background-modifier-border\);/);
    expect(css).toMatch(/\.marble-composer__shell:focus-within\s*{[^}]*border-color: var\(--background-modifier-border-focus\)/);

    // The field itself is borderless/transparent now that the shell owns
    // the visible border -- it must not paint a second border inside it.
    expect(css).toMatch(/\.marble-composer__input\s*{[^}]*border: none;/);

    // The Model/Effort + Send control row nests inside the shell as a flex row.
    expect(css).toMatch(/\.marble-composer__footer\s*{[^}]*display: flex;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-171 (project-owner decision 2026-08-02) reverses CLIENT-128's own
  // "lighten the scrim" call: every large popup now dims and blurs the
  // background behind it, deliberately more (and theme-invariant) than
  // Obsidian's own default -- see styles.ts's own comment for why a flat
  // color, not a theme token, is correct here.
  it("dims every large popup's background scrim to a theme-invariant black and blurs it (CLIENT-171 acceptance, supersedes CLIENT-128's lighter treatment)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    const scrimMatch = css.match(/\.marble-modal-scrim > \.modal-bg\s*{([^}]*)}/);
    expect(scrimMatch).not.toBeNull();
    expect(scrimMatch![1]).toMatch(/background-color:\s*rgba\(0,\s*0,\s*0,\s*0\.\d+\)/);
    expect(scrimMatch![1]).toMatch(/backdrop-filter:\s*blur\(\d/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("sizes the Add Source modal's URL field and Plain Text textarea roughly 1.5x a standard single-line field, and spaces the source-type options (CLIENT-074 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-add-source-modal__field {");
    // Live-testing report 2026-09-07: the field itself is now borderless/
    // transparent -- the visible bordered surface moved to the shell
    // wrapping it (see the input-shell test below).
    expect(css).toContain("var(--background-modifier-form-field)"); // input-shell surface token

    // Plain Text textarea: larger in both height and width, not just placeholder text.
    expect(css).toMatch(/\.marble-add-source-modal__field--textarea\s*{\s*min-height: 150px;\s*min-width: 320px;/);

    expect(css).toContain(".marble-add-source-modal__types {");
    expect(css).toContain(".marble-add-source-modal__type-button {");

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // Live-testing report 2026-09-07 (project-owner reference: a chat
  // composer's own input -- one bordered shell holding both the field and
  // its action button, rather than two separate bordered boxes side by
  // side). Supersedes CLIENT-131's own row-based layout (the field and
  // button used to each carry their own border and just sit next to each
  // other) and CLIENT-214's fix on top of it (stretching the button to
  // match a *textarea*'s full height read as a bizarre vertical bar).
  it("wraps the Add Source per-type dialog's field and Add button in one bordered input shell (project-owner decision 2026-09-07)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-add-source-modal__input-shell\s*{[^}]*display: flex;/);
    expect(css).toMatch(/\.marble-add-source-modal__input-shell\s*{[^}]*border: 1px solid var\(--background-modifier-border\);/);
    expect(css).toMatch(/\.marble-add-source-modal__input-shell:focus-within\s*{[^}]*border-color: var\(--interactive-accent\)/);

    // The field itself is borderless/transparent now that the shell owns
    // the visible border -- it must not paint a second border/focus ring
    // of its own inside the shell.
    expect(css).toMatch(/\.marble-add-source-modal__field\s*{[^}]*border: none;/);
    // Also clears Obsidian's own base textarea/input :focus box-shadow --
    // otherwise a second, differently-colored ring shows inside the
    // shell's own accent border.
    expect(css).toMatch(/\.marble-add-source-modal__field:focus\s*{[^}]*outline: none;[^}]*box-shadow: none;/);

    // Plain Text's field is multi-line, so its shell stacks the field above
    // a bottom-aligned action row instead of sitting beside it in one line.
    expect(css).toMatch(/\.marble-add-source-modal__input-shell--textarea\s*{[^}]*flex-direction: column;/);
    expect(css).toMatch(/\.marble-add-source-modal__input-shell__actions\s*{[^}]*justify-content: flex-end;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Add Source per-type dialog a single top-right corner × control, replacing the old '← Back' text button and Obsidian's own default close button (CLIENT-132 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // The old back button's own rule is gone.
    expect(css).not.toContain(".marble-add-source-modal__back");

    // Obsidian's own default corner close button is hidden -- this modal
    // always renders exactly one corner × (AddSourceForm.tsx), never two.
    // CLIENT-214's second fix (2026-08-31, live testing on Obsidian 1.13.7):
    // the real element is `.modal-header-button.mod-raised.clickable-icon`,
    // not `.modal-close-button` -- both are covered so this doesn't silently
    // regress if a different Obsidian release uses the other shape.
    expect(css).toMatch(
      /\.marble-add-source-modal-host \.modal-close-button,\s*\n\.marble-add-source-modal-host \.modal-header-button\.mod-raised\.clickable-icon\s*{\s*display: none;/,
    );

    // The single corner × is absolutely positioned against the modal's own
    // `position: relative`, so it stays pinned to the same corner across
    // both the type-picker and per-type-dialog steps.
    expect(css).toMatch(/\.marble-add-source-modal\s*{\s*position: relative;/);
    expect(css).toMatch(/\.marble-add-source-modal__close\s*{\s*position: absolute;\s*top: 8px;\s*right: 8px;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("sizes the Add Source modal host ~50% larger than the theme's own default modal size, and styles the running source-count text (CLIENT-093 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-add-source-modal__count {");
    expect(css).toMatch(/\.marble-add-source-modal__count\s*{[^}]*color: var\(--text-muted\)/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("renders the Add Source type-picker step modestly narrower than a bare default modal, leaving its max-height formula untouched (CLIENT-129 acceptance, supersedes CLIENT-107's width factor)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // CLIENT-107 had net'd `* 1.05` (wider than bare default); CLIENT-129's
    // doc text calls for "modestly narrower than a bare default modal", so
    // the factor must now be strictly less than 1.
    expect(css).toMatch(/\.marble-add-source-modal-host\.modal\s*{[^}]*width: calc\(var\(--modal-width, 65vw\) \* 0\.85\)/);
    expect(css).toMatch(
      /\.marble-add-source-modal-host\.modal\s*{[^}]*max-width: calc\(var\(--modal-max-width, 790px\) \* 0\.85\)/,
    );
    // Height formula is CLIENT-093's untouched `* 1.5` -- CLIENT-129's
    // acceptance is width-only.
    expect(css).toMatch(
      /\.marble-add-source-modal-host\.modal\s*{[^}]*max-height: min\(calc\(var\(--modal-max-height, 85vh\) \* 1\.5\), 90vh\)/,
    );

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Add Source type-picker buttons a visible hover lift, not just a flat color swap (CLIENT-129 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(
      /\.marble-add-source-modal__type-button:hover\s*{[^}]*transform: translateY\(-2px\)/,
    );
    expect(css).toMatch(/\.marble-add-source-modal__type-button:hover\s*{[^}]*box-shadow: 0 4px 10px/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("narrows the per-type Add Source dialog ~40-50% versus a bare default modal, without touching its max-height formula (CLIENT-130 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-add-source-modal-host.modal.marble-add-source-modal-host--dialog {");
    expect(css).toMatch(
      /\.marble-add-source-modal-host\.modal\.marble-add-source-modal-host--dialog\s*{[^}]*width: calc\(var\(--modal-width, 65vw\) \* 0\.55\)/,
    );
    expect(css).toMatch(
      /\.marble-add-source-modal-host\.modal\.marble-add-source-modal-host--dialog\s*{[^}]*max-width: calc\(var\(--modal-max-width, 790px\) \* 0\.55\)/,
    );
    // Height must stay unaffected -- no max-height override in the dialog-specific rule at all.
    expect(css).not.toMatch(
      /\.marble-add-source-modal-host\.modal\.marble-add-source-modal-host--dialog\s*{[^}]*max-height/,
    );

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("centers the Add Source modal's title, and gives the type-chooser buttons and styled file-picker their own classes (CLIENT-107 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-add-source-modal__title\s*{[^}]*text-align: center;/);
    expect(css).toMatch(/\.marble-add-source-modal__types\s*{[^}]*justify-content: center;/);
    expect(css).toContain(".marble-add-source-modal__type-button {");
    expect(css).toContain(".marble-add-source-modal__file-picker {");
    expect(css).toContain(".marble-add-source-modal__file-input {");

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("styles the Vault Note suggestion's secondary folder-path line as a quiet, muted line (CLIENT-108 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-add-source-modal__vault-note-path\s*{[^}]*color: var\(--text-muted\)/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("applies the line-height 1.5 token to chat message text and card content (CLIENT-073 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-chat-message__content,\s*\n\.marble-card-node__content,\s*\n\.marble-card-node__editor,\s*\n\.marble-note-node__editor\s*{\s*\n\s*line-height: 1\.5;/);
  });

  // CLIENT-175 (project-owner decision 2026-08-02) reverses CLIENT-085's own
  // fully-round pill shape for a large-but-bounded radius -- see this rule's
  // own comment in styles.ts for why the old 999px stadium clashed with the
  // much smaller-radius buttons inside it.
  it("gives the shared Selection toolbar shell a real backdrop blur (not just a translucent flat fill) and a large-but-bounded (not fully-round) shape (CLIENT-085/175 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-selection-toolbar {");
    expect(css).toContain("backdrop-filter: blur(8px)");
    expect(css).toMatch(/\.marble-selection-toolbar\s*{[^}]*border-radius: 16px/);
    expect(css).not.toMatch(/\.marble-selection-toolbar\s*{[^}]*border-radius: 999px/);
    // Theme-adaptive translucent fill (color-mix over an Obsidian variable),
    // never a hardcoded hex.
    expect(css).toMatch(/background: color-mix\(in srgb, var\(--background-secondary\)/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("hides React Flow's own built-in multi-node-selection overlay, the source of CLIENT-069's stray rectangle report", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.react-flow__nodesselection-rect\s*{\s*\n\s*display: none;/);
    // The live drag box itself (`.react-flow__selection`, shown *while*
    // rubber-band-dragging) is a different class and must stay untouched --
    // Canvas.md's "Select" input binding still needs it visible.
    expect(css).not.toContain(".react-flow__selection {");
  });

  it("gives an edge's inline-editable label a discoverable, theme-aware pill (CLIENT-088 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-edge__label {");
    expect(css).toContain(".marble-edge__label-editor {");
    expect(css).toMatch(/\.marble-edge__label\s*{[^}]*backdrop-filter: blur\(6px\)/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("renders a User message as a right-aligned, theme-accent bubble and hides the redundant role label for User/Assistant (CLIENT-091 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toContain(".marble-chat-messages {");
    expect(css).toMatch(/\.marble-chat-messages\s*{[^}]*display: flex;\s*\n\s*flex-direction: column/);
    expect(css).toMatch(/\.marble-chat-message--user\s*{[^}]*align-self: flex-end/);
    expect(css).toMatch(/\.marble-chat-message--user\s*{[^}]*background: var\(--interactive-accent\)/);
    expect(css).toMatch(/\.marble-chat-message--user\s*{[^}]*color: var\(--text-on-accent\)/);
    expect(css).toMatch(
      /\.marble-chat-message--user \.marble-chat-message__role,\s*\n\.marble-chat-message--assistant \.marble-chat-message__role\s*{\s*\n\s*display: none;/,
    );

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("makes the Composer input generously sized, with no reserved space or rule for a Send icon (CLIENT-142 acceptance: no send button)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-composer\s*{[^}]*position: relative/);
    // CLIENT-148: 72px -> 100px (~40% taller, project-owner decision
    // 2026-07-24) -- the field still read as too short/cramped.
    expect(css).toMatch(/\.marble-composer__input\s*{[^}]*min-height: 100px/);
    expect(css).not.toMatch(/\.marble-composer__input\s*{[^}]*min-height: 72px/);
    expect(css).toMatch(/\.marble-composer__input\s*{[^}]*width: 100%/);
    // CLIENT-226: the field's own inset padding moved onto the shell
    // wrapping it (`.marble-composer__shell`'s own `padding: 10px 12px
    // 12px;`) -- the field itself now reads flush with the shell's inset
    // rather than padding itself again inside an already-padded box.
    expect(css).toMatch(/\.marble-composer__input\s*{[^}]*padding: 0;/);
    expect(css).toMatch(/\.marble-composer__shell\s*{[^}]*padding: 10px 12px 12px;/);
    // CLIENT-226 reversed CLIENT-142: the Send button is back, styled as a
    // circular accent-filled control.
    expect(css).toMatch(/\.marble-composer__send\s*{[^}]*border-radius: 999px;/);
    expect(css).toMatch(/\.marble-composer__send\s*{[^}]*background: var\(--interactive-accent\);/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives each Knowledge Panel source row left/right inset padding and truncates a long title to one line (CLIENT-109 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Left/right inset padding on the row itself, not just the pre-existing
    // vertical rhythm from CLIENT-073. (CLIENT-222 doubled the vertical
    // padding to 8px for more generous row spacing -- the 12px left/right
    // inset this test is actually about stays unchanged.)
    expect(css).toMatch(/\.marble-knowledge-source\s*{[^}]*padding: 8px 12px/);

    // Title truncates to a single line instead of wrapping or overflowing --
    // `min-width: 0` is required alongside `overflow`/`text-overflow` because
    // a flex item's default `min-width: auto` would otherwise refuse to
    // shrink and defeat the ellipsis entirely.
    expect(css).toMatch(/\.marble-knowledge-source__title\s*{[^}]*flex: 1 1 auto/);
    expect(css).toMatch(/\.marble-knowledge-source__title\s*{[^}]*min-width: 0/);
    expect(css).toMatch(/\.marble-knowledge-source__title\s*{[^}]*overflow: hidden/);
    expect(css).toMatch(/\.marble-knowledge-source__title\s*{[^}]*text-overflow: ellipsis/);
    expect(css).toMatch(/\.marble-knowledge-source__title\s*{[^}]*white-space: nowrap/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("sizes each source row's file-type icon badge and colors it per SourceType via theme-safe variables, never a hardcoded hex (CLIENT-222 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-knowledge-source__icon\s*{[^}]*flex-shrink: 0/);
    expect(css).toMatch(/\.marble-knowledge-source__icon\s*{[^}]*width: 14px/);
    expect(css).toMatch(/\.marble-knowledge-source__icon\s*{[^}]*height: 14px/);

    for (const type of ["text", "markdown", "url"]) {
      expect(css).toMatch(new RegExp(`\\.marble-knowledge-source__icon--${type}\\s*{[^}]*color: var\\(`));
    }

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Knowledge Panel's header row (Global Knowledge toggle + add button) left/right inset padding matching each source row below it (CLIENT-115 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Previously vertical-only (`padding: 8px 0`), so the row sat flush
    // against the panel's left/right edges even though CLIENT-109 already
    // inset every source row below it by the same 12px.
    expect(css).toMatch(/\.marble-knowledge-panel__header\s*{[^}]*padding: 8px 12px/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Settings page grouped sections (heading + spacing) and the login form real gaps between fields (CLIENT-094 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // CLIENT-228 replaced the below-content section divider with a
    // hairline above each new section's heading (native Obsidian anatomy) --
    // see the dedicated CLIENT-228 test below for the full replacement.
    expect(css).toMatch(/\.marble-settings-section__heading\s*{[^}]*font-weight: 600/);
    expect(css).toMatch(/\.marble-settings-row\s*{[^}]*justify-content: space-between/);

    expect(css).toMatch(/\.marble-login-form\s*{[^}]*gap: 12px/);
    expect(css).toMatch(/\.marble-login-form__field\s*{[^}]*gap: 4px/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // Live-testing report 2026-09-08 ("buttons very narrow, text scattered to
  // the edges, no headers at all, nothing is readable") -- design-subagent-
  // proposed direction: replace the below-content section divider with a
  // hairline above each new section's heading, add per-row hairlines within
  // a section, size controls in readable tiers instead of one flat 240px,
  // style the previously-unstyled help-text notes, and give checkboxes a
  // native accent color in a label-left/control-right layout.
  it("redesigns the Settings page to native Obsidian settings-tab anatomy (CLIENT-228 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Section headers: a hairline above each new section, not below the
    // previous one's last row -- so a heading never reads as attached to
    // the group above it.
    expect(css).toMatch(/\.marble-settings-section \+ \.marble-settings-section\s*{[^}]*border-top: 1px solid var\(--background-modifier-border\);/);
    expect(css).not.toMatch(/\.marble-settings-section\s*{[^}]*border-bottom/);
    expect(css).toMatch(/\.marble-settings-section__heading\s*{[^}]*font-size: var\(--font-ui-medium\);/);

    // Per-row hairlines make a multi-row section scannable as a list.
    expect(css).toMatch(/\.marble-settings-row \+ \.marble-settings-row\s*{[^}]*border-top: 1px solid var\(--background-modifier-border\);/);

    // Controls read in sane, differentiated widths instead of one flat,
    // unreadably-narrow-on-long-values 240px for every field.
    expect(css).toMatch(/\.marble-settings-row__control\s*{[^}]*flex: 0 1 320px;/);
    expect(css).toMatch(/\.marble-settings-row__control\s*{[^}]*min-width: 220px;/);
    expect(css).toMatch(/input\[type="number"\]\.marble-settings-row__control\s*{[^}]*flex: 0 0 88px;/);

    // Help-text notes were entirely unstyled before -- now muted, capped to
    // a readable measure instead of running edge-to-edge.
    expect(css).toMatch(/\.marble-settings-row__note\s*{[^}]*max-width: 60ch;/);
    expect(css).toMatch(/\.marble-settings-row__note\s*{[^}]*color: var\(--text-muted\);/);

    // Checkboxes: label-left/control-right like every other row (via
    // row-reverse, not DOM reordering) with a real accent color instead of
    // an unstyled native checkbox.
    expect(css).toMatch(/\.marble-settings-row--checkbox\s*{[^}]*flex-direction: row-reverse;/);
    expect(css).toMatch(/\.marble-settings-row--checkbox input\[type="checkbox"\]\s*{[^}]*accent-color: var\(--interactive-accent\);/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the review grade menu a 'below' placement modifier and the session summary real panel chrome (CLIENT-095 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // ReviewGradeMenu.tsx's SelectionToolbar placement="below" still gets
    // its own modifier class in the markup (SelectionToolbar.test.tsx
    // asserts its presence/absence) — the CSS-level gap this class used to
    // carry (a `margin-top`) is gone from the stylesheet entirely (CLIENT-
    // 135: the above/below gap is now computed in SelectionToolbar.tsx's
    // own transform instead, since a CSS margin here never affected this
    // element's actual rendered position in the first place — `top`, not
    // `bottom`, drives its placement).
    expect(css).not.toMatch(/\.marble-selection-toolbar--below/);

    // ReviewSummary.tsx's "single, prominent, centered summary panel" —
    // real panel chrome (background/border/radius/shadow), not a bare strip.
    expect(css).toMatch(/\.marble-review-summary\s*{[^}]*background: var\(--background-secondary\)/);
    expect(css).toMatch(/\.marble-review-summary\s*{[^}]*border-radius: 12px/);
    expect(css).toMatch(/\.marble-review-summary__completed-count\s*{[^}]*font-weight: 700/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives Generate/Improve Map, Auto-arrange, and Start/End Review a shared fixed size/shape class (CLIENT-098 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-canvas-action-button\s*{[^}]*box-sizing: border-box/);
    expect(css).toMatch(/\.marble-canvas-action-button\s*{[^}]*width: 168px/);
    expect(css).toMatch(/\.marble-canvas-action-button\s*{[^}]*height: 32px/);
    // A longer label (e.g. "Start Review (12)") truncates instead of
    // growing the box, so every instance stays the same fixed size.
    expect(css).toMatch(/\.marble-canvas-action-button\s*{[^}]*text-overflow: ellipsis/);
  });

  it("gives every SelectionToolbar-shell button (row + submenu) a real base min-width/min-height/font-size (CLIENT-121 acceptance, floor raised by CLIENT-147)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(
      /\.marble-selection-toolbar \.marble-button,\s*\n\.marble-selection-toolbar__submenu \.marble-button\s*{[^}]*min-width: 40px/,
    );
    expect(css).toMatch(
      /\.marble-selection-toolbar \.marble-button,\s*\n\.marble-selection-toolbar__submenu \.marble-button\s*{[^}]*min-height: 40px/,
    );
    expect(css).toMatch(
      /\.marble-selection-toolbar \.marble-button,\s*\n\.marble-selection-toolbar__submenu \.marble-button\s*{[^}]*font-size: 13px/,
    );

    // The deliberately small, circular color-preset swatch and the native
    // color-input swatch never carry `.marble-button`, so this rule must
    // never resize them -- their own explicit 20px box (styles.ts, unchanged)
    // stays the actual rendered size.
    expect(css).toMatch(/\.marble-toolbar-color-preset\s*{[^}]*width: 20px;\s*\n\s*height: 20px/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Selection toolbar shell, its submenu, and the FSRS grade menu's own text buttons a real min/max size (CLIENT-147 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Container floor + cap on the top-level toolbar -- previously this rule
    // declared no min-width/min-height/max-width of its own at all, only
    // auto-sizing to whatever its buttons summed to.
    expect(css).toMatch(/\.marble-selection-toolbar\s*{[^}]*min-width: 160px/);
    expect(css).toMatch(/\.marble-selection-toolbar\s*{[^}]*min-height: 48px/);
    // CLIENT-161: raised 320px -> 400px so the common Card toolbar (Ask AI,
    // Disable Review, Change Color, Delete) fits without forcing its
    // text-labeled buttons to flex-shrink below their own content width (see
    // `.marble-button`'s own CLIENT-161 comment). CLIENT-234 follow-up
    // (2026-09-10, live-testing report): raised again, 400px -> 660px, once
    // dropping `overflow-x: auto` (below) meant a full 8-button Edge toolbar
    // (Ask AI, Change Color, Line Style, Arrow Style, Add/Edit Label, Go to
    // source, Go to target, Delete -- ~640px measured live by summing each
    // button's own rendered width) had nothing left to keep it from visually
    // spilling past this pill's own rounded background/border.
    expect(css).toMatch(/\.marble-selection-toolbar\s*{[^}]*max-width: 660px/);

    // CLIENT-234 (2026-09-10): this rule used to set overflow-x: auto and
    // overflow-y: hidden (Live-testing report 2026-08-31's Edge-toolbar
    // overflow fix), which silently clipped the Change Color submenu
    // (ToolbarSubmenu's own `position: absolute; top: 100%`, rendered
    // *below* this pill's small box) to nothing on every entity type --
    // confirmed live via chrome-devtools that the click handler/React state
    // were fine, only the submenu's paint was clipped away. A same-day
    // follow-up fix (overflow-y: visible, keeping overflow-x: auto) also
    // failed live: the CSS Overflow spec computes `visible` up to `auto` on
    // whichever axis asks for it once the OTHER axis is anything but
    // `visible`, so overflow-y silently became `auto` -- which still clips
    // unscrolled content the same as `hidden` -- and produced an unwanted
    // internal scrollbar the submenu was hidden behind instead of an
    // invisible submenu. `overflow: visible` on both axes (no split, no
    // auto) is the only combination confirmed live to actually let the
    // submenu paint and receive clicks. Regression guard, not a preference.
    expect(css).toMatch(/\.marble-selection-toolbar\s*{[^}]*overflow: visible/);
    expect(css).not.toMatch(/\.marble-selection-toolbar\s*{[^}]*overflow-x: auto/);
    expect(css).not.toMatch(/\.marble-selection-toolbar\s*{[^}]*overflow-y: hidden/);
    expect(css).not.toMatch(/\.marble-selection-toolbar\s*{[^}]*overflow-y: auto/);

    // Same floor + cap on the submenu shell.
    expect(css).toMatch(/\.marble-selection-toolbar__submenu\s*{[^}]*min-width: 160px/);
    expect(css).toMatch(/\.marble-selection-toolbar__submenu\s*{[^}]*min-height: 48px/);
    expect(css).toMatch(/\.marble-selection-toolbar__submenu\s*{[^}]*max-width: 320px/);

    // The FSRS grade menu's own text-labeled buttons get a min-width visibly
    // larger than the shared 40px icon-button floor above.
    expect(css).toMatch(/\.marble-button\.marble-review-grade-menu__button\s*{[^}]*min-width: 64px/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-145 (docs/client/Canvas.md, "Card flip", project-owner decision
  // 2026-07-24): the reveal-on-hover selector now targets `.marble-card-
  // node-frame` (CardNode.tsx's never-remounted outermost element) rather
  // than `.marble-card-node` (now the inner, `key={side}`-remounted card
  // body) — the Handles themselves stayed frame-level siblings of that body
  // so a flip can't disturb them, and this selector has to track them.
  it("hides a card's connection handles at rest, reveals them on card hover, and accent-colors an active/hovered one (CLIENT-087 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // At rest: not visibly rendered.
    expect(css).toMatch(/\.marble-card-node-frame \.react-flow__handle\s*{[^}]*opacity: 0/);

    // Hovering near/over the card reveals its handles (whole-card hover, not
    // just the handle's own tiny hit area) — and an already-active drag
    // (`connectingfrom`) stays revealed too. Live-testing report
    // 2026-09-07: excludes a card actively being edited (`--editing`) --
    // typing rests the pointer over the card, and the reveal read as noise
    // over the text rather than an affordance.
    expect(css).toMatch(
      /\.marble-card-node-frame:not\(\.marble-card-node-frame--editing\):hover \.react-flow__handle,\s*\n\.marble-card-node-frame \.react-flow__handle:hover,\s*\n\.marble-card-node-frame \.react-flow__handle\.connectingfrom\s*{[^}]*opacity: 1/,
    );

    // An active/hovered handle renders in the theme's accent color.
    expect(css).toMatch(
      /\.marble-card-node-frame \.react-flow__handle:hover,\s*\n\.marble-card-node-frame \.react-flow__handle\.connectingfrom\s*{[^}]*background-color: var\(--interactive-accent\)/,
    );
    expect(css).toMatch(/\.marble-card-node-frame \.react-flow__handle\.connectingfrom\s*{[^}]*border-color: var\(--interactive-accent\)/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-230 (docs/client/Canvas.md, "Edges", project-owner decision
  // 2026-09-08, live-testing report): connection points were reported as
  // visible whenever a card is Selected/active, not only on a genuine
  // pointer hover. Distinguishes the two states the report conflated:
  // "selected, no pointer over the card" (handles must stay hidden) from
  // "pointer hovering the card" (handles show) -- the CLIENT-087 test above
  // already pins the exact reveal-rule selector list, so this test instead
  // asserts the negative space directly: no rule anywhere in the stylesheet
  // grants a handle opacity/visibility off a `selected`/`active`-flavored
  // class on its own (without also requiring `:hover` or `.connectingfrom`),
  // which is what would reproduce the reported symptom.
  it("never reveals a card's connection handles from Selected/active state alone -- only real pointer hover or an in-progress drag (CLIENT-230 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Baseline: hidden at rest, unconditionally -- no `selected`/`active`
    // exception carved out of this rule.
    const restRuleMatch = css.match(/\.marble-card-node-frame \.react-flow__handle\s*{([^}]*)}/);
    expect(restRuleMatch).not.toBeNull();
    expect(restRuleMatch![1]).toMatch(/opacity:\s*0/);

    // No selector anywhere in the stylesheet reveals a handle by matching a
    // `selected`/`active` class alone (e.g. `.marble-card-node-frame.
    // selected .react-flow__handle` or `.marble-card-node--selected
    // .react-flow__handle`) -- every selector that sets handle opacity must
    // require the real `:hover` pseudo-class or React Flow's own
    // `.connectingfrom` (an actual in-progress drag), never a bare
    // selection/active class.
    const handleOpacityRules = [...css.matchAll(/([^{}]+\.react-flow__handle[^{}]*)\{([^}]*opacity:\s*1[^}]*)\}/g)];
    expect(handleOpacityRules.length).toBeGreaterThan(0);
    for (const [, selectorList] of handleOpacityRules) {
      for (const selector of selectorList.split(",")) {
        expect(selector).toMatch(/:hover|\.connectingfrom/);
        expect(selector).not.toMatch(/\.selected\b|--selected\b|--active\b/);
      }
    }
  });

  // Live-testing report 2026-09-10 (screenshots): a selected Card/Group/
  // NoteNode's resize handles rendered as @xyflow/react's own unstyled
  // default -- small near-square blue dots with a hard white border, plus a
  // visible blue rectangle outline -- "маленькие синие квадратики как на
  // старом Windows."
  it("restyles NodeResizer's default handle dots and hides its default outline (2026-09-10 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    const handleRuleMatch = css.match(/\.react-flow__resize-control\.handle\s*{([^}]*)}/);
    expect(handleRuleMatch).not.toBeNull();
    expect(handleRuleMatch![1]).toMatch(/border-radius:\s*50%/);
    expect(handleRuleMatch![1]).toMatch(/background-color:\s*var\(--interactive-accent\)/);

    const lineRuleMatch = css.match(/\.react-flow__resize-control\.line\s*{([^}]*)}/);
    expect(lineRuleMatch).not.toBeNull();
    expect(lineRuleMatch![1]).toMatch(/border-width:\s*0\s*!important/);
  });

  // CLIENT-239 (live-testing report 2026-09-10): a selected Card/Group/
  // NoteNode's React Flow node wrapper picked up the browser's own default
  // blue focus ring on plain-click selection -- suppressed for that case,
  // replaced with a real theme-accent ring for genuine keyboard navigation.
  it("suppresses the native focus ring on a plain-click-selected node, replacing it with a theme-accent :focus-visible ring (CLIENT-239 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.react-flow__node:focus:not\(:focus-visible\)\s*{[^}]*outline:\s*none/);
    expect(css).toMatch(/\.react-flow__node:focus-visible\s*{[^}]*outline:\s*2px solid var\(--interactive-accent\)/);
  });

  it("gives the Selection toolbar shell and its submenu more container padding without resizing their buttons (CLIENT-100 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Container padding doubled (4px -> 8px) so button corners sit fully
    // inside the pill's own rounded edge; no rule sizes the buttons
    // themselves, so this is purely extra container breathing room.
    expect(css).toMatch(/\.marble-selection-toolbar\s*{[^}]*padding: 8px/);
    expect(css).toMatch(/\.marble-selection-toolbar__submenu\s*{[^}]*padding: 8px/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Chat/Sources panel shell an explicit z-index above the Selection toolbar's, so a toolbar positioned near a panel never paints over it (CLIENT-151 acceptance, docs/client/Chat.md \"Layout\")", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Comments stripped first, so a number mentioned in prose can't
    // masquerade as a real declared value.
    const rulesOnly = css.replace(/\/\*[\s\S]*?\*\//g, "");

    const panelZIndexMatch = rulesOnly.match(/\.marble-app-layout__panel\s*{[^}]*z-index:\s*(-?\d+)/);
    expect(panelZIndexMatch).not.toBeNull();
    const panelZIndex = Number(panelZIndexMatch![1]);

    const toolbarZIndexMatch = rulesOnly.match(/\.marble-selection-toolbar\s*{[^}]*z-index:\s*(-?\d+)/);
    expect(toolbarZIndexMatch).not.toBeNull();
    const toolbarZIndex = Number(toolbarZIndexMatch![1]);

    expect(panelZIndex).toBeGreaterThan(toolbarZIndex);

    // The panel's z-index is the highest value declared anywhere in the
    // stylesheet's actual rules -- no other floating control (Canvas
    // overlays, submenus, the toolbar itself) may ever paint over either
    // panel.
    const zIndexValues = [...rulesOnly.matchAll(/z-index:\s*(-?\d+)/g)].map((match) => Number(match[1]));
    expect(panelZIndex).toBe(Math.max(...zIndexValues));

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it("gives the Chat/Sources panel shell and the Add Source modal a translucent, backdrop-blurred surface instead of a fully opaque fill (CLIENT-138 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Shared floating-panel shell (Chat panel + Knowledge/Sources panel both
    // render through this one class, AppLayout.tsx).
    expect(css).toMatch(
      /\.marble-app-layout__panel\s*{[^}]*background: color-mix\(in srgb, var\(--background-secondary\) \d+%, transparent\);/,
    );
    expect(css).toMatch(/\.marble-app-layout__panel\s*{[^}]*backdrop-filter: blur\(\d+px\);/);
    expect(css).toMatch(/\.marble-app-layout__panel\s*{[^}]*-webkit-backdrop-filter: blur\(\d+px\);/);
    expect(css).not.toMatch(/\.marble-app-layout__panel\s*{[^}]*background: var\(--background-secondary\);/);

    // Add Source modal host -- one rule covers both the type-picker step and
    // every per-type dialog, since --dialog only overrides width/max-width.
    expect(css).toMatch(
      /\.marble-add-source-modal-host\.modal\s*{[^}]*background: color-mix\(in srgb, var\(--modal-background, var\(--background-primary\)\) \d+%, transparent\);/,
    );
    expect(css).toMatch(/\.marble-add-source-modal-host\.modal\s*{[^}]*backdrop-filter: blur\(\d+px\);/);

    // Collapsed panels stay fully transparent (no leftover glass chrome
    // behind just the toggle button, CLIENT-090) -- untouched by this task.
    expect(css).toMatch(/\.marble-app-layout__panel--collapsed\s*{[^}]*background: transparent;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-135 (docs/client/Canvas.md, "Selection toolbars": "a submenu
  // keeps that same ~15px gap from the button that opened it"). The
  // top-level toolbar's own above/below gap moved into SelectionToolbar.tsx's
  // transform (SelectionToolbar.test.tsx covers that); the submenu keeps its
  // gap as a plain CSS `margin-top` since `top: 100%` (not `bottom`) drives
  // its position, so a same-side margin genuinely offsets it.
  it("gives the toolbar submenu a real ~15px gap from the button that opened it (CLIENT-135 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-selection-toolbar__submenu\s*{[^}]*margin-top: 15px/);
  });

  // CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- project-owner
  // decision 2026-07-25, live testing: a card/group drag or resize didn't
  // visibly move until the mouse was released). CLIENT-146/150's blanket
  // `.react-flow__node` transition, even with a `marble-node-dragging`/
  // `marble-node-resizing` exclusion class, still fought a live drag: the
  // class was driven by React state whose own re-render handed React Flow's
  // controlled `nodes` prop a new reference mid-gesture, resyncing its
  // internal store back to the stale pre-drag position. The fix is to not
  // put a transition on this element at all -- this asserts its absence
  // stays removed, not merely suspended by a class.
  it("never puts a transition on React Flow's own node wrapper (CLIENT-161 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";
    const rulesOnly = css.replace(/\/\*[\s\S]*?\*\//g, "");

    expect(rulesOnly).not.toMatch(/\.react-flow__node\s*{[^}]*transition:/);
    expect(rulesOnly).not.toMatch(/marble-node-dragging|marble-node-resizing/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-214 finding 2 (superseded 2026-09-07 by the input-shell redesign
  // above): the Add Source row's Add button used to stretch to match its
  // field's height -- fine for a short single-line input, but a bizarre
  // full-height vertical bar once the same rule applied to the Plain Text
  // textarea. The button is now naturally sized inside the shell instead.
  it("keeps the Add Source modal's Add button at its own natural size, not stretched to its field's height (supersedes CLIENT-214 finding 2)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).not.toMatch(/\.marble-add-source-modal__(row|input-shell)[^{]*>\s*\.marble-button\s*{[^}]*align-self: stretch;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-214 finding 4: the Settings Provider <select>'s text was clipped
  // at the bottom edge -- the shared row-control padding fought the native
  // <select> height/line-height. CLIENT-228 retired the dedicated
  // padding/height override below in favor of sizing every control
  // (input and select alike) by `height: var(--input-height)` -- see the
  // dedicated CLIENT-228 test for the replacement coverage.
  it("keeps the Settings Provider <select> using Obsidian's native dropdown chrome (CLIENT-214/CLIENT-228 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/select\.marble-settings-row__control\.dropdown\s*{[^}]*background: revert;/);
    expect(css).toMatch(/select\.marble-settings-row__control\.dropdown\s*{[^}]*border: revert;/);
    // Every control -- input and select alike -- is now sized by a single
    // shared height token rather than per-type padding.
    expect(css).toMatch(/\.marble-settings-row__control\s*{[^}]*height: var\(--input-height\);/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-214 finding 5: a plain mouse click left a heavy default focus
  // ring on `.marble-button` (e.g. "+ Add source"), reading as unstyled
  // browser chrome -- suppress it on mouse focus while keeping a real
  // `:focus-visible` indicator for keyboard users.
  it("drops the persistent default focus ring on .marble-button after a mouse click, keeping :focus-visible (CLIENT-214 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    expect(css).toMatch(/\.marble-button:focus:not\(:focus-visible\)\s*{\s*outline: none;/);

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  // CLIENT-223 (live-testing report 2026-09-07: the flip button "could be
  // more polished" -- design-subagent-proposed direction implemented
  // verbatim): the flip button moves off its old flat opaque background onto
  // the same translucent color-mix + backdrop-filter "glass chrome" every
  // other floating control here already uses, gains a hover-lift + icon spin,
  // an active press-down, and a keyboard focus ring -- all purely visual, no
  // position/size/behavior change (covered separately by Canvas.test.tsx).
  it("gives the card flip button the same glass-chrome treatment as the selection toolbars, plus hover/press/focus micro-interactions (CLIENT-223 acceptance)", () => {
    injectMarbleStyles();
    const css = document.getElementById(MARBLE_STYLE_ELEMENT_ID)!.textContent ?? "";

    // Translucent color-mix + backdrop-filter fill, not the old flat
    // `--background-secondary` opaque background.
    expect(css).toMatch(
      /\.marble-card-node__flip-button\s*{[^}]*background: color-mix\(in srgb, var\(--background-secondary\) 70%, transparent\);/,
    );
    expect(css).toMatch(/\.marble-card-node__flip-button\s*{[^}]*backdrop-filter: blur\(8px\);/);

    // Icon spins on hover — a much shorter, springier motion than the
    // card's own 600ms 3D flip, so the two read as distinct animations.
    expect(css).toMatch(/\.marble-card-node__flip-button svg\s*{\s*transition: transform 250ms/);
    expect(css).toMatch(/\.marble-card-node__flip-button:hover svg\s*{\s*transform: rotate\(180deg\);/);

    // Hover also lifts the button itself, a subtle affordance appropriate
    // for a lone floating dot (the grouped toolbar buttons don't get this).
    expect(css).toMatch(/\.marble-card-node__flip-button:hover\s*{[^}]*transform: scale\(1\.06\);/);

    // Press-down feedback and a real keyboard focus ring: a background-
    // colored gap then an accent ring, so it reads as deliberate chrome
    // rather than a flush browser-default outline (accent color reserved
    // for :focus-visible, never a resting-state color, per this
    // stylesheet's existing restraint).
    expect(css).toMatch(/\.marble-card-node__flip-button:active\s*{\s*transform: scale\(0\.9\);/);
    expect(css).toMatch(
      /\.marble-card-node__flip-button:focus-visible\s*{[^}]*box-shadow: 0 0 0 2px var\(--background-primary\), 0 0 0 4px var\(--interactive-accent\)/,
    );

    // Never a hardcoded hex color anywhere in the stylesheet.
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
