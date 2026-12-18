// Per-target right-click context menu (CLIENT-191, docs/client/Canvas.md,
// "Input bindings": "Right-clicking a Card, Edge, or Group ... opens a
// dedicated context menu for that target (empty canvas / card / edge / group
// each get their own item set, matching native Obsidian Canvas's per-target
// richness ... Right-clicking a target also selects it. Every menu item is a
// thin delegation to the same `state/actions.ts` function its equivalent
// Selected-state toolbar button or keyboard shortcut already calls -- the
// context menu is a second surface over the existing action layer, never a
// second implementation of the action itself.").
//
// RESEARCH NOTE (2026-08-22 cycle): this task's own description asks, as its
// first step, for a live side-by-side comparison against real native
// Obsidian Canvas menus (empty canvas / card / edge / group), recorded
// verbatim rather than guessed from memory. That comparison could not be
// performed this cycle -- no `marble-test-vault` or any live Obsidian/
// Electron process exists in this sandbox (the same limitation CLIENT-188
// already hit twice; see progress.txt). Rather than invent native menu
// contents, every item set below is instead the exact, already-doc-specified
// Selected-state toolbar action set for that object type ("Selection
// toolbars", "A card's toolbar, specifically" / "An Edge: Change Color, Line
// Style, Delete" / "a Group: Change Color, Delete") -- a real, canonical
// source, just not the live-native comparison the task also asks for. See
// this cycle's progress.txt OPEN THREADS for the follow-up a human-driven
// vault session still needs to do: confirm these item sets actually match
// native Canvas's own per-target menus, and identify any native item (e.g.
// empty-canvas "paste", "add note from vault", "zoom to fit") Marble has no
// equivalent for yet.
//
// Ask AI is deliberately not duplicated into any of these menus: it already
// has its own dedicated, always-first slot on every object's floating
// Selected-state toolbar (SelectionToolbar.tsx) and its own trigger surfaces
// elsewhere (AskAiTrigger.tsx) -- no canonical doc calls for a second Ask AI
// entry here, and adding one isn't part of this task's own acceptance list.
//
// A Group's Delete is included here even though GroupNode.tsx's own toolbar
// deliberately omits it (reachable today only via the Delete/Backspace key,
// GroupNode.tsx's own comment) -- a right-click menu is exactly the kind of
// discoverable surface that keyboard-only action is missing. It still calls
// the identical `deleteGroup` export Canvas.tsx's own `onNodesDelete`
// already uses, so there remains only one implementation of the action,
// just one more trigger for it.
import { useState } from "react";
import type { Edge, EdgeArrowStyle, EdgeLineStyle, Group, Position } from "@marble/types";
import type { AppStore } from "../state/appStore.js";
import type { ObsidianEnv } from "../state/context.js";
import { fetchSettings } from "../services/settingsService.js";
import {
  createManualCard,
  deleteEdge,
  deleteGroup,
  goToEdgeSource,
  goToEdgeTarget,
  placeNoteFromVault,
  setEdgeArrowStyle,
  setEdgeColor,
  setEdgeLineStyle,
  setGroupColor,
} from "../state/actions.js";
import { VaultNoteSuggest } from "./VaultNoteSuggest.js";
import { ColorPresetSwatches, ToolbarSubmenu } from "./SelectionToolbar.js";
import {
  ChangeColorIcon,
  LineStyleCurvedIcon,
  LineStyleDashedIcon,
  LineStyleStepIcon,
  LineStyleStraightIcon,
} from "./icons.js";

const LINE_STYLE_OPTIONS: ReadonlyArray<{ value: EdgeLineStyle; label: string; Icon: () => React.JSX.Element }> = [
  { value: "default", label: "Curved", Icon: LineStyleCurvedIcon },
  { value: "straight", label: "Straight", Icon: LineStyleStraightIcon },
  { value: "step", label: "Step", Icon: LineStyleStepIcon },
  { value: "dashed", label: "Dashed", Icon: LineStyleDashedIcon },
];

// CLIENT-195: mirrors MarbleEdge.tsx's own identical `ARROW_STYLE_OPTIONS` --
// see that file's comment for why this uses text labels rather than icons.
const ARROW_STYLE_OPTIONS: ReadonlyArray<{ value: EdgeArrowStyle; label: string }> = [
  { value: "none", label: "None" },
  { value: "forward", label: "One-way" },
  { value: "both", label: "Both" },
];

export type ContextMenuTarget =
  | { kind: "empty"; flowPosition: Position }
  | { kind: "edge"; edge: Edge }
  | { kind: "group"; group: Group };

// A plain sibling rendered after `</ReactFlow>` in Canvas.tsx, hand-
// projecting screen coordinates -- the same escape-hatch pattern the
// pre-existing empty-canvas menu (and the multi-select Group button) already
// established (SelectionToolbarPortal.tsx's own comment documents why this
// approach is needed inside a React-Flow-managed tree).
export function ContextMenu({
  target,
  screenPosition,
  store,
  obsidian,
  onClose,
}: {
  target: ContextMenuTarget;
  screenPosition: Position;
  store: AppStore;
  obsidian: ObsidianEnv | null;
  onClose: () => void;
}): React.JSX.Element {
  return (
    <div
      className="marble-context-menu"
      role="menu"
      style={{ position: "absolute", left: screenPosition.x, top: screenPosition.y, zIndex: 20 }}
    >
      {target.kind === "empty" && (
        <EmptyCanvasMenuItems flowPosition={target.flowPosition} store={store} obsidian={obsidian} onClose={onClose} />
      )}
      {target.kind === "edge" && <EdgeMenuItems edge={target.edge} store={store} onClose={onClose} />}
      {target.kind === "group" && <GroupMenuItems group={target.group} store={store} onClose={onClose} />}
    </div>
  );
}

// CLIENT-046's original single-entry empty-canvas menu (Canvas.md, "Manual
// creation and deletion": a discoverable alternative to double-click-to-
// create) -- unchanged behavior, just moved into this shared component.
function EmptyCanvasMenuItems({
  flowPosition,
  store,
  obsidian,
  onClose,
}: {
  flowPosition: Position;
  store: AppStore;
  obsidian: ObsidianEnv | null;
  onClose: () => void;
}): React.JSX.Element {
  const [vaultNoteOpen, setVaultNoteOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        className="marble-context-menu__item"
        onClick={() => {
          if (!obsidian) {
            createManualCard(store, flowPosition, false);
          } else {
            void fetchSettings(obsidian.app, obsidian.plugin).then(({ defaultReviewMode }) => {
              createManualCard(store, flowPosition, defaultReviewMode);
            });
          }
          onClose();
        }}
      >
        Create Card
      </button>
      {/* CLIENT-190 (docs/data-model/NoteNode.md, "Placement registers a
          Source"): placement entry point, sibling of Create Card above, same
          delegation-only rule -- selecting a note here only resolves its
          vault-relative path and calls `placeNoteFromVault` (state/
          actions.ts), never touching the Canvas/Source itself.
          CLIENT-203: the native-OS-file-picker treatment CLIENT-124/190
          originally used is gone -- this opens the same `VaultNoteSuggest`
          suggester AddSourceModal's own Vault Note type now uses, in a
          submenu anchored below the trigger button (the same shell Change
          Color/Line Style/Arrow Style below already use). No live Obsidian
          env (`obsidian` null, e.g. this file's own test fixtures) means
          there's no vault to pick from, so this item isn't offered at all --
          unlike Create Card above, which still has a sensible no-Obsidian
          fallback. */}
      {obsidian && (
        <div className="marble-selection-toolbar__submenu-anchor">
          <button
            type="button"
            className="marble-context-menu__item"
            aria-haspopup="menu"
            aria-expanded={vaultNoteOpen}
            onClick={() => setVaultNoteOpen((current) => !current)}
          >
            Add note from vault
          </button>
          {vaultNoteOpen && (
            <ToolbarSubmenu>
              <VaultNoteSuggest
                files={obsidian.app.vault
                  .getMarkdownFiles()
                  .map((file) => ({ path: file.path, basename: file.basename }))}
                onSelect={(file) => {
                  void placeNoteFromVault(store, obsidian.app, obsidian.plugin, file.path, flowPosition);
                  onClose();
                }}
              />
            </ToolbarSubmenu>
          )}
        </div>
      )}
    </>
  );
}

// docs/client/Canvas.md, "an Edge: Change Color, Line Style, Delete" --
// exactly EdgeToolbar's own (non-Ask-AI) action set (MarbleEdge.tsx).
function EdgeMenuItems({ edge, store, onClose }: { edge: Edge; store: AppStore; onClose: () => void }): React.JSX.Element {
  const [openSubmenu, setOpenSubmenu] = useState<"color" | "lineStyle" | "arrowStyle" | null>(null);
  const toggleSubmenu = (name: "color" | "lineStyle" | "arrowStyle"): void =>
    setOpenSubmenu((current) => (current === name ? null : name));
  const currentLineStyle: EdgeLineStyle = edge.lineStyle ?? "default";
  const currentArrowStyle: EdgeArrowStyle = edge.arrowStyle ?? "forward";

  return (
    <>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-context-menu__item"
          aria-haspopup="menu"
          aria-expanded={openSubmenu === "color"}
          onClick={() => toggleSubmenu("color")}
        >
          <ChangeColorIcon /> Change Color
        </button>
        {openSubmenu === "color" && (
          <ToolbarSubmenu>
            <ColorPresetSwatches
              locked={false}
              onSelect={(preset) => {
                setEdgeColor(store, edge.id, preset);
                onClose();
              }}
            />
            <input
              type="color"
              aria-label="Custom color"
              value={edge.color ?? "#ffffff"}
              onChange={(event) => {
                setEdgeColor(store, edge.id, event.target.value);
                onClose();
              }}
            />
          </ToolbarSubmenu>
        )}
      </div>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-context-menu__item"
          aria-haspopup="menu"
          aria-expanded={openSubmenu === "lineStyle"}
          onClick={() => toggleSubmenu("lineStyle")}
        >
          Line Style
        </button>
        {openSubmenu === "lineStyle" && (
          <ToolbarSubmenu>
            <div className="marble-edge__toolbar-line-style-options">
              {LINE_STYLE_OPTIONS.map((option) => {
                const Icon = option.Icon;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className="marble-button marble-edge__toolbar-line-style-option"
                    aria-label={option.label}
                    aria-pressed={currentLineStyle === option.value}
                    onClick={() => {
                      setEdgeLineStyle(store, edge.id, option.value);
                      onClose();
                    }}
                  >
                    <Icon />
                  </button>
                );
              })}
            </div>
          </ToolbarSubmenu>
        )}
      </div>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-context-menu__item"
          aria-haspopup="menu"
          aria-expanded={openSubmenu === "arrowStyle"}
          onClick={() => toggleSubmenu("arrowStyle")}
        >
          Arrow Style
        </button>
        {openSubmenu === "arrowStyle" && (
          <ToolbarSubmenu>
            <div className="marble-edge__toolbar-arrow-style-options">
              {ARROW_STYLE_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="marble-button marble-edge__toolbar-arrow-style-option"
                  aria-pressed={currentArrowStyle === option.value}
                  onClick={() => {
                    setEdgeArrowStyle(store, edge.id, option.value);
                    onClose();
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </ToolbarSubmenu>
        )}
      </div>
      {/* CLIENT-196: delegates to the exact same `goToEdgeSource`/
          `goToEdgeTarget` actions EdgeToolbar's own identical buttons call
          (MarbleEdge.tsx) -- a second surface over the existing action
          layer, not a second implementation. */}
      <button
        type="button"
        className="marble-context-menu__item"
        onClick={() => {
          goToEdgeSource(store, edge.id);
          onClose();
        }}
      >
        Go to source
      </button>
      <button
        type="button"
        className="marble-context-menu__item"
        onClick={() => {
          goToEdgeTarget(store, edge.id);
          onClose();
        }}
      >
        Go to target
      </button>
      <button
        type="button"
        className="marble-context-menu__item marble-context-menu__item--destructive"
        onClick={() => {
          deleteEdge(store, edge.id);
          onClose();
        }}
      >
        Delete
      </button>
    </>
  );
}

// docs/client/Canvas.md, "a Group: Change Color, Delete" -- Change Color is
// GroupToolbar's own (non-Ask-AI) action (GroupNode.tsx); Delete delegates to
// the same `deleteGroup` export the Delete/Backspace key already uses
// (Canvas.tsx's `onNodesDelete`) -- see this file's own top comment for why
// it's offered here even though the floating toolbar itself omits it.
function GroupMenuItems({ group, store, onClose }: { group: Group; store: AppStore; onClose: () => void }): React.JSX.Element {
  const [colorOpen, setColorOpen] = useState(false);

  return (
    <>
      <div className="marble-selection-toolbar__submenu-anchor">
        <button
          type="button"
          className="marble-context-menu__item"
          aria-haspopup="menu"
          aria-expanded={colorOpen}
          onClick={() => setColorOpen((current) => !current)}
        >
          <ChangeColorIcon /> Change Color
        </button>
        {colorOpen && (
          <ToolbarSubmenu>
            <ColorPresetSwatches
              locked={false}
              onSelect={(preset) => {
                setGroupColor(store, group.id, preset);
                onClose();
              }}
            />
            <input
              type="color"
              aria-label="Custom color"
              value={group.color}
              onChange={(event) => {
                setGroupColor(store, group.id, event.target.value);
                onClose();
              }}
            />
          </ToolbarSubmenu>
        )}
      </div>
      <button
        type="button"
        className="marble-context-menu__item marble-context-menu__item--destructive"
        onClick={() => {
          deleteGroup(store, group.id);
          onClose();
        }}
      >
        Delete
      </button>
    </>
  );
}
