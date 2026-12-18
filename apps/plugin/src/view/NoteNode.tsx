// The custom NoteNode (CLIENT-190, docs/data-model/NoteNode.md: "A NoteNode
// places an existing vault note directly onto the Canvas ... rendered
// one-sided (no front/back, no flip)"). Reads the referenced vault file live
// (`app.vault.cachedRead`) and renders it through the CLIENT-188
// ObsidianMarkdown host with the note's own `filePath` as `sourcePath` --
// full parity with opening that note normally in Obsidian ("Rendering",
// NoteNode.md). Movable/resizable/colorable/connectable like a Card, but
// one-sided: no flip button, no Front/Back labels, no review chrome -- a
// NoteNode carries no `reviewEnabled`/`defaultSide`/`front`/`back` at all
// (packages/types/src/note.ts).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Handle,
  NodeResizer,
  Position,
  useUpdateNodeInternals,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import type { NoteNode as NoteNodeEntity } from "@marble/types";
import type { App, TAbstractFile, TFile } from "obsidian";
import { ASSUMED_CARD_WIDTH, ASSUMED_CARD_HEIGHT } from "@marble/shared";
import { useOptionalAppState, useOptionalAppStore, useOptionalObsidian } from "../state/context.js";
import { addContextPillForSelection, deleteNote, exitNoteEditMode, resizeNote, setNoteColor } from "../state/actions.js";
import { computeNoteToolbarAnchor } from "./canvasAdapter.js";
import { resizeFrameFromParams } from "./resizeFrame.js";
import { ObsidianMarkdown } from "./ObsidianMarkdown.js";
import {
  createEmbeddedMarkdownEditor,
  isEmbeddedMarkdownEditorAvailable,
  type EmbeddedMarkdownEditorHandle,
} from "./embeddedMarkdownEditor.js";
import { ColorPresetSwatches, SelectionToolbar, ToolbarSubmenu } from "./SelectionToolbar.js";
import { ChangeColorIcon } from "./icons.js";

export type NoteFlowNode = Node<
  {
    note: NoteNodeEntity;
    locked: boolean;
    // CLIENT-208 (docs/data-model/NoteNode.md, "Editing"): mirrors
    // `CardFlowNode`'s own `editing` flag, off `selection.editingNoteId`
    // (canvasAdapter.ts's `notesToFlowNodes`) instead of `editingCardId`.
    editing: boolean;
    onAskAi?: () => void;
  },
  "note"
>;

const NOTE_BORDER_RADIUS = 12;

/** Structural `TFile` check, not `instanceof` -- the "obsidian" package ships
 * zero runtime JS under vitest (ObsidianMarkdown.tsx's own doc comment), so
 * this stays testable against a plain `{ path, extension }` object, the same
 * convention view/canvasFileEvents.ts's own `isReliefFile` already
 * established (a `TFile` is the only `TAbstractFile` subtype with an
 * `extension` field). */
function isTFile(file: TAbstractFile | null | undefined): file is TFile {
  return !!file && "extension" in file;
}

function basename(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? filePath : filePath.slice(slash + 1);
}

/**
 * CLIENT-208 (docs/data-model/NoteNode.md, "Editing": "Track the last
 * self-written content ... and skip the display-reload/setContent churn when
 * an incoming modify event's content matches what was just self-written").
 * Exported as its own pure decision function (rather than inlined at its one
 * call site below) so the self-write guard is directly unit-testable without
 * needing to prove a React re-render did or didn't happen. `lastSelfWritten:
 * null` (no self-write has happened yet) never matches, regardless of
 * `readContent`.
 */
export function isSelfWrittenModify(readContent: string, lastSelfWritten: string | null): boolean {
  return lastSelfWritten !== null && readContent === lastSelfWritten;
}

// CLIENT-208 (docs/data-model/NoteNode.md, "Editing"): "clicking into it
// mounts the same embedded-editor seam a Card uses". A thin dispatcher
// between the two actual editor surfaces below -- `LivePreviewNoteEditor`
// (native Live Preview via `embeddedMarkdownEditor.ts`, the same seam
// CardNode.tsx's own `CardEditor` uses) and `FallbackNoteEditorTextarea` (the
// permanent safety net) -- mirroring `CardEditor`'s own up-front decision so
// whichever one actually renders gets a genuine first mount, same reasoning
// as that component's own doc comment. Unlike Card's editor, there is no
// front/back side, no wikilink suggest/bracket-pairing/paste-image handling,
// and no per-keystroke store write -- a NoteNode's content lives only in the
// vault file (docs/data-model/NoteNode.md: "Content is never copied into
// .relief"), so this only ever needs to get a value in, and hand the final
// value back once editing ends (`onCommit`, called on blur/Escape).
function NoteEditor({
  app,
  content,
  locked,
  onCommit,
}: {
  app: App;
  content: string;
  locked: boolean;
  onCommit: (value: string) => void;
}): React.JSX.Element {
  const [canAttemptEmbedded] = useState(() => isEmbeddedMarkdownEditorAvailable(app));
  const [forceFallback, setForceFallback] = useState(false);

  if (canAttemptEmbedded && !forceFallback) {
    return (
      <LivePreviewNoteEditor
        app={app}
        content={content}
        locked={locked}
        onCommit={onCommit}
        onUnavailable={() => setForceFallback(true)}
      />
    );
  }

  return <FallbackNoteEditorTextarea content={content} locked={locked} onCommit={onCommit} />;
}

function LivePreviewNoteEditor({
  app,
  content,
  locked,
  onCommit,
  onUnavailable,
}: {
  app: App;
  content: string;
  locked: boolean;
  onCommit: (value: string) => void;
  onUnavailable: () => void;
}): React.JSX.Element {
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();
  // Read via a ref (kept fresh every render, same as CardNode.tsx's own
  // `LivePreviewCardEditor` `lockedRef`) so a `locked` transition while this
  // exact editor instance happens to still be mounted doesn't leave a stale
  // guard in the `onBlur`/`onEscape` closures below -- belt-and-suspenders
  // only, since Canvas.tsx already keeps a locked NoteNode out of edit mode
  // in the first place.
  const lockedRef = useRef(locked);
  lockedRef.current = locked;
  // The editor's own latest value, updated on every `onChange` -- committed
  // (once) on blur/Escape rather than per-keystroke (docs/data-model/
  // NoteNode.md, "Editing": "not per-keystroke").
  const latestValueRef = useRef(content);

  const embedHostRef = useRef<HTMLDivElement | null>(null);
  const embedHandleRef = useRef<EmbeddedMarkdownEditorHandle | null>(null);

  useLayoutEffect(() => {
    if (!embedHostRef.current) {
      onUnavailable();
      return undefined;
    }
    const handle = createEmbeddedMarkdownEditor(app, embedHostRef.current, {
      value: content,
      onChange: (value) => {
        latestValueRef.current = value;
      },
      onBlur: () => {
        if (lockedRef.current) return;
        onCommit(latestValueRef.current);
      },
      onEscape: () => {
        if (lockedRef.current) return;
        onCommit(latestValueRef.current);
      },
    });
    embedHandleRef.current = handle;
    if (!handle) {
      onUnavailable();
      return undefined;
    }
    handle.focusAt(content.length);
    return () => {
      handle.destroy();
      embedHandleRef.current = null;
    };
    // Mount only, deliberately -- this editor instance lives for exactly one
    // Editing session (CardNode.tsx's own `LivePreviewCardEditor` mount
    // effect makes the identical choice, same reasoning).
  }, []);

  return (
    <div
      ref={embedHostRef}
      className="marble-note-node__editor nodrag nowheel"
      aria-label="Edit note"
      style={{
        flex: "1 1 auto",
        width: "100%",
        minWidth: 0,
        minHeight: 0,
        boxSizing: "border-box",
        overflowY: "auto",
      }}
      onClick={stop}
      onDoubleClick={stop}
      onMouseDown={stop}
    />
  );
}

// Fallback inline Markdown editor -- renders whenever the live-preview path
// above isn't usable, the permanent safety net `embeddedMarkdownEditor.ts`
// promises (mirroring CardNode.tsx's own `FallbackCardEditorTextarea`,
// scaled down to what a NoteNode actually needs: no wikilink suggest/
// bracket-pairing/paste-image handling, uncontrolled for the same CLIENT-182
// dictation-safety reasoning as Card's own fallback -- `defaultValue`, not
// `value`, so nothing here ever fights whatever's live-editing the DOM node).
function FallbackNoteEditorTextarea({
  content,
  locked,
  onCommit,
}: {
  content: string;
  locked: boolean;
  onCommit: (value: string) => void;
}): React.JSX.Element {
  const stop = (event: { stopPropagation: () => void }): void => event.stopPropagation();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
    // Mount only, deliberately -- same reasoning as CardNode.tsx's own
    // `FallbackCardEditorTextarea` cursor-placement effect.
  }, []);

  return (
    <textarea
      ref={textareaRef}
      className="marble-note-node__editor nodrag nowheel"
      aria-label="Edit note"
      defaultValue={content}
      readOnly={locked}
      style={{
        flex: "1 1 auto",
        width: "100%",
        minWidth: 0,
        minHeight: 0,
        boxSizing: "border-box",
        margin: 0,
        padding: "5px",
        border: "none",
        outline: "none",
        resize: "none",
        background: "transparent",
        color: "inherit",
        font: "inherit",
        overflowY: "auto",
        overflowWrap: "break-word",
        whiteSpace: "pre-wrap",
      }}
      onBlur={(event) => {
        if (locked) return;
        onCommit(event.target.value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.currentTarget.blur();
      }}
      onClick={stop}
      onDoubleClick={stop}
      onMouseDown={stop}
    />
  );
}

// Selected-state floating toolbar (docs/client/Canvas.md, "Selection
// toolbars": every selectable object gets "the same single, unified floating
// toolbar treatment"). Built on the same shared `SelectionToolbar` shell
// CardToolbar/EdgeToolbar/GroupToolbar already use.
//
// CLIENT-225 (project-owner live-testing report 2026-09-07: a selected
// NoteNode's toolbar "should be the same popup as a regular card's, minus
// Review"). Card's own full action set (CardToolbar above) is Ask AI,
// Enable/Disable Review, Default Side, Change Color, Delete -- each decided
// against NoteNode.md rather than copied wholesale: Enable/Disable Review is
// excluded (NoteNode.md: "no reviewEnabled at all", the task's own explicit
// carve-out); Default Side is excluded too -- not left ambiguous, since
// NoteNode.md already settles it independently of this task ("No front/back,
// no defaultSide ... a one-sided node has no meaning under any of these
// (Card-only concepts)"); Change Color and Delete were already here
// unchanged. Ask AI is the one net-new addition, wired through the exact
// same `addContextPillForSelection` call CardToolbar/GroupToolbar already
// make (SelectionToolbar's own dedicated leftmost slot) -- no duplicated
// pinning logic. That function's own existing, unchanged guard (CLIENT-190,
// state/actions.ts: "a NoteNode is not part of the Local Context / Context
// Pills pipeline in v1") still no-ops the actual pin for a "note" selection
// context, the same as it already does for "none" -- this task adds the
// visible parity button and the chat-panel-expand behavior every other Ask
// AI button already provides, not a new Local-Context capability for
// NoteNode (extending Context Pills to Notes is a docs/client/Chat.md
// decision, outside this task's refs/scope). Delete lives here (unlike
// GroupToolbar, which omits it) since a NoteNode has no dedicated right-click
// context menu (no owner decision established one, docs/client/Canvas.md's
// "Input bindings" only names empty canvas/edge/group) -- without it here,
// Delete would be keyboard-only.
function NoteToolbar({
  note,
  locked,
  onAskAi,
}: {
  note: NoteNodeEntity;
  locked: boolean;
  onAskAi?: () => void;
}): React.JSX.Element {
  const store = useOptionalAppStore();
  const viewport = useOptionalAppState((state) => state.viewport, { zoom: 1, pan: { x: 0, y: 0 } });
  const [colorOpen, setColorOpen] = useState(false);

  return (
    <SelectionToolbar
      className="marble-note-node__toolbar"
      anchor={computeNoteToolbarAnchor(note, viewport)}
      onAskAi={
        store
          ? () => {
              addContextPillForSelection(store);
              onAskAi?.();
            }
          : undefined
      }
    >
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-button marble-note-node__toolbar-color-toggle"
          aria-label="Change color"
          aria-expanded={colorOpen}
          disabled={locked}
          onClick={() => setColorOpen((current) => !current)}
        >
          <ChangeColorIcon />
        </button>
        {colorOpen && (
          <ToolbarSubmenu>
            <ColorPresetSwatches
              locked={locked}
              onSelect={(preset) => {
                if (!store) return;
                setNoteColor(store, note.id, preset);
                setColorOpen(false);
              }}
            />
            <input
              type="color"
              className="marble-note-node__toolbar-color"
              aria-label="Custom color"
              value={note.color ?? "#ffffff"}
              disabled={locked}
              onChange={(event) => {
                if (!store) return;
                setNoteColor(store, note.id, event.target.value);
              }}
            />
          </ToolbarSubmenu>
        )}
      </div>
      <button
        type="button"
        className="marble-button marble-note-node__toolbar-delete"
        disabled={locked}
        onClick={() => {
          if (!store) return;
          deleteNote(store, note.id);
        }}
      >
        Delete
      </button>
    </SelectionToolbar>
  );
}

export function NoteNode({ data, selected }: NodeProps<NoteFlowNode>): React.JSX.Element {
  const { note, locked, editing, onAskAi } = data;
  const obsidian = useOptionalObsidian();
  const app = obsidian?.app ?? null;
  const store = useOptionalAppStore();

  // Live vault content (docs/data-model/NoteNode.md, "File lifecycle":
  // "Edited: the NoteNode re-renders live from the vault file" / "Deleted/
  // missing: ... a distinct 'missing note' placeholder"). `content: null`
  // while `missing` is false means "not loaded yet" (first render, before
  // the effect below resolves) -- `ObsidianMarkdown` renders that as an
  // empty pass, same as a card whose Markdown is still empty.
  const [content, setContent] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);

  // CardNode.tsx's own comment on `useUpdateNodeInternals` (CLIENT-045's
  // arrows-from-the-wrong-point bug, root-caused 2026-09-11) applies
  // identically here -- NoteNode gets the exact same four-side Handles
  // (below) and the exact same fixed-`measured`-size treatment
  // (canvasAdapter.ts's `notesToFlowNodes`), so it's equally exposed to
  // `@xyflow/system` freezing a bad one-shot handle measurement forever.
  // `DOMMatrixReadOnly` guard: see CardNode.tsx's own comment (same jsdom
  // gap vitest.setup.ts already documents; real Obsidian/Electron always
  // has it).
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    if (typeof window.DOMMatrixReadOnly === "function") updateNodeInternals(note.id);
  }, [note.id, updateNodeInternals]);

  // CLIENT-208 (docs/data-model/NoteNode.md, "Editing": "The existing
  // vault->node watcher ... must self-suppress for a write the node itself
  // just made -- tracking the last self-written content, the same pattern
  // CardNode already uses for its own editor"). Set by `commitNoteEdit`
  // below the instant a vault write is issued; `load()`'s own "modify"-
  // triggered pass compares against this so the resulting self-fired
  // "modify" event doesn't redundantly reload/race content this component
  // just wrote itself. Deliberately *not* cleared back to `null` afterward
  // -- a stale match only ever short-circuits a `load()` pass that would
  // have set `content` to the exact same value anyway, so there is nothing
  // to correct by clearing it, and clearing would just reopen the very race
  // this guard exists to close if the vault's own "modify" event happens to
  // fire more than once for the same write (observed for some sync/watcher
  // setups).
  const lastSelfWrittenContentRef = useRef<string | null>(null);

  useEffect(() => {
    if (!app) return undefined;
    // Per-pass cancellation flag, same reasoning as ObsidianMarkdown.tsx's
    // own `cancelled` -- a stale in-flight `cachedRead` (e.g. from a rapid
    // rename-follow or a fast double "modify" event) must not clobber a
    // newer pass's result.
    let cancelled = false;

    async function load(): Promise<void> {
      const file = app!.vault.getAbstractFileByPath(note.filePath);
      if (!isTFile(file)) {
        if (!cancelled) {
          setMissing(true);
          setContent(null);
        }
        return;
      }
      try {
        const text = await app!.vault.cachedRead(file);
        if (cancelled) return;
        if (isSelfWrittenModify(text, lastSelfWrittenContentRef.current)) {
          // CLIENT-208: this exact content was just written by this
          // component's own editor (`commitNoteEdit` below) -- the vault's
          // resulting "modify" event reached here via `handleModify`, but
          // there is nothing new to display, so skip the reload/re-render
          // churn rather than racing the edit that just committed.
          return;
        }
        setMissing(false);
        setContent(text);
      } catch {
        if (!cancelled) {
          setMissing(true);
          setContent(null);
        }
      }
    }

    void load();

    // Edit-re-render: re-reads this note's own content whenever the vault
    // reports a "modify" for its current path (docs/data-model/NoteNode.md).
    // Plain `Vault.on`/`.off` (an `Events` subclass) rather than
    // `plugin.registerEvent` -- the latter ties cleanup to the *plugin's*
    // lifetime, not this component's, which would leak a listener (closed
    // over a stale `note.filePath`) across every unmount/remount instead of
    // just this effect's own run.
    // Typed as `(file: unknown) => void` (not `(file: TAbstractFile) =>
    // void`) purely so the identical reference also satisfies `Vault.off`'s
    // own signature below -- unlike `on`, obsidian.d.ts's `Events.off` (the
    // base class `Vault.off` inherits, un-overridden for specific event
    // names) is only ever typed generically as `(...data: unknown[]) =>
    // unknown`.
    const handleModify = (file: unknown): void => {
      if ((file as TAbstractFile).path === note.filePath) void load();
    };
    app.vault.on("modify", handleModify);

    return () => {
      cancelled = true;
      app.vault.off("modify", handleModify);
    };
  }, [app, note.filePath]);

  // CLIENT-208 (docs/data-model/NoteNode.md, "Editing": "Each edit debounce-
  // writes back to the real vault file via app.vault.modify() (not per-
  // keystroke)"). Called once per Editing session, on blur/Escape
  // (`NoteEditor`'s `onCommit`) -- never per keystroke, since a NoteNode's
  // content is never held in Application State the way a Card's front/back
  // is (docs/data-model/NoteNode.md: "Content is never copied into
  // .relief"). Sets `lastSelfWrittenContentRef` and the optimistic `content`
  // state *before* awaiting the write, not after, so the vault's own
  // resulting "modify" event -- which can fire before this promise settles
  // -- is already guarded against by the time it reaches `load()` above.
  async function commitNoteEdit(newValue: string): Promise<void> {
    if (app && newValue !== content) {
      const file = app.vault.getAbstractFileByPath(note.filePath);
      if (isTFile(file)) {
        lastSelfWrittenContentRef.current = newValue;
        setContent(newValue);
        try {
          await app.vault.modify(file, newValue);
        } catch {
          // Vault write failed (disk error, permissions) -- the displayed
          // content already reflects the edit locally; the existing vault-
          // watcher above (`handleModify`) will correct it back to whatever
          // the file actually holds on the next external "modify" it does
          // see, the same as any other externally-driven divergence
          // (docs/data-model/NoteNode.md, "File lifecycle").
        }
      }
    }
    if (store) exitNoteEditMode(store);
  }

  // CardNode.tsx's own comment on `CARD_SURFACE` applies identically here --
  // NoteNode's chrome deliberately matches Card's (docs/client/Canvas.md),
  // so it gets the same small `color-mix`-toward-white elevation over the
  // Canvas's own `--background-primary` background (live-testing report
  // 2026-09-11: "карточки должны быть чуть светлее чем фон").
  const NOTE_SURFACE = "color-mix(in srgb, white 6%, var(--background-primary))";
  const backgroundColor = note.color
    ? `color-mix(in srgb, ${note.color} 25%, ${NOTE_SURFACE})`
    : NOTE_SURFACE;

  const frameStyle: React.CSSProperties = {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    width: "100%",
    height: "100%",
    boxSizing: "border-box",
  };

  const noteStyle: React.CSSProperties = {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    display: "flex",
    flexDirection: "column",
    backgroundColor,
    borderWidth: selected ? "2px" : "1px",
    borderStyle: "solid",
    borderColor: selected ? "var(--interactive-accent, #7c3aed)" : "var(--background-modifier-border)",
    borderRadius: `${NOTE_BORDER_RADIUS}px`,
    boxShadow: "0 2px 8px var(--background-modifier-box-shadow, rgba(0, 0, 0, 0.15))",
    boxSizing: "border-box",
    minWidth: `${ASSUMED_CARD_WIDTH}px`,
    minHeight: `${ASSUMED_CARD_HEIGHT}px`,
  };

  return (
    <div className="marble-note-node-frame" style={frameStyle}>
      <div className={["marble-note-node", missing && "marble-note-node--missing"].filter(Boolean).join(" ")} style={noteStyle}>
        <div
          className="marble-note-node__title"
          style={{
            flex: "0 0 auto",
            boxSizing: "border-box",
            padding: "5px 8px",
            fontSize: "0.85em",
            fontWeight: 600,
            opacity: 0.75,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
            borderBottom: "1px solid var(--background-modifier-border)",
          }}
        >
          {basename(note.filePath)}
        </div>
        {/* CLIENT-208: editing swaps this entire div for `NoteEditor`, the
            same sibling-swap CardNode.tsx's own `CardEditor`/read-mode
            content div use -- not nested inside it. */}
        {!missing && editing && app ? (
          <NoteEditor
            app={app}
            content={content ?? ""}
            locked={locked}
            onCommit={(value) => void commitNoteEdit(value)}
          />
        ) : (
          <div
            // CLIENT-213 (docs/client/Canvas.md, "Node rendering" -- project-
            // owner decision 2026-08-30): `nowheel` (React Flow's own default
            // `noWheelClassName`) only applies while this note is `selected`
            // -- `selected` is the closest analogue to Card's `data.editing`
            // gate for the read-mode div (the `editing` gate above already
            // covers the actual Editing state, CLIENT-208). Native Obsidian
            // Canvas only captures a note's internal scroll once it's been
            // entered, so an unfocused note must let the wheel gesture fall
            // through to Canvas.tsx's own `panOnScroll` instead of scrolling
            // this div.
            className={["marble-note-node__content", selected && "nowheel"].filter(Boolean).join(" ")}
            style={{
              flex: "1 1 auto",
              minHeight: 0,
              minWidth: 0,
              padding: "10px",
              overflowY: "auto",
              boxSizing: "border-box",
              overflowWrap: "break-word",
            }}
          >
            {missing ? (
              <span className="marble-note-node__missing">Missing note: {note.filePath}</span>
            ) : (
              <ObsidianMarkdown app={app} sourcePath={note.filePath} markdown={content ?? ""} owner={obsidian?.plugin} />
            )}
          </div>
        )}
      </div>
      {selected && !locked && !editing && (
        <NodeResizer
          minWidth={ASSUMED_CARD_WIDTH}
          minHeight={ASSUMED_CARD_HEIGHT}
          onResizeEnd={(_event, params) => {
            if (!store) return;
            const frame = resizeFrameFromParams(params);
            resizeNote(store, note.id, frame.size, frame.position);
          }}
        />
      )}
      {/* Four-side connection points, identical treatment to CardNode.tsx's
          own Handles -- see that component's own comment for why every side
          is `type="source"` under Canvas.tsx's `connectionMode="loose"`
          (docs/data-model/NoteNode.md, "Edges": "A NoteNode is a full
          participant in the Edge graph"). */}
      <Handle type="source" id="top" position={Position.Top} />
      <Handle type="source" id="right" position={Position.Right} />
      <Handle type="source" id="bottom" position={Position.Bottom} />
      <Handle type="source" id="left" position={Position.Left} />
      {selected && !editing && <NoteToolbar note={note} locked={locked} onAskAi={onAskAi} />}
    </div>
  );
}
