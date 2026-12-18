// CLIENT-072: the plugin's first real authored stylesheet, injected once as
// a single `<style>` block scoped under `.marble-app-layout` (docs/client/
// Chat.md, "Layout": Chat and the Knowledge Panel must read as "two
// genuinely separate floating panels ... each with its own rounded-corner
// container"). Every prior task styled components with scattered inline
// `style={{...}}` props (see CardNode.tsx) — fine for per-node dynamic
// values (a card's live color/size), but hover/focus states and a shared
// "floating panel" look across multiple components need real CSS, not
// duplicated inline objects. An injected `<style>` tag (rather than editing
// `styles.css`) is deliberate: esbuild.config.mjs already overwrites
// `styles.css` wholesale from `@xyflow/react`'s own dist stylesheet on every
// build, so anything authored there would be silently clobbered.
//
// Token system (CLIENT-072's task description — reused verbatim by
// CLIENT-073/074 so later design-pass tasks stay visually consistent):
// colors are Obsidian theme CSS variables only (never a hardcoded hex, this
// being a theme-adaptive plugin, not a standalone app); spacing is the 4/8/
// 12/16/24 scale; radius is 12px for outer floating containers, 6px for
// inner controls (matches CardNode's existing 6px card radius); shadow is a
// single restrained value fine to hardcode since it must read correctly in
// both light and dark themes, unlike a fill color. CLIENT-073 adds one more
// token to the same system: line-height 1.5 for chat message text and card
// front/back content (both previously rendered at the browser default,
// ~1.2).
import { KATEX_STYLES } from "./katexStyles.js";
import { FLIP_DURATION_MS } from "./flipConstants.js";

const MARBLE_STYLES = `
/* CLIENT-138 (docs/client/Chat.md, "Layout", project-owner decision
 * 2026-07-23): "Each panel's own container fill is translucent with a
 * backdrop blur (glass, not a solid opaque surface) ... matching the same
 * backdrop-blur treatment already used for the Canvas's selection toolbars
 * and card flip label strip." Same \`color-mix\` + \`backdrop-filter\`
 * mechanism as \`.marble-selection-toolbar\` below, just weighted more
 * opaque (85% vs. that pill's 70%) since this surface holds sustained
 * reading content (chat messages, source rows) rather than a few icon
 * buttons -- still the same \`--background-secondary\` token as before, only
 * partially transparent, never an invented tint. */
/* CLIENT-151 (docs/client/Chat.md, "Layout", project-owner decision
 * 2026-07-24: "Both panels render above every Canvas-level floating
 * control, including a selected object's own toolbar ... a toolbar that
 * happens to be positioned near a panel's on-screen location must never
 * paint over it"). \`z-index: 1100\` -- the highest value this stylesheet
 * defines anywhere, above \`.marble-selection-toolbar\`'s own 1000 (see
 * that rule's own comment below, corrected accordingly) -- since this
 * panel and the toolbar portal are both plain-positioned siblings under
 * \`.marble-app-layout\` with no intervening stacking context, an explicit
 * z-index here is what actually decides paint order between them (the
 * toolbar's own comment previously assumed "ancestors set no z-index of
 * their own" made it win by default, which is exactly the bug this fixes). */
.marble-app-layout__panel {
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--background-secondary) 85%, transparent);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  border: 1px solid var(--background-modifier-border);
  border-radius: 12px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15);
  color: var(--text-normal);
  overflow: hidden;
  z-index: 1100;
}

/* CLIENT-090 (docs/client/Chat.md, "Layout"): collapsed must shrink to
 * nothing but its own toggle button -- no leftover panel chrome, background,
 * or reserved space behind it. AppLayout.tsx also drops the title row
 * entirely while collapsed (PanelHeader), so this only needs to neutralize
 * the outer shell's own visual footprint; the class stays on the container
 * (rather than swapping .marble-app-layout__panel off outright) so
 * structural tests/selectors that key off "is this a floating panel
 * container" still find it.
 * CLIENT-221 follow-up (live-testing report 2026-09-08: prior fix below
 * -- shared 32x32 toggle box -- did not actually kill the jump): the
 * collapsed container previously dropped its border entirely
 * (\`border: none\`), while the expanded container keeps the base panel's
 * own 1px border. That 1px is real box-model space the base \`.marble-
 * app-layout__panel\` rule always reserves via \`border: 1px solid ...\` --
 * removing it here (rather than just hiding it) shifted the collapsed
 * toggle 1px closer to the container's own top-right corner than the
 * expanded toggle sits, adding to the jump this task exists to kill.
 * \`border-color: transparent\` keeps the base rule's 1px width (so both
 * states reserve identical space) while staying fully invisible, same as
 * before. */
.marble-app-layout__panel--collapsed {
  background: transparent;
  border-color: transparent;
  border-radius: 0;
  box-shadow: none;
}

/* CLIENT-099: a fixed 32px square (AppLayout.tsx's TOGGLE_SIZE) rather than
 * sizing to the glyph + base .marble-app-layout__panel-toggle padding --
 * AppLayout computes the Chat panel's "right" offset from this exact number
 * so it sits flush beside a collapsed Sources toggle with no gap-math drift
 * between CSS and JS. CLIENT-221: the base \`.marble-app-layout__panel-toggle\`
 * rule below now owns that 32x32 sizing itself (shared with the expanded
 * state, to kill the collapse/expand "jump") -- this modifier only adds the
 * standalone floating-button chrome (border/background/shadow) the collapsed
 * toggle needs that the expanded one, sitting inside the header row, doesn't. */
.marble-app-layout__panel-toggle--collapsed {
  border: 1px solid var(--background-modifier-border);
  background: var(--background-secondary);
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.15);
}

/* CLIENT-221 follow-up (live-testing report 2026-09-08): the prior fix
 * moved the title's own vertical padding (8px top + 8px bottom) onto
 * \`.marble-app-layout__panel-title\` below but left the row's own height
 * unconstrained -- as a flex row with \`align-items: center\`, its actual
 * height grows to fit its tallest child, which was the title (padding +
 * line-height, comfortably taller than the toggle's fixed 32px), not the
 * toggle. That left the toggle vertically centered a few px *below* the
 * row's top edge, while the collapsed toggle (no header at all) sits
 * flush at 0 -- the exact "small downward jump" still being reported.
 * Pinning \`height\` to the same TOGGLE_SIZE (32px, AppLayout.tsx) the
 * toggle itself uses makes the toggle -- now the row's tallest item -- the
 * one that defines the row's height, so it renders flush at the row's top
 * edge with zero centering offset, matching the collapsed state exactly. */
.marble-app-layout__panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0;
  height: 32px;
}

.marble-app-layout__panel-header--expanded {
  border-bottom: 1px solid var(--background-modifier-border);
}

/* CLIENT-221 follow-up: vertical padding removed (was \`8px 0 8px 12px\`) --
 * it was what forced the header row taller than the 32px toggle, per the
 * header rule's own comment above. The title is still vertically centered
 * inside the now-32px-tall row via the header's \`align-items: center\`, so
 * it keeps reading with the same breathing room visually; only the left
 * inset (12px) needs to stay explicit here. */
.marble-app-layout__panel-title {
  font-weight: 600;
  color: var(--text-normal);
  padding: 0 0 0 12px;
}

/* CLIENT-221 (live-testing report 2026-09-07, project-owner observation:
 * toggling a panel between collapsed/expanded read as a small downward
 * "jump" of the toggle button itself). Root cause: the collapsed toggle
 * (below, \`--collapsed\`) rendered as a standalone 32x32 box flush against
 * the panel container's own edges, while the expanded toggle rendered as a
 * plain inline-flex item inside the header row's own padding, at a smaller,
 * unfixed size -- two different boxes at two different offsets from the
 * panel's shared \`top\`/\`right\` anchor (AppLayout.tsx never moves the panel
 * container itself between states, only its content). Giving both states
 * the exact same 32x32 box (TOGGLE_SIZE) here, with zero padding/margin of
 * its own, was meant to make the toggle sit at that same flush top-right
 * corner regardless of state.
 * CLIENT-221 follow-up (live-testing report 2026-09-08: still jumping):
 * that first pass fixed the button's own box but missed two remaining
 * sources of the same few-px offset it was trying to kill -- the header
 * row's height still floated to the title's (taller) content instead of
 * the toggle's 32px, and the collapsed container's \`border: none\` (vs.
 * the expanded container's real 1px border) shifted the two states' toggle
 * positions by that same 1px. Both fixed at the source above/below (header
 * height pinned to 32px, collapsed border kept at the same 1px width via
 * \`border-color: transparent\`) rather than here -- this rule's own box
 * was already correct. */
.marble-app-layout__panel-toggle {
  box-sizing: border-box;
  width: 32px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: transparent;
  border: none;
  border-radius: 6px;
  color: var(--text-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.marble-app-layout__panel-toggle:hover {
  background: var(--background-modifier-border);
  color: var(--text-normal);
}

/* CLIENT-144 (docs/client/Chat.md, "Layout"): one chevron glyph
 * (PanelToggleChevronIcon, drawn pointing right) covers both toggle states
 * by rotating -- collapsed points left ("open this panel", which grows
 * leftward off the view's right edge), expanded points right ("collapse
 * this panel", back toward the edge it came from) -- so the icon itself
 * visually communicates which way the panel will move. */
.marble-app-layout__panel-toggle-icon {
  display: inline-flex;
  transition: transform 120ms ease;
}

.marble-app-layout__panel-toggle-icon--collapsed {
  transform: rotate(180deg);
}

.marble-app-layout__panel-toggle-icon--expanded {
  transform: rotate(0deg);
}

/* CLIENT-071: React Flow's own default edge-selected stroke (a hardcoded
 * near-black gray, from @xyflow/react's style.css, which esbuild.config.mjs
 * copies wholesale into styles.css) assumes a light page background. Canvas.tsx
 * never sets React Flow's \`colorMode\` prop, so it always resolves that
 * default's "light" variant even under Obsidian's dark theme — where a near-
 * black stroke nearly disappears against Obsidian's own dark pane background
 * (shown through \`<Background />\`'s transparent fill), making a selected
 * edge read as *less* visible than an unselected one (default unselected
 * stroke is a light gray, which still reads fine on dark). This overrides
 * both selectors with the same Obsidian-theme-aware treatment CardNode.tsx
 * already uses for a selected Card's border: \`--interactive-accent\` plus a
 * thicker stroke, so the difference is unmistakable in either theme. The
 * extra \`.react-flow\` ancestor selector (vs. @xyflow/react's own 3-class
 * selector) is deliberate — matching specificity would leave the winner
 * decided by DOM order between this injected \`<style>\` tag and the
 * separately-loaded styles.css, which this rule must always win regardless
 * of load order. */
.react-flow .react-flow__edge.selected .react-flow__edge-path,
.react-flow .react-flow__edge.selectable:focus .react-flow__edge-path,
.react-flow .react-flow__edge.selectable:focus-visible .react-flow__edge-path {
  stroke: var(--interactive-accent);
  stroke-width: 2.5px;
}

/* CLIENT-073: shared button treatment for every control the task lists
 * (chat Send, Ask AI, Auto-arrange, Generate/Improve Map, Clear
 * Conversation, Start/End Review, Knowledge Panel's +/remove/login/logout)
 * -- each previously a bare unstyled browser <button> with no shared visual
 * language. A single "marble-button" class (added alongside each control's
 * own existing per-component class, same layering as MARBLE_STYLES'
 * panel-toggle above) rather than per-selector duplication keeps every one
 * of them in lockstep with this one rule. "--primary" marks the call-to-
 * action in each area (Send, Ask AI, Generate/Improve Map, Start Review);
 * "--destructive" marks the ones the token system explicitly calls out
 * ("Delete, Remove, End Session"). No fill color on either modifier --
 * accent/error border+text only, matching the restrained "classic,
 * minimalist, light" direction and sidestepping the need for an on-accent
 * text color the token system doesn't define. */
/* CLIENT-160 (docs/client/Canvas.md, "Selection toolbars": Enable/Disable
 * Review's own label "carries a real horizontal inset from the button's own
 * edge" -- project-owner decision 2026-07-24: live testing found its text
 * pressed right up against the button's border with essentially no breathing
 * room). Horizontal padding 12px -> 16px on the shared base rule so every
 * text-labeled \`.marble-button\` (Enable/Disable Review, Front/Back, the FSRS
 * grade buttons) gets the wider inset, not just this one consumer. */
.marble-button {
  padding: 4px 16px;
  border: 1px solid var(--background-modifier-border);
  border-radius: 6px;
  background: var(--background-secondary);
  color: var(--text-normal);
  font: inherit;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease, opacity 120ms ease;
}

.marble-button:hover:not(:disabled) {
  background: var(--background-modifier-border);
}

.marble-button:active:not(:disabled) {
  border-color: var(--interactive-accent);
}

.marble-button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* CLIENT-214: the browser's own default focus ring persisted on
 * \`.marble-button\` after a plain mouse click (e.g. "+ Add source"), reading
 * as unstyled browser chrome since nothing here ever defined a deliberate
 * focus style of its own. \`:focus-visible\` is the browser's own signal for
 * "this focus came from keyboard/programmatic navigation, not a pointer
 * click" -- suppressing the outline only when it's *not* focus-visible keeps
 * the default ring exactly where it's actually useful (Tab navigation) while
 * dropping it after a click. */
.marble-button:focus:not(:focus-visible) {
  outline: none;
}

/* CLIENT-239 (live-testing report 2026-09-10, screenshots: "маленькие синие
 * квадратики как на старом Windows" -- the same native-chrome-leak family as
 * CLIENT-214 just above, on a different element this time). Root-caused via
 * canvas-parity review: @xyflow/react's node wrappers (\`.react-flow__node\`)
 * default to \`nodesFocusable: true\` and the library programmatically
 * focuses a node's own wrapper on selection -- Marble never set
 * \`nodesFocusable={false}\` (selection still needs to work, so that's not
 * the fix) nor ever styled a focus state for these wrappers, so the
 * browser's own default blue focus ring rendered on every selected Card/
 * Group/NoteNode. Same \`:focus:not(:focus-visible)\` split as CLIENT-214:
 * suppress the plain-click case (selection via pointer, not keyboard nav),
 * keep a real, theme-accent focus-visible ring for genuine keyboard
 * navigation so it isn't silently lost. */
.react-flow__node:focus:not(:focus-visible) {
  outline: none;
}

.react-flow__node:focus-visible {
  outline: 2px solid var(--interactive-accent);
  outline-offset: 2px;
}

.marble-button--primary {
  border-color: var(--interactive-accent);
  color: var(--interactive-accent);
}

.marble-button--primary:hover:not(:disabled) {
  border-color: var(--interactive-accent-hover);
  background: var(--background-modifier-border);
}

.marble-button--destructive {
  color: var(--text-error);
}

.marble-button--destructive:hover:not(:disabled) {
  border-color: var(--text-error);
  background: var(--background-modifier-border);
}

/* CLIENT-098 (docs/client/Canvas.md, "Generating the map"): Generate/Improve
 * Map, Auto-arrange, and Start/End Review are "the same kind of fixed-
 * position Canvas-level action button" and must "share one consistent size/
 * shape" -- each was previously a plain .marble-button that shrank/grew to
 * fit its own label ("Generate Map" vs "Auto-arrange" vs "Start Review (3)"
 * vs "Nothing due" vs "End Session"), so the three read as different sizes
 * even though .marble-button already gives them the same padding/border/
 * font. A fixed box (box-sizing: border-box, so .marble-button's own
 * padding/border don't add on top of it) plus ellipsis overflow (a label
 * like "Start Review (12)" can outgrow the box; truncating rather than
 * growing the box is what keeps every instance the same size regardless of
 * its own label's length) makes "same size/shape" true structurally, not
 * just coincidentally similar label lengths. */
.marble-canvas-action-button {
  box-sizing: border-box;
  width: 168px;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Composer (docs/client/Chat.md, "Composer": "a generously sized field (not a
 * bare single-line default), with a real inset padding"). CLIENT-142's own
 * 2026-07-23 "no dedicated send button" decision is reversed by CLIENT-226's
 * reference-screenshot pass below (\`.marble-composer__send\`) -- Enter-to-
 * send stays alongside it unchanged. */
.marble-composer {
  position: relative;
  padding: 8px;
}

/* CLIENT-226 (docs/client/Chat.md, "Composer"; project-owner reference
 * screenshot 2026-09-10: a tall input on top, a control row pinned to the
 * bottom carrying Model/Effort + Send -- superseding this rule's own
 * earlier no-reference, "header row above the textarea" pass). Mirrors the
 * same shell pattern already built for the Add Source modal field
 * (\`.marble-add-source-modal__input-shell\`) -- \`.marble-composer__shell\`
 * owns the border/background/radius that used to live directly on
 * \`.marble-composer__input\` (CLIENT-133/CLIENT-148 below), with the
 * control row (\`.marble-composer__footer\`) now nested *below* the textarea
 * instead of above it. */
.marble-composer__shell {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 12px;
  border: 1px solid var(--background-modifier-border);
  border-radius: 16px;
  background: color-mix(in srgb, var(--background-modifier-form-field) 35%, var(--background-secondary) 65%);
  box-sizing: border-box;
}

/* Claude's own composer has "no loud accent ring... border stays subtle, at
 * most a slight border-strengthen on focus" (design-subagent research) --
 * \`--background-modifier-border-focus\` reads as that quiet strengthen,
 * unlike the accent-colored ring the field used to draw on its own before
 * the shell existed (still available below, just no longer used here). */
.marble-composer__shell:focus-within {
  border-color: var(--background-modifier-border-focus);
}

/* CLIENT-226: the bottom control row (renamed from \`__header\` now that it
 * sits below the textarea, not above it) -- Model/Effort on the left,
 * Send pinned to the far right, matching the reference's own left-utility/
 * right-primary-action split. Rendered unconditionally (unlike the old
 * header, which only mounted when a selector existed) since Send always
 * needs somewhere to live even for a provider with no Model/Effort options
 * at all (e.g. a CLI-agent provider). */
.marble-composer__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.marble-composer__footer-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

/* Small, quiet selectors nested in the shell (Chat.md, "Model & effort
 * selection": "two small selectors") rather than full-size dropdowns, per
 * the same Claude-composer research ("small text (~12-13px)"). Only
 * \`height\`/\`font-size\` are touched, never the \`background\`/\`border\`
 * shorthands \`.dropdown\`'s own chevron background-image depends on
 * (CLIENT-228's own comment on \`select.marble-settings-row__control.dropdown\`
 * flags the same shorthand-wipes-background-image risk). */
.marble-composer__model-select,
.marble-composer__effort-select {
  height: 24px;
  font-size: 0.85em;
}

/* CLIENT-226: the reintroduced Send button -- a small circular
 * accent-filled control (matching the reference's own solid, colored
 * circular button), never larger than the control row it lives in. Disabled
 * state (empty draft, or already sending) drops to a muted fill rather than
 * disappearing entirely, so its position never shifts as the draft is typed.
 * Live-testing report 2026-09-10: with no Model/Effort selector to show
 * (e.g. a CLI-agent provider, whose \`models\` list is empty), Send is
 * \`.marble-composer__footer\`'s *only* child -- \`justify-content:
 * space-between\` on a single flex item puts all the extra space *after* it,
 * pinning it to the left instead of the right. \`margin-left: auto\` fixes
 * this unconditionally (it also still resolves correctly when
 * \`.marble-composer__footer-controls\` *is* present alongside it). */
.marble-composer__send {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  margin-left: auto;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: var(--interactive-accent);
  color: var(--text-on-accent);
  cursor: pointer;
  transition: background 150ms ease, transform 150ms ease;
}

.marble-composer__send:hover:not(:disabled) {
  background: var(--interactive-accent-hover);
}

.marble-composer__send:active:not(:disabled) {
  transform: scale(0.92);
}

.marble-composer__send:disabled {
  background: var(--background-modifier-border);
  color: var(--text-faint);
  cursor: default;
}

/* CLIENT-133 (docs/client/Chat.md, "Composer"): the input's own background
 * "reads as a calm, low-contrast surface relative to the panel behind it
 * (blended toward the panel's own background rather than a stark,
 * high-contrast fill)" -- the previous flat \`--background-modifier-form-
 * field\` read as a stark full-contrast fill against the Chat panel's own
 * \`--background-secondary\` (\`.marble-app-layout__panel\`, above). Blending
 * the two via \`color-mix\` (same mechanism already used elsewhere in this
 * file, e.g. \`.marble-add-source-modal\`'s scrim) keeps it a theme-derived
 * surface color -- still form-field at its core, just weighted mostly
 * toward the panel's own background -- rather than inventing a new hex.
 * CLIENT-226 moved this background onto \`.marble-composer__shell\` above;
 * the field itself is now borderless/transparent, same "field reads as part
 * of the same surface as its shell" treatment as the Add Source modal's own
 * shell. */
/* CLIENT-148 (docs/client/Chat.md, "Composer"): min-height raised 72px ->
 * 100px (~40% taller, project-owner decision 2026-07-24) -- the field still
 * read as too short/cramped; 100px keeps at least a couple of lines of
 * typed text visible before the field needs to scroll internally.
 * Unaffected by CLIENT-226's shell move -- still the field's own rule. */
.marble-composer__input {
  display: block;
  width: 100%;
  box-sizing: border-box;
  min-height: 100px;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--text-normal);
  font: inherit;
  resize: none;
}

/* Obsidian's own base textarea \`:focus\` paints its own
 * \`box-shadow\`/outline (same issue \`.marble-add-source-modal__field:focus\`'s
 * own comment documents) -- cleared here so only the shell's own
 * \`:focus-within\` border shows, one unified ring instead of two mismatched
 * ones nested inside each other. */
.marble-composer__input:focus {
  outline: none;
  box-shadow: none;
}

/* Live-testing report 2026-09-10: Obsidian's own base textarea styling
 * paints a \`background-color\` on \`:hover\` (the same class of native-chrome
 * leak this file has hit before, e.g. \`:invalid\`'s validation highlight on
 * the Add Source field) -- the field visibly read as a *different* color
 * than the rest of the shell the moment the pointer moved over it, even
 * though the base rule above already sets \`background: transparent\`. That
 * base rule alone isn't enough to win against a \`:hover\`-specific native
 * rule; repeating it explicitly here is. */
.marble-composer__input:hover {
  background: transparent;
}

/* Knowledge Panel row layout (docs/client/Chat.md, "Managing sources"): the
 * +/Log in/Log out buttons and each source's Enabled checkbox + Remove
 * button previously had no declared layout at all (bare UA inline/block
 * flow), the same "no shared visual language" problem the task calls out
 * for buttons generally -- a real flex row with token-scale gaps keeps them
 * from reading as crammed-together inline content. */
/* CLIENT-115: the header row (Global Knowledge toggle) only had vertical
 * padding, so it sat flush against the panel's left/right edges even
 * though CLIENT-109 already gave every *source* row (below) a 12px
 * horizontal inset -- matching that same 12px here keeps the Global
 * Knowledge row visually aligned with the source rows underneath it,
 * rather than the two reading as two different left edges. */
.marble-knowledge-panel__header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
}

/* CLIENT-141 (docs/client/Chat.md, "Adding a source"): "+ Add source" moves
 * out of the header row above (it used to share that flex row with the
 * Global Knowledge toggle) to its own full-width row pinned above both the
 * toggle and the source list -- the same 12px horizontal inset as the
 * header/source rows below it keeps its edges aligned with them rather than
 * reading as a different width. */
.marble-knowledge-panel__add-row {
  padding: 8px 12px;
}

/* Live-testing report 2026-09-07: Obsidian's own base \`button\` rule is
 * \`display: inline-flex; align-items: center; justify-content: center\`,
 * which is what centers a native button's label by default -- overriding
 * that with \`display: block\` (needed for \`width: 100%\`) silently threw
 * away the flex centering too, leaving the label sitting off-center inside
 * the button's still-\`var(--input-height)\`-tall box (the label read as
 * stuck toward the bottom). \`display: flex\` keeps the full-width block
 * layout while restoring the same centering Obsidian's own buttons get. */
.marble-knowledge-panel__add {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  box-sizing: border-box;
  text-align: center;
}

/* Live-testing report 2026-09-07: this <ul> never had a rule of its own, so
 * the browser's default list-item padding (\`padding-inline-start: 40px\`,
 * meant to make room for a bullet marker) was still silently indenting
 * every row -- shrinking each row's available width by 40px in a panel only
 * ~220px wide is not a subtle gap, it read as the whole title/checkbox/
 * remove-button cluster sitting oddly off-center with dead space to its
 * left. \`.marble-knowledge-source\` already sets \`display: flex\` (removing
 * the bullet itself), so this was pure unused indent space with no marker
 * to justify it. */
.marble-knowledge-panel__sources {
  margin: 0;
  padding: 0;
  list-style: none;
}

/* CLIENT-109: "each row in the ... already-added source list currently has
 * no spacing at all" -- CLIENT-073 gave the row a vertical rhythm (\`padding:
 * 4px 0\`) but never an inset from the panel's own left/right edge, so rows
 * still read flush against the container. Adding left/right padding here
 * (rather than on \`.marble-knowledge-panel__sources\`) keeps the inset
 * per-row, matching how each row is the actual visual "card" the user reads
 * as one unit. */
/* CLIENT-222 (live-testing report 2026-09-07, project-owner reference
 * screenshot): the reference's file-manager-style list reads as noticeably
 * more generously spaced per row than Marble's own -- CLIENT-109's \`4px 0\`
 * vertical padding was tuned only to give rows *some* rhythm at all, not to
 * match a file-manager's actual row height. Doubling it (still additive on
 * top of CLIENT-109/115's insets, not replacing them) is the same "generous,
 * consistent" spacing the reference shows without re-litigating the
 * already-fixed left/right inset this task's acceptance explicitly leaves
 * alone. */
.marble-knowledge-source {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
}

/* CLIENT-222: the small file-type icon badge ahead of each row's title
 * (docs/client/Chat.md's "Adding a source" source-type list --
 * \`icons.tsx\`'s \`sourceTypeIcon\`). \`flex-shrink: 0\` keeps it from being
 * squeezed by a long title the same way the checkbox/remove controls
 * already are (\`.marble-knowledge-source__title\`'s own \`min-width: 0\`
 * below is what actually does the shrinking). Each \`--<type>\` modifier
 * colors the icon via \`currentColor\` using Obsidian's own theme-safe
 * category color variables (the same ones Obsidian's tag pills/callouts
 * use), so the badge stays readable and on-theme in both light and dark
 * rather than a hardcoded hex clashing with either. */
.marble-knowledge-source__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 14px;
  height: 14px;
}

.marble-knowledge-source__icon--text {
  color: var(--text-muted);
}

.marble-knowledge-source__icon--markdown {
  color: var(--color-blue, var(--interactive-accent));
}

.marble-knowledge-source__icon--url {
  color: var(--color-green, var(--interactive-accent));
}

/* CLIENT-109: the source title is the one child that should absorb all
 * available shrinking -- \`min-width: 0\` overrides a flex item's default
 * \`min-width: auto\` (which otherwise refuses to shrink below its own
 * content's natural width, defeating \`text-overflow: ellipsis\` entirely in
 * a flex row); \`flex: 1 1 auto\` lets it claim the row's remaining space so
 * the checkbox/remove controls keep their own natural size instead of being
 * squeezed by a long title. */
.marble-knowledge-source__title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Live-testing report 2026-09-07: this button used the shared
 * \`.marble-button\`'s text-label padding (\`4px 16px\`) around a single "x"
 * glyph, now an icon (CloseIcon) -- a square, icon-sized box reads as an
 * icon button rather than a stretched text button with one lonely
 * character floating inside oversized horizontal padding. */
.marble-knowledge-source__remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
}

.marble-knowledge-source input[type="checkbox"],
.marble-knowledge-panel__global-toggle input[type="checkbox"] {
  accent-color: var(--interactive-accent);
}

/* Live-testing report 2026-09-07: this <label> had no layout rule of its
 * own, so it fell back to the browser's default inline label layout -- the
 * checkbox's default vertical-align (baseline) doesn't match the text's own
 * baseline, reading as "checkbox and text not on the same line". Matches
 * \`.marble-knowledge-panel__header\`'s own flex/align-items/gap treatment. */
.marble-knowledge-panel__global-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
}

/* Live-testing report 2026-09-07: Context Pills (docs/client/Chat.md,
 * "Context Pills": example render "[TCP Card ×]   [Networking Group ×]")
 * had no CSS at all -- the container rendered flush against the message
 * list above it with zero gap, and each pill rendered as bare unstyled
 * text next to a bare "x" button rather than the documented pill/chip
 * shape. \`flex-wrap\` lets multiple pills reflow onto more than one line
 * (the doc: "Multiple pills can be active at once") instead of overflowing
 * the panel's fixed width in one row. */
.marble-context-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 8px 12px 0;
}

.marble-context-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 6px 4px 10px;
  border-radius: 999px;
  background: var(--background-modifier-border);
  color: var(--text-normal);
  font-size: var(--font-ui-smaller);
  line-height: 1.4;
}

.marble-context-pill__remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  font-size: 12px;
  line-height: 1;
}

.marble-context-pill__remove:hover {
  background: var(--background-modifier-border-hover);
  color: var(--text-normal);
}

/* CLIENT-128 (docs/client/Chat.md, "Adding a source" / docs/client/Client.md,
 * "Login / logout") lightened Obsidian's own built-in \`.modal-bg\` for the
 * Add Source and Login/Register modals, on the theory its default dimming
 * read as too heavy. CLIENT-171 (project-owner decision 2026-08-02, live
 * testing) reverses that call entirely, for every large popup (Add Source,
 * Login/Register alike): "when a big popup appears ... the background
 * should dim and blur slightly." Obsidian's own default \`.modal-bg\` uses a
 * theme-derived background color (\`--modal-background\`-family, resolved
 * through Obsidian's own dark/light variables) that turned out to read as
 * *barely visible* against Obsidian's own dark theme specifically -- a dark-
 * navy-ish overlay at partial opacity over an already-dark-navy canvas is a
 * near-imperceptible tint (confirmed live: computed \`rgba(24, 24, 37, 0.4)\`
 * at 0.85 opacity, indistinguishable from the unmodified canvas in a live
 * screenshot). A flat, theme-invariant black (rather than a theme variable)
 * is deliberate here, not an inconsistency with this file's usual "always
 * use an Obsidian token" rule elsewhere -- a dimming scrim's entire job is
 * to read as unambiguously darker regardless of which theme is active, the
 * one case where a fixed color is more correct than an adaptive one.
 * \`backdrop-filter: blur\` (8px, matching the selection toolbar's own medium
 * blur tier, CLIENT-085) is new: Obsidian's own default modal-bg never
 * blurred the canvas behind it at all. The child-combinator selector's
 * specificity already beats Obsidian's own bare \`.modal-bg\` rule, so no
 * \`!important\` is needed. */
.marble-modal-scrim > .modal-bg {
  opacity: 1;
  background-color: rgba(0, 0, 0, 0.55);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
}

/* CLIENT-074: Add Source modal (AddSourceModal.tsx mounts AddSourceForm.tsx
 * into contentEl with no wrapper styling of its own, so the modal shell here
 * is AddSourceForm's own top-level .marble-add-source-modal div) --
 * docs/client/Chat.md, "Adding a source": the URL/Plain Text fields must be
 * "generously sized ... noticeably larger than a bare default input/
 * textarea". A standard single-line field (e.g. .marble-composer__input
 * above) totals roughly 36px tall (8px+8px padding + ~1 text line + border);
 * "--text-entry" below is 54px, ~1.5x that, per the token system's own
 * spec for this task. The textarea gets both a taller min-height and an
 * explicit min-width so it reads as larger in both dimensions, not just
 * height. */
/* CLIENT-093: "the add-source type-selection modal is sized roughly 50%
 * larger than its current default" -- targets modalEl itself (added via
 * this.modalEl.addClass(...) in AddSourceModal.tsx, since .modal sits
 * outside AddSourceForm's own .marble-add-source-modal content div and has
 * no React-visible props of its own). Scales the active theme's own modal
 * size variables rather than a hardcoded pixel value, so it stays 50%
 * larger than this modal's default under any theme, not just Obsidian's own
 * (var()'s fallback documents Obsidian's published defaults for themes that
 * never set these).
 * CLIENT-107: the project owner reported the CLIENT-093 result is now too
 * *wide* specifically (not too small) -- narrow it by ~30% while leaving
 * height untouched. Width/max-width got an extra factor of 0.7 on top of
 * CLIENT-093's factor of 1.5 (net 1.05 at the time).
 * CLIENT-129: docs/client/Chat.md's "Adding a source" now reads "[the
 * type-picker step] is modestly narrower than a bare default modal" --
 * CLIENT-107's net 1.05 left it *wider* than bare default, not narrower, so
 * this supersedes that factor rather than building on it. 0.85 (~15%
 * narrower than the bare --modal-width/--modal-max-width variables) reads
 * as "modest" in contrast to the dedicated-dialog rule below, which cuts a
 * deliberately dramatic 40-50%. max-height keeps CLIENT-093's untouched
 * factor of 1.5 -- CLIENT-129's acceptance is width-only, and height isn't
 * mentioned anywhere in the current doc paragraph, so it's left alone per
 * "one task per cycle." */
/* CLIENT-138 (docs/client/Chat.md, "Adding a source", project-owner decision
 * 2026-07-23): "the modal's own surface -- both the type-picker step and
 * each per-type dialog -- is translucent with a backdrop blur rather than a
 * fully opaque fill ... the dimming scrim still darkens the Canvas behind
 * it, but the modal itself is glass, not solid." This targets \`modalEl\`
 * itself (same element CLIENT-093's sizing rule above already targets), not
 * \`.marble-add-source-modal\` (AddSourceForm's inner content div, which has
 * never carried its own background) -- Obsidian's base \`.modal\` rule is
 * what paints the opaque surface being replaced here, via \`--modal-
 * background\` (falling back to \`--background-primary\`, its documented
 * default). The \`--dialog\` step-specific width rule below shares this same
 * base selector's specificity, so it never needs to repeat this background/
 * blur -- both the type-picker and every per-type dialog stay covered by
 * this one rule regardless of which step is active. */
.marble-add-source-modal-host.modal {
  width: calc(var(--modal-width, 65vw) * 0.85);
  max-width: calc(var(--modal-max-width, 790px) * 0.85);
  max-height: min(calc(var(--modal-max-height, 85vh) * 1.5), 90vh);
  background: color-mix(in srgb, var(--modal-background, var(--background-primary)) 85%, transparent);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
}

/* CLIENT-130: docs/client/Chat.md, "Adding a source" -- once a type is
 * picked, "that type's own dedicated dialog ... is narrower still: cut its
 * width by roughly 40-50% from a bare default modal's width" (height stays
 * set by content, so max-height is deliberately left out of this rule and
 * keeps inheriting the base rule's untouched formula above). AddSourceModal.tsx
 * toggles --dialog on modalEl (via AddSourceForm.tsx's onDialogStepChange)
 * whenever step leaves the type-chooser -- this rule's extra class makes it
 * more specific than the base rule above, so only width/max-width are
 * overridden. Net factor 0.55 against the bare --modal-width/--modal-max-width
 * variables reads as ~45% narrower than a bare default modal (the doc's own
 * framing) and, since the base rule's 1.05 was itself only ~5% over bare
 * default, also lands within the 40-50%-narrower-than-today's-shared-width
 * band the task's acceptance measures against -- both framings are satisfied
 * by the same single factor. */
.marble-add-source-modal-host.modal.marble-add-source-modal-host--dialog {
  width: calc(var(--modal-width, 65vw) * 0.55);
  max-width: calc(var(--modal-max-width, 790px) * 0.55);
}

/* CLIENT-132: Obsidian's own default corner close button (rendered by the
 * base \`Modal\` class itself, outside React's tree) would otherwise sit
 * alongside \`.marble-add-source-modal__close\` above as a second, redundant
 * "x" -- this modal renders its own so the same control can also step back
 * to the type-picker instead of always closing outright. CLIENT-214's first
 * attempt only hid \`.modal-close-button\`; live testing on Obsidian 1.13.7
 * found the real element is \`.modal-header-button.mod-raised.clickable-icon\`
 * (an SVG-icon \`<div>\`), so this rule (and \`AddSourceModal.tsx\`'s own
 * \`onOpen()\` fallback that removes the node outright) now covers both class
 * shapes rather than guessing which one a given Obsidian release uses. */
.marble-add-source-modal-host .modal-close-button,
.marble-add-source-modal-host .modal-header-button.mod-raised.clickable-icon {
  display: none;
}

.marble-add-source-modal {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px;
}

/* CLIENT-107 (docs/client/Chat.md, "Adding a source": "Its title ... is
 * horizontally centered, not left-aligned"). Shared by the type-chooser
 * step's "Add source" heading and each dedicated dialog's own heading. */
.marble-add-source-modal__title {
  margin: 0;
  text-align: center;
}

.marble-add-source-modal__count {
  margin: 0;
  font-size: 0.85em;
  color: var(--text-muted);
  text-align: center;
}

/* CLIENT-107: "large buttons in a centered row" replaces CLIENT-074's
 * vertical radio-button list -- a wrapping flex row, centered as a group,
 * rather than a fixed-column grid, so it still reads as one centered group
 * if a narrow theme/viewport wraps it to two lines. */
.marble-add-source-modal__types {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 12px;
  padding: 0;
  margin: 0;
}

.marble-add-source-modal__type-button {
  box-sizing: border-box;
  min-width: 104px;
  padding: 18px 14px;
  border: 1px solid var(--background-modifier-border);
  border-radius: 8px;
  background: var(--background-secondary);
  color: var(--text-normal);
  font: inherit;
  text-align: center;
  cursor: pointer;
  transition: transform 120ms ease, box-shadow 120ms ease, border-color 120ms ease, background-color 120ms ease;
}

/* CLIENT-129: docs/client/Chat.md, "Adding a source" -- "get a real hover
 * state (a visible highlight/lift on pointer-over), not a flat static
 * button". The border/background swap alone (CLIENT-107) still reads as
 * "flat" since the button never actually moves; \`translateY\` + \`box-shadow\`
 * add the literal "lift" the doc calls for, on top of the existing
 * highlight. */
.marble-add-source-modal__type-button:hover {
  border-color: var(--interactive-accent);
  background: var(--background-modifier-border);
  transform: translateY(-2px);
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.15);
}

/* CLIENT-132: docs/client/Chat.md, "Adding a source" -- "a per-type
 * dialog's own navigation back to the type-picker step is a plain \`x\` in
 * its top-right corner ... the same corner control fully closes the modal
 * when already on the root type-picker step, so it's one consistent,
 * position-stable affordance rather than two different controls swapping
 * in and out." Supersedes CLIENT-107's old text-level "Back" control above.
 * Absolutely positioned against \`.marble-add-source-modal\`'s own \`position:
 * relative\` (above) rather than living inline in flex flow, so it stays
 * pinned to the same corner on both the type-picker and per-type-dialog
 * steps -- AddSourceForm.tsx renders the identical button in both, and
 * decides at click time whether it closes the whole modal or steps back,
 * based on which step is active; this rule only places/styles the control
 * itself. */
.marble-add-source-modal__close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 28px;
  height: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: none;
  color: var(--text-muted);
  font-size: 1.25em;
  line-height: 1;
  cursor: pointer;
}

.marble-add-source-modal__close:hover {
  color: var(--text-normal);
  background: var(--background-modifier-border);
}

.marble-add-source-modal__label {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

/* CLIENT-107 (docs/client/Chat.md, "Adding a source": the Local Files
 * file-picker "is styled consistently with the rest of the design system,
 * not left as an unstyled browser-default button"). The real <input
 * type="file"> can't be restyled directly across browsers/themes, so the
 * standard technique applies: a visually hidden input stretched to fill a
 * normally-styled label (which gets .marble-button/.marble-button--primary
 * for the actual visible chrome) -- clicking anywhere on the label still
 * clicks the real input, so it keeps native file-picker behavior and
 * keyboard/screen-reader semantics. */
.marble-add-source-modal__file-picker {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.marble-add-source-modal__file-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: pointer;
}

/* CLIENT-108: each Vault Note suggestion shows its containing folder as a
 * quiet secondary line under the note title, same as Obsidian's own native
 * note-link suggest does to disambiguate same-named notes in different
 * folders. */
.marble-add-source-modal__vault-note-path {
  font-size: 0.85em;
  color: var(--text-muted);
}

/* Live-testing report 2026-09-07 (project-owner reference: a chat
 * composer's own input -- one rounded, bordered shell with the text field
 * and its action button both living inside it -- rather than two separate
 * bordered boxes sitting side by side): \`.marble-add-source-modal__input-
 * shell\` now owns the border/background/radius that used to live on the
 * field itself; the field inside it is borderless/transparent so it reads
 * as part of the same surface, and the submit button sits nested inside
 * the same shell instead of as a visually distinct sibling box. */
.marble-add-source-modal__input-shell {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 12px;
  border: 1px solid var(--background-modifier-border);
  border-radius: 8px;
  background: var(--background-modifier-form-field);
  box-sizing: border-box;
}

.marble-add-source-modal__input-shell:focus-within {
  border-color: var(--interactive-accent);
  box-shadow: 0 0 0 1px var(--interactive-accent);
}

/* The Plain Text dialog's field is a multi-line textarea -- stacking the
 * field above a bottom-aligned action row (rather than sitting beside it
 * in one line) is what the chat-composer reference actually does once the
 * input itself grows past one line. */
.marble-add-source-modal__input-shell--textarea {
  flex-direction: column;
  align-items: stretch;
  padding: 12px;
}

.marble-add-source-modal__input-shell__actions {
  display: flex;
  justify-content: flex-end;
}

.marble-add-source-modal__field {
  width: 100%;
  padding: 4px 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--text-normal);
  font: inherit;
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
}

/* Live-testing report 2026-09-07: Obsidian's own base stylesheet paints
 * every bare \`textarea\`/\`input\`'s \`:focus\` with its own
 * \`box-shadow: 0 0 0 var(--input-border-width-focus)
 * var(--background-modifier-border-focus)\` -- a different color than this
 * shell's own \`:focus-within\` accent border, so focusing the field showed
 * two mismatched rings at once (the shell's outer accent border and the
 * field's own native gray one right at its inner edge) instead of reading
 * as one unified surface. \`box-shadow: none\` here leaves only the shell's
 * own focus treatment visible. */
.marble-add-source-modal__field:focus {
  outline: none;
  box-shadow: none;
}

.marble-add-source-modal__field--text-entry {
  min-height: 24px;
}

.marble-add-source-modal__field--textarea {
  min-height: 150px;
  min-width: 320px;
  resize: vertical;
}

/* Line-height token (project owner: chat text and card content read
 * cramped at the browser default ~1.2). Applied via these two shared
 * classes rather than per-component ad hoc -- ChatMessageContent
 * (ChatMessages.tsx) and CardNode's rendered content/inline editor are the
 * only two places user-authored prose actually renders. */
.marble-chat-message__content,
.marble-card-node__content,
.marble-card-node__editor,
.marble-note-node__editor {
  line-height: 1.5;
}

/* Live-testing report 2026-09-07: a rendered <p> never had its own rule --
 * the plain browser default (\`margin-block: 1em\`, ~15px) was still in
 * effect, stacking with CLIENT-084's own 5px card-content inset (above) for
 * a ~20px gap before/after a card's text, while the untouched 5px left/
 * right inset read as comparatively nonexistent next to it. \`ObsidianMarkdown\`
 * (CardNode.tsx/NoteNode.tsx, both card-sized surfaces, never Chat's own
 * longer-form prose) is the only caller of this class, so scoping the reset
 * here can't cramp Chat's own multi-paragraph messages. */
.marble-obsidian-markdown p {
  margin-block: 0.4em;
}

.marble-obsidian-markdown p:first-child {
  margin-block-start: 0;
}

.marble-obsidian-markdown p:last-child {
  margin-block-end: 0;
}

/* Live-testing report 2026-09-07: \`createMarkdownEmbed\` (embeddedMarkdown
 * Editor.ts) reuses Obsidian's real \`app.embedRegistry\` to get a genuine,
 * live-preview-capable editor -- but that registry is built for actual
 * \`![[note]]\` embeds inside a document, and stamps its own \`.markdown-
 * embed\` class (Obsidian's core CSS) onto the container element it's given.
 * That class's own rule (\`background-color: var(--embed-background)\`,
 * \`border-inline-start: var(--embed-border-start, ...)\`, a visible 2px
 * accent border) is exactly the "an embed inside a note" look, wrong for a
 * card's own inline editor -- it read as a differently-colored patch with a
 * stray vertical line down its left edge, not part of the card at all. This
 * combined selector (2 classes, out-specificities \`.markdown-embed\` alone)
 * neutralizes all of it so the editor reads as part of the card's own
 * surface instead of a nested embed widget. */
.marble-card-node__editor.markdown-embed,
.marble-note-node__editor.markdown-embed {
  background-color: transparent;
  border: none;
  border-radius: 0;
  margin: 0;
}

/* Same root cause as the rule above: Obsidian's embed chrome includes a
 * corner "Open link" maximize icon (\`.markdown-embed-link\`, opens the
 * embedded note in its own pane) -- meaningless here, since there is no
 * separate note to open, just the card's own front/back text. */
.marble-card-node__editor .markdown-embed-link,
.marble-note-node__editor .markdown-embed-link {
  display: none;
}

/* Live-testing report 2026-09-07: a real, reproducible (not a text-content
 * blank line -- confirmed live, Backspace at that position does nothing)
 * gap above the first line, live-traced to \`.inline-title\` -- Obsidian's
 * "show inline title" feature, an empty but still fully-sized (24px font +
 * 12px margin-bottom = ~43px) contenteditable H1 the real editor view
 * renders above its content by default, matching the user's own Obsidian
 * setting. A card's front/back is never a note with its own filename-as-
 * title, so this widget is always empty and always wrong here.
 * \`.metadata-container\` (the frontmatter/properties widget, same "this is
 * a whole note" assumption) gets the same treatment. */
.marble-card-node__editor .inline-title,
.marble-card-node__editor .metadata-container,
.marble-note-node__editor .inline-title,
.marble-note-node__editor .metadata-container {
  display: none;
}

/* CLIENT-173: a rendered [[wikilink]] (markdown.ts) needs to visually read
 * as clickable, same as Obsidian's own reading view -- \`--link-color\`/
 * \`--link-color-hover\`/\`--link-decoration\` are Obsidian's own theme
 * variables for exactly this (an internal link, not a plain external <a>),
 * so an unresolved/odd theme still gets a real underline+accent-color
 * fallback rather than looking like plain unstyled text. */
.marble-internal-link {
  color: var(--link-color, var(--interactive-accent));
  text-decoration: var(--link-decoration, underline);
  cursor: pointer;
}

.marble-internal-link:hover {
  color: var(--link-color-hover, var(--interactive-accent-hover));
}

/* CLIENT-187: a bare/explicit http(s) URL (markdown.ts's overridden \`link\`
 * renderer) needs the same "reads as clickable" treatment as an internal
 * wikilink above -- Obsidian's own \`--link-external-color\` theme variables
 * are its own equivalent for exactly this case (an external link, styled
 * distinctly from an internal one in themes that differentiate the two). */
.marble-external-link {
  color: var(--link-external-color, var(--link-color, var(--interactive-accent)));
  text-decoration: var(--link-decoration, underline);
  cursor: pointer;
}

.marble-external-link:hover {
  color: var(--link-external-color-hover, var(--link-color-hover, var(--interactive-accent-hover)));
}

/* CLIENT-181: a rendered note embed (\`![[Note]]\`, markdown.ts) reads as a
 * distinct block within the card's own content -- a subtle inset "quoted
 * note" treatment, matching how Obsidian's own reading view visually sets
 * an embed apart from the surrounding prose -- rather than its content
 * blending in as if it had been typed directly on this card. */
.marble-embed-note {
  margin: 4px 0;
  padding: 4px 8px;
  border-left: 3px solid var(--interactive-accent);
  background: var(--background-secondary);
  border-radius: 4px;
}

/* An embedded image renders at the content column's own width -- never
 * wider (which would spill past the card's edge, docs/client/Canvas.md:
 * "Content that overflows a card's current size ... never escapes the
 * card's visible bounds") -- and keeps its aspect ratio. */
.marble-embed-image {
  max-width: 100%;
  height: auto;
  border-radius: 4px;
}

/* CLIENT-181: an embed whose target doesn't resolve to any vault file, or
 * one that would recurse into a note already in its own embed chain --
 * both need to read as visibly, unambiguously *not* the target's own
 * content (Obsidian's own reading view shows a distinct "file not found"
 * placeholder for the first case rather than silently showing nothing) --
 * \`--text-error\`/\`--background-modifier-error\` are Obsidian's own theme
 * variables for exactly this kind of "something's wrong here" inline flag. */
.marble-embed-missing,
.marble-embed-cycle,
.marble-note-node__missing {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 4px;
  color: var(--text-error);
  background: var(--background-modifier-error);
  font-size: 0.9em;
}

/* Messenger-style messages (CLIENT-091, docs/client/Chat.md, "Messages": a
 * User message is "a small rounded bubble in a distinct (theme-accent-
 * derived) color, right-aligned against the panel ... matching an ordinary
 * messenger's own convention", its text "sitting flush to that bubble's own
 * left edge"; an Assistant message "has no bubble/background of its own at
 * all ... plain text, left-aligned ... reading as the panel's own voice
 * rather than a reply-in-a-box"). The list becomes the flex column that
 * gives each message a right/left alignment axis at all -- previously an
 * unstyled block list where every message type looked identical. Only User
 * gets align-self: flex-end (a column flex item that isn't stretched
 * shrinks to its own content width, which is what makes it read as a
 * "small" bubble rather than a full-width bar); every other role keeps the
 * container's default full-width flow, which is already left-aligned plain
 * text with no rule below giving it a background. --interactive-accent /
 * --text-on-accent is the same accent-fill pairing Obsidian's own core
 * .mod-cta buttons use for an accent-colored surface with readable text on
 * top -- no new color invented. The role label ("You" / "Assistant") is
 * still rendered (ChatMessages.tsx, unchanged) for Thinking/Warning/Error,
 * which have no visual language of their own yet, but is redundant once a
 * message already reads as a right-aligned bubble or as the panel's own
 * voice, so it's hidden for exactly those two roles. */
.marble-chat-messages {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
}

.marble-chat-message--user {
  align-self: flex-end;
  max-width: 85%;
  padding: 8px 12px;
  border-radius: 16px;
  background: var(--interactive-accent);
  color: var(--text-on-accent);
}

.marble-chat-thinking {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 20px;
  color: var(--text-muted);
}

.marble-chat-thinking > span {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  animation: marble-chat-thinking-bounce 900ms ease-in-out infinite;
}

.marble-chat-thinking > span:nth-child(2) { animation-delay: 120ms; }
.marble-chat-thinking > span:nth-child(3) { animation-delay: 240ms; }

@keyframes marble-chat-thinking-bounce {
  0%, 60%, 100% { transform: translateY(0); opacity: 0.55; }
  30% { transform: translateY(-4px); opacity: 1; }
}

/* CHAT-018 (project-owner request, "как у всех нормальных ai чатов" -- a
 * Copy button under each message, matching other AI chat UIs' convention).
 * Muted by default (\`--text-muted\`, matching the thinking dots above and
 * Obsidian's own icon-button convention for a secondary action) rather than
 * a bordered \`.marble-button\` -- a small icon-plus-label link reads as
 * "secondary, always-available" without competing visually with the
 * message content itself. No background/border at rest; a plain
 * color shift to \`--text-normal\` is the only hover feedback, same
 * restrained language Obsidian's own icon buttons use. */
.marble-chat-message__copy {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 2px;
  padding: 2px 4px;
  border: none;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: var(--font-ui-smaller, 12px);
  cursor: pointer;
}

.marble-chat-message__copy:hover {
  color: var(--text-normal);
}

/* A User message's own bubble (\`--user\`, above) paints
 * \`color: var(--text-on-accent)\` for readability against its accent
 * background -- this button sits inside that same bubble, so it needs the
 * same on-accent pairing instead of the muted/normal tokens above, which
 * would read as low-contrast gray-on-accent. */
.marble-chat-message--user .marble-chat-message__copy {
  color: var(--text-on-accent);
  opacity: 0.75;
}

.marble-chat-message--user .marble-chat-message__copy:hover {
  opacity: 1;
}

.marble-chat-message--user .marble-chat-message__role,
.marble-chat-message--assistant .marble-chat-message__role {
  display: none;
}

/* CHAT-017: each streamed Canvas operation gets one quiet transcript line.
 * Keep long Markdown payload text from expanding into a second block. */
.marble-chat-message--tool-call-summary .marble-chat-message__content {
  overflow: hidden;
  color: var(--text-muted);
  font-size: var(--font-ui-smaller, 12px);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* CLIENT-077 (docs/client/Canvas.md, "Groups": "A group's only interactive
 * surface is a border band ... plus its title label; the rest of its
 * interior is inert ... falls straight through to whatever's actually
 * underneath"). React Flow's own node wrapper (.react-flow__node-group,
 * one per Group node, @xyflow/react's own naming convention) otherwise
 * covers the group's entire box with a plain, fully-opaque hit target --
 * disabling pointer events on the wrapper itself is what makes a click or
 * drag anywhere in the open interior fall through to whatever's rendered
 * beneath it (a card, or the pane for a rubber-band selection) instead of
 * always hitting the group. Re-enabled only on GroupNode.tsx's own
 * always-present border bands / title (.marble-group-node__drag-handle)
 * and on NodeResizer's own controls (.react-flow__resize-control, only
 * present once selected) -- the two surfaces a group should ever actually
 * respond to a pointer on.
 *
 * !important is required on the wrapper rule specifically: React Flow's own
 * NodeWrapper sets pointerEvents: 'all' as an *inline* style on this same
 * element (@xyflow/react's own source -- draggable/selectable nodes always
 * get it), and an injected stylesheet rule cannot otherwise outrank an
 * inline style. The two child rules below don't need it -- a property set
 * directly on an element (however weak the rule) always beats one merely
 * inherited from an ancestor, regardless of how that ancestor's own value
 * was set.
 *
 * CLIENT-220 (live-testing report 2026-09-07, project-owner reference
 * screenshots vs. Marble's own rendering: "a thick black outer border plus
 * a solid full-width color banner"): root cause traced to this same
 * selector -- Marble's own "group" node type name (Canvas.tsx's
 * \`NODE_TYPES\`) collides with @xyflow/react's own reserved default node
 * type of the same name, so \`.react-flow__node-group\` also matches the
 * library's base stylesheet rule shared by every un-styled default node
 * (\`.react-flow__node-input/-default/-output/-group\` -- a near-black
 * 1px solid border, 10px padding, and a translucent gray background,
 * per @xyflow/react's own dist/style.css). "card"/"note" never collide
 * with any of those reserved names, so they
 * never inherited this. \`box-sizing: border-box\` (the library's own
 * \`.react-flow__node\` base rule) keeps that padding+border from growing the
 * node past its stored \`group.size\`, but it still eats 11px off every edge
 * *inside* the wrapper's own border-box before GroupNode.tsx's \`width:
 * 100%; height: 100%\` root div ever gets to paint anything -- so the div's
 * own thin, group-color-tinted border (\`.marble-group-node__background\`,
 * below) was rendering 11px inset from the library's own dark near-black
 * hairline at the *true* outer edge, reading as one thick dark frame around
 * a thin colored one instead of a single thin colored border. Reset to
 * nothing here; GroupNode.tsx's own children own 100% of the visible
 * chrome.
 *
 * Live-testing report (2026-09-08): the black square/oversized padding
 * persisted even after this reset landed and a full Obsidian reload --
 * \`border\`/\`padding\`/\`background-color\` here tie with @xyflow/react's own
 * base rule on specificity (both a single class selector), so whichever
 * stylesheet is last in the document wins; \`pointer-events\` already needed
 * \`!important\` for an unrelated reason (an inline style, see above) but
 * that made it accidentally order-independent too, while these three
 * properties were left to a source-order tiebreak that isn't reliably won.
 * \`!important\` on all three removes that dependency outright, matching the
 * one property here that already had it. */
.react-flow__node-group {
  pointer-events: none !important;
  padding: 0 !important;
  border: none !important;
  background-color: transparent !important;
}

.react-flow__node-group .marble-group-node__drag-handle,
.react-flow__node-group .react-flow__resize-control {
  pointer-events: auto;
}

/* CLIENT-080 (canvas-parity review of the still-open CLIENT-063 resize-flip
 * report): @xyflow/react's own default resize-line hit target
 * (.react-flow__resize-control.line.left/right/top/bottom) is only 1px wide,
 * centered exactly on the edge -- but it's stacked on top of GroupNode.tsx's
 * own always-present 12px .marble-group-node__drag-handle move-band at that
 * same edge (GROUP_BORDER_HIT_PX). The resize line does win that exact 1px
 * sliver (it renders later in DOM order), but a user grabbing anywhere else
 * in the visually-perceived 12px border actually grabs the *move* handle,
 * not resize -- a real, separate reliability gap from the resize-flip bug
 * itself (which needs live reproduction, not a static fix). Widening the
 * resize line to match the move band's own width, scoped to groups only
 * (cards have no competing drag-handle band and are unaffected), is what
 * makes grabbing "the border" reliably mean resize across the same width
 * band the move handle already claims, rather than a hair-thin sliver of
 * it. The translate(-50%, ...) each already carries re-centers automatically
 * for any width, since a CSS percentage translate is relative to the
 * element's own box. */
.marble-group-node .react-flow__resize-control.line.left,
.marble-group-node .react-flow__resize-control.line.right {
  width: 12px;
}

.marble-group-node .react-flow__resize-control.line.top,
.marble-group-node .react-flow__resize-control.line.bottom {
  height: 12px;
}

/* Live-testing report 2026-09-10 (screenshots of a selected Card/Group/
 * NoteNode): the resize-handle dots at each corner/edge midpoint rendered as
 * @xyflow/react's own unstyled default -- a small near-square with a hard
 * white border and a hardcoded blue fill (\`--xy-resize-background-color-
 * default\`, the library's own CSS variable, never overridden here before) --
 * "маленькие синие квадратики как на старом Windows." Restyled to match this
 * app's own accent-colored circular affordance language (the same
 * \`--interactive-accent\` fill/border-color the connection-handle dots above
 * already use on hover) rather than the library's own generic default. */
.react-flow__resize-control.handle {
  width: 8px;
  height: 8px;
  border: 1px solid var(--background-primary);
  border-radius: 50%;
  background-color: var(--interactive-accent);
}

/* Same live-testing report: a Card/Group/NoteNode's own bounding box also
 * showed a plain blue rectangle -- @xyflow/react's own \`NodeResizer\` draws
 * this "line" overlay with an inline \`border-width\` (its own default visual
 * indicator, not merely the invisible hit-target CLIENT-080 above widens),
 * which an external stylesheet rule can't outrank without \`!important\`.
 * Redundant here on top of Card's/Group's own already-visible selected-state
 * border (CardNode.tsx's \`.marble-card-node-frame--selected\`, GroupNode
 * .tsx's own color-tinted border) -- one selection indicator, not two
 * overlapping ones in different colors. */
.react-flow__resize-control.line {
  border-width: 0 !important;
}

/* CLIENT-161 (docs/client/Canvas.md, "Node rendering" -- project-owner
 * decision 2026-07-25, live testing: a card/group still didn't visibly move
 * until the mouse was released, then animated to the dropped spot, on both
 * move and resize). CLIENT-146/150 gave \`.react-flow__node\` -- the element
 * @xyflow/react itself sets \`transform\`/inline \`width\`/\`height\` on -- a
 * blanket CSS transition so a *programmatic* position/size change (an
 * auto-grown Group, an elkjs layout pass) would animate instead of
 * snapping, excepting a live user drag/resize via a Marble-owned
 * \`marble-node-dragging\`/\`marble-node-resizing\` class. That exclusion
 * itself was the bug: those classes were driven by React state
 * (Canvas.tsx's own \`draggingNodeIds\`, CardNode.tsx's/GroupNode.tsx's own
 * \`isResizing\`), and flipping that state re-rendered Canvas.tsx's
 * \`flowNodes\` with a new array reference -- which React Flow's *controlled*
 * \`nodes\` prop treats as an external change, resyncing its internal store
 * back to that (still pre-drag) position and stomping on the live
 * per-mousemove position the drag itself had already been tracking. The
 * gesture wasn't frozen; its own visual feedback was being overwritten by a
 * stale external value on every drag/resize start, leaving only the final
 * \`onNodeDragStop\`/\`onResizeEnd\` commit to actually move anything --
 * which the (by-then re-enabled) transition then dutifully animated,
 * producing exactly the reported "nothing moves, then it snaps over" shape.
 *
 * state/layoutAnimation.ts already carried this exact warning before
 * CLIENT-146 added this rule: a blanket CSS transition on this element
 * "would also animate live drag/resize updates," so a programmatic move has
 * to tween Application State itself frame-by-frame instead (as the elkjs
 * auto-layout pass already does) -- never lean on a shared CSS transition
 * here. Both move and resize already track the cursor 1:1 via React Flow's/
 * NodeResizer's own live-managed wrapper with no transition at all needed
 * for that; a Group's bounds auto-growing to fit a dragged-in card
 * (state/actions.ts's \`moveCards\` -> \`growGroupBoundsToInclude\`) is the one
 * case that now snaps instantly rather than animating -- a deliberate,
 * narrow simplification (it only fires at the very end of an already-live
 * drag, not during one) rather than reintroducing a transition this element
 * cannot safely carry. */

/* CLIENT-069 (stray non-interactive semi-transparent rectangle, narrower
 * than and misaligned with a group's own border): traced to @xyflow/react's
 * own built-in NodesSelection overlay (installed source,
 * .react-flow__nodesselection-rect), not a Marble Group at all -- docs/
 * client/Canvas.md's "Selection" section documents only the floating
 * toolbar for a multi-card selection, never a rectangle. Mechanism: a
 * rubber-band drag that touches a Group sets React Flow's internal
 * nodesSelectionActive true (Pane's own onPointerUp, which doesn't
 * filter by node type), but Canvas.tsx's onSelectionChange only ever
 * feeds Card ids into multiSelectedCardIds ("Groups aren't group-able") --
 * so the very next render's controlled nodes prop marks the enclosed
 * Cards selected but leaves the Group's selected flag false. React Flow's
 * own setNodes (installed source) only clears nodesSelectionActive when
 * *no* node stays selected (nodesSelectionActive && hasSelectedNodes) --
 * with the Cards still selected, it stays on, and NodesSelection renders
 * this rect bounded to the union of just those Cards (getInternalNodesBounds
 * filtered on .selected) -- narrower than and misaligned with the Group's
 * own padded border, exactly matching the report. It has no Marble-owned
 * interactivity (no toolbar, no border-drag) because it isn't a Marble
 * Group -- it's React Flow's own alternate drag surface for a multi-node
 * selection, which Marble already covers by making every selected Card
 * itself draggable together (CLIENT-051, onNodeDragStop's nodes arg).
 * Hiding it removes only that redundant, undocumented overlay -- the actual
 * rubber-band selection box (.react-flow__selection, shown *during* the
 * drag) is a different element/class, untouched. */
.react-flow__nodesselection-rect {
  display: none;
}

/* CLIENT-085 (docs/client/Canvas.md, "Selection toolbars"): the shared pill
 * shell every selectable object's floating toolbar renders through
 * (SelectionToolbar.tsx) -- "one compact pill-shaped menu of icon buttons
 * ... with a semi-transparent, blurred background (a real backdrop blur,
 * not just a translucent flat fill) so it reads as floating chrome rather
 * than another opaque panel." \`color-mix\` keeps the fill theme-adaptive
 * (Obsidian variables only, per the CLIENT-072 token system -- never a
 * hardcoded hex) while still being partly see-through; \`backdrop-filter\` is
 * what makes it an actual blur rather than a flat translucent color. A
 * single flex row with a token-scale \`gap\` (rather than each button
 * absolutely positioned) is what makes "buttons never overlap/drift into
 * each other regardless of the selected object's size" true structurally --
 * every control's box is laid out relative to its neighbors, not to the
 * (variable-size) selection underneath.
 *
 * CLIENT-100: three fixes from real-Obsidian testing. (1) \`padding\` doubled
 * 4px -> 8px so each button's own (small, square-ish) corners sit fully
 * inside this pill's fully-round \`border-radius: 999px\` curve at its two
 * ends -- the buttons themselves are untouched, only this container's own
 * breathing room grew. (2) \`z-index: 1000\` -- so a selected object's own
 * toolbar always wins against another toolbar instance sharing the same
 * portal (only one selection is ever active at a time in practice); the
 * actual "above every other floating element" requirement (docs/client/
 * Canvas.md: "renders at the highest z-index in the view") is what
 * SelectionToolbar.tsx's own \`createPortal\` move now satisfies
 * structurally -- see that file's and SelectionToolbarPortal.tsx's own
 * comments -- rather than something a z-index value alone could ever
 * guarantee while nested inside React Flow's
 * \`.react-flow__viewport\` (a separate stacking context via its own
 * \`transform\`). (CLIENT-151, docs/client/Chat.md, "Layout": 1000 is no
 * longer the stylesheet's highest value -- \`.marble-app-layout__panel\`'s
 * own 1100 now outranks it on purpose, so the Chat/Sources panels paint
 * over this toolbar rather than the reverse, per the project-owner's
 * 2026-07-24 decision.) (3) \`pointer-events: auto\`, re-enabling clicks on this
 * element specifically -- it's now a child of the portal container
 * (Canvas.tsx's own \`.marble-selection-toolbar-portal\`), which sets
 * \`pointer-events: none\` on itself so it never blocks clicks through to the
 * Canvas anywhere it doesn't currently have a toolbar rendered inside it;
 * \`pointer-events\` is inherited, so without this override every click on the
 * toolbar's own buttons would silently fall through to whatever is
 * underneath instead. */
/* CLIENT-147 (docs/client/Canvas.md, "Selection toolbars": the menu "has a
 * real minimum footprint -- a generous minimum width and height on the pill
 * itself, well beyond the sum of its buttons' own individual minimums ... so
 * a toolbar with only one or two actions ... never reads as a cramped
 * sliver ... It also has a maximum width ... so a toolbar with many actions
 * ... doesn't sprawl"). \`min-width\`/\`min-height\` here are a real floor on
 * the container itself -- previously this rule declared none at all, so the
 * pill simply auto-sized to whatever its buttons' own CLIENT-121 floor
 * summed to, reading as a cramped sliver for a 1-2 button Edge/Group
 * toolbar. */
/* CLIENT-175 (project-owner decision 2026-08-02, live testing: "make every
 * rounding a bit less round -- a more angular design, not sharp corners, but
 * with a big radius"). The fully-round 999px stadium shape this pill used
 * to have is exactly what CLIENT-100's own padding fix (above) was working
 * around: a same-radius curve at both ends of the pill, however much padding
 * separates it from the (much smaller-radius, CLIENT-121's own
 * .marble-button) square-ish buttons inside, always reads as a mismatched
 * "square button poking into a circle" the closer a button sits to either
 * end (screenshot-confirmed: the trailing Change Color/Delete buttons in a
 * wide toolbar). This rule's own 16px (a large-but-bounded rounded rect
 * rather than a stadium) and the buttons' own 8px below (16px outer radius
 * minus this rule's own 8px padding) nest concentrically for the identical
 * reason CLIENT-113's card/side-label pairing already does elsewhere in this
 * file -- two rounded rects offset by a uniform margin stay visually
 * parallel only when the inner radius is the outer radius minus that
 * margin. */
/* Live-testing report 2026-09-07: CLIENT-147's own min-width floor (below)
 * is still the right call for a 1-2 button toolbar (a NoteNode's Change
 * Color + Delete pair, e.g.) -- but left-aligned content (the flex default)
 * put all of that floor's extra width on one side only, reading as a
 * lopsided gap trailing after the last button rather than a deliberately
 * roomy pill. \`justify-content: center\` keeps the same floor while
 * splitting any extra width evenly; a toolbar with enough buttons to fill
 * or exceed the floor is unaffected either way.
 *
 * Live-testing report (2026-08-31): an Edge's toolbar grew past this
 * max-width once CLIENT-212 added an "Add/Edit Label" action alongside the
 * existing Go to source/target/Delete buttons -- with no overflow handling,
 * the extra buttons visually spilled out past the pill's own rounded
 * background/border instead of being contained by it. \`overflow-x: auto\`
 * (below) keeps every action reachable (horizontally scrollable within the
 * pill) without the pill's own shape ever appearing to burst open.
 *
 * CLIENT-234 root cause (2026-09-10, confirmed live via chrome-devtools --
 * project owner reported the Change Color button doing nothing on Card/
 * Group/NoteNode alike, repeatedly, since this rule shipped): the Y axis
 * used to be set the same restrictive way as the X axis, which silently
 * clipped ToolbarSubmenu (SelectionToolbar.tsx's own \`position: absolute;
 * top: 100%\` color-preset dropdown) to nothing, since it renders *below*
 * this pill's own small box. The toggle button's own \`aria-expanded\`
 * flipped to \`true\` correctly on click (the handler and React state were
 * never broken) -- the submenu that should have appeared was invisible and
 * unclickable the entire time, on every entity type that has a Change Color
 * submenu.
 *
 * First attempted fix (\`overflow-x: auto; overflow-y: visible;\`, kept
 * separately) did NOT actually work, confirmed live via chrome-devtools --
 * the CSS Overflow spec computes \`visible\` up to \`auto\` on whichever axis
 * asks for it when the OTHER axis is anything other than \`visible\` (a
 * long-standing browser-implemented quirk: mixing \`visible\` with any
 * scrolling/clipping value forces both axes into an actual scroll
 * container), so \`overflow-y\` never stayed \`visible\` at all -- it silently
 * became \`auto\`, which still clips unscrolled content exactly like
 * \`hidden\` does for this submenu's purposes. Confirmed by direct DOM
 * override (\`element.style.overflow = 'visible'\`, both axes at once) that
 * only *that* actually restored hit-testing on the submenu's swatches.
 * \`overflow-x: auto\` is dropped entirely rather than kept alongside it,
 * since any non-\`visible\` value on either axis reintroduces the same clip.
 * That reopened CLIENT-212's original complaint, confirmed live 2026-09-10
 * (project owner: a full Edge toolbar's 8 buttons -- Ask AI, Change Color,
 * Line Style, Arrow Style, Add/Edit Label, Go to source, Go to target,
 * Delete -- visibly spilled past the pill's own rounded background/border
 * with no shape wrapping the trailing few). Measured live by summing each
 * button's own \`getBoundingClientRect().width\` (an initial \`scrollWidth\`
 * read undercounted it, since that edge's real toolbar hadn't finished
 * laying out its full button set yet): the full 8-button row plus its 4px
 * gaps and 8px container padding needs ~640px, comfortably under the
 * \`max-width\` raised below (400px -> 660px) -- every current toolbar (the
 * largest being this exact 8-button Edge case) now fits at its natural
 * content width with no clipping, no scrolling, and no spill, without
 * reintroducing any non-\`visible\` overflow value. */
.marble-selection-toolbar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 8px;
  min-width: 160px;
  min-height: 48px;
  max-width: 660px;
  background: color-mix(in srgb, var(--background-secondary) 70%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--background-modifier-border);
  border-radius: 16px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  white-space: nowrap;
  z-index: 1000;
  pointer-events: auto;
  overflow: visible;
}

.marble-selection-toolbar__ask-ai {
  border-radius: 8px;
}

/* Review banner (ReviewBanner.tsx, docs/client/Chat.md, "AI modifications":
 * Accept/Reject/Regenerate). Live-testing report 2026-09-11: "сделай
 * accept reject regenerate покрасивее ... пусть кнопки будут снизу с
 * отступами друг от друга чтобы не липли друг на друга" -- this had no CSS
 * of its own at all before this fix, so its three buttons ran on bare
 * browser-default \`<button>\` styling with no gap between them, reading as
 * stuck together. Reuses \`.marble-selection-toolbar\`'s own glass-pill
 * shell (blur/translucent background/rounded/shadow) for the same visual
 * language every other floating control in this file already carries,
 * rather than inventing a fourth look -- but as its own class (not that
 * literal one) since this banner is a top-level Canvas overlay, not a
 * per-object Selected-state toolbar, and needs its own \`bottom\`-anchored
 * position instead of an anchor computed from a selection's own bounds.
 * Bottom-center (moved from the old top-center) keeps it out of the way of
 * every top-anchored Canvas action button (Start Review, the selection
 * toolbars) while still reading as the obviously-primary action once a
 * generation completes. */
.marble-review-banner {
  position: absolute;
  bottom: 16px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  background: color-mix(in srgb, var(--background-secondary) 70%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--background-modifier-border);
  border-radius: 16px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  white-space: nowrap;
  z-index: 10;
}

.marble-review-banner__partial-label {
  padding: 0 4px;
  font-size: 12px;
  color: var(--text-muted);
}

/* CLIENT-121 (docs/client/Canvas.md, "Selection toolbars": the Review grade
 * menu "uses this identical toolbar shell too"; docs/client/Review.md,
 * "Rating"). Root cause traced from two live-testing reports: CLIENT-112's
 * \`MIN_ZOOM_SCALE\` floor (SelectionToolbar.tsx) had nothing adequate to
 * floor, because every button rendered inside this shell fell back either to
 * \`.marble-button\`'s own bare \`padding: 4px 12px; font: inherit\` (
 * ReviewGradeMenu's four grade buttons -- no dedicated CSS rule of their own
 * at all) or, for CardNode/GroupNode/MarbleEdge's own toolbar buttons, to no
 * class at all beyond the bare browser-default <button> (now given
 * \`.marble-button\` alongside their existing per-button class, same fix).
 * Scale(0.5) of an already-too-small button is still too small, and even at
 * scale(1) neither was "comfortably legible/clickable". A real min-width/
 * min-height/font-size here is the actual floor the zoom-inverse transform
 * needed; scoped to \`.marble-button\` specifically (not a bare \`button\`
 * selector) so it never touches the deliberately small, circular color-
 * preset swatches (\`.marble-toolbar-color-preset\`, 20x20) or the
 * native \`<input type="color">\` swatch -- neither carries \`.marble-button\`.
 *
 * CLIENT-147 (docs/client/Canvas.md, "Selection toolbars": "its buttons
 * themselves also get a taller floor than before"): 32px -> 40px, since even
 * this original floor still read as cramped once the container itself also
 * gained a real minimum footprint (below) to size against.
 *
 * CLIENT-161 (docs/client/Canvas.md, "Selection toolbars" -- project-owner
 * decision 2026-07-25, live testing: "Disable Review"'s own label rendered
 * outside the button's visible border once CLIENT-160 widened its padding).
 * Root cause: this row is a flex container whose parent caps at a
 * \`max-width\`; a flex item's default \`min-width: auto\` only floors it at its
 * own *content* size, but this rule's explicit \`min-width: 40px\` is smaller
 * than "Disable Review"'s natural content width, so the browser was free to
 * flex-shrink the button below the width its own text needs to fit --
 * \`overflow\` isn't clipped here, so the shrunk-away text simply rendered
 * past the button's edge instead of being cut off invisibly. \`flex-shrink: 0\`
 * keeps every text-labeled button at its natural content width no matter how
 * many buttons the toolbar holds (paired with raising the container's own
 * \`max-width\` above, so the common Card toolbar -- Ask AI, Disable Review,
 * Change Color, Delete -- fits without the row overflowing the shell's
 * rounded pill edge). */
.marble-selection-toolbar .marble-button,
.marble-selection-toolbar__submenu .marble-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  min-width: 40px;
  min-height: 40px;
  font-size: 13px;
  /* CLIENT-175: nests concentrically inside the 16px-radius pill shell
   * above (16px outer - 8px padding = 8px) rather than the base
   * .marble-button rule's own 6px, which was never quite calibrated
   * to this container's own padding. */
  border-radius: 8px;
}

/* CLIENT-147 (docs/client/Canvas.md, "Selection toolbars": the Review grade
 * menu's four buttons "carry text labels ... not icons, so they need more
 * than an icon button's own minimum width to stop looking cramped"). Matched
 * as \`.marble-button.marble-review-grade-menu__button\` (both classes the
 * button element actually carries, ReviewGradeMenu.tsx) specifically so its
 * specificity ties the shared ancestor-combinator rule above
 * (\`.marble-selection-toolbar .marble-button\`, also two classes) rather
 * than losing to it -- a bare \`.marble-review-grade-menu__button\` selector
 * is only one class and would be silently overridden by that higher-
 * specificity rule regardless of source order. This only raises \`min-width\`
 * further for this one button; \`min-height\`/\`font-size\` stay the shared
 * value, since the cramped read here was specifically the text label
 * ("Again"/"Hard"/"Good"/"Easy") pressed against a 40px-wide box, not the
 * button's height. */
.marble-button.marble-review-grade-menu__button {
  min-width: 64px;
}

/* CLIENT-095 (docs/client/Review.md, "Rating": the four grade buttons "sit
 * neatly below the card"): \`marble-selection-toolbar--below\` is the modifier
 * class SelectionToolbar.tsx adds for the one consumer positioned below its
 * object instead of above (ReviewGradeMenu.tsx) -- kept as a DOM/test hook
 * (\`SelectionToolbar.test.tsx\` asserts its presence/absence) even though it
 * carries no CSS rule of its own: the actual above/below gap is now computed
 * entirely in SelectionToolbar.tsx's own transform (CLIENT-135, \`GAP_PX\`),
 * since a CSS margin here never affected this element's rendered position in
 * the first place (\`top\`, not \`bottom\`, drives its placement). */

/* CLIENT-095 (docs/client/Review.md, "Session completion": a "single,
 * prominent, centered summary panel ... matching the weight of finishing a
 * whole study session", replacing the previous bare top-center text strip
 * with no panel chrome at all). Same floating-panel token set as
 * \`.marble-app-layout__panel\` above -- \`--background-secondary\` fill,
 * border, 12px outer radius, restrained shadow -- so this reads with the
 * same weight as every other floating panel in the plugin, not a stray
 * label; the 32px padding and fixed 320px width (rather than shrink-to-fit
 * text) is what actually gives it "prominent" heft on screen. */
.marble-review-summary {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  width: 320px;
  padding: 32px;
  background: var(--background-secondary);
  border: 1px solid var(--background-modifier-border);
  border-radius: 12px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  color: var(--text-normal);
  text-align: center;
  z-index: 20;
}

.marble-review-summary__title {
  font-size: 13px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.marble-review-summary__completed-count {
  font-size: 24px;
  font-weight: 700;
}

.marble-review-summary__grade-counts {
  display: flex;
  gap: 8px;
  list-style: none;
  margin: 0;
  padding: 0;
  width: 100%;
}

.marble-review-summary__grade-counts-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  flex: 1;
  padding: 8px 4px;
  background: var(--background-primary);
  border: 1px solid var(--background-modifier-border);
  border-radius: 6px;
}

.marble-review-summary__grade-counts-item-label {
  font-size: 11px;
  color: var(--text-muted);
}

.marble-review-summary__grade-counts-item-value {
  font-size: 16px;
  font-weight: 600;
}

.marble-review-summary__next-review {
  font-size: 13px;
  color: var(--text-muted);
}

/* CLIENT-086 (docs/client/Canvas.md, "Selection toolbars": Default Side/
 * Change Color each open "a small submenu directly below it ... Both
 * submenus use CLIENT-085's shared toolbar shell/styling"). The anchor gives
 * its one icon-button child a positioning context (\`position: relative\`) so
 * the submenu below resolves \`top: 100%\` against that button specifically,
 * not the whole outer pill; the submenu itself reuses the exact same pill's
 * background/blur/border/shadow tokens as \`.marble-selection-toolbar\` above,
 * just as a vertical stack (\`flex-direction: column\`) instead of a row, and
 * needs no zoom-inverse transform of its own (ToolbarSubmenu's own comment,
 * SelectionToolbar.tsx, explains why -- it inherits the ancestor's scale).
 *
 * CLIENT-100: \`padding\` doubled 4px -> 8px, same "buttons' own corners must
 * sit fully inside the container's own rounded corners" fix as
 * \`.marble-selection-toolbar\` above, applied here too since this submenu is
 * its own separate rounded container (12px radius), not merely a visual
 * extension of the parent pill.
 *
 * CLIENT-135 (docs/client/Canvas.md, "Selection toolbars": "a submenu keeps
 * that same ~15px gap from the button that opened it"): \`margin-top\` bumped
 * 6px -> 15px. Unlike the top-level toolbar's own now-removed \`margin-top\`/
 * \`margin-bottom\` (SelectionToolbar.tsx's own top comment), this one *does*
 * actually work as a real gap: \`top: 100%\` (not \`bottom\`) is what drives
 * this element's own position, and \`margin-top\` sits on that same near
 * side, so it's included in the offset calculation instead of being
 * inert. */
.marble-selection-toolbar__submenu-anchor {
  position: relative;
  display: flex;
}

/* CLIENT-147: same real min-width/min-height floor + max-width cap as
 * \`.marble-selection-toolbar\` above ("this same minimum/maximum sizing
 * applies to it too") -- a submenu with only 1-2 rows (e.g. the Default Side
 * Front/Back pair) previously auto-sized down to a sliver the same way the
 * top-level toolbar did. */
.marble-selection-toolbar__submenu {
  position: absolute;
  top: 100%;
  left: 0;
  margin-top: 15px;
  z-index: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px;
  min-width: 160px;
  min-height: 48px;
  max-width: 320px;
  background: color-mix(in srgb, var(--background-secondary) 70%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--background-modifier-border);
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.15);
  white-space: nowrap;
}

/* CLIENT-191 (docs/client/Canvas.md, "Input bindings": right-clicking empty
 * canvas / a Card / an Edge / a Group each "opens a dedicated context menu
 * for that target"). Same pill/blur/border/shadow tokens as
 * \`.marble-selection-toolbar__submenu\` above -- a right-click menu is the
 * same kind of floating chrome, just triggered by a different gesture and
 * positioned at the click point (Canvas.tsx) rather than anchored to an
 * already-selected object's own box. \`min-width\` is wider than the submenu's
 * own floor -- a context menu's rows carry visible text labels (unlike the
 * submenu's mostly icon-only buttons), which need more room before the
 * shell itself would otherwise auto-size down to a cramped sliver.
 */
/* Live-testing report 2026-09-07 (project-owner: "меню совершенно другое
 * ... стиль должен быть идентичный" -- keep this menu's own smaller item
 * set, but match native Obsidian's own right-click menu style exactly).
 * ContextMenu.tsx's own top comment already documents that this component
 * was built without ever seeing a live native menu (CLIENT-191, no
 * marble-test-vault available at the time) -- these values are Obsidian's
 * own \`.menu\`/\`.menu-item\` rules (live-inspected), not invented. Using
 * Obsidian's own \`--menu-*\`/\`--radius-s\`/\`--size-4-*\` tokens directly
 * (rather than approximating them with a hand-rolled color-mix/hardcoded
 * px) means a theme that customizes native menus automatically carries
 * over here too. */
/* \`overflow\` deliberately omitted (live-testing report 2026-12-10: "Add
 * note from vault" menu "очень маленькая" -- its \`VaultNoteSuggest\` search
 * box + results list is a \`.marble-selection-toolbar__submenu\` absolutely
 * positioned (\`top: 100%\`) below this menu's own trigger button, so it's a
 * descendant of this container, not a sibling -- an \`overflow: hidden\`
 * here clipped it down to whatever sliver still fit inside this menu's own
 * (much shorter) box. Each \`.marble-context-menu__item\`'s hover highlight
 * already carries its own \`border-radius\` + \`margin: 2px\` inset, so it was
 * never relying on this container clipping it to the outer rounded
 * corners in the first place. */
.marble-context-menu {
  display: flex;
  flex-direction: column;
  padding: 0;
  min-width: 180px;
  background-color: var(--menu-background);
  backdrop-filter: var(--menu-backdrop-filter);
  -webkit-backdrop-filter: var(--menu-backdrop-filter);
  border: var(--menu-border-width) solid var(--menu-border-color);
  border-radius: var(--menu-radius);
  box-shadow: var(--menu-shadow);
}

/* Live-testing report 2026-09-07: text still rendered centered despite
 * \`text-align: left\` -- Obsidian's own base \`button\` rule sets
 * \`justify-content: center\` (a flex property, unaffected by text-align,
 * which only controls text within a line box), and this rule never
 * overrode it, so the single text child was centered as a flex item
 * regardless. \`justify-content: flex-start\` fixes what text-align alone
 * cannot. */
.marble-context-menu__item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--size-4-2);
  width: 100%;
  padding: var(--size-4-1) var(--size-4-2);
  margin: 2px;
  border: none;
  border-radius: var(--radius-s);
  background: transparent;
  color: var(--text-normal);
  font: inherit;
  font-size: var(--font-ui-small);
  text-align: left;
  cursor: pointer;
}

.marble-context-menu__item:hover {
  background-color: var(--interactive-accent);
  color: var(--text-on-accent);
}

.marble-context-menu__item--destructive {
  color: var(--text-error);
}

/* Change Color's 5 ready-made presets (docs/client/Canvas.md), laid out as
 * one row inside the submenu, above the existing full color picker. Preset
 * hex values themselves are literal color data (CLIENT-157's shared
 * \`ColorPresetSwatches\`, SelectionToolbar.tsx), not theme chrome, so
 * they're never in this stylesheet -- only the swatch shape/sizing is.
 * CLIENT-157: neutral, non-CardNode-namespaced names -- this shell is shared
 * by CardNode/GroupNode/MarbleEdge's own Change Color submenus, not
 * card-specific. */
.marble-toolbar-color-presets {
  display: flex;
  gap: 4px;
}

.marble-toolbar-color-preset {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid var(--background-modifier-border);
  border-radius: 999px;
  cursor: pointer;
}

.marble-toolbar-color-preset:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* CLIENT-139 (docs/client/Canvas.md, "Edges"): the Line Style submenu's four
 * options, laid out as one row exactly like the Change Color presets above --
 * each button is now an icon-only square (no text label) so it needs its own
 * fixed box rather than inheriting .marble-button's text-fitted padding. The
 * active lineStyle is marked via the same real DOM \`aria-pressed\` attribute
 * these buttons already set (not a duplicated className branch) with the
 * same accent border/background .marble-button--primary already uses
 * elsewhere for a highlighted control, so it reads as visibly selected among
 * the other three. */
.marble-edge__toolbar-line-style-options {
  display: flex;
  gap: 4px;
}

.marble-edge__toolbar-line-style-option {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 28px;
  padding: 0;
}

.marble-edge__toolbar-line-style-option[aria-pressed="true"] {
  border-color: var(--interactive-accent);
  color: var(--interactive-accent);
  background: var(--background-modifier-border);
}

/* CLIENT-195 (docs/data-model/Edge.md): the Arrow Style submenu's three
 * options, text-labeled (MarbleEdge.tsx's own comment explains why, unlike
 * Line Style's icon-only squares above) -- so these stay plain
 * \`.marble-button\`-shaped buttons in a row rather than the fixed icon boxes
 * above, with the same aria-pressed active treatment. */
.marble-edge__toolbar-arrow-style-options {
  display: flex;
  gap: 4px;
}

.marble-edge__toolbar-arrow-style-option[aria-pressed="true"] {
  border-color: var(--interactive-accent);
  color: var(--interactive-accent);
  background: var(--background-modifier-border);
}

/* CLIENT-084 (docs/client/Canvas.md, "Node rendering": flipping "animates ...
 * never an instant hard swap"). \`.marble-card-node__flip-face\` (below) is
 * the card's whole visual body -- background, border, shadow, rounded
 * corners, title, content/editor -- so the entire card animates as one unit,
 * not just its inner text. The flip button, card toolbar, and side-label
 * strip stay frame-level siblings of this element (CardNode.tsx), never
 * descendants, so they never get swept into this same transform.
 *
 * CLIENT-165 (docs/client/Canvas.md, "Card flip", project-owner decision
 * 2026-08-02, reversing CLIENT-134's own opposite call the day before): "a
 * true 3D flip is worth its extra compositing cost" after the 2D crossfade
 * read as flat/unconvincing in live use. This is the standard two-face
 * flip-card technique: \`.marble-card-node__flip-face\` renders the front
 * face at \`rotateY(0deg)\` and \`.marble-card-node__flip-face--back\` presets
 * the back face at \`rotateY(180deg)\` -- both permanently mounted
 * (CardNode.tsx renders both every render, never remounting on flip, unlike
 * the old \`key={side}\` crossfade) with \`backface-visibility: hidden\` so
 * whichever face is rotated away from the viewer never bleeds through.
 * \`.marble-card-node__flipper\`'s own \`transform\` (rotateY(0) at rest showing
 * front, rotateY(180) at rest showing back) is what actually reveals one
 * face or the other -- driven by CardNode.tsx's \`side\` state, not by which
 * face happens to be mounted, since both always are.
 *
 * The doc's key constraint carried over from CLIENT-134's own cost concern:
 * "the 3D compositing cost must be scoped to the single flipping card's own
 * frame for the animation's duration only... a card that is not actively
 * flipping costs nothing extra". \`perspective\` (scene) and \`transform-style:
 * preserve-3d\` + the \`transition\` itself (flipper) only ever apply via the
 * \`--animating\` modifier classes below, which CardNode.tsx adds for exactly
 * \`FLIP_DURATION_MS\` (flipConstants.ts, matching the transition duration) starting the
 * moment the flip button is clicked, then removes. This is safe precisely
 * because \`rotateY(0deg)\`/\`rotateY(180deg)\` are flat orientations -- a plain
 * 2D projection of either produces the identical visual with or without
 * perspective/preserve-3d (the compositing cost only ever buys anything for
 * the in-between angles a transition passes through), so an idle settled
 * card (front or back, not mid-flip) never pays for perspective/preserve-3d
 * at all, exactly like the crossfade it replaces. */
.marble-card-node__flip-scene {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
}

.marble-card-node__flip-scene--animating {
  perspective: 1200px;
}

/* CLIENT-168 fix (project-owner report 2026-08-02, live testing: flipping a
 * card changed the Front/Back label but never visibly changed the face shown
 * — and the front face couldn't be edited at all). Root cause, once the
 * genuinely-stale injected CSS (see injectMarbleStyles' own comment) was
 * ruled out and fresh styles confirmed loaded: transform-style: preserve-3d
 * was gated behind --animating alongside perspective and transition, on the
 * theory that all three only matter during the transition's own in-between
 * angles (this rule's own original comment, above). True for perspective/
 * transition, false for preserve-3d: without it applied to .flipper at rest
 * (not just mid-flip), the browser flattens its two .flip-face children into
 * a single 2D plane for compositing/hit-testing purposes the instant the
 * flip's transition ends -- backface-visibility: hidden has no coherent
 * meaning once flattened, so the browser fell back to always showing (and
 * always hitting, on double-click) whichever face happens to sit later in
 * DOM order (.flip-face--back, renderCardFace's own call order in
 * CardNode.tsx), regardless of side. preserve-3d costs nothing extra for a
 * settled, un-rotated-in-between card the way perspective genuinely does (a
 * flat 0deg/180deg orientation still projects identically with or without
 * it) -- only perspective and the transition itself stay scoped to the
 * animating window. */
.marble-card-node__flipper {
  position: relative;
  width: 100%;
  height: 100%;
  transform: rotateY(0deg);
  transform-style: preserve-3d;
}

.marble-card-node__flipper--back {
  transform: rotateY(180deg);
}

.marble-card-node__flipper--animating {
  transition: transform ${FLIP_DURATION_MS}ms ease-in-out;
}

.marble-card-node__flip-face {
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}

.marble-card-node__flip-face--back {
  transform: rotateY(180deg);
}

/* CLIENT-137 (docs/client/Canvas.md, "Card flip"): shape/chrome only here
 * (round, floating-control background/border/shadow matching the same
 * language every other floating control in this file already uses); the
 * per-card *position* lives inline in CardNode.tsx (CLIENT-227 moved it
 * inside the card's own bottom-right corner, superseding this rule's
 * original just-outside-the-left-edge placement -- the chrome itself is
 * unaffected by where the button sits).
 * CLIENT-223 (live-testing report 2026-09-07: "could be more polished" --
 * an open-ended ask, no concrete reference given): design-subagent-proposed
 * direction, brought here verbatim rather than improvised -- moves this
 * button off its old flat opaque \`--background-secondary\` fill and onto the
 * same translucent \`color-mix\` + \`backdrop-filter\` "glass chrome" every
 * other floating control here already uses (the exact 70%/\`blur(8px)\` pair
 * \`.marble-selection-toolbar\` above and CardToolbar (further below) both
 * use), so it no longer reads as the one plain/opaque control among them.
 * Position/size/collision-avoidance with the card toolbar (CardNode.tsx) and
 * click/keyboard trigger behavior are untouched -- styling only. Hover also
 * lifts the button itself (\`scale(1.06)\`) and crispens its border to a full
 * (100%) mix -- a subtle affordance appropriate for a lone floating dot that
 * the toolbar's own buttons, sitting in a group, don't need. */
.marble-card-node__flip-button {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--background-modifier-border) 60%, transparent);
  background: color-mix(in srgb, var(--background-secondary) 70%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  color: var(--text-muted);
  box-shadow: 0 1px 4px var(--background-modifier-box-shadow, rgba(0, 0, 0, 0.1));
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: box-shadow 150ms ease, background 150ms ease, color 150ms ease, transform 150ms ease,
    border-color 150ms ease;
}

/* The flip icon (icons.tsx's \`FlipCardIcon\`, a two-headed arrow that maps
 * onto itself under a 180° rotation) spins on hover as a micro-interaction
 * hinting "this button flips something" -- deliberately a much shorter,
 * springier motion (250ms, slight overshoot) than the card's own stately
 * 600ms 3D flip (\`FLIP_DURATION_MS\`, flipConstants.ts) so the two read as
 * distinct animations, not one masquerading as the other. */
.marble-card-node__flip-button svg {
  transition: transform 250ms cubic-bezier(0.34, 1.56, 0.64, 1);
}

.marble-card-node__flip-button:hover {
  color: var(--text-normal);
  background: color-mix(in srgb, var(--background-secondary) 85%, transparent);
  border-color: var(--background-modifier-border);
  box-shadow: 0 3px 10px var(--background-modifier-box-shadow, rgba(0, 0, 0, 0.18));
  transform: scale(1.06);
}

.marble-card-node__flip-button:hover svg {
  transform: rotate(180deg);
}

.marble-card-node__flip-button:active {
  transform: scale(0.9);
  transition-duration: 80ms;
}

/* The background-colored gap between the button and the accent ring (rather
 * than the ring sitting flush against the button) reads as deliberate chrome
 * rather than a browser-default outline. */
.marble-card-node__flip-button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--background-primary), 0 0 0 4px var(--interactive-accent),
    0 1px 4px var(--background-modifier-box-shadow, rgba(0, 0, 0, 0.1));
}

/* CLIENT-084 addendum (docs/client/Canvas.md, "Card flip": the Front/Back
 * label's "own background is a semi-transparent, blurred strip ... rather
 * than a flat opaque bar, so it reads as light floating chrome sitting over
 * the content rather than a solid divider"). Same \`color-mix\` + real
 * \`backdrop-filter\` treatment as the selection toolbar above (CLIENT-085).
 * CLIENT-103 fix: the doc now spells out explicitly that this wash must
 * span "the *entire width* of that label row" and specifically must NOT be
 * "a small blurred halo hugging only the label's own text" -- CLIENT-084's
 * own \`alignSelf: "flex-start"\` (CardNode.tsx) did exactly that, so it's
 * been removed there; this rule's own \`background\`/\`backdrop-filter\` were
 * always full-bleed within whatever box the element occupies and did not
 * need to change.
 * CLIENT-136 fix (docs/client/Canvas.md, "Card flip", project-owner decision
 * 2026-07-23): "That strip leans noticeably more transparent than the
 * selection toolbar's own blur ... it read too solid/heavy in live
 * testing". The 60% figure above was already less opaque than the
 * selection toolbar's 70% (\`.marble-selection-toolbar\`), but only by 10
 * points -- not the "noticeably more transparent" gap the doc now calls
 * for. Dropped to 35% opaque (65% transparent), a clearly wider gap below
 * the toolbar's 70%. \`blur(6px)\` is left unchanged: the backdrop blur
 * itself (not the opacity) is what keeps whatever busy card content sits
 * behind the strip from reading through as sharp shapes, so text drawn on
 * top stays legible against a softened wash even at this lower opacity. */
.marble-card-node__side-label {
  background: color-mix(in srgb, var(--background-secondary) 35%, transparent);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
}

/* CLIENT-088 (docs/client/Canvas.md, "Edges": "An edge's label is user-
 * editable ... click into it, type, done -- a blank label renders no text,
 * it does not need one"). A small padded pill (not a bare, unstyled string
 * sitting directly on the line), matching the same backdrop-blur "floating
 * chrome" language the selection toolbar/card flip label already use, so a
 * Card's, Group's, and Edge's own floating affordances read as one
 * consistent system. The editor input resets the browser's own UA text-field
 * chrome the same way CardNode.tsx's \`CardTitleEditor\` already does, so
 * entering label Editing doesn't introduce a jarring opaque box.
 *
 * CLIENT-212 (project-owner decision 2026-08-30, superseding this rule's own
 * original "so an empty label still leaves a real, discoverable click
 * target": that empty pill read as visibly broken/unstyled, not helpful --
 * MarbleEdge.tsx now renders this element only when there's an actual label
 * (or the input below, while editing), never as an empty hitbox). */
.marble-edge__label {
  padding: 2px 8px;
  min-width: 12px;
  min-height: 1em;
  border-radius: 999px;
  font-size: 11px;
  cursor: text;
  background: color-mix(in srgb, var(--background-secondary) 60%, transparent);
  backdrop-filter: blur(6px);
  -webkit-backdrop-filter: blur(6px);
  color: var(--text-normal);
}

.marble-edge__label-editor {
  padding: 2px 8px;
  border: 1px solid var(--interactive-accent);
  border-radius: 999px;
  outline: none;
  background: var(--background-primary);
  color: var(--text-normal);
  font: inherit;
  font-size: 11px;
}

/* CLIENT-094/CLIENT-228 (docs/client/Client.md, "Settings": "grouped
 * sections with their own headings, consistent spacing between rows, and
 * properly centered/aligned controls -- not one undifferentiated block of
 * unstyled text and inputs run together"). view/SettingsTab.tsx mounts this
 * directly into Obsidian's own Settings containerEl (no floating-panel
 * chrome of its own needed -- that container already supplies the
 * modal-like page frame). CLIENT-228 (live-testing report 2026-09-08:
 * "buttons very narrow, text scattered to the edges, no headers at all,
 * nothing is readable") replaced the below-content section divider and
 * undifferentiated row layout below with Obsidian's own native settings-tab
 * anatomy (design-subagent-proposed direction): a hairline *above* each new
 * section's heading instead of below the previous section's last row, a
 * hairline between consecutive rows within a section, and note text capped
 * to a readable measure instead of running edge-to-edge. */
.marble-settings-page {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.marble-settings-section {
  display: flex;
  flex-direction: column;
}

.marble-settings-section + .marble-settings-section {
  margin-top: 18px;
  padding-top: 8px;
  border-top: 1px solid var(--background-modifier-border);
}

.marble-settings-section__heading {
  margin: 0;
  padding: 10px 0;
  font-size: var(--font-ui-medium);
  font-weight: 600;
  color: var(--text-normal);
}

.marble-settings-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 10px 0;
}

/* A row immediately following another row gets its own hairline, so a
 * section with several rows reads as a scannable list. A row that instead
 * follows a \`__note\` paragraph (e.g. the Gemini key field's "Get a key..."
 * note, or the Claude/Codex CLI note) skips the hairline -- the note stays
 * visually attached to the row above it via its own negative top margin,
 * so a row immediately after a note would otherwise double up the visual
 * break. This falls out of the adjacent-sibling combinator for free: it
 * only matches when the previous sibling is itself a \`.marble-settings-row\`. */
.marble-settings-row + .marble-settings-row {
  border-top: 1px solid var(--background-modifier-border);
}

.marble-settings-row__label {
  flex: 1;
  color: var(--text-normal);
}

.marble-settings-row__control {
  flex: 0 1 320px;
  min-width: 220px;
  height: var(--input-height);
  padding: 0 8px;
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-s);
  background: var(--background-modifier-form-field);
  color: var(--text-normal);
  font: inherit;
  box-sizing: border-box;
}

/* Number fields (review grace period, canvas snapshot threshold) hold a
 * couple of digits -- the shared 320px/220px-min sizing above is right for
 * the URL/path/key fields but reads as arbitrary on a field this short. */
input[type="number"].marble-settings-row__control {
  flex: 0 0 88px;
  min-width: 0;
}

/* Live-testing report 2026-09-07: the Provider select also carries
 * Obsidian's own \`dropdown\` class now, so it renders with Obsidian's
 * native chevron/background-image and right-aligned value text, matching
 * every other settings dropdown in the app instead of looking like a bare
 * unstyled control. The shared \`.marble-settings-row__control\` rule's own
 * \`background\`/\`border\` shorthands would otherwise wipe out \`.dropdown\`'s
 * background-image (a shorthand resets every sub-property it doesn't
 * name) -- unset both here so \`.dropdown\`'s own values win. (CLIENT-228:
 * the old CLIENT-214 select-clipping patch that used to sit here is gone --
 * the shared rule above now sizes every control, select included, via
 * \`height: var(--input-height)\` instead of vertical padding, so the
 * padding-vs-native-height fight that patch worked around no longer exists.) */
select.marble-settings-row__control.dropdown {
  background: revert;
  border: revert;
}

/* Design-subagent direction (CLIENT-228): visually match every other row's
 * label-left/control-right layout without reordering the DOM -- the
 * checkbox \`<input>\` still precedes its label text (SettingsForm.tsx), so
 * the native "click anywhere in the \`<label>\`" behavior is unchanged;
 * \`row-reverse\` only flips which side each ends up on screen. */
.marble-settings-row--checkbox {
  flex-direction: row-reverse;
}

.marble-settings-row--checkbox input[type="checkbox"] {
  accent-color: var(--interactive-accent);
}

.marble-settings-row--stacked {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
}

/* Was entirely unstyled -- CLIENT-228's live-testing report's "text
 * scattered to the edges" traced partly to these \`role="note"\` paragraphs
 * rendering at the browser's default <p> margin, full row width. A muted,
 * smaller, capped-measure treatment matches Obsidian's native
 * setting-item-description text; the negative top margin snugs a note to
 * the row it explains instead of floating as its own disconnected paragraph. */
.marble-settings-row__note {
  margin: -4px 0 10px;
  padding: 0;
  max-width: 60ch;
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
  line-height: 1.4;
}

.marble-settings-form__system-prompt {
  min-height: 160px;
  padding: 8px 12px;
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-s);
  background: var(--background-modifier-form-field);
  color: var(--text-normal);
  font: inherit;
  box-sizing: border-box;
  resize: vertical;
}

/* CLIENT-155: the read-only Base System Prompt block, shown above the
 * editable override textarea above. A muted background (rather than
 * .marble-settings-form__system-prompt's editable-field background) and,
 * as of CLIENT-228, a monospace font both signal "display only" at a
 * glance, matching this task's "visibly non-editable" acceptance. */
.marble-settings-form__base-system-prompt {
  max-height: 160px;
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--background-modifier-border);
  border-radius: var(--radius-s);
  background: var(--background-secondary);
  color: var(--text-muted);
  font-family: var(--font-monospace);
  font-size: var(--font-ui-smaller);
  white-space: pre-wrap;
  overflow-y: auto;
  box-sizing: border-box;
}

.marble-settings-base-prompt__status {
  margin: 0;
  color: var(--text-muted);
  font-size: var(--font-ui-small);
}

/* CLIENT-094 (docs/client/Client.md, "Login / logout": "The registration/
 * login form's own fields have real spacing between them ... rather than
 * reading as one squeezed-together block"). Same "label as a small flex
 * column" shape as .marble-add-source-modal__label above. */
.marble-login-form {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.marble-login-form__heading {
  margin: 0;
}

.marble-login-form__field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.marble-login-form__actions {
  display: flex;
  gap: 8px;
}

/* CLIENT-087 (docs/client/Canvas.md, "Edges": "A card's connection points
 * are only visible on hover/near-proximity of the pointer, not permanently
 * rendered dots -- clicking or dragging one highlights it in the theme's
 * accent color while active"). @xyflow/react's own default
 * \`.react-flow__handle\` (dist/style.css) paints every handle with an
 * unconditional background/border, so it's a permanently-visible dot at
 * rest -- these rules override that default rather than layering on top of
 * it. Hidden via \`opacity: 0\`, not \`display: none\`/\`visibility: hidden\`:
 * CardNode.tsx's own CLIENT-048 comment already established that every
 * connectable handle carries React Flow's \`connectionindicator\` class
 * essentially all the time (it is NOT a "someone is mid-drag" signal, just
 * "this handle is currently connectable"), which is what actually grants the
 * handle \`pointer-events: all\` -- so \`opacity\` is the one hiding mechanism
 * that leaves that existing hit-area alone, letting a handle be dragged from
 * the instant it's revealed by proximity rather than needing a second
 * reveal-then-click.
 *
 * Revealed (opacity 1) by \`.marble-card-node-frame:hover\` -- the whole card
 * counts as "near-proximity", not just the handle's own 6px dot -- and kept
 * visible independently by the handle's own \`:hover\` or React Flow's
 * \`connectingfrom\` class (set on a handle for the entire duration of a drag
 * that started on it, regardless of where the pointer has since moved, so an
 * in-progress drag's origin handle never vanishes mid-gesture even after the
 * pointer leaves the card's box). Only \`:hover\`/\`connectingfrom\` (not mere
 * card-hover reveal) also turns the handle accent-colored, matching "clicking
 * or dragging one highlights it ... while active" -- a sibling handle merely
 * revealed by the card being hovered stays the plain default color until it
 * is itself the one being hovered or dragged.
 *
 * CLIENT-145 (docs/client/Canvas.md, "Card flip"): targets \`.marble-card-
 * node-frame\` (CardNode.tsx's own outermost, never-remounted element) rather
 * than \`.marble-card-node\` (now the inner, key={side}-remounted card body)
 * -- the Handles themselves stayed frame-level siblings of that body, not
 * its descendants, precisely so a flip can't disturb them, and this
 * selector has to track that same element to keep resolving.
 *
 * Live-testing report 2026-09-07 (project-owner decision, revising the
 * "whole card counts as near-proximity" reveal above): while a card is
 * actively being edited (\`data.editing\`, \`.marble-card-node-frame--
 * editing\`), hovering it no longer reveals its handles -- editing is a
 * text-focused activity, and connection dots floating over the card while
 * typing read as noise, not an affordance. A drag already in progress from
 * before editing started (\`connectingfrom\`) still keeps its own handle
 * visible regardless, same as always -- this only narrows the passive
 * hover-reveal, never an active gesture. */
.marble-card-node-frame .react-flow__handle {
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease, border-color 120ms ease;
}

.marble-card-node-frame:not(.marble-card-node-frame--editing):hover .react-flow__handle,
.marble-card-node-frame .react-flow__handle:hover,
.marble-card-node-frame .react-flow__handle.connectingfrom {
  opacity: 1;
}

.marble-card-node-frame .react-flow__handle:hover,
.marble-card-node-frame .react-flow__handle.connectingfrom {
  background-color: var(--interactive-accent);
  border-color: var(--interactive-accent);
}

/* CLIENT-183 (project-owner report 2026-08-03, live testing: typing "[["
 * inside a card's front/back should bring up a live-filtered vault-file
 * suggester, matching Obsidian's own native link-suggestion popup for a
 * normal note -- CardEditor's plain <textarea> has none of Obsidian's core
 * editor-suggest extensions attached, so this is a purpose-built popup
 * instead, WikilinkSuggestPopup.tsx). Portaled into the same shared node
 * \`.marble-selection-toolbar-portal\` above already provides (that
 * component's own comment explains why this needs no z-index reasoning of
 * its own) -- \`position: fixed\` here, with real viewport pixel coordinates
 * supplied inline by the component, is what lets it track the caret
 * regardless of the Canvas's own pan/zoom transform. \`pointer-events: auto\`
 * is needed for the same reason \`.marble-selection-toolbar\` (above) sets it
 * -- the shared portal container itself is \`pointer-events: none\` so it
 * doesn't block clicks through to the Canvas everywhere nothing is rendered
 * inside it.
 *
 * Token set mirrors \`.marble-selection-toolbar__submenu\` above (8px blur,
 * \`--background-secondary\`-derived translucent fill, 1px border, restrained
 * shadow) since this is the same kind of small floating popup, just a
 * vertical list instead of a row of icon buttons. \`max-height\` +
 * \`overflow-y: auto\` caps how tall the list can grow when a query matches
 * many files, matching \`filterVaultFiles\`'s own 20-result cap
 * (wikilinkSuggest.ts) with a real visible scroll affordance rather than an
 * unbounded popup running off-screen. */
.marble-wikilink-suggest {
  /* CLIENT-185: relative to the portal node it's rendered into (itself
   * \`position: absolute\`), not the viewport -- Obsidian's own \`contain:
   * strict\` on the active workspace leaf gives \`position: fixed\` a
   * containing block other than the true viewport, which is what broke this
   * popup's positioning in the first place. See caretCoordinates.ts's own
   * comment for the full story. */
  position: absolute;
  margin: 0;
  padding: 4px;
  list-style: none;
  min-width: 200px;
  max-width: 320px;
  max-height: 220px;
  overflow-y: auto;
  pointer-events: auto;
  background: color-mix(in srgb, var(--background-secondary) 90%, transparent);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  border: 1px solid var(--background-modifier-border);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
}

.marble-wikilink-suggest__item {
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--text-normal);
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

/* The keyboard-highlighted (ArrowUp/ArrowDown) or hovered option -- the same
 * accent-fill treatment Obsidian's own native suggester uses for its
 * currently-highlighted row. */
.marble-wikilink-suggest__item--active {
  background: var(--interactive-accent);
  color: var(--text-on-accent);
}

/* CLIENT-203: the vault-scoped note suggester (VaultNoteSuggest.tsx) used by
 * both AddSourceModal's Vault Note dialog and ContextMenu's "Add note from
 * vault" submenu, replacing the native-OS \`<input type="file">\` treatment
 * both used before. Laid out inline in normal flow (unlike
 * \`.marble-wikilink-suggest\` above, which floats \`position: absolute\`
 * over a caret) since both hosts already give it a sized container of its
 * own -- the per-type dialog body, or a \`.marble-selection-toolbar__submenu\`
 * anchored below its trigger button -- rather than a page it needs to float
 * over. Search input styled like the rest of the design system's text
 * fields; the list below reuses the exact same active-highlight/row
 * treatment \`.marble-wikilink-suggest\` establishes, just as a static block
 * instead of a floating popup. */
.marble-vault-note-suggest {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.marble-vault-note-suggest__input {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--background-modifier-border);
  border-radius: 4px;
  background: var(--background-primary);
  color: var(--text-normal);
  font: inherit;
}

.marble-vault-note-suggest__list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 220px;
  overflow-y: auto;
}

.marble-vault-note-suggest__item {
  padding: 4px 8px;
  border-radius: 4px;
  color: var(--text-normal);
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}

.marble-vault-note-suggest__item--active {
  background: var(--interactive-accent);
  color: var(--text-on-accent);
}

.marble-vault-note-suggest__empty {
  padding: 4px 8px;
  color: var(--text-muted);
  font-size: 13px;
}

/* Alignment/snap guide lines (project-owner request 2026-12-09, matching
 * native Obsidian Canvas: "dragging a node, its edges and center snap to
 * the edges and centers of other items on screen, and guide lines show
 * what it lined up with"). \`--interactive-accent\` (not a hardcoded
 * color, same token system as every other rule in this file) reads clearly
 * against both a light and dark theme's own canvas background. \`pointer-
 * events: none\` so the guide never intercepts the drag it's only ever
 * drawn in response to; a dashed 1px line (vs. the selection rubber-band's
 * own solid rect, Canvas.tsx) keeps it visually distinct from an actual
 * selection box. Purely a live-gesture overlay -- Canvas.tsx clears it the
 * instant the drag ends, same as \`liveNodeOverrides\` itself. */
.marble-alignment-guide {
  pointer-events: none;
  z-index: 5;
  background-image: repeating-linear-gradient(
    to bottom,
    var(--interactive-accent) 0,
    var(--interactive-accent) 4px,
    transparent 4px,
    transparent 8px
  );
}

.marble-alignment-guide--vertical {
  width: 1px;
}

.marble-alignment-guide--horizontal {
  height: 1px;
  background-image: repeating-linear-gradient(
    to right,
    var(--interactive-accent) 0,
    var(--interactive-accent) 4px,
    transparent 4px,
    transparent 8px
  );
}

/* Group-resize bounding-box overlay (docs/client/Canvas.md, "Resize a
 * multi-selection", rewritten 2026-12-11 to match native Obsidian Canvas --
 * a reference recording showed a 2+ card selection gets exactly one resize
 * handle set, on the selection's own bounding box, not one per card).
 * \`pointer-events: none\` on the box itself, same reasoning as the
 * alignment guide above -- only the 8 \`&__handle\` children (explicitly
 * re-enabled, \`position: absolute\` so they escape the parent's own
 * pointer-events: none) are ever meant to catch a pointer. No visible
 * border line, same call CLIENT-049's own \`.react-flow__resize-control.line\`
 * already made for the single-card case (each selected card's own
 * highlight border is the visual indicator) -- this box exists only to
 * position the 8 handles. \`translate(-50%, -50%)\` centers each handle dot
 * exactly on its corner/edge point regardless of the parent's own size,
 * the same convention \`@xyflow/react\`'s own resize-control dots use. */
.marble-group-resize-overlay {
  pointer-events: none;
  z-index: 5;
}

.marble-group-resize-overlay__handle {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 8px;
  height: 8px;
  border: 1px solid var(--background-primary);
  border-radius: 50%;
  background-color: var(--interactive-accent);
  pointer-events: auto;
}
`;

export const MARBLE_STYLE_ELEMENT_ID = "marble-app-layout-styles";

/** Safe to call on every AppLayout mount (CanvasView.tsx may mount more than
 * one Marble view) — reuses the existing element by id rather than a
 * module-level boolean so it also survives hot-reload/multiple bundles,
 * without ever creating a duplicate `<style>` tag.
 *
 * CLIENT-168 (project-owner report 2026-08-02, live testing: a just-shipped
 * card-flip CSS rewrite had visibly no effect — the card still ran the old
 * 2D crossfade). Root cause: this used to *no-op* entirely once an element
 * with this id already existed (`if (...) return;`), on the theory that only
 * the DOM-duplication needed guarding against. That theory missed Obsidian's
 * own plugin lifecycle: `disablePlugin`/`enablePlugin` (this app's own dev-
 * reload path, and also how Obsidian applies a real plugin *update* for end
 * users who don't restart the app) tears down and re-runs this module's
 * `onload()` without ever removing this `<style>` tag first (there's no
 * matching removal in `onunload()`) — so every reload after the very first
 * one in a given Obsidian session kept the *original* stylesheet frozen in
 * place forever, no matter how many times a fresh build actually shipped
 * newer `MARBLE_STYLES`. Reusing the existing element but always overwriting
 * its `textContent` keeps the "never duplicate the tag" guarantee while
 * actually picking up whatever styles.ts currently says on every call. */
export function injectMarbleStyles(): void {
  if (typeof document === "undefined") return;
  const style = document.getElementById(MARBLE_STYLE_ELEMENT_ID) ?? document.createElement("style");
  style.id = MARBLE_STYLE_ELEMENT_ID;
  // CLIENT-070: KaTeX's own layout CSS rides along in the same tag, for the
  // identical "styles.css gets clobbered by esbuild" reason — see
  // katexStyles.ts's own comment.
  style.textContent = MARBLE_STYLES + "\n" + KATEX_STYLES;
  if (!style.isConnected) document.head.appendChild(style);
}
