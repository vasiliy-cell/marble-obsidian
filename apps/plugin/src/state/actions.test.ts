import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { App, Plugin, TFile } from "obsidian";
import type { Canvas, Card, CardLearningState, Edge, Group, NoteNode } from "@marble/types";
import { createAppStore } from "./appStore.js";
import { createInitialAppState } from "./types.js";
import { PluginDatabase } from "../storage/pluginDb.js";
import { loadUndoHistory } from "../services/undoService.js";
import { undoLastTransaction } from "./undo.js";
import { loadReviewHistory } from "../services/reviewHistoryService.js";
import { loadReviewEvents } from "../services/reviewEventsService.js";
import {
  loadCanvasIntoStore,
  saveCanvasFromStore,
  loadChatSessionIntoStore,
  saveChatSessionFromStore,
  appendChatMessage,
  beginAssistantMessage,
  appendAssistantMessageChunk,
  completeAssistantMessage,
  interruptAssistantMessage,
  setChatModel,
  setChatEffort,
  attachCanvasPersistence,
  createEmptyCanvas,
  setViewport,
  focusCard,
  selectCard,
  selectEdge,
  selectGroup,
  clearSelection,
  enterCardEditMode,
  exitCardEditMode,
  enterCardTitleEditMode,
  exitCardTitleEditMode,
  setCardTitle,
  createManualCard,
  addContextPillForSelection,
  removeContextPill,
  mintId,
  createCard,
  moveCard,
  moveCards,
  resizeCard,
  resizeCards,
  setCardReviewEnabled,
  setCardsReviewEnabled,
  setCardColor,
  setCardSideMarkdown,
  startReviewSession,
  dueReviewCount,
  gradeCurrentReviewCard,
  endReviewSessionEarly,
  dismissReviewSummary,
  deleteCard,
  createEdge,
  deleteEdge,
  createManualEdge,
  setEdgeColor,
  setEdgeLineStyle,
  setEdgeArrowStyle,
  setEdgeLabel,
  goToEdgeSource,
  goToEdgeTarget,
  createGroup,
  createManualGroup,
  mergeGroupsIntoParent,
  resizeGroup,
  setGroupColor,
  moveGroupWithMembers,
  deleteGroup,
  pasteCards,
  altDragDuplicateCard,
  altDragDuplicateGroup,
  undo,
  redo,
  startPendingGeneration,
  applyPendingToolCall,
  acceptPendingGeneration,
  rejectPendingGeneration,
  regeneratePendingGeneration,
  finishPendingGeneration,
  autoArrangeCanvas,
  runPendingGeneration,
  runChatTurn,
  summarizeToolCall,
  loadSourcesIntoStore,
  addSource,
  removeSource,
  setSourceEnabled,
  setGlobalKnowledgeEnabled,
  activeKnowledgeSourceIds,
  selectNote,
  enterNoteEditMode,
  exitNoteEditMode,
  moveNote,
  moveNotes,
  moveCardsAndNotes,
  resizeNote,
  setNoteColor,
  deleteNote,
  importObsidianCanvas,
  placeNoteFromVault,
  renameNoteFilePath,
} from "./actions.js";
import { createCanvasFile } from "../storage/reliefFile.js";
import { canvasToRelief } from "../storage/relief.js";
import { createEmptyGradeCounts, Rating } from "../services/reviewEngine.js";
import { getCardLearning, hydrateCardLearning, setCardLearning } from "./learning.js";
import { createDefaultSettings, saveSettings } from "../storage/settings.js";
import { saveSourcePrefs } from "../storage/sourcePrefs.js";
import * as layoutEngine from "../services/layoutEngine.js";

// CLIENT-211: `autoArrangeCanvas` now wraps its layout computation in
// try/catch and surfaces a `Notice` on failure (`view/notice.ts`) — mocked
// here since the real module pulls in Obsidian's `Notice` class as a value
// ("obsidian" ships types only, no runtime JS) and would fail to resolve
// under vitest.
// `computeAutoLayout` is spied-through (not replaced) so every existing test
// below keeps its real elkjs behavior; only the dedicated failure tests
// override it for a single call via `mockRejectedValueOnce`/
// `mockImplementationOnce`.
vi.mock("../view/notice.js", () => ({ showErrorNotice: vi.fn(), showNotice: vi.fn() }));
vi.mock("../services/layoutEngine.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/layoutEngine.js")>();
  return { ...actual, computeAutoLayout: vi.fn(actual.computeAutoLayout) };
});

/** Registers due, review-enabled cards' `CardLearningState` into state/
 * learning.ts (docs/data-model/Card.md: never on the Card itself) — the
 * hydration `loadCanvasIntoStore` would normally do from SQLite. */
function hydrateDueDates(store: ReturnType<typeof createAppStore>, entries: [string, string][]): void {
  hydrateCardLearning(
    store,
    new Map(
      entries.map(([id, dueDate]) => [
        id,
        { stability: 0, difficulty: 0, dueDate, lastReview: dueDate, repetitions: 0, lapses: 0 },
      ]),
    ),
  );
}

function canvasFixture(): Canvas {
  return {
    id: "canvas-1",
    title: "Physics",
    cards: [],
    edges: [],
    groups: [],
    notes: [],
    sources: [],
    viewport: { zoom: 2, pan: { x: 5, y: 5 } },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

function cardFixture(overrides: Partial<Card> = {}): Card {
  return {
    id: "card-1",
    title: "Newton's First Law",
    front: "What is inertia?",
    back: "An object in motion stays in motion.",
    tags: [],
    position: { x: 0, y: 0 },
    defaultSide: "front",
    reviewEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function edgeFixture(overrides: Partial<Edge> = {}): Edge {
  return {
    id: "edge-1",
    fromId: "card-1",
    toId: "card-2",
    type: "RELATED_TO",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function groupFixture(overrides: Partial<Group> = {}): Group {
  return {
    id: "group-1",
    title: "Mechanics",
    color: "#ff0000",
    position: { x: 0, y: 0 },
    size: { width: 100, height: 100 },
    cardIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function noteFixture(overrides: Partial<NoteNode> = {}): NoteNode {
  return {
    id: "note-1",
    filePath: "notes/existing.md",
    position: { x: 0, y: 0 },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/** Minimal in-memory stand-in for Obsidian's Vault, backed by a Map "disk". */
function fakeApp() {
  const disk = new Map<string, string>();

  const app = {
    vault: {
      async read(file: TFile): Promise<string> {
        const data = disk.get(file.path);
        if (data === undefined) throw new Error(`no such file: ${file.path}`);
        return data;
      },
      async modify(file: TFile, data: string): Promise<void> {
        disk.set(file.path, data);
      },
      async create(path: string, data: string): Promise<TFile> {
        disk.set(path, data);
        return { path } as TFile;
      },
    },
  } as unknown as App;

  return { app, disk };
}

describe("loadCanvasIntoStore", () => {
  it("populates the store's canvas and viewport slices from the Vault, via services", async () => {
    const { app } = fakeApp();
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);

    const store = createAppStore();
    expect(store.getState().canvas).toBeNull();

    await loadCanvasIntoStore(store, app, file);

    expect(store.getState().canvas).toEqual(canvas);
    expect(store.getState().viewport).toEqual(canvas.viewport);
  });
});

describe("saveCanvasFromStore", () => {
  it("persists the store's current canvas back to the Vault, via services", async () => {
    const { app, disk } = fakeApp();
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);

    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);
    store.setState((state) => ({
      canvas: state.canvas ? { ...state.canvas, title: "Physics (revised)" } : null,
    }));

    await saveCanvasFromStore(store, app, file);

    const onDisk = JSON.parse(disk.get("Marble/Physics.relief")!);
    expect(onDisk.metadata.frontmatter.title).toBe("Physics (revised)");
  });

  it("is a no-op when the store has no canvas loaded", async () => {
    const { app, disk } = fakeApp();
    const store = createAppStore();
    const file = { path: "Marble/Physics.relief" } as TFile;

    await saveCanvasFromStore(store, app, file);

    expect(disk.has("Marble/Physics.relief")).toBe(false);
  });
});

/** Minimal in-memory stand-in for Obsidian's Vault adapter (storage/
 * chatSession.test.ts's fakeApp) — the Chat Session store actions go
 * through this, not the TFile-based `fakeApp()` above (relief files). */
function fakeChatApp(pluginDir: string) {
  const disk = new Map<string, string>();
  const dirs = new Set<string>();

  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path) || dirs.has(path);
        },
        async read(path: string): Promise<string> {
          const data = disk.get(path);
          if (data === undefined) throw new Error(`no such file: ${path}`);
          return data;
        },
        async write(path: string, data: string): Promise<void> {
          disk.set(path, data);
        },
        async mkdir(path: string): Promise<void> {
          dirs.add(path);
        },
        async remove(path: string): Promise<void> {
          disk.delete(path);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;
  return { app, plugin, disk };
}

describe("appendChatMessage", () => {
  it("appends a message to the store's chat.messages", () => {
    const store = createAppStore();
    appendChatMessage(store, { id: "msg-1", role: "user", content: "Explain TCP.", createdAt: "2026-01-01T00:00:00.000Z" });
    appendChatMessage(store, { id: "msg-2", role: "assistant", content: "TCP is...", createdAt: "2026-01-01T00:00:01.000Z" });

    expect(store.getState().chat.messages).toEqual([
      { id: "msg-1", role: "user", content: "Explain TCP.", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "msg-2", role: "assistant", content: "TCP is...", createdAt: "2026-01-01T00:00:01.000Z" },
    ]);
  });
});

describe("beginAssistantMessage / appendAssistantMessageChunk / completeAssistantMessage (CHAT-003)", () => {
  it("starts an empty, streaming Assistant message", () => {
    const store = createAppStore();
    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z"));

    expect(store.getState().chat.messages).toEqual([
      { id: "reply-1", role: "assistant", content: "", createdAt: "2026-01-01T00:00:00.000Z", streaming: true },
    ]);
  });

  it("builds up content incrementally as chunks arrive, never waiting for the full reply", () => {
    const store = createAppStore();
    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z"));

    appendAssistantMessageChunk(store, "reply-1", "TCP ");
    expect(store.getState().chat.messages[0]!.content).toBe("TCP ");

    appendAssistantMessageChunk(store, "reply-1", "is a transport ");
    expect(store.getState().chat.messages[0]!.content).toBe("TCP is a transport ");

    appendAssistantMessageChunk(store, "reply-1", "protocol.");
    expect(store.getState().chat.messages[0]!.content).toBe("TCP is a transport protocol.");
    expect(store.getState().chat.messages[0]!.streaming).toBe(true);
  });

  it("clears the streaming flag once the reply completes, leaving content untouched", () => {
    const store = createAppStore();
    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z"));
    appendAssistantMessageChunk(store, "reply-1", "Done.");

    completeAssistantMessage(store, "reply-1");

    expect(store.getState().chat.messages).toEqual([
      { id: "reply-1", role: "assistant", content: "Done.", createdAt: "2026-01-01T00:00:00.000Z", streaming: false },
    ]);
  });

  it("never touches other messages in the Chat Session", () => {
    const store = createAppStore();
    appendChatMessage(store, { id: "msg-1", role: "user", content: "Explain TCP.", createdAt: "2026-01-01T00:00:00.000Z" });
    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:01.000Z"));
    appendAssistantMessageChunk(store, "reply-1", "TCP is...");
    completeAssistantMessage(store, "reply-1");

    expect(store.getState().chat.messages[0]).toEqual({
      id: "msg-1",
      role: "user",
      content: "Explain TCP.",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("is a no-op when the target message id doesn't exist", () => {
    const store = createAppStore();
    appendChatMessage(store, { id: "msg-1", role: "user", content: "Hi", createdAt: "2026-01-01T00:00:00.000Z" });

    appendAssistantMessageChunk(store, "missing", "chunk");
    completeAssistantMessage(store, "missing");

    expect(store.getState().chat.messages).toEqual([
      { id: "msg-1", role: "user", content: "Hi", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
  });
});

// CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): mirrors
// `completeAssistantMessage` above, but flags `interrupted` instead.
describe("interruptAssistantMessage (CLIENT-217)", () => {
  it("stops the streaming indicator and flags the message interrupted, leaving its content untouched", () => {
    const store = createAppStore();
    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z"));
    appendAssistantMessageChunk(store, "reply-1", "partial answer");

    interruptAssistantMessage(store, "reply-1");

    expect(store.getState().chat.messages).toEqual([
      {
        id: "reply-1",
        role: "assistant",
        content: "partial answer",
        createdAt: "2026-01-01T00:00:00.000Z",
        streaming: false,
        interrupted: true,
      },
    ]);
  });

  it("never appends an error message -- an interrupted turn is not a failure", () => {
    const store = createAppStore();
    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z"));

    interruptAssistantMessage(store, "reply-1");

    expect(store.getState().chat.messages).toHaveLength(1);
    expect(store.getState().chat.messages.some((m) => m.role === "error")).toBe(false);
  });

  it("is a no-op when the target message id doesn't exist", () => {
    const store = createAppStore();
    appendChatMessage(store, { id: "msg-1", role: "user", content: "Hi", createdAt: "2026-01-01T00:00:00.000Z" });

    interruptAssistantMessage(store, "missing");

    expect(store.getState().chat.messages).toEqual([
      { id: "msg-1", role: "user", content: "Hi", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
  });
});

describe("setChatModel / setChatEffort (CLIENT-217)", () => {
  it("sets chat.model/chat.effort independently, defaulting to null", () => {
    const store = createAppStore();
    expect(store.getState().chat.model).toBeNull();
    expect(store.getState().chat.effort).toBeNull();

    setChatModel(store, "claude-opus-5");
    expect(store.getState().chat.model).toBe("claude-opus-5");
    expect(store.getState().chat.effort).toBeNull();

    setChatEffort(store, "high");
    expect(store.getState().chat.model).toBe("claude-opus-5");
    expect(store.getState().chat.effort).toBe("high");

    setChatModel(store, null);
    expect(store.getState().chat.model).toBeNull();
    expect(store.getState().chat.effort).toBe("high");
  });
});

describe("loadChatSessionIntoStore / saveChatSessionFromStore (CHAT-002)", () => {
  it("loads an empty conversation for a canvas with no saved session yet", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    const store = createAppStore();

    await loadChatSessionIntoStore(store, app, plugin, "canvas-a");

    expect(store.getState().chat.messages).toEqual([]);
  });

  it("persists and reloads the store's chat session, isolated per canvas id", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    const storeA = createAppStore();
    await loadChatSessionIntoStore(storeA, app, plugin, "canvas-a");
    appendChatMessage(storeA, { id: "msg-1", role: "user", content: "About canvas A.", createdAt: "2026-01-01T00:00:00.000Z" });
    await saveChatSessionFromStore(storeA, app, plugin, "canvas-a");

    // A second canvas's store, loaded independently, never sees canvas A's messages.
    const storeB = createAppStore();
    await loadChatSessionIntoStore(storeB, app, plugin, "canvas-b");
    expect(storeB.getState().chat.messages).toEqual([]);

    // Switching a store to load canvas A afterwards picks up exactly what was saved.
    const reloaded = createAppStore();
    await loadChatSessionIntoStore(reloaded, app, plugin, "canvas-a");
    expect(reloaded.getState().chat.messages).toEqual([
      { id: "msg-1", role: "user", content: "About canvas A.", createdAt: "2026-01-01T00:00:00.000Z" },
    ]);
  });

  it("resets Context Pills on load — they pin objects on whichever Canvas was previously open (CHAT-004)", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    const store = createAppStore({
      ...createInitialAppState(),
      canvas: { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] },
    });
    selectCard(store, "card-1");
    addContextPillForSelection(store);
    expect(store.getState().chat.pills).toHaveLength(1);

    await loadChatSessionIntoStore(store, app, plugin, "canvas-b");

    expect(store.getState().chat.pills).toEqual([]);
  });

  // CLIENT-217 (docs/client/Chat.md, "Model & effort selection"): "Both
  // selections persist per-Canvas (same Chat Session scope as conversation
  // history) so switching Canvases restores whatever was last picked there."
  it("persists and reloads the selected model/effort alongside messages, isolated per canvas id", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    const storeA = createAppStore();
    await loadChatSessionIntoStore(storeA, app, plugin, "canvas-a");
    setChatModel(storeA, "claude-opus-5");
    setChatEffort(storeA, "high");
    await saveChatSessionFromStore(storeA, app, plugin, "canvas-a");

    // A different canvas has no selection of its own.
    const storeB = createAppStore();
    await loadChatSessionIntoStore(storeB, app, plugin, "canvas-b");
    expect(storeB.getState().chat.model).toBeNull();
    expect(storeB.getState().chat.effort).toBeNull();

    // Reopening canvas A (e.g. after switching Canvases) restores the choice.
    const reloaded = createAppStore();
    await loadChatSessionIntoStore(reloaded, app, plugin, "canvas-a");
    expect(reloaded.getState().chat.model).toBe("claude-opus-5");
    expect(reloaded.getState().chat.effort).toBe("high");
  });
});

describe("setViewport", () => {
  it("replaces the store's viewport slice — the sole path by which React Flow's reported pan/zoom reaches Application State", () => {
    const store = createAppStore();
    const next = { zoom: 2.5, pan: { x: 30, y: -15 }, focusedCardId: "card-9" };

    setViewport(store, next);

    expect(store.getState().viewport).toEqual(next);
  });
});

describe("focusCard", () => {
  it("records the requested card as `focusedCardId`, the 'where' half of Canvas.md's focus(cardId) (docs/client/Canvas.md, 'Viewport & camera')", () => {
    const store = createAppStore();

    focusCard(store, "card-1");

    expect(store.getState().viewport.focusedCardId).toBe("card-1");
  });

  it("leaves the current zoom/pan untouched — the 'how' (an animated pan/zoom) is the Canvas component's job, not this action's", () => {
    const store = createAppStore({
      ...createInitialAppState(),
      viewport: { zoom: 2, pan: { x: 30, y: -15 } },
    });

    focusCard(store, "card-1");

    expect(store.getState().viewport).toEqual({ zoom: 2, pan: { x: 30, y: -15 }, focusedCardId: "card-1" });
  });
});

describe("selectCard", () => {
  it("single-click: Reading -> Selected (docs/data-model/Card.md)", () => {
    const store = createAppStore();

    selectCard(store, "card-1");

    expect(store.getState().selection).toEqual({
      context: { type: "card", id: "card-1" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });

  it("is the one active selection context: selecting a new card replaces the previous one and closes edit mode", () => {
    const store = createAppStore();
    enterCardEditMode(store, "card-1");

    selectCard(store, "card-2");

    expect(store.getState().selection).toEqual({
      context: { type: "card", id: "card-2" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("selectEdge", () => {
  it("is the one active selection context: selecting an edge replaces any card/group selection (docs/client/Canvas.md, 'Selection')", () => {
    const store = createAppStore();
    selectCard(store, "card-1");

    selectEdge(store, "edge-1");

    expect(store.getState().selection).toEqual({
      context: { type: "edge", id: "edge-1" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("selectGroup", () => {
  it("is the one active selection context: selecting a group replaces any card/edge selection (docs/client/Canvas.md, 'Selection')", () => {
    const store = createAppStore();
    selectEdge(store, "edge-1");

    selectGroup(store, "group-1");

    expect(store.getState().selection).toEqual({
      context: { type: "group", id: "group-1" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("clearSelection", () => {
  it("returns to Reading: no card/group/edge selected, not editing", () => {
    const store = createAppStore();
    enterCardEditMode(store, "card-1");

    clearSelection(store);

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("enterCardEditMode", () => {
  it("double-click: -> Editing, with the card also selected (docs/data-model/Card.md)", () => {
    const store = createAppStore();

    enterCardEditMode(store, "card-1");

    expect(store.getState().selection).toEqual({
      context: { type: "card", id: "card-1" },
      editingCardId: "card-1",
      editingTitleCardId: null,
    });
  });
});

describe("exitCardEditMode", () => {
  it("leaving the editor returns to Reading, not Selected (docs/client/Canvas.md)", () => {
    const store = createAppStore();
    enterCardEditMode(store, "card-1");

    exitCardEditMode(store);

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("addContextPillForSelection (CHAT-004)", () => {
  it("is a no-op when nothing is selected (docs/client/Chat.md: 'a bare selection with no AI action sends nothing')", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    addContextPillForSelection(store);

    expect(store.getState().chat.pills).toEqual([]);
  });

  it("pins the selected card, labeled generically as 'Selected Card' (CLIENT-092: never its own title)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", title: "Newton's First Law" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectCard(store, "card-1");

    addContextPillForSelection(store);

    expect(store.getState().chat.pills).toEqual([
      { id: expect.any(String), label: "Selected Card", context: { type: "card", id: "card-1" } },
    ]);
  });

  it("pins the selected group, labeled generically as 'Selected Group' (CLIENT-092: never its own title)", () => {
    const canvas = { ...canvasFixture(), groups: [groupFixture({ id: "group-1", title: "Mechanics" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectGroup(store, "group-1");

    addContextPillForSelection(store);

    expect(store.getState().chat.pills).toEqual([
      { id: expect.any(String), label: "Selected Group", context: { type: "group", id: "group-1" } },
    ]);
  });

  it("pins the selected edge, labeled generically as 'Selected Edge' (CLIENT-092: never its own label/type)", () => {
    const canvas = {
      ...canvasFixture(),
      edges: [edgeFixture({ id: "edge-1", type: "CAUSES", label: undefined })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectEdge(store, "edge-1");

    addContextPillForSelection(store);

    expect(store.getState().chat.pills).toEqual([
      { id: expect.any(String), label: "Selected Edge", context: { type: "edge", id: "edge-1" } },
    ]);
  });

  it("does not duplicate a pill for a selection that's already pinned", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectCard(store, "card-1");

    addContextPillForSelection(store);
    addContextPillForSelection(store);

    expect(store.getState().chat.pills).toHaveLength(1);
  });

  it("keeps multiple distinct pills active at once (docs/client/Chat.md: 'Multiple pills can be active at once')", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", title: "TCP" })],
      groups: [groupFixture({ id: "group-1", title: "Networking" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    selectCard(store, "card-1");
    addContextPillForSelection(store);
    selectGroup(store, "group-1");
    addContextPillForSelection(store);

    expect(store.getState().chat.pills.map((pill) => pill.label)).toEqual(["Selected Card", "Selected Group"]);
  });
});

describe("removeContextPill (CHAT-004)", () => {
  it("drops the pill so it's no longer part of the next request's Local Context", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", title: "TCP" })],
      groups: [groupFixture({ id: "group-1", title: "Networking" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectCard(store, "card-1");
    addContextPillForSelection(store);
    selectGroup(store, "group-1");
    addContextPillForSelection(store);
    const [tcpPill] = store.getState().chat.pills;

    removeContextPill(store, tcpPill!.id);

    expect(store.getState().chat.pills.map((pill) => pill.label)).toEqual(["Selected Group"]);
  });

  it("is a no-op for an id that isn't currently pinned", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectCard(store, "card-1");
    addContextPillForSelection(store);

    removeContextPill(store, "not-a-real-pill-id");

    expect(store.getState().chat.pills).toHaveLength(1);
  });
});

describe("chat message actions preserve Context Pills (CHAT-004)", () => {
  it("appendChatMessage/beginAssistantMessage/appendAssistantMessageChunk/completeAssistantMessage don't clear active pills", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", title: "TCP" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectCard(store, "card-1");
    addContextPillForSelection(store);

    appendChatMessage(store, { id: "msg-1", role: "user", content: "Explain.", createdAt: "2026-01-01T00:00:00.000Z" });
    expect(store.getState().chat.pills).toHaveLength(1);

    beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:01.000Z"));
    expect(store.getState().chat.pills).toHaveLength(1);

    appendAssistantMessageChunk(store, "reply-1", "TCP is...");
    expect(store.getState().chat.pills).toHaveLength(1);

    completeAssistantMessage(store, "reply-1");
    expect(store.getState().chat.pills).toHaveLength(1);
  });
});

const SOURCE_LIST_RESPONSE = [
  { id: "src-1", title: "TCP/IP Notes", type: "TEXT" },
  { id: "src-2", title: "Networking 101", type: "URL" },
];

describe("loadSourcesIntoStore / removeSource / setSourceEnabled / setGlobalKnowledgeEnabled (CHAT-005)", () => {
  it("loadSourcesIntoStore populates sources.items, all enabled, Global Knowledge on by default", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const store = createAppStore();

    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    expect(store.getState().sources).toEqual({
      globalKnowledgeEnabled: true,
      items: [
        { id: "src-1", title: "TCP/IP Notes", type: "TEXT", enabled: true },
        { id: "src-2", title: "Networking 101", type: "URL", enabled: true },
      ],
      authRequired: false,
    });

    vi.unstubAllGlobals();
  });

  it("sources persist across a Chat Session switch (docs/client/Chat.md acceptance: 'Sources persist across conversations')", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const store = createAppStore();
    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    // Switching the loaded Chat Session (a different canvas's conversation)
    // resets chat.pills (CHAT-004) but must never touch sources on its own —
    // CanvasView.tsx's own onLoadFile is what re-runs loadSourcesIntoStore
    // for the new canvas, a separate call this one doesn't make.
    await loadChatSessionIntoStore(store, app, plugin, "canvas-b");

    expect(store.getState().sources.items).toHaveLength(2);

    vi.unstubAllGlobals();
  });

  it("removeSource deletes server-side then drops it from sources.items", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => SOURCE_LIST_RESPONSE })
      .mockResolvedValueOnce({ ok: true, status: 204 });
    vi.stubGlobal("fetch", fetchMock);
    const store = createAppStore();
    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    await removeSource(store, app, plugin, "src-1");

    expect(store.getState().sources.items.map((item) => item.id)).toEqual(["src-2"]);

    vi.unstubAllGlobals();
  });

  it("setSourceEnabled(false) marks a source disabled without removing it from the panel, scoped to this Canvas", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    await setSourceEnabled(store, app, plugin, "src-1", false);

    expect(store.getState().sources.items).toHaveLength(2);
    expect(store.getState().sources.items.find((item) => item.id === "src-1")?.enabled).toBe(false);
    vi.unstubAllGlobals();

    // Persisted (storage/sourcePrefs.ts, per this Canvas's own id), so a
    // fresh load of the SAME Canvas still shows it disabled.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const reloaded = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    await loadSourcesIntoStore(reloaded, app, plugin, "canvas-1");
    expect(reloaded.getState().sources.items.find((item) => item.id === "src-1")?.enabled).toBe(false);
    vi.unstubAllGlobals();

    // ...but a DIFFERENT Canvas never sees it disabled (project-owner
    // decision 2026-12-24, live-testing report: this used to be one
    // vault-wide list, so disabling a source on one Canvas disabled it on
    // every other Canvas too, including a brand-new one).
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const otherCanvas = createAppStore();
    await loadSourcesIntoStore(otherCanvas, app, plugin, "canvas-2");
    expect(otherCanvas.getState().sources.items.find((item) => item.id === "src-1")?.enabled).toBe(true);
    vi.unstubAllGlobals();
  });

  it("setSourceEnabled(true) re-enables a previously disabled source (one click)", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    await saveSourcePrefs(app, plugin, "canvas-1", { disabledSourceIds: ["src-1"], globalKnowledgeEnabled: true });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    await loadSourcesIntoStore(store, app, plugin, "canvas-1");
    expect(store.getState().sources.items.find((item) => item.id === "src-1")?.enabled).toBe(false);

    await setSourceEnabled(store, app, plugin, "src-1", true);

    expect(store.getState().sources.items.find((item) => item.id === "src-1")?.enabled).toBe(true);
    vi.unstubAllGlobals();
  });

  it("activeKnowledgeSourceIds excludes disabled sources (docs/client/Chat.md acceptance: 'Disable removes from context')", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE }));
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    expect(activeKnowledgeSourceIds(store.getState().sources)).toEqual(["src-1", "src-2"]);

    await setSourceEnabled(store, app, plugin, "src-1", false);
    expect(activeKnowledgeSourceIds(store.getState().sources)).toEqual(["src-2"]);

    await setSourceEnabled(store, app, plugin, "src-1", true);
    expect(activeKnowledgeSourceIds(store.getState().sources)).toEqual(["src-1", "src-2"]);

    vi.unstubAllGlobals();
  });

  it("setGlobalKnowledgeEnabled toggles sources.globalKnowledgeEnabled and persists it, scoped to this Canvas", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    await loadSourcesIntoStore(store, app, plugin, "canvas-1");
    expect(store.getState().sources.globalKnowledgeEnabled).toBe(true);

    await setGlobalKnowledgeEnabled(store, app, plugin, false);
    expect(store.getState().sources.globalKnowledgeEnabled).toBe(false);
    vi.unstubAllGlobals();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    const reloaded = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    await loadSourcesIntoStore(reloaded, app, plugin, "canvas-1");
    expect(reloaded.getState().sources.globalKnowledgeEnabled).toBe(false);
    vi.unstubAllGlobals();
  });

  it("loadSourcesIntoStore succeeds with no token stored, sending the request unauthenticated (docs/client/Client.md, 'Login / logout': local-host's default requires no login)", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => SOURCE_LIST_RESPONSE });
    vi.stubGlobal("fetch", fetchMock);
    const store = createAppStore();

    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    expect(store.getState().sources).toEqual({
      globalKnowledgeEnabled: true,
      items: [
        { id: "src-1", title: "TCP/IP Notes", type: "TEXT", enabled: true },
        { id: "src-2", title: "Networking 101", type: "URL", enabled: true },
      ],
      authRequired: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).has("Authorization")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("loadSourcesIntoStore sets sources.authRequired on a rejected (expired/invalid) token, without touching existing items", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const store = createAppStore({
      ...createInitialAppState(),
      sources: {
        items: [{ id: "src-1", title: "TCP/IP Notes", type: "TEXT", enabled: true }],
        globalKnowledgeEnabled: true,
        authRequired: false,
      },
    });

    await loadSourcesIntoStore(store, app, plugin, "canvas-1");

    expect(store.getState().sources.authRequired).toBe(true);
    expect(store.getState().sources.items).toHaveLength(1); // stale list left alone, not cleared
    vi.unstubAllGlobals();
  });

  it("loadSourcesIntoStore still throws (not swallowed) on a non-auth failure", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));
    const store = createAppStore();

    await expect(loadSourcesIntoStore(store, app, plugin, "canvas-1")).rejects.toThrow("500");
    expect(store.getState().sources.authRequired).toBe(false);
    vi.unstubAllGlobals();
  });

});

describe("addSource (CHAT-007)", () => {
  it("uploads a URL source, then reloads sources.items from the server", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => SOURCE_LIST_RESPONSE });
    vi.stubGlobal("fetch", fetchMock);
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    await addSource(store, app, plugin, { kind: "url", url: "https://example.com/article" });

    const [uploadUrl, uploadInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(uploadUrl).toContain("/sources/url");
    expect(JSON.parse(uploadInit.body as string)).toEqual({ url: "https://example.com/article", canvasId: "canvas-1" });
    expect(store.getState().sources.items.map((item) => item.id)).toEqual(["src-1", "src-2"]);

    vi.unstubAllGlobals();
  });

  it("threads the loaded canvas's id into a markdown/text upload's canvasId", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) })
      .mockResolvedValueOnce({ ok: true, json: async () => SOURCE_LIST_RESPONSE });
    vi.stubGlobal("fetch", fetchMock);
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    await addSource(store, app, plugin, { kind: "markdown", content: "# Notes" });

    const [uploadUrl, uploadInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(uploadUrl).toContain("/sources/upload");
    expect(JSON.parse(uploadInit.body as string)).toEqual({ canvasId: "canvas-1", type: "markdown", content: "# Notes" });

    vi.unstubAllGlobals();
  });

  it("rejects a markdown/text source with no Canvas open, and never calls loadSourcesIntoStore", async () => {
    const { app, plugin } = fakeChatApp(".obsidian/plugins/marble");
    await saveSettings(app, plugin, createDefaultSettings());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const store = createAppStore();

    await expect(addSource(store, app, plugin, { kind: "text", content: "x" })).rejects.toThrow("no open Canvas");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.getState().sources.items).toEqual([]);

    vi.unstubAllGlobals();
  });
});

describe("mintId", () => {
  it("mints unique, non-empty ids (docs/02-Architecture.md: client mints real UUIDs)", () => {
    const a = mintId();
    const b = mintId();

    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThan(0);
  });
});

describe("createEmptyCanvas", () => {
  it("builds an empty Canvas with a minted id, the given title, and default viewport/timestamps", () => {
    const now = new Date("2026-03-01T12:00:00.000Z");

    const canvas = createEmptyCanvas("Untitled", now);

    expect(canvas.id.length).toBeGreaterThan(0);
    expect(canvas.title).toBe("Untitled");
    expect(canvas.cards).toEqual([]);
    expect(canvas.edges).toEqual([]);
    expect(canvas.groups).toEqual([]);
    expect(canvas.sources).toEqual([]);
    expect(canvas.viewport).toEqual({ zoom: 1, pan: { x: 0, y: 0 } });
    expect(canvas.createdAt).toBe("2026-03-01T12:00:00.000Z");
    expect(canvas.updatedAt).toBe("2026-03-01T12:00:00.000Z");
  });

  it("mints a different id on every call", () => {
    const a = createEmptyCanvas("Untitled");
    const b = createEmptyCanvas("Untitled");

    expect(a.id).not.toBe(b.id);
  });
});

describe("createCard", () => {
  it("appends a Card to the Canvas", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const card = cardFixture();

    createCard(store, card);

    expect(store.getState().canvas?.cards).toEqual([card]);
  });

  it("is a no-op when no canvas is loaded", () => {
    const store = createAppStore();

    createCard(store, cardFixture());

    expect(store.getState().canvas).toBeNull();
  });
});

// CLIENT-037, docs/client/Canvas.md, "Manual creation and deletion":
// "Double-clicking empty canvas creates a new card at that position and
// opens it directly in Editing."
describe("createManualCard", () => {
  it("appends a new Card at the given position and opens it in Editing", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createManualCard(store, { x: 120, y: 45 }, false);

    const cards = store.getState().canvas?.cards;
    expect(cards).toHaveLength(1);
    expect(cards?.[0].position).toEqual({ x: 120, y: 45 });
    expect(store.getState().selection).toEqual({
      context: { type: "card", id: cards![0].id },
      editingCardId: cards![0].id,
      editingTitleCardId: null,
    });
  });

  it("mints a real UUID, not a tmp_ placeholder (docs/02-Architecture.md: the client mints real UUIDs)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createManualCard(store, { x: 0, y: 0 }, false);

    const id = store.getState().canvas?.cards[0].id;
    expect(id).not.toMatch(/^tmp_/);
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  // docs/client/Review.md (project-owner decision 2026-07-25): manual cards
  // follow the caller's own current Default Review Mode setting, same as
  // AI-generated cards, rather than always starting off.
  it("starts with the reviewEnabled value the caller passes in", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createManualCard(store, { x: 0, y: 0 }, true);

    expect(store.getState().canvas?.cards[0].reviewEnabled).toBe(true);
  });

  // project-owner decision 2026-07-25 (live testing): a card created with
  // reviewEnabled true still needs a hydrated CardLearningState immediately
  // -- without one it's invisible to the Review Queue despite its own
  // toolbar showing review as already on, until disabled and re-enabled.
  it("seeds a fresh CardLearningState when created with reviewEnabled true", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createManualCard(store, { x: 0, y: 0 }, true);

    const cardId = store.getState().canvas!.cards[0].id;
    expect(getCardLearning(store, cardId)).toMatchObject({ stability: 0, difficulty: 0, repetitions: 0, lapses: 0 });
  });

  it("does not create a CardLearningState when created with reviewEnabled false", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createManualCard(store, { x: 0, y: 0 }, false);

    const cardId = store.getState().canvas!.cards[0].id;
    expect(getCardLearning(store, cardId)).toBeUndefined();
  });

  it("is a no-op when no canvas is loaded", () => {
    const store = createAppStore();

    createManualCard(store, { x: 0, y: 0 }, false);

    expect(store.getState().canvas).toBeNull();
    expect(store.getState().selection.editingCardId).toBeNull();
  });

  // CLIENT-156 (docs/client/Canvas.md, "Auto-layout (AI-generated cards)"):
  // content-fit sizing applies to AI-generated Cards only — a manually
  // created Card still starts with no `size` at all (renderers fall back to
  // the fixed assumed default) and is sized purely by the user's own
  // resize gesture.
  it("does not set a size — unaffected by AI-generated content-fit sizing", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createManualCard(store, { x: 0, y: 0 }, false);

    expect(store.getState().canvas?.cards[0].size).toBeUndefined();
  });
});

describe("moveCard", () => {
  it("updates the Card's position in state", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 120, y: 45 });

    expect(store.getState().canvas?.cards[0].position).toEqual({ x: 120, y: 45 });
  });

  it("updates position in state and on save (acceptance)", async () => {
    const { app } = fakeApp();
    const canvas = { ...canvasFixture(), cards: [cardFixture({ position: { x: 0, y: 0 } })] };
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);

    moveCard(store, "card-1", { x: 300, y: 200 });
    expect(store.getState().canvas?.cards[0].position).toEqual({ x: 300, y: 200 });

    await saveCanvasFromStore(store, app, file);

    const reloaded = createAppStore();
    await loadCanvasIntoStore(reloaded, app, file);
    expect(reloaded.getState().canvas?.cards[0].position).toEqual({ x: 300, y: 200 });
  });

  it("leaves other cards untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2", position: { x: 9, y: 9 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 1, y: 1 });

    expect(store.getState().canvas?.cards[1].position).toEqual({ x: 9, y: 9 });
  });

  // CLIENT-032 (docs/data-model/Card.md: "updatedAt: Timestamp" is live, not
  // frozen at creation).
  it("bumps the moved Card's updatedAt, leaving other cards' updatedAt untouched (acceptance)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", updatedAt: "2026-01-01T00:00:00.000Z" }),
        cardFixture({ id: "card-2", updatedAt: "2026-01-01T00:00:00.000Z" }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 1, y: 1 }, new Date("2026-02-15T08:00:00.000Z"));

    const cards = store.getState().canvas?.cards;
    expect(cards?.[0].updatedAt).toBe("2026-02-15T08:00:00.000Z");
    expect(cards?.[1].updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });
});

// Multi-select drag persistence (CLIENT-051, docs/client/Canvas.md, "Input
// bindings": "dragging any one of the currently-selected cards moves the
// entire selection together (single card or multi-select alike), as one
// undo transaction — not just the card under the pointer"). Canvas.tsx's
// `onNodeDragStop` calls this with every node React Flow moved together;
// these tests exercise the action directly, the same layer moveCard's own
// tests above stay at.
describe("moveCards (CLIENT-051)", () => {
  it("persists new positions for every card in the batch, not just one", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-2", position: { x: 10, y: 10 } }),
        cardFixture({ id: "card-3", position: { x: 20, y: 20 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCards(store, [
      { cardId: "card-1", position: { x: 100, y: 100 } },
      { cardId: "card-2", position: { x: 110, y: 110 } },
    ]);

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.position).toEqual({ x: 100, y: 100 });
    expect(cardsById.get("card-2")?.position).toEqual({ x: 110, y: 110 });
    // Untouched: not part of the drag's selection.
    expect(cardsById.get("card-3")?.position).toEqual({ x: 20, y: 20 });
  });

  it("is a single undo transaction: one undo restores every moved card", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-2", position: { x: 10, y: 10 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCards(store, [
      { cardId: "card-1", position: { x: 100, y: 100 } },
      { cardId: "card-2", position: { x: 110, y: 110 } },
    ]);
    undo(store);

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.position).toEqual({ x: 0, y: 0 });
    expect(cardsById.get("card-2")?.position).toEqual({ x: 10, y: 10 });
  });

  it("bumps updatedAt for every moved card in the batch", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", updatedAt: "2026-01-01T00:00:00.000Z" }),
        cardFixture({ id: "card-2", updatedAt: "2026-01-01T00:00:00.000Z" }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const now = new Date("2026-02-15T08:00:00.000Z");

    moveCards(
      store,
      [
        { cardId: "card-1", position: { x: 1, y: 1 } },
        { cardId: "card-2", position: { x: 2, y: 2 } },
      ],
      now,
    );

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.updatedAt).toBe("2026-02-15T08:00:00.000Z");
    expect(cardsById.get("card-2")?.updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });

  it("is a no-op when given an empty batch", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCards(store, []);

    expect(store.getState().canvas?.cards[0].position).toEqual({ x: 0, y: 0 });
  });

  it("single-card drag through moveCard is unaffected (still one card, one transaction)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-2", position: { x: 10, y: 10 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 500, y: 500 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.position).toEqual({ x: 500, y: 500 });
    expect(cardsById.get("card-2")?.position).toEqual({ x: 10, y: 10 });

    undo(store);
    expect(store.getState().canvas?.cards.find((c) => c.id === "card-1")?.position).toEqual({ x: 0, y: 0 });
  });

  it("resolves drag-based group membership per card in the same batch (CLIENT-039/CLIENT-050 parity)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-2", position: { x: 5, y: 5 } }),
        cardFixture({ id: "card-3", position: { x: 1050, y: 1050 }, groupId: "group-1" }),
      ],
      groups: [
        groupFixture({
          id: "group-1",
          position: { x: 1000, y: 1000 },
          size: { width: 400, height: 300 },
          cardIds: ["card-3"],
        }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCards(store, [
      { cardId: "card-1", position: { x: 1050, y: 1050 } },
      { cardId: "card-2", position: { x: 1050, y: 1050 } },
    ]);

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBe("group-1");
    expect(cardsById.get("card-2")?.groupId).toBe("group-1");
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual(["card-3", "card-1", "card-2"]);
  });
});

// CLIENT-229 (docs/client/Canvas.md, "Input bindings" -- project-owner
// decision 2026-09-10): a NoteNode now joins the same rubber-band/shift-
// click/select-all selection as a Card, and "moves ... together" applies to
// a mixed batch too. `moveNotes` mirrors `moveCards` (batched, one undo
// transaction) without any group-membership resolution -- a NoteNode is
// never a Group member (`moveNote`'s own comment).
describe("moveNotes (CLIENT-229)", () => {
  it("persists new positions for every note in the batch, not just one", () => {
    const canvas = {
      ...canvasFixture(),
      notes: [
        noteFixture({ id: "note-1", position: { x: 0, y: 0 } }),
        noteFixture({ id: "note-2", position: { x: 10, y: 10 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveNotes(store, [
      { noteId: "note-1", position: { x: 100, y: 100 } },
      { noteId: "note-2", position: { x: 110, y: 110 } },
    ]);

    const notesById = new Map(store.getState().canvas?.notes.map((n) => [n.id, n]));
    expect(notesById.get("note-1")?.position).toEqual({ x: 100, y: 100 });
    expect(notesById.get("note-2")?.position).toEqual({ x: 110, y: 110 });
  });

  it("is a single undo transaction: one undo restores every moved note", () => {
    const canvas = {
      ...canvasFixture(),
      notes: [
        noteFixture({ id: "note-1", position: { x: 0, y: 0 } }),
        noteFixture({ id: "note-2", position: { x: 10, y: 10 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveNotes(store, [
      { noteId: "note-1", position: { x: 100, y: 100 } },
      { noteId: "note-2", position: { x: 110, y: 110 } },
    ]);
    undo(store);

    const notesById = new Map(store.getState().canvas?.notes.map((n) => [n.id, n]));
    expect(notesById.get("note-1")?.position).toEqual({ x: 0, y: 0 });
    expect(notesById.get("note-2")?.position).toEqual({ x: 10, y: 10 });
  });

  it("is a no-op when given an empty batch", () => {
    const canvas = { ...canvasFixture(), notes: [noteFixture({ id: "note-1", position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveNotes(store, []);

    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 0, y: 0 });
  });
});

describe("moveCardsAndNotes (CLIENT-229)", () => {
  it("moves cards and notes together as one undo transaction", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })],
      notes: [noteFixture({ id: "note-1", position: { x: 200, y: 0 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCardsAndNotes(
      store,
      [{ cardId: "card-1", position: { x: 100, y: 100 } }],
      [{ noteId: "note-1", position: { x: 300, y: 100 } }],
    );

    expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 100, y: 100 });
    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 300, y: 100 });

    undo(store);
    expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 0, y: 0 });
    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 200, y: 0 });
  });

  it("is a no-op when both move lists are empty", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })],
      notes: [noteFixture({ id: "note-1", position: { x: 200, y: 0 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCardsAndNotes(store, [], []);

    expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 0, y: 0 });
    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 200, y: 0 });
  });
});

// Card resize (CLIENT-049, docs/client/Canvas.md, "Node rendering": "resize
// handles are real, draggable handles on all four edges (and corners) ...
// not deferred, not a placeholder"). CardNode.tsx's `NodeResizer` calls this
// on `onResizeEnd`; these tests exercise the action directly, the same layer
// `moveCard`/`moveCards`'s own tests above stay at.
describe("resizeCard (CLIENT-049)", () => {
  it("updates the Card's size in state", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCard(store, "card-1", { width: 400, height: 260 }, { x: 0, y: 0 });

    expect(store.getState().canvas?.cards[0].size).toEqual({ width: 400, height: 260 });
  });

  // NodeResizer keeps the opposite corner fixed while dragging a top/left
  // handle, so a resize also reports a new `position` — this has to land in
  // the same patch as `size`, not a separate one.
  it("also updates the Card's position, in the same patch", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 100, y: 100 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCard(store, "card-1", { width: 300, height: 150 }, { x: 40, y: 55 });

    const card = store.getState().canvas?.cards[0];
    expect(card?.size).toEqual({ width: 300, height: 150 });
    expect(card?.position).toEqual({ x: 40, y: 55 });
  });

  it("leaves other cards untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCard(store, "card-1", { width: 400, height: 260 }, { x: 0, y: 0 });

    expect(store.getState().canvas?.cards[1].size).toBeUndefined();
  });

  it("bumps the resized Card's updatedAt", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", updatedAt: "2026-01-01T00:00:00.000Z" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCard(store, "card-1", { width: 400, height: 260 }, { x: 0, y: 0 }, new Date("2026-02-15T08:00:00.000Z"));

    expect(store.getState().canvas?.cards[0].updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });

  // Acceptance: "A resize is one undo transaction (undo restores the
  // previous size)."
  it("is a single undo transaction: undo restores the previous size and position", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 100, y: 100 }, size: { width: 240, height: 120 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCard(store, "card-1", { width: 500, height: 400 }, { x: 20, y: 30 });
    expect(store.getState().canvas?.cards[0].size).toEqual({ width: 500, height: 400 });

    undo(store);

    const card = store.getState().canvas?.cards[0];
    expect(card?.size).toEqual({ width: 240, height: 120 });
    expect(card?.position).toEqual({ x: 100, y: 100 });
  });

  // CLIENT-237 fixed storage/relief.ts's own gap (ReliefCardNode never had a
  // width/height field at all) -- a resized Card's size now survives a real
  // save/reload round-trip too, same as `moveCard`'s analogous test above.
  it("persists the new size via a save/reload round-trip", async () => {
    const { app } = fakeApp();
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);

    resizeCard(store, "card-1", { width: 320, height: 200 }, { x: 5, y: 5 });
    expect(store.getState().canvas?.cards[0].size).toEqual({ width: 320, height: 200 });

    await saveCanvasFromStore(store, app, file);
    const reloaded = createAppStore();
    await loadCanvasIntoStore(reloaded, app, file);
    expect(reloaded.getState().canvas?.cards[0].size).toEqual({ width: 320, height: 200 });
  });
});

describe("resizeCards (multi-select resize, project-owner request 2026-12-09)", () => {
  it("applies the same size/position delta to every card in the batch", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 }, size: { width: 240, height: 120 } }),
        cardFixture({ id: "card-2", position: { x: 300, y: 50 }, size: { width: 240, height: 120 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCards(store, [
      { cardId: "card-1", size: { width: 340, height: 170 }, position: { x: 0, y: 0 } },
      { cardId: "card-2", size: { width: 340, height: 170 }, position: { x: 300, y: 50 } },
    ]);

    expect(store.getState().canvas?.cards[0].size).toEqual({ width: 340, height: 170 });
    expect(store.getState().canvas?.cards[1].size).toEqual({ width: 340, height: 170 });
  });

  it("is a single undo transaction covering every card in the batch", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 }, size: { width: 240, height: 120 } }),
        cardFixture({ id: "card-2", position: { x: 300, y: 50 }, size: { width: 240, height: 120 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCards(store, [
      { cardId: "card-1", size: { width: 340, height: 170 }, position: { x: 0, y: 0 } },
      { cardId: "card-2", size: { width: 340, height: 170 }, position: { x: 300, y: 50 } },
    ]);
    undo(store);

    expect(store.getState().canvas?.cards[0].size).toEqual({ width: 240, height: 120 });
    expect(store.getState().canvas?.cards[1].size).toEqual({ width: 240, height: 120 });
  });

  it("leaves a card outside the batch untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", size: { width: 240, height: 120 } }),
        cardFixture({ id: "card-2", size: { width: 240, height: 120 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeCards(store, [{ cardId: "card-1", size: { width: 400, height: 260 }, position: { x: 0, y: 0 } }]);

    expect(store.getState().canvas?.cards[1].size).toEqual({ width: 240, height: 120 });
  });

  it("is a no-op for an empty batch", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const before = store.getState().canvas;

    resizeCards(store, []);

    expect(store.getState().canvas).toBe(before);
  });
});

// Floating toolbar's three MVP actions (docs/client/Canvas.md: "Selected —
// floating toolbar above the card. MVP actions: Enable/Disable Review,
// Default Side (Front/Back), Change Color.").
describe("setCardReviewEnabled", () => {
  it("updates the Card's reviewEnabled flag", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ reviewEnabled: false })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardReviewEnabled(store, "card-1", true);
    expect(store.getState().canvas?.cards[0].reviewEnabled).toBe(true);

    setCardReviewEnabled(store, "card-1", false);
    expect(store.getState().canvas?.cards[0].reviewEnabled).toBe(false);
  });

  it("leaves other cards untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", reviewEnabled: false }),
        cardFixture({ id: "card-2", reviewEnabled: false }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardReviewEnabled(store, "card-1", true);

    expect(store.getState().canvas?.cards[1].reviewEnabled).toBe(false);
  });

  it("updates state and on save (acceptance)", async () => {
    const { app } = fakeApp();
    const canvas = { ...canvasFixture(), cards: [cardFixture({ reviewEnabled: false })] };
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);

    setCardReviewEnabled(store, "card-1", true);
    await saveCanvasFromStore(store, app, file);

    const reloaded = createAppStore();
    await loadCanvasIntoStore(reloaded, app, file);
    expect(reloaded.getState().canvas?.cards[0].reviewEnabled).toBe(true);
  });

  // docs/client/Review.md, "Enabling review": "Enabling review creates the
  // card's CardLearningState; disabling removes the card from future
  // sessions but leaves it on the Canvas." (REVIEW-001 acceptance). The
  // state itself lives in state/learning.ts, never on the Card
  // (docs/data-model/Card.md).
  it("enabling creates a fresh learning state (acceptance)", () => {
    const staleLearning: CardLearningState = {
      stability: 4.2,
      difficulty: 6.1,
      dueDate: "2020-01-01T00:00:00.000Z",
      lastReview: "2020-01-01T00:00:00.000Z",
      repetitions: 7,
      lapses: 2,
    };
    const canvas = { ...canvasFixture(), cards: [cardFixture({ reviewEnabled: false })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(store, new Map([["card-1", staleLearning]]));

    setCardReviewEnabled(store, "card-1", true);

    const learning = getCardLearning(store, "card-1")!;
    expect(learning).not.toEqual(staleLearning);
    expect(learning).toMatchObject({ stability: 0, difficulty: 0, repetitions: 0, lapses: 0 });
    expect(learning.dueDate).toBe(learning.lastReview);
    expect(new Date(learning.dueDate).getTime()).not.toBeNaN();
  });

  it("disabling leaves the card on the canvas, untouched apart from the flag (acceptance)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const learningBefore: CardLearningState = {
      stability: 3,
      difficulty: 2,
      dueDate: "2026-06-01T00:00:00.000Z",
      lastReview: "2026-05-01T00:00:00.000Z",
      repetitions: 4,
      lapses: 1,
    };
    hydrateCardLearning(store, new Map([["card-1", learningBefore]]));

    setCardReviewEnabled(store, "card-1", false);

    const cards = store.getState().canvas?.cards;
    expect(cards?.map((c) => c.id)).toEqual(["card-1"]);
    expect(cards?.[0].reviewEnabled).toBe(false);
    expect(getCardLearning(store, "card-1")).toEqual(learningBefore);
  });

  // REVIEW-009 (docs/data-model/Learning.md, "Disabling and re-enabling
  // review": "within the grace window, re-enabling resumes the existing
  // state").
  describe("grace-window resume/reset (REVIEW-009)", () => {
    const graceDays = 2;
    const learningBefore: CardLearningState = {
      stability: 3,
      difficulty: 2,
      dueDate: "2026-06-01T00:00:00.000Z",
      lastReview: "2026-05-01T00:00:00.000Z",
      repetitions: 4,
      lapses: 1,
    };

    function disabledStore(): ReturnType<typeof createAppStore> {
      const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true })] };
      const store = createAppStore({ ...createInitialAppState(), canvas });
      hydrateCardLearning(store, new Map([["card-1", learningBefore]]));
      setCardReviewEnabled(store, "card-1", false, graceDays, new Date("2026-06-10T00:00:00.000Z"));
      return store;
    }

    it("resumes prior FSRS progress when re-enabled within reviewGraceDays (acceptance)", () => {
      const store = disabledStore();

      setCardReviewEnabled(store, "card-1", true, graceDays, new Date("2026-06-11T00:00:00.000Z"));

      expect(getCardLearning(store, "card-1")).toEqual(learningBefore);
      expect(store.getState().canvas?.cards[0].reviewEnabled).toBe(true);
    });

    it("resumes exactly at the grace-window boundary (inclusive)", () => {
      const store = disabledStore();

      setCardReviewEnabled(store, "card-1", true, graceDays, new Date("2026-06-12T00:00:00.000Z"));

      expect(getCardLearning(store, "card-1")).toEqual(learningBefore);
    });

    it("starts fresh when re-enabled after reviewGraceDays has elapsed (acceptance)", () => {
      const store = disabledStore();

      setCardReviewEnabled(store, "card-1", true, graceDays, new Date("2026-06-13T00:00:01.000Z"));

      const learning = getCardLearning(store, "card-1")!;
      expect(learning).not.toEqual(learningBefore);
      expect(learning).toMatchObject({ stability: 0, difficulty: 0, repetitions: 0, lapses: 0 });
    });

    it("re-disabling and re-enabling within a fresh grace window still resumes (tombstone timestamp updates each disable)", () => {
      const store = disabledStore();
      // Resumed within the window...
      setCardReviewEnabled(store, "card-1", true, graceDays, new Date("2026-06-11T00:00:00.000Z"));
      // ...then disabled again, resetting the tombstone clock.
      setCardReviewEnabled(store, "card-1", false, graceDays, new Date("2026-06-11T00:00:00.000Z"));

      setCardReviewEnabled(store, "card-1", true, graceDays, new Date("2026-06-12T12:00:00.000Z"));

      expect(getCardLearning(store, "card-1")).toEqual(learningBefore);
    });
  });
});

// docs/client/Canvas.md, "Selection toolbars" (project-owner decision
// 2026-07-25): the multi-card selection menu can Enable/Disable Review for
// the whole batch at once, alongside Group.
describe("setCardsReviewEnabled", () => {
  it("enables review and seeds a fresh learning state for every card in the batch", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", reviewEnabled: false }),
        cardFixture({ id: "card-2", reviewEnabled: false }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardsReviewEnabled(store, ["card-1", "card-2"], true);

    expect(store.getState().canvas?.cards.map((c) => c.reviewEnabled)).toEqual([true, true]);
    expect(getCardLearning(store, "card-1")).toMatchObject({ stability: 0, repetitions: 0 });
    expect(getCardLearning(store, "card-2")).toMatchObject({ stability: 0, repetitions: 0 });
  });

  it("disables review for every card in the batch, leaving cards not in it untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", reviewEnabled: true }),
        cardFixture({ id: "card-2", reviewEnabled: true }),
        cardFixture({ id: "card-3", reviewEnabled: true }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardsReviewEnabled(store, ["card-1", "card-2"], false);

    expect(store.getState().canvas?.cards.map((c) => c.reviewEnabled)).toEqual([false, false, true]);
  });

  // moveCards/pasteCards' own precedent: one undo transaction for the
  // whole batch, not one per card -- a single `undo(store)` call reverts
  // every card's flag flip at once.
  it("commits the whole batch as a single undo transaction", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", reviewEnabled: false }),
        cardFixture({ id: "card-2", reviewEnabled: false }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardsReviewEnabled(store, ["card-1", "card-2"], true);
    undo(store);

    expect(store.getState().canvas?.cards.map((c) => c.reviewEnabled)).toEqual([false, false]);
  });

  it("is a no-op for an empty selection", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ reviewEnabled: false })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardsReviewEnabled(store, [], true);

    expect(store.getState().canvas?.cards[0].reviewEnabled).toBe(false);
  });
});

describe("setCardColor", () => {
  it("updates the Card's color", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ color: undefined })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardColor(store, "card-1", "#4287f5");

    expect(store.getState().canvas?.cards[0].color).toBe("#4287f5");
  });

  // CLIENT-032 (docs/data-model/Card.md: "updatedAt: Timestamp" is live, not
  // frozen at creation).
  it("bumps the Card's updatedAt (acceptance)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ updatedAt: "2026-01-01T00:00:00.000Z" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardColor(store, "card-1", "#4287f5", new Date("2026-02-15T08:00:00.000Z"));

    expect(store.getState().canvas?.cards[0].updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });
});

describe("setCardSideMarkdown", () => {
  it("updates the Card's front when editing the front side (acceptance: edits persist to the card)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardSideMarkdown(store, "card-1", "front", "What causes inertia?");

    const card = store.getState().canvas?.cards[0];
    expect(card?.front).toBe("What causes inertia?");
    expect(card?.back).toBe("An object in motion stays in motion.");
  });

  it("updates the Card's back when editing the back side, leaving front untouched", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardSideMarkdown(store, "card-1", "back", "Newton's first law.");

    const card = store.getState().canvas?.cards[0];
    expect(card?.back).toBe("Newton's first law.");
    expect(card?.front).toBe("What is inertia?");
  });

  it("is a no-op when the Canvas is missing", () => {
    const store = createAppStore(createInitialAppState());
    expect(() => setCardSideMarkdown(store, "card-1", "front", "x")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });

  // CLIENT-032 (docs/data-model/Card.md: "updatedAt: Timestamp" is live, not
  // frozen at creation).
  it("bumps the Card's updatedAt (acceptance)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ updatedAt: "2026-01-01T00:00:00.000Z" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardSideMarkdown(store, "card-1", "front", "What causes inertia?", new Date("2026-02-15T08:00:00.000Z"));

    expect(store.getState().canvas?.cards[0].updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });
});

// CLIENT-037: docs/data-model/Card.md's `title` field, previously
// unreachable from the UI (only front/back had an editor).
describe("setCardTitle", () => {
  it("updates the Card's title", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ title: "Newton's First Law" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardTitle(store, "card-1", "Inertia");

    expect(store.getState().canvas?.cards[0].title).toBe("Inertia");
  });

  it("is a no-op when the Canvas is missing", () => {
    const store = createAppStore(createInitialAppState());
    expect(() => setCardTitle(store, "card-1", "x")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });

  it("bumps the Card's updatedAt", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ updatedAt: "2026-01-01T00:00:00.000Z" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardTitle(store, "card-1", "Inertia", new Date("2026-02-15T08:00:00.000Z"));

    expect(store.getState().canvas?.cards[0].updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });
});

describe("enterCardTitleEditMode / exitCardTitleEditMode (CLIENT-037)", () => {
  it("double-click on the title: -> title Editing, with the card also selected", () => {
    const store = createAppStore();

    enterCardTitleEditMode(store, "card-1");

    expect(store.getState().selection).toEqual({
      context: { type: "card", id: "card-1" },
      editingCardId: null,
      editingTitleCardId: "card-1",
    });
  });

  it("is mutually exclusive with front/back Editing: entering one closes the other", () => {
    const store = createAppStore();
    enterCardEditMode(store, "card-1");

    enterCardTitleEditMode(store, "card-1");
    expect(store.getState().selection.editingCardId).toBeNull();
    expect(store.getState().selection.editingTitleCardId).toBe("card-1");

    enterCardEditMode(store, "card-1");
    expect(store.getState().selection.editingTitleCardId).toBeNull();
    expect(store.getState().selection.editingCardId).toBe("card-1");
  });

  it("leaving the title editor returns to Reading, not Selected", () => {
    const store = createAppStore();
    enterCardTitleEditMode(store, "card-1");

    exitCardTitleEditMode(store);

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

// Review session loop (docs/client/Review.md, "Review session": "Start ->
// select next card -> move camera -> show review side -> user thinks ->
// flip -> user rates recall -> update FSRS -> next card -> ... -> finish").
describe("startReviewSession", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  function dueCard(id: string): Card {
    return cardFixture({ id, reviewEnabled: true });
  }

  it("builds the queue from due + enabled cards and activates the session (acceptance: steps through queued cards)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [dueCard("most-overdue"), dueCard("least-overdue"), dueCard("not-due")],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["most-overdue", "2026-01-01T00:00:00.000Z"],
      ["least-overdue", "2026-01-09T00:00:00.000Z"],
      ["not-due", "2026-02-01T00:00:00.000Z"],
    ]);

    startReviewSession(store, now);

    expect(store.getState().review).toEqual({
      active: true,
      queue: ["most-overdue", "least-overdue"],
      completedCount: 0,
      gradeCounts: createEmptyGradeCounts(),
      summary: null,
    });
  });

  it("focuses the camera on the first queued card (acceptance: camera focuses each card via CLIENT-012)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);

    startReviewSession(store, now);

    expect(store.getState().viewport.focusedCardId).toBe("card-1");
  });

  it("does not start a session when nothing is due", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: false })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    startReviewSession(store, now);

    expect(store.getState().review).toEqual({
      active: false,
      queue: [],
      completedCount: 0,
      gradeCounts: createEmptyGradeCounts(),
      summary: null,
    });
    expect(store.getState().viewport.focusedCardId).toBeUndefined();
  });

  it("is a no-op when no canvas is loaded", () => {
    const store = createAppStore();

    startReviewSession(store, now);

    expect(store.getState().review).toEqual({
      active: false,
      queue: [],
      completedCount: 0,
      gradeCounts: createEmptyGradeCounts(),
      summary: null,
    });
  });
});

// REVIEW-011, docs/client/Review.md, "Review session": "The control shows
// the number of currently due cards."
describe("dueReviewCount", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  function dueCard(id: string): Card {
    return cardFixture({ id, reviewEnabled: true });
  }

  it("counts only due + review-enabled cards, same query startReviewSession itself runs", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [dueCard("most-overdue"), dueCard("least-overdue"), dueCard("not-due")],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["most-overdue", "2026-01-01T00:00:00.000Z"],
      ["least-overdue", "2026-01-09T00:00:00.000Z"],
      ["not-due", "2026-02-01T00:00:00.000Z"],
    ]);

    expect(dueReviewCount(store, now)).toBe(2);
  });

  it("does not mutate review state (a pure read, unlike startReviewSession)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);

    dueReviewCount(store, now);

    expect(store.getState().review.active).toBe(false);
  });

  it("is 0 with no canvas loaded", () => {
    const store = createAppStore();

    expect(dueReviewCount(store, now)).toBe(0);
  });
});

describe("gradeCurrentReviewCard", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  function dueCard(id: string): Card {
    return cardFixture({ id, reviewEnabled: true });
  }

  it("updates the current card's learning state via the Review Engine (acceptance: update FSRS)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    startReviewSession(store, now);

    gradeCurrentReviewCard(store, Rating.Good, now);

    const learning = getCardLearning(store, "card-1")!;
    expect(learning.repetitions).toBe(1);
    expect(new Date(learning.dueDate).getTime()).toBeGreaterThan(now.getTime());
  });

  it("advances to the next queued card and re-focuses the camera on it (acceptance: steps through queued cards)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1"), dueCard("card-2")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["card-1", "2026-01-01T00:00:00.000Z"],
      ["card-2", "2026-01-02T00:00:00.000Z"],
    ]);
    startReviewSession(store, now);

    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(store.getState().review).toEqual({
      active: true,
      queue: ["card-2"],
      completedCount: 1,
      gradeCounts: { ...createEmptyGradeCounts(), [Rating.Good]: 1 },
      summary: null,
    });
    expect(store.getState().viewport.focusedCardId).toBe("card-2");
  });

  it("ends the session once the queue is exhausted (acceptance: session ends when no due cards remain)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    startReviewSession(store, now);

    gradeCurrentReviewCard(store, Rating.Good, now);

    // The just-graded card is still review-enabled, so it becomes the
    // Canvas's own next-due card — nextReviewDate is its new dueDate, not
    // null (docs/client/Review.md, "Session completion": "next-review info").
    const nextReviewDate = getCardLearning(store, "card-1")!.dueDate;
    expect(store.getState().review).toEqual({
      active: false,
      queue: [],
      completedCount: 1,
      gradeCounts: { ...createEmptyGradeCounts(), [Rating.Good]: 1 },
      summary: { completedCount: 1, gradeCounts: { ...createEmptyGradeCounts(), [Rating.Good]: 1 }, nextReviewDate },
    });
  });

  it("is a no-op when no session is active", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);

    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(getCardLearning(store, "card-1")!.repetitions).toBe(0);
    expect(store.getState().review.active).toBe(false);
  });

  // REVIEW-007 (docs/client/Review.md, "Session completion": "completed-card
  // count, a performance summary, and next-review info").
  it("tallies grades per FSRS rating as the session progresses", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1"), dueCard("card-2")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["card-1", "2026-01-01T00:00:00.000Z"],
      ["card-2", "2026-01-02T00:00:00.000Z"],
    ]);
    startReviewSession(store, now);

    gradeCurrentReviewCard(store, Rating.Again, now);
    expect(store.getState().review.gradeCounts).toEqual({ ...createEmptyGradeCounts(), [Rating.Again]: 1 });

    gradeCurrentReviewCard(store, Rating.Easy, now);
    expect(store.getState().review.gradeCounts).toEqual({
      ...createEmptyGradeCounts(),
      [Rating.Again]: 1,
      [Rating.Easy]: 1,
    });
  });

  it("sets a session summary with next-review info once the session completes (acceptance: summary shows on completion)", () => {
    const canvas = {
      ...canvasFixture(),
      // "card-2" is not due yet, so it isn't queued this session but is
      // still review-enabled — it's the Canvas's next upcoming due card.
      cards: [dueCard("card-1"), cardFixture({ id: "card-2", reviewEnabled: true })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(
      store,
      new Map([
        ["card-1", { stability: 0, difficulty: 0, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2026-01-01T00:00:00.000Z", repetitions: 0, lapses: 0 }],
        ["card-2", { stability: 5, difficulty: 5, dueDate: "2026-01-20T00:00:00.000Z", lastReview: now.toISOString(), repetitions: 1, lapses: 0 }],
      ]),
    );
    startReviewSession(store, now);

    gradeCurrentReviewCard(store, Rating.Good, now);

    const { summary } = store.getState().review;
    expect(summary?.completedCount).toBe(1);
    expect(summary?.gradeCounts[Rating.Good]).toBe(1);
    // "card-1" is rescheduled by grading (Good from New lands in FSRS's
    // short-term Learning step, minutes out), which still lands earlier
    // than "card-2"'s untouched 2026-01-20 due date — nextReviewDate is the
    // earliest across every review-enabled Card left on the Canvas, not
    // just the ones graded this session.
    const learning = getCardLearning(store, "card-1")!;
    expect(summary?.nextReviewDate).toBe(learning.dueDate);
    expect(new Date(learning.dueDate).getTime()).toBeLessThan(new Date("2026-01-20T00:00:00.000Z").getTime());
  });

  it("does not set a summary while the session is still in progress", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1"), dueCard("card-2")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["card-1", "2026-01-01T00:00:00.000Z"],
      ["card-2", "2026-01-02T00:00:00.000Z"],
    ]);
    startReviewSession(store, now);

    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(store.getState().review.summary).toBeNull();
  });

  // REVIEW-009 acceptance: "Grading a card no longer produces a canvas diff
  // / undo entry." + "Autosave no longer fires on every grade (no canvas
  // reference change from grading)." state/autosave.ts's `attachCanvasAutosave`
  // and state/undo.ts's transaction recording both key off the `canvas`
  // object reference changing — asserting the reference is untouched proves
  // both without needing to wire either subsystem into this test.
  it("does not change the canvas object reference (acceptance: no canvas diff / undo entry / autosave trigger)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    startReviewSession(store, now);
    const canvasBeforeGrading = store.getState().canvas;

    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(store.getState().canvas).toBe(canvasBeforeGrading);
  });
});

// CLIENT-096, docs/client/Review.md, "Review session": "the Review Queue
// ... stays dynamic through the whole session ... after every grade, the
// Engine re-checks which cards are currently due rather than only
// consulting the list it started with ... a card graded Again should
// reasonably reappear later in the same session once its rescheduled due
// time arrives, exactly like Anki."
describe("gradeCurrentReviewCard — same-session requeue (CLIENT-096)", () => {
  const t0 = new Date("2026-01-10T00:00:00.000Z");
  // Two hours out comfortably clears any of ts-fsrs's default short-term
  // learning/relearning steps (all on the order of minutes), so grading
  // whatever's queued at this instant reflects "later in the same sitting."
  const later = new Date("2026-01-10T02:00:00.000Z");

  function dueCard(id: string): Card {
    return cardFixture({ id, reviewEnabled: true });
  }

  // A card with existing review history (not a brand-new one), so grading
  // it Again deterministically lands in FSRS's short relearning step and
  // grading it Good/Easy deterministically lands in a long-term interval —
  // the two outcomes this suite depends on.
  function reviewedLearningState(dueDate: string): CardLearningState {
    return { stability: 5, difficulty: 5, dueDate, lastReview: "2025-12-20T00:00:00.000Z", repetitions: 1, lapses: 0 };
  }

  it("requeues a card graded Again once its FSRS-rescheduled due time falls within the session (acceptance)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true }), dueCard("card-2")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(store, new Map([["card-1", reviewedLearningState("2026-01-01T00:00:00.000Z")]]));
    hydrateDueDates(store, [["card-2", "2026-01-02T00:00:00.000Z"]]);
    startReviewSession(store, t0);
    expect(store.getState().review.queue).toEqual(["card-1", "card-2"]);

    gradeCurrentReviewCard(store, Rating.Again, t0);

    // Rescheduled minutes out (FSRS's short-term relearning step) — still
    // strictly after `t0`, so it can't reappear on this very rebuild.
    const rescheduled = getCardLearning(store, "card-1")!;
    expect(new Date(rescheduled.dueDate).getTime()).toBeGreaterThan(t0.getTime());
    expect(store.getState().review.queue).toEqual(["card-2"]);

    // Once the other queued card is graded later in the same sitting, the
    // Engine re-checks due cards and card-1 — now past its rescheduled due
    // time — reappears, rather than waiting for a future session.
    gradeCurrentReviewCard(store, Rating.Good, later);

    expect(store.getState().review.queue).toEqual(["card-1"]);
  });

  it.each([
    ["Good", Rating.Good],
    ["Easy", Rating.Easy],
  ] as const)("does not requeue a card graded %s within the same session (acceptance)", (_label, grade) => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true }), dueCard("card-2")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(store, new Map([["card-1", reviewedLearningState("2026-01-01T00:00:00.000Z")]]));
    hydrateDueDates(store, [["card-2", "2026-01-02T00:00:00.000Z"]]);
    startReviewSession(store, t0);

    gradeCurrentReviewCard(store, grade, t0);

    // A materially longer interval than Again's short relearning step —
    // well beyond any plausible single sitting.
    const rescheduled = getCardLearning(store, "card-1")!;
    expect(new Date(rescheduled.dueDate).getTime() - t0.getTime()).toBeGreaterThan(24 * 60 * 60 * 1000);
    expect(store.getState().review.queue).toEqual(["card-2"]);

    // Even after more grading later in the same session, card-1 stays gone.
    gradeCurrentReviewCard(store, Rating.Hard, later);
    expect(store.getState().review.queue).not.toContain("card-1");
  });

  it("counts a card graded more than once in the same session correctly (acceptance: session-summary correctness)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true }), dueCard("card-2")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(store, new Map([["card-1", reviewedLearningState("2026-01-01T00:00:00.000Z")]]));
    hydrateDueDates(store, [["card-2", "2026-01-02T00:00:00.000Z"]]);
    startReviewSession(store, t0);

    gradeCurrentReviewCard(store, Rating.Again, t0); // card-1, 1st grade
    gradeCurrentReviewCard(store, Rating.Hard, later); // card-2 — card-1 reappears
    expect(store.getState().review.queue).toEqual(["card-1"]);

    gradeCurrentReviewCard(store, Rating.Good, later); // card-1, 2nd grade — session completes

    const expectedGradeCounts = { ...createEmptyGradeCounts(), [Rating.Again]: 1, [Rating.Hard]: 1, [Rating.Good]: 1 };
    expect(store.getState().review).toEqual({
      active: false,
      queue: [],
      completedCount: 3,
      gradeCounts: expectedGradeCounts,
      summary: {
        completedCount: 3,
        gradeCounts: expectedGradeCounts,
        nextReviewDate: store.getState().review.summary!.nextReviewDate,
      },
    });
  });
});

// REVIEW-011, docs/client/Review.md, "Review session": "The user can end a
// session early at any time via a visible End Session control ... ending
// early keeps all grades already given, shows the summary for the cards
// completed so far, and returns rendering to normal."
describe("endReviewSessionEarly", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  function dueCard(id: string): Card {
    return cardFixture({ id, reviewEnabled: true });
  }

  it("stops the queue, keeps grades already given, and shows a summary scoped to cards actually reviewed", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1"), dueCard("card-2"), dueCard("card-3")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [
      ["card-1", "2026-01-01T00:00:00.000Z"],
      ["card-2", "2026-01-02T00:00:00.000Z"],
      ["card-3", "2026-01-03T00:00:00.000Z"],
    ]);
    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);
    // card-3 is still queued and never graded.

    endReviewSessionEarly(store, now);

    expect(store.getState().review.active).toBe(false);
    expect(store.getState().review.queue).toEqual([]);
    expect(store.getState().review.completedCount).toBe(1);
    expect(store.getState().review.gradeCounts).toEqual({ ...createEmptyGradeCounts(), [Rating.Good]: 1 });
    expect(store.getState().review.summary).toEqual({
      completedCount: 1,
      gradeCounts: { ...createEmptyGradeCounts(), [Rating.Good]: 1 },
      nextReviewDate: store.getState().review.summary!.nextReviewDate,
    });
    // card-3 was never graded, so its learning state (and due date) is
    // untouched by ending early.
    expect(getCardLearning(store, "card-3")!.dueDate).toBe("2026-01-03T00:00:00.000Z");
  });

  // CLIENT-096, docs/client/Review.md, "Review session": acceptance
  // "Ending a session early still shows an accurate summary of everything
  // graded so far, including any card graded more than once in that
  // session." Once the Review Queue rebuilds dynamically, a card can be
  // graded, reappear, and sit queued again for a second grading that never
  // happens because the user stops early — the summary must still count
  // its one completed grade (not double it, not drop it) alongside
  // whatever else was actually graded.
  it("counts a card graded more than once correctly when the session ends early with other cards still queued", () => {
    const t0 = new Date("2026-01-10T00:00:00.000Z");
    const later = new Date("2026-01-10T02:00:00.000Z");
    const canvas = {
      ...canvasFixture(),
      cards: [dueCard("card-1"), dueCard("card-2"), dueCard("card-3")],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(
      store,
      new Map([
        ["card-1", { stability: 5, difficulty: 5, dueDate: "2026-01-01T00:00:00.000Z", lastReview: "2025-12-20T00:00:00.000Z", repetitions: 1, lapses: 0 }],
      ]),
    );
    hydrateDueDates(store, [["card-2", "2026-01-02T00:00:00.000Z"]]);
    // card-3 isn't due at session start; it only becomes due partway
    // through, once real time (`later`) passes it.
    hydrateDueDates(store, [["card-3", "2026-01-10T01:00:00.000Z"]]);
    startReviewSession(store, t0);

    gradeCurrentReviewCard(store, Rating.Again, t0); // card-1, 1st grade
    gradeCurrentReviewCard(store, Rating.Hard, later); // card-2 — card-1 reappears ahead of card-3
    expect(store.getState().review.queue).toEqual(["card-1", "card-3"]);

    gradeCurrentReviewCard(store, Rating.Good, later); // card-1, 2nd grade
    expect(store.getState().review.queue).toEqual(["card-3"]);

    endReviewSessionEarly(store, later);

    const expectedGradeCounts = { ...createEmptyGradeCounts(), [Rating.Again]: 1, [Rating.Hard]: 1, [Rating.Good]: 1 };
    expect(store.getState().review.active).toBe(false);
    expect(store.getState().review.queue).toEqual([]);
    expect(store.getState().review.completedCount).toBe(3);
    expect(store.getState().review.gradeCounts).toEqual(expectedGradeCounts);
    expect(store.getState().review.summary).toEqual({
      completedCount: 3,
      gradeCounts: expectedGradeCounts,
      nextReviewDate: store.getState().review.summary!.nextReviewDate,
    });
    // card-3 was never graded, so its learning state is untouched.
    expect(getCardLearning(store, "card-3")!.dueDate).toBe("2026-01-10T01:00:00.000Z");
  });

  it("shows a summary with zero completedCount when nothing was graded before ending", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    startReviewSession(store, now);

    endReviewSessionEarly(store, now);

    expect(store.getState().review.summary).toEqual({
      completedCount: 0,
      gradeCounts: createEmptyGradeCounts(),
      nextReviewDate: "2026-01-01T00:00:00.000Z", // card-1 itself, never graded
    });
  });

  it("does not touch pending.active (the generation editing lock is independent of Review)", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    startReviewSession(store, now);
    const pendingBefore = store.getState().pending;

    endReviewSessionEarly(store, now);

    expect(store.getState().pending).toBe(pendingBefore);
  });

  it("is a no-op when no session is active", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);

    endReviewSessionEarly(store, now);

    expect(store.getState().review).toEqual({
      active: false,
      queue: [],
      completedCount: 0,
      gradeCounts: createEmptyGradeCounts(),
      summary: null,
    });
  });
});

describe("dismissReviewSummary", () => {
  const now = new Date("2026-01-10T00:00:00.000Z");

  function dueCard(id: string): Card {
    return cardFixture({ id, reviewEnabled: true });
  }

  it("clears a shown summary back to null", () => {
    const canvas = { ...canvasFixture(), cards: [dueCard("card-1")] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateDueDates(store, [["card-1", "2026-01-01T00:00:00.000Z"]]);
    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);
    expect(store.getState().review.summary).not.toBeNull();

    dismissReviewSummary(store);

    expect(store.getState().review.summary).toBeNull();
  });

  it("is a no-op when no summary is showing", () => {
    const store = createAppStore();

    expect(() => dismissReviewSummary(store)).not.toThrow();
    expect(store.getState().review.summary).toBeNull();
  });
});

describe("deleteCard", () => {
  it("removes connected edges (acceptance)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
      edges: [
        edgeFixture({ id: "edge-1", fromId: "card-1", toId: "card-2" }),
        edgeFixture({ id: "edge-2", fromId: "card-2", toId: "card-1" }),
        edgeFixture({ id: "edge-3", fromId: "card-2", toId: "card-2" }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteCard(store, "card-1");

    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-2"]);
    expect(store.getState().canvas?.edges.map((e) => e.id)).toEqual(["edge-3"]);
  });

  it("updates affected groups by dropping the deleted card's membership", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1", "card-2"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteCard(store, "card-1");

    expect(store.getState().canvas?.groups[0].cardIds).toEqual(["card-2"]);
  });

  it("drops the deleted card from selection so nothing references it", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    enterCardEditMode(store, "card-1");

    deleteCard(store, "card-1");

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });

  it("drops the deleted card from title editing too (CLIENT-037)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    enterCardTitleEditMode(store, "card-1");

    deleteCard(store, "card-1");

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });

  // CLIENT-069: deleting a card that's a Group's only remaining member must
  // delete the now-empty Group too — otherwise its stale bounds keep
  // rendering as an orphaned rectangle (the screenshot's gray-box artifact).
  it("deletes a Group this delete empties (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" })],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteCard(store, "card-1");

    expect(store.getState().canvas?.groups).toEqual([]);
  });

  // Individually deleting every member one at a time (not just a single
  // multi-member delete) must reach the same end state — the Group is only
  // deleted once the *last* card leaves it, not before.
  it("deletes a Group only once its last member is individually deleted, one at a time (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1", "card-2"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteCard(store, "card-1");
    expect(store.getState().canvas?.groups).toHaveLength(1);
    expect(store.getState().canvas?.groups[0].cardIds).toEqual(["card-2"]);

    deleteCard(store, "card-2");
    expect(store.getState().canvas?.groups).toEqual([]);
  });

  // A Group that was already empty before this delete (e.g. deliberately
  // created/emptied earlier, docs/client/Canvas.md: "Empty groups are
  // movable and resizable") must not be swept up by an unrelated card's
  // deletion.
  it("leaves an already-empty Group untouched — not caused by this delete (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
      groups: [groupFixture({ id: "group-empty", cardIds: [] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteCard(store, "card-1");

    expect(store.getState().canvas?.groups).toEqual([groupFixture({ id: "group-empty", cardIds: [] })]);
  });

  it("drops the emptied Group from selection so nothing references it (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" })],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectGroup(store, "group-1");

    deleteCard(store, "card-1");

    expect(store.getState().selection.context).toEqual({ type: "none" });
  });
});

describe("createEdge / deleteEdge", () => {
  it("createEdge appends an Edge to the Canvas", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createEdge(store, edgeFixture());

    expect(store.getState().canvas?.edges).toEqual([edgeFixture()]);
  });

  it("deleteEdge removes only the targeted edge, leaving its Cards untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
      edges: [edgeFixture({ id: "edge-1" }), edgeFixture({ id: "edge-2" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteEdge(store, "edge-1");

    expect(store.getState().canvas?.edges.map((e) => e.id)).toEqual(["edge-2"]);
    expect(store.getState().canvas?.cards).toHaveLength(2);
  });

  it("drops the deleted edge from selection so nothing references it", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ id: "edge-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectEdge(store, "edge-1");

    deleteEdge(store, "edge-1");

    expect(store.getState().selection.context).toEqual({ type: "none" });
  });

  it("leaves an unrelated selection untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" })],
      edges: [edgeFixture({ id: "edge-1" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectCard(store, "card-1");

    deleteEdge(store, "edge-1");

    expect(store.getState().selection.context).toEqual({ type: "card", id: "card-1" });
  });
});

describe("setEdgeColor / setEdgeLineStyle / setEdgeLabel (CLIENT-088)", () => {
  it("setEdgeColor updates the Edge's color", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ color: undefined })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setEdgeColor(store, "edge-1", "#4287f5");

    expect(store.getState().canvas?.edges[0]?.color).toBe("#4287f5");
  });

  it("setEdgeLineStyle updates the Edge's lineStyle", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ lineStyle: undefined })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setEdgeLineStyle(store, "edge-1", "step");

    expect(store.getState().canvas?.edges[0]?.lineStyle).toBe("step");
  });

  // CLIENT-195 (docs/data-model/Edge.md): mirrors setEdgeLineStyle's own
  // shape exactly -- a presentation-only patch, nothing else on the Edge.
  it("setEdgeArrowStyle updates the Edge's arrowStyle without touching fromId/toId/type", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ arrowStyle: undefined })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setEdgeArrowStyle(store, "edge-1", "both");

    const edge = store.getState().canvas?.edges[0];
    expect(edge?.arrowStyle).toBe("both");
    expect(edge?.fromId).toBe("card-1");
    expect(edge?.toId).toBe("card-2");
    expect(edge?.type).toBe("RELATED_TO");
  });

  it("setEdgeArrowStyle cycles through none/forward/both, each leaving fromId/toId/type byte-identical", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const before = { fromId: "card-1", toId: "card-2", type: "RELATED_TO" as const };

    for (const arrowStyle of ["none", "forward", "both"] as const) {
      setEdgeArrowStyle(store, "edge-1", arrowStyle);
      const edge = store.getState().canvas?.edges[0];
      expect(edge?.arrowStyle).toBe(arrowStyle);
      expect(edge?.fromId).toBe(before.fromId);
      expect(edge?.toId).toBe(before.toId);
      expect(edge?.type).toBe(before.type);
    }
  });

  it("setEdgeLabel updates the Edge's label (docs/client/Canvas.md, 'Edges': editable 'the same way a card's title is')", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ label: undefined })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setEdgeLabel(store, "edge-1", "requires");

    expect(store.getState().canvas?.edges[0]?.label).toBe("requires");
  });

  it("only patches the targeted Edge, leaving others untouched", () => {
    const canvas = {
      ...canvasFixture(),
      edges: [edgeFixture({ id: "edge-1" }), edgeFixture({ id: "edge-2", color: "#000000" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setEdgeColor(store, "edge-1", "#4287f5");

    expect(store.getState().canvas?.edges.find((e) => e.id === "edge-2")?.color).toBe("#000000");
  });

  it("is a no-op when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(() => setEdgeColor(store, "edge-1", "#4287f5")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

// CLIENT-196 (docs/data-model/Edge.md, "Go to target/source"; docs/client/
// Review.md's focus/camera path). Both actions are thin `focusCard` calls --
// these tests assert the exact id `focusCard` receives, not a re-
// implementation of the pan/zoom itself (already covered by camera.test.ts).
describe("goToEdgeTarget / goToEdgeSource (CLIENT-196)", () => {
  it("goToEdgeTarget focuses the edge's toId", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ fromId: "card-1", toId: "card-2" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    goToEdgeTarget(store, "edge-1");

    expect(store.getState().viewport.focusedCardId).toBe("card-2");
  });

  it("goToEdgeSource focuses the edge's fromId", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture({ fromId: "card-1", toId: "card-2" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    goToEdgeSource(store, "edge-1");

    expect(store.getState().viewport.focusedCardId).toBe("card-1");
  });

  // docs/data-model/Edge.md: "arrowStyle never alters fromId/toId ... for
  // ... edge navigation" -- direction must stay fromId/toId-derived
  // regardless of which way (or whether) the arrowhead points.
  it("direction is unaffected by arrowStyle", () => {
    for (const arrowStyle of ["none", "forward", "both"] as const) {
      const canvas = {
        ...canvasFixture(),
        edges: [edgeFixture({ fromId: "card-1", toId: "card-2", arrowStyle })],
      };
      const store = createAppStore({ ...createInitialAppState(), canvas });

      goToEdgeTarget(store, "edge-1");
      expect(store.getState().viewport.focusedCardId).toBe("card-2");

      goToEdgeSource(store, "edge-1");
      expect(store.getState().viewport.focusedCardId).toBe("card-1");
    }
  });

  // Edge endpoints are node-kind-agnostic ids (docs/data-model/Edge.md:
  // "Endpoint identity ... is node-kind-agnostic by design" -- a Card or a
  // Note node). goToEdgeTarget/Source never inspect what kind of node the
  // id names, just hand it to focusCard verbatim -- so a non-Card id (e.g.
  // a future NoteNode's id) reaches focusCard exactly the same way.
  it("hands a non-Card endpoint id to focusCard unchanged (node-kind-agnostic)", () => {
    const canvas = {
      ...canvasFixture(),
      edges: [edgeFixture({ fromId: "note-1", toId: "card-2" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    goToEdgeSource(store, "edge-1");

    expect(store.getState().viewport.focusedCardId).toBe("note-1");
  });

  it("only updates focusedCardId, leaving pan/zoom untouched (the 'how' stays the Canvas component's job)", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture()] };
    const store = createAppStore({
      ...createInitialAppState(),
      canvas,
      viewport: { zoom: 2, pan: { x: 30, y: -15 } },
    });

    goToEdgeTarget(store, "edge-1");

    expect(store.getState().viewport).toEqual({ zoom: 2, pan: { x: 30, y: -15 }, focusedCardId: "card-2" });
  });

  it("is a no-op when the Edge id doesn't exist", () => {
    const canvas = { ...canvasFixture(), edges: [edgeFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    goToEdgeTarget(store, "missing-edge");

    expect(store.getState().viewport.focusedCardId).toBeUndefined();
  });

  it("is a no-op when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(() => goToEdgeTarget(store, "edge-1")).not.toThrow();
    expect(() => goToEdgeSource(store, "edge-1")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

describe("setGroupColor (CLIENT-089, docs/client/Canvas.md, 'Groups': a Group's color is 'user-assignable the same way a card's is')", () => {
  it("updates the Group's color", () => {
    const canvas = { ...canvasFixture(), groups: [groupFixture({ color: "#ff0000" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setGroupColor(store, "group-1", "#4287f5");

    expect(store.getState().canvas?.groups[0]?.color).toBe("#4287f5");
  });

  it("only patches the targeted Group, leaving others untouched", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1" }), groupFixture({ id: "group-2", color: "#000000" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setGroupColor(store, "group-1", "#4287f5");

    expect(store.getState().canvas?.groups.find((g) => g.id === "group-2")?.color).toBe("#000000");
  });

  it("is a no-op when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(() => setGroupColor(store, "group-1", "#4287f5")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

describe("createManualEdge (CLIENT-038)", () => {
  it("creates a real Edge between two existing Cards, minting a fresh id and RELATED_TO type", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "card-1", "card-2", undefined, undefined, new Date("2026-03-01T00:00:00.000Z"));

    expect(store.getState().canvas?.edges).toEqual([
      {
        id: expect.any(String),
        fromId: "card-1",
        toId: "card-2",
        type: "RELATED_TO",
        createdAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
  });

  // CLIENT-064, docs/client/Canvas.md, "Manual creation and deletion":
  // "attached to the exact side dragged from and the exact side dropped on
  // (never auto-chosen/re-routed to a different side than what the user
  // actually connected)". `fromSide`/`toSide` are stored on the Edge itself
  // (not just used for one render) so the attachment survives a reload.
  it("records fromSide/toSide on the Edge when a non-default side pairing is dragged", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "card-1", "card-2", "right", "left", new Date("2026-03-01T00:00:00.000Z"));

    expect(store.getState().canvas?.edges).toEqual([
      {
        id: expect.any(String),
        fromId: "card-1",
        toId: "card-2",
        fromSide: "right",
        toSide: "left",
        type: "RELATED_TO",
        createdAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
  });

  it("does nothing when the source and target are the same card (self-loop)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "card-1", "card-1");

    expect(store.getState().canvas?.edges).toEqual([]);
  });

  it("does nothing when either card id no longer exists on the Canvas", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "card-1", "card-missing");

    expect(store.getState().canvas?.edges).toEqual([]);
  });

  it("is a no-op when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(() => createManualEdge(store, "card-1", "card-2")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });

  // INFRA-016 (docs/data-model/Edge.md: "Card↔Note and Note↔Note edges are
  // both valid"; docs/data-model/NoteNode.md, "Edges"). A connectable
  // endpoint is any Card or Note id on the Canvas -- not Card-only.
  it("creates an Edge between a Card and a Note", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" })],
      notes: [
        {
          id: "note-1",
          filePath: "notes/existing.md",
          position: { x: 0, y: 0 },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "card-1", "note-1", undefined, undefined, new Date("2026-03-01T00:00:00.000Z"));

    expect(store.getState().canvas?.edges).toEqual([
      {
        id: expect.any(String),
        fromId: "card-1",
        toId: "note-1",
        type: "RELATED_TO",
        createdAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
  });

  it("creates an Edge between two Notes", () => {
    const canvas = {
      ...canvasFixture(),
      notes: [
        {
          id: "note-1",
          filePath: "notes/one.md",
          position: { x: 0, y: 0 },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
        {
          id: "note-2",
          filePath: "notes/two.md",
          position: { x: 100, y: 0 },
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "note-1", "note-2", undefined, undefined, new Date("2026-03-01T00:00:00.000Z"));

    expect(store.getState().canvas?.edges).toEqual([
      {
        id: expect.any(String),
        fromId: "note-1",
        toId: "note-2",
        type: "RELATED_TO",
        createdAt: "2026-03-01T00:00:00.000Z",
      },
    ]);
  });

  it("does nothing when a referenced note id doesn't exist on the Canvas", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualEdge(store, "card-1", "note-missing");

    expect(store.getState().canvas?.edges).toEqual([]);
  });
});

describe("createGroup / deleteGroup", () => {
  it("createGroup appends a Group to the Canvas", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createGroup(store, groupFixture());

    expect(store.getState().canvas?.groups).toEqual([groupFixture()]);
  });

  it("deleteGroup removes only the grouping — member Cards remain on the Canvas (docs/data-model/Group.md)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", groupId: "group-1" })],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteGroup(store, "group-1");

    expect(store.getState().canvas?.groups).toEqual([]);
    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);
    expect(store.getState().canvas?.cards[0].groupId).toBeUndefined();
  });

  it("drops the deleted group from selection", () => {
    const canvas = { ...canvasFixture(), groups: [groupFixture({ id: "group-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectGroup(store, "group-1");

    deleteGroup(store, "group-1");

    expect(store.getState().selection.context).toEqual({ type: "none" });
  });

  // CLIENT-247 (nested Groups): the Group-side counterpart of
  // pruneEmptiedGroups's own Card-side cascade -- deleting a nested Group
  // must not leave a dangling reference in its parent's childGroupIds.
  it("deleting a nested Group strips it from its parent's childGroupIds without deleting the parent, if a sibling remains", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [
        groupFixture({ id: "group-1" }),
        groupFixture({ id: "group-2" }),
        groupFixture({ id: "parent", cardIds: [], childGroupIds: ["group-1", "group-2"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteGroup(store, "group-1");

    const groups = store.getState().canvas?.groups ?? [];
    expect(groups.map((g) => g.id).sort()).toEqual(["group-2", "parent"]);
    expect(groups.find((g) => g.id === "parent")?.childGroupIds).toEqual(["group-2"]);
  });

  it("deleting a nested Group's last sibling also deletes the now-empty parent", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [
        groupFixture({ id: "group-1" }),
        groupFixture({ id: "parent", cardIds: [], childGroupIds: ["group-1"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteGroup(store, "group-1");

    expect(store.getState().canvas?.groups).toEqual([]);
  });

  it("does not delete a parent left with zero childGroupIds if it still has direct cardIds", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", groupId: "parent" })],
      groups: [
        groupFixture({ id: "group-1" }),
        groupFixture({ id: "parent", cardIds: ["card-1"], childGroupIds: ["group-1"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteGroup(store, "group-1");

    const groups = store.getState().canvas?.groups ?? [];
    expect(groups.map((g) => g.id)).toEqual(["parent"]);
    expect(groups[0]!.childGroupIds).toEqual([]);
  });
});

describe("mergeGroupsIntoParent (CLIENT-247, \"группа групп\")", () => {
  function twoGroupsCanvas(): Canvas {
    return {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", groupId: "group-1" }), cardFixture({ id: "card-2", groupId: "group-2" })],
      groups: [
        groupFixture({ id: "group-1", position: { x: 0, y: 0 }, size: { width: 200, height: 150 }, cardIds: ["card-1"] }),
        groupFixture({ id: "group-2", position: { x: 500, y: 0 }, size: { width: 200, height: 150 }, cardIds: ["card-2"] }),
      ],
    };
  }

  // Project-owner correction 2026-09-11: "он не должен их превращать в одну
  // большую, а должен объединять несколько групп ещё одной группой" -- the
  // defining behavior this action exists to get right, as opposed to the
  // first (rejected) implementation's flatten-and-delete approach.
  it("wraps the given Groups in a new parent Group, leaving every original Group's own identity untouched", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: twoGroupsCanvas() });

    mergeGroupsIntoParent(store, ["group-1", "group-2"]);

    const groups = store.getState().canvas?.groups ?? [];
    expect(groups).toHaveLength(3);
    const groupOne = groups.find((g) => g.id === "group-1")!;
    const groupTwo = groups.find((g) => g.id === "group-2")!;
    expect(groupOne).toEqual(twoGroupsCanvas().groups[0]);
    expect(groupTwo).toEqual(twoGroupsCanvas().groups[1]);
    const parent = groups.find((g) => g.id !== "group-1" && g.id !== "group-2")!;
    expect(parent.childGroupIds?.slice().sort()).toEqual(["group-1", "group-2"]);
    expect(parent.cardIds).toEqual([]);
  });

  it("does not reassign either Card's groupId back-reference — they stay in their own (now-nested) Group", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: twoGroupsCanvas() });

    mergeGroupsIntoParent(store, ["group-1", "group-2"]);

    const cards = store.getState().canvas?.cards ?? [];
    expect(cards.find((c) => c.id === "card-1")?.groupId).toBe("group-1");
    expect(cards.find((c) => c.id === "card-2")?.groupId).toBe("group-2");
  });

  it("seeds the parent's bounds to fit the union of the child Groups' own bounds", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: twoGroupsCanvas() });

    mergeGroupsIntoParent(store, ["group-1", "group-2"]);

    const parent = store.getState().canvas?.groups.find((g) => g.childGroupIds);
    expect(parent).toBeDefined();
    if (!parent) return;
    // group-1: (0,0)-(200,150); group-2: (500,0)-(700,150) -- the parent
    // must fully contain both, i.e. its own box spans at least (0,0)-(700,150).
    expect(parent.position.x).toBeLessThanOrEqual(0);
    expect(parent.position.y).toBeLessThanOrEqual(0);
    expect(parent.position.x + parent.size.width).toBeGreaterThanOrEqual(700);
    expect(parent.position.y + parent.size.height).toBeGreaterThanOrEqual(150);
  });

  it("is a no-op with fewer than 2 valid Group ids", () => {
    const canvas = twoGroupsCanvas();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    mergeGroupsIntoParent(store, ["group-1"]);
    mergeGroupsIntoParent(store, ["group-1", "nonexistent-group"]);

    expect(store.getState().canvas?.groups).toEqual(canvas.groups);
  });

  it("is a no-op with no Canvas loaded", () => {
    const store = createAppStore(createInitialAppState());
    expect(() => mergeGroupsIntoParent(store, ["group-1", "group-2"])).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

describe("pasteCards (CLIENT-059)", () => {
  it("creates a duplicate with a fresh id, offset position, copied content, unchanged reviewEnabled/groupId reset", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({
          id: "card-1",
          title: "Original",
          front: "front",
          back: "back",
          position: { x: 10, y: 10 },
          groupId: "group-1",
          reviewEnabled: true,
        }),
      ],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const original = store.getState().canvas!.cards[0]!;

    const newIds = pasteCards(store, [original], { x: 32, y: 32 }, new Date("2026-02-15T08:00:00.000Z"));

    expect(newIds).toHaveLength(1);
    const cards = store.getState().canvas!.cards;
    expect(cards).toHaveLength(2);
    const duplicate = cards.find((c) => c.id === newIds[0])!;
    expect(duplicate.id).not.toBe(original.id);
    expect(duplicate.title).toBe("Original");
    expect(duplicate.front).toBe("front");
    expect(duplicate.back).toBe("back");
    expect(duplicate.position).toEqual({ x: 42, y: 42 });
    // Manually-duplicated cards start with review off, same as
    // createManualCard — leaving it copied through would produce a
    // reviewEnabled Card with no CardLearningState.
    expect(duplicate.reviewEnabled).toBe(false);
    // No drag gesture happened to resolve group membership, so the
    // duplicate lands ungrouped rather than silently joining the original's
    // Group.
    expect(duplicate.groupId).toBeUndefined();
    expect(duplicate.createdAt).toBe("2026-02-15T08:00:00.000Z");
    expect(duplicate.updatedAt).toBe("2026-02-15T08:00:00.000Z");
    // The original is untouched.
    expect(cards.find((c) => c.id === "card-1")).toEqual(original);
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual(["card-1"]);
  });

  it("duplicates a multi-card batch as one undo transaction", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-2", position: { x: 100, y: 0 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const originals = store.getState().canvas!.cards;

    const newIds = pasteCards(store, originals, { x: 20, y: 20 }, new Date("2026-02-15T08:00:00.000Z"));

    expect(newIds).toHaveLength(2);
    expect(store.getState().canvas?.cards).toHaveLength(4);

    undo(store);

    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1", "card-2"]);
  });

  it("is a no-op returning [] when given an empty clipboard", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    const newIds = pasteCards(store, []);

    expect(newIds).toEqual([]);
    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("is a no-op returning [] when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    const newIds = pasteCards(store, [cardFixture()]);

    expect(newIds).toEqual([]);
  });
});

describe("altDragDuplicateCard (CLIENT-192)", () => {
  it("creates a duplicate at the drop position with a fresh id, copied content, cleared review state, and leaves the original untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({
          id: "card-1",
          title: "Original",
          front: "front",
          back: "back",
          position: { x: 10, y: 10 },
          groupId: "group-1",
          reviewEnabled: true,
        }),
      ],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const original = store.getState().canvas!.cards[0]!;

    const duplicateId = altDragDuplicateCard(store, "card-1", { x: 400, y: 500 }, new Date("2026-02-15T08:00:00.000Z"));

    expect(duplicateId).toBeDefined();
    expect(duplicateId).not.toBe("card-1");
    const cards = store.getState().canvas!.cards;
    expect(cards).toHaveLength(2);
    const duplicate = cards.find((c) => c.id === duplicateId)!;
    expect(duplicate.title).toBe("Original");
    expect(duplicate.front).toBe("front");
    expect(duplicate.back).toBe("back");
    // Placed directly at the drop position -- not offset from the original,
    // unlike `pasteCards`.
    expect(duplicate.position).toEqual({ x: 400, y: 500 });
    // Same clone rules as `pasteCards`: cleared review state, ungrouped.
    expect(duplicate.reviewEnabled).toBe(false);
    expect(duplicate.groupId).toBeUndefined();
    expect(duplicate.createdAt).toBe("2026-02-15T08:00:00.000Z");
    expect(duplicate.updatedAt).toBe("2026-02-15T08:00:00.000Z");
    // The original is byte-for-byte untouched -- still at its own position,
    // still in its Group.
    expect(cards.find((c) => c.id === "card-1")).toEqual(original);
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual(["card-1"]);
  });

  it("is a single undo transaction: one undo removes the duplicate entirely", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    altDragDuplicateCard(store, "card-1", { x: 300, y: 300 });
    expect(store.getState().canvas?.cards).toHaveLength(2);

    undo(store);

    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);
    expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("is a no-op returning undefined when the Card doesn't exist", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    const duplicateId = altDragDuplicateCard(store, "missing-card", { x: 0, y: 0 });

    expect(duplicateId).toBeUndefined();
    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("is a no-op returning undefined when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(altDragDuplicateCard(store, "card-1", { x: 0, y: 0 })).toBeUndefined();
  });
});

describe("altDragDuplicateGroup (CLIENT-192)", () => {
  it("duplicates the Group and every current member Card, each shifted by the same delta the Group moved by, and leaves the originals untouched", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 100, y: 100 }, groupId: "group-1", reviewEnabled: true }),
        cardFixture({ id: "card-2", position: { x: 300, y: 150 }, groupId: "group-1" }),
        cardFixture({ id: "card-3", position: { x: -900, y: -900 } }),
      ],
      groups: [groupFixture({ id: "group-1", position: { x: 50, y: 50 }, cardIds: ["card-1", "card-2"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const originalCards = store.getState().canvas!.cards;
    const originalGroup = store.getState().canvas!.groups[0]!;

    // Group moves +20/+30 (50,50 -> 70,80); every duplicated member should
    // shift by exactly that, same delta rule as `moveGroupWithMembers`.
    const result = altDragDuplicateGroup(store, "group-1", { x: 70, y: 80 }, new Date("2026-02-15T08:00:00.000Z"));

    expect(result).toBeDefined();
    const { groupId: duplicateGroupId, cardIds: duplicateCardIds } = result!;
    expect(duplicateGroupId).not.toBe("group-1");
    expect(duplicateCardIds).toHaveLength(2);

    const groups = store.getState().canvas!.groups;
    expect(groups).toHaveLength(2);
    const duplicateGroup = groups.find((g) => g.id === duplicateGroupId)!;
    expect(duplicateGroup.position).toEqual({ x: 70, y: 80 });
    expect(duplicateGroup.cardIds).toEqual(duplicateCardIds);

    const cards = store.getState().canvas!.cards;
    expect(cards).toHaveLength(5);
    const cardsById = new Map(cards.map((c) => [c.id, c]));
    const duplicateOfCard1 = cards.find((c) => duplicateCardIds.includes(c.id) && c.position.x === 120)!;
    const duplicateOfCard2 = cards.find((c) => duplicateCardIds.includes(c.id) && c.position.x === 320)!;
    expect(duplicateOfCard1.position).toEqual({ x: 120, y: 130 });
    expect(duplicateOfCard1.groupId).toBe(duplicateGroupId);
    expect(duplicateOfCard1.reviewEnabled).toBe(false);
    expect(duplicateOfCard2.position).toEqual({ x: 320, y: 180 });
    expect(duplicateOfCard2.groupId).toBe(duplicateGroupId);
    // A non-member Card is never touched.
    expect(cardsById.get("card-3")?.position).toEqual({ x: -900, y: -900 });
    // Originals byte-for-byte untouched.
    expect(cardsById.get("card-1")).toEqual(originalCards.find((c) => c.id === "card-1"));
    expect(cardsById.get("card-2")).toEqual(originalCards.find((c) => c.id === "card-2"));
    expect(groups.find((g) => g.id === "group-1")).toEqual(originalGroup);
  });

  it("works for an empty Group (duplicates the Group alone)", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1", position: { x: 0, y: 0 }, cardIds: [] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const result = altDragDuplicateGroup(store, "group-1", { x: 40, y: 40 });

    expect(result).toEqual({ groupId: expect.any(String), cardIds: [] });
    expect(store.getState().canvas?.groups).toHaveLength(2);
  });

  it("is a single undo transaction: one undo removes the duplicate Group and every duplicated member Card entirely", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 100, y: 100 }, groupId: "group-1" })],
      groups: [groupFixture({ id: "group-1", position: { x: 50, y: 50 }, cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    altDragDuplicateGroup(store, "group-1", { x: 150, y: 150 });
    expect(store.getState().canvas?.groups).toHaveLength(2);
    expect(store.getState().canvas?.cards).toHaveLength(2);

    undo(store);

    expect(store.getState().canvas?.groups.map((g) => g.id)).toEqual(["group-1"]);
    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);
  });

  it("is a no-op returning undefined when the Group doesn't exist", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    expect(altDragDuplicateGroup(store, "missing-group", { x: 0, y: 0 })).toBeUndefined();
  });

  it("is a no-op returning undefined when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(altDragDuplicateGroup(store, "group-1", { x: 0, y: 0 })).toBeUndefined();
  });
});

describe("resizeGroup (CLIENT-050)", () => {
  it("updates the Group's own stored size and position in state", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1", position: { x: 0, y: 0 }, size: { width: 100, height: 100 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeGroup(store, "group-1", { width: 400, height: 260 }, { x: -50, y: -20 });

    const group = store.getState().canvas?.groups[0];
    expect(group?.size).toEqual({ width: 400, height: 260 });
    expect(group?.position).toEqual({ x: -50, y: -20 });
  });

  // Acceptance: "dragging [the border] resizes the group ... shrinking
  // below the current members' bounding box is allowed — it does not evict
  // members."
  it("can shrink below its members' positions without evicting them", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 500, y: 500 }, groupId: "group-1" })],
      groups: [
        groupFixture({
          id: "group-1",
          position: { x: 0, y: 0 },
          size: { width: 1000, height: 1000 },
          cardIds: ["card-1"],
        }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeGroup(store, "group-1", { width: 50, height: 50 }, { x: 0, y: 0 });

    const group = store.getState().canvas?.groups[0];
    expect(group?.size).toEqual({ width: 50, height: 50 });
    expect(group?.cardIds).toEqual(["card-1"]);
    expect(store.getState().canvas?.cards[0]?.groupId).toBe("group-1");
  });

  it("leaves other groups untouched", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1" }), groupFixture({ id: "group-2", size: { width: 200, height: 200 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeGroup(store, "group-1", { width: 400, height: 260 }, { x: 0, y: 0 });

    expect(store.getState().canvas?.groups[1]?.size).toEqual({ width: 200, height: 200 });
  });

  it("is a single undo transaction: undo restores the previous size and position", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1", position: { x: 10, y: 10 }, size: { width: 100, height: 100 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeGroup(store, "group-1", { width: 500, height: 400 }, { x: -20, y: -30 });
    undo(store);

    const group = store.getState().canvas?.groups[0];
    expect(group?.size).toEqual({ width: 100, height: 100 });
    expect(group?.position).toEqual({ x: 10, y: 10 });
  });

  it("is a no-op when no canvas is loaded", () => {
    const store = createAppStore();
    expect(() => resizeGroup(store, "group-1", { width: 100, height: 100 }, { x: 0, y: 0 })).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

describe("moveGroupWithMembers (CLIENT-050)", () => {
  it("moves the Group's own stored position", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1", position: { x: 0, y: 0 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveGroupWithMembers(store, "group-1", { x: 50, y: 60 });

    expect(store.getState().canvas?.groups[0]?.position).toEqual({ x: 50, y: 60 });
  });

  // Acceptance: "Dragging the group's body ... moves the group and all its
  // current member cards together, as a single undo transaction."
  it("moves every current member Card by the same delta the Group moved by", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 100, y: 100 }, groupId: "group-1" }),
        cardFixture({ id: "card-2", position: { x: 300, y: 150 }, groupId: "group-1" }),
        cardFixture({ id: "card-3", position: { x: -900, y: -900 } }),
      ],
      groups: [groupFixture({ id: "group-1", position: { x: 50, y: 50 }, cardIds: ["card-1", "card-2"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Group moves +20/+30; every member Card should shift by exactly that.
    moveGroupWithMembers(store, "group-1", { x: 70, y: 80 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.position).toEqual({ x: 120, y: 130 });
    expect(cardsById.get("card-2")?.position).toEqual({ x: 320, y: 180 });
    // A non-member Card is never touched by a Group's move.
    expect(cardsById.get("card-3")?.position).toEqual({ x: -900, y: -900 });
  });

  it("works for an empty Group (moves the Group alone)", () => {
    const canvas = {
      ...canvasFixture(),
      groups: [groupFixture({ id: "group-1", position: { x: 0, y: 0 }, cardIds: [] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    expect(() => moveGroupWithMembers(store, "group-1", { x: 40, y: 40 })).not.toThrow();
    expect(store.getState().canvas?.groups[0]?.position).toEqual({ x: 40, y: 40 });
  });

  it("is a single undo transaction: undo restores the Group's and every member Card's previous position", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 100, y: 100 }, groupId: "group-1" })],
      groups: [groupFixture({ id: "group-1", position: { x: 50, y: 50 }, cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveGroupWithMembers(store, "group-1", { x: 150, y: 150 });
    undo(store);

    expect(store.getState().canvas?.groups[0]?.position).toEqual({ x: 50, y: 50 });
    expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 100, y: 100 });
  });

  it("dragging a member Card individually still works independently of a group-body drag", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 100, y: 100 }, groupId: "group-1" }),
        cardFixture({ id: "card-2", position: { x: 300, y: 150 }, groupId: "group-1" }),
      ],
      groups: [groupFixture({ id: "group-1", position: { x: 50, y: 50 }, size: { width: 1000, height: 1000 }, cardIds: ["card-1", "card-2"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Move just card-1 (an ordinary single-card drag, not a group-body drag).
    moveCard(store, "card-1", { x: 120, y: 130 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.position).toEqual({ x: 120, y: 130 });
    // card-2 and the Group itself are untouched by the individual card drag.
    expect(cardsById.get("card-2")?.position).toEqual({ x: 300, y: 150 });
    expect(store.getState().canvas?.groups[0]?.position).toEqual({ x: 50, y: 50 });
  });

  it("is a no-op when the Group doesn't exist", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    expect(() => moveGroupWithMembers(store, "missing-group", { x: 10, y: 10 })).not.toThrow();
  });

  it("is a no-op when no canvas is loaded", () => {
    const store = createAppStore();
    expect(() => moveGroupWithMembers(store, "group-1", { x: 10, y: 10 })).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

describe("createManualGroup (CLIENT-039)", () => {
  it("creates a Group containing exactly the given Cards, and sets each Card's groupId back-reference", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" }), cardFixture({ id: "card-3" })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1", "card-2"], new Date("2026-03-02T00:00:00.000Z"));

    const groups = store.getState().canvas?.groups ?? [];
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      id: expect.any(String),
      cardIds: ["card-1", "card-2"],
      createdAt: "2026-03-02T00:00:00.000Z",
    });
    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBe(groups[0]!.id);
    expect(cardsById.get("card-2")?.groupId).toBe(groups[0]!.id);
    expect(cardsById.get("card-3")?.groupId).toBeUndefined();
  });

  it("is a no-op when fewer than 2 Cards are selected", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1"]);

    expect(store.getState().canvas?.groups).toEqual([]);
  });

  it("drops ids no longer on the Canvas, and is a no-op if fewer than 2 valid ids remain", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1", "card-missing"]);

    expect(store.getState().canvas?.groups).toEqual([]);
  });

  it("moves Cards already in another Group into the new one (groupId is singular)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", groupId: "group-old" }),
        cardFixture({ id: "card-2" }),
        cardFixture({ id: "card-3", groupId: "group-old" }),
      ],
      groups: [groupFixture({ id: "group-old", cardIds: ["card-1", "card-3"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1", "card-2"]);

    const groups = store.getState().canvas?.groups ?? [];
    // group-old still has card-3 — this reassignment doesn't empty it, so it
    // stays (only card-1 left; CLIENT-069 covers the fully-emptied case below).
    expect(groups.find((g) => g.id === "group-old")?.cardIds).toEqual(["card-3"]);
    const newGroup = groups.find((g) => g.id !== "group-old");
    expect(newGroup?.cardIds).toEqual(["card-1", "card-2"]);
  });

  // CLIENT-069: re-grouping a card that was the *sole* member of an old
  // Group must delete that old Group, not leave it behind empty — the
  // screenshot's stray semi-transparent rectangle was exactly this: an
  // orphaned empty Group still rendering its stale bounds.
  it("deletes the old Group entirely if this reassignment empties it (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", groupId: "group-old" }),
        cardFixture({ id: "card-2" }),
      ],
      groups: [groupFixture({ id: "group-old", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1", "card-2"]);

    const groups = store.getState().canvas?.groups ?? [];
    expect(groups.find((g) => g.id === "group-old")).toBeUndefined();
    expect(groups).toHaveLength(1);
    expect(groups[0].cardIds).toEqual(["card-1", "card-2"]);
  });

  // CLIENT-069: a Group that was already empty before this action (e.g. a
  // deliberately created/emptied-over-time empty Group, docs/client/
  // Canvas.md: "Empty groups are movable and resizable") must not be swept
  // up by the new-group creation's unrelated cleanup.
  it("leaves an already-empty Group untouched — not caused by this operation (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })],
      groups: [groupFixture({ id: "group-empty", cardIds: [] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1", "card-2"]);

    const groups = store.getState().canvas?.groups ?? [];
    expect(groups.find((g) => g.id === "group-empty")).toBeDefined();
    expect(groups.find((g) => g.id === "group-empty")?.cardIds).toEqual([]);
  });

  it("drops the emptied old Group from selection so nothing references it (CLIENT-069)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", groupId: "group-old" }),
        cardFixture({ id: "card-2" }),
      ],
      groups: [groupFixture({ id: "group-old", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    selectGroup(store, "group-old");

    createManualGroup(store, ["card-1", "card-2"]);

    expect(store.getState().selection.context).toEqual({ type: "none" });
  });

  it("is a no-op when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());

    expect(() => createManualGroup(store, ["card-1", "card-2"])).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });

  // CLIENT-056: computeGroupBounds used to add the fixed 240x120 assumed
  // footprint to every member's position regardless of its real `size`
  // (CLIENT-049) — a Card resized well past that default produced a Group
  // boundary that didn't actually enclose it.
  it("seeds bounds that actually enclose a resized (non-default-size) Card (CLIENT-056)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 }, size: { width: 800, height: 600 } }),
        cardFixture({ id: "card-2", position: { x: 100, y: 100 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createManualGroup(store, ["card-1", "card-2"]);

    const group = store.getState().canvas?.groups[0];
    expect(group).toBeDefined();
    // card-1's real bottom-right corner (800,600) is well past the fixed
    // 240x120 assumed footprint the old formula would have used instead.
    expect(group!.position.x + group!.size.width).toBeGreaterThanOrEqual(800);
    expect(group!.position.y + group!.size.height).toBeGreaterThanOrEqual(600);
  });
});

// Bounds are now each Group's own independently stored `position`/`size`
// (docs/client/Canvas.md, "Groups have their own independent bounds";
// CLIENT-050) — not recomputed from member Cards — so every fixture below
// gives group-1 an explicit box (default `groupFixture`'s {0,0}-{100,100}
// is too small to contain a Card's own 240x120 footprint, so most of these
// use an explicit larger `size`) and tests place a dragged Card
// unambiguously inside, outside, or straddling that fixed box.
describe("moveCard drag-based group membership (CLIENT-039/CLIENT-050)", () => {
  it("dragging a Card fully inside a Group's bounds adds it to that Group", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })],
      groups: [groupFixture({ id: "group-1", position: { x: 1000, y: 1000 }, size: { width: 400, height: 300 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Footprint [1050,1290]x[1050,1170] fits entirely inside [1000,1400]x[1000,1300].
    moveCard(store, "card-1", { x: 1050, y: 1050 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBe("group-1");
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual(["card-1"]);
  });

  // Acceptance: this works even for a Group with no (or one) other member —
  // CLIENT-039's old MVP simplification (a lone-member Group's bounds
  // couldn't be tested against, since they were computed by excluding the
  // one Card being dragged) no longer applies now that bounds are
  // independent of membership entirely.
  it("works for an empty Group too (no MVP lone-member/empty-group limitation anymore)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })],
      groups: [groupFixture({ id: "group-1", position: { x: 1000, y: 1000 }, size: { width: 400, height: 300 }, cardIds: [] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 1050, y: 1050 });

    expect(store.getState().canvas?.cards[0]?.groupId).toBe("group-1");
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual(["card-1"]);
  });

  it("dragging a Card fully outside its current Group's bounds removes it", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 1050, y: 1050 }, groupId: "group-1" }),
        cardFixture({ id: "card-2", position: { x: 1050, y: 1050 }, groupId: "group-1" }),
      ],
      groups: [
        groupFixture({
          id: "group-1",
          position: { x: 1000, y: 1000 },
          size: { width: 400, height: 300 },
          cardIds: ["card-1", "card-2"],
        }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 0, y: 0 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBeUndefined();
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual(["card-2"]);
  });

  it("dragging a Card straight from one Group's bounds into another's reassigns it in one move", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 1050, y: 1050 }, groupId: "group-1" }),
        cardFixture({ id: "card-2", position: { x: 1050, y: 1050 }, groupId: "group-1" }),
        cardFixture({ id: "card-3", position: { x: -1950, y: -1950 }, groupId: "group-2" }),
      ],
      groups: [
        groupFixture({
          id: "group-1",
          position: { x: 1000, y: 1000 },
          size: { width: 400, height: 300 },
          cardIds: ["card-1", "card-2"],
        }),
        groupFixture({
          id: "group-2",
          position: { x: -2000, y: -2000 },
          size: { width: 400, height: 300 },
          cardIds: ["card-3"],
        }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Footprint [-1950,-1710]x[-1950,-1830] fits entirely inside group-2's
    // [-2000,-1600]x[-2000,-1700] box.
    moveCard(store, "card-1", { x: -1950, y: -1950 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBe("group-2");
    const groupsById = new Map(store.getState().canvas?.groups.map((g) => [g.id, g]));
    expect(groupsById.get("group-1")?.cardIds).toEqual(["card-2"]);
    expect(groupsById.get("group-2")?.cardIds).toEqual(["card-3", "card-1"]);
  });

  it("leaves membership unchanged when only partially overlapping a Group's bounds", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })],
      groups: [groupFixture({ id: "group-1", position: { x: 1000, y: 1000 }, size: { width: 400, height: 300 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Footprint [1300,1540]x[1000,1120] only partially overlaps the group's
    // [1000,1400]x[1000,1300] bounds (straddles the right edge in x).
    moveCard(store, "card-1", { x: 1300, y: 1000 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBeUndefined();
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual([]);
  });

  it("still moves the Card's position even when membership is unaffected (no groups on the Canvas)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 500, y: 500 });

    expect(store.getState().canvas?.cards[0]?.position).toEqual({ x: 500, y: 500 });
  });

  // CLIENT-056: isFullyInsideBounds used to test against the fixed 240x120
  // assumed footprint regardless of the dragged Card's real `size`
  // (CLIENT-049) — a Card resized larger than that default could be
  // misclassified as "fully inside" a Group it actually only partially
  // overlaps.
  it("does not join a Group when only the fixed assumed footprint (not the Card's real, larger size) would fit fully inside", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 }, size: { width: 500, height: 400 } }),
      ],
      groups: [groupFixture({ id: "group-1", position: { x: 1000, y: 1000 }, size: { width: 400, height: 300 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // The fixed 240x120 assumed footprint at (1050,1050) -> [1050,1290]x
    // [1050,1170] would fit fully inside [1000,1400]x[1000,1300] — the bug
    // this guards against. The Card's real 500x400 footprint -> [1050,1550]
    // x[1050,1450] does not.
    moveCard(store, "card-1", { x: 1050, y: 1050 });

    const cardsById = new Map(store.getState().canvas?.cards.map((c) => [c.id, c]));
    expect(cardsById.get("card-1")?.groupId).toBeUndefined();
    expect(store.getState().canvas?.groups[0]?.cardIds).toEqual([]);
  });
});

// Acceptance: "the bounds auto-grow (never auto-shrink) when a card is
// dragged fully inside" (docs/client/Canvas.md).
describe("moveCard auto-grows Group bounds (CLIENT-050)", () => {
  it("grows a member Card's Group to keep containing it when dragged toward (but not fully outside) its edge", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 50, y: 50 }, groupId: "group-1" })],
      groups: [
        groupFixture({ id: "group-1", position: { x: 0, y: 0 }, size: { width: 500, height: 500 }, cardIds: ["card-1"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Footprint [450,690]x[450,570] straddles the group's [0,500]x[0,500]
    // bounds — not "fully outside", so membership is unaffected, but the
    // Group must grow to fully contain it again.
    moveCard(store, "card-1", { x: 450, y: 450 });

    const group = store.getState().canvas?.groups[0];
    expect(group?.cardIds).toEqual(["card-1"]);
    expect(group?.position).toEqual({ x: 0, y: 0 });
    expect(group?.size).toEqual({ width: 690, height: 570 });
  });

  it("never shrinks a Group's bounds when a member Card moves to a smaller sub-area", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 450, y: 450 }, groupId: "group-1" })],
      groups: [
        groupFixture({ id: "group-1", position: { x: 0, y: 0 }, size: { width: 690, height: 570 }, cardIds: ["card-1"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 100, y: 100 });

    expect(store.getState().canvas?.groups[0]?.position).toEqual({ x: 0, y: 0 });
    expect(store.getState().canvas?.groups[0]?.size).toEqual({ width: 690, height: 570 });
  });

  it("does not change a Group's bounds when a dragged Card doesn't belong to any Group", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 2000, y: 2000 } })],
      groups: [groupFixture({ id: "group-1", position: { x: 0, y: 0 }, size: { width: 100, height: 100 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 2500, y: 2500 });

    expect(store.getState().canvas?.groups[0]?.size).toEqual({ width: 100, height: 100 });
  });

  // CLIENT-056: growGroupBoundsToInclude used to add the fixed 240x120
  // assumed footprint regardless of the dragged Card's real `size`
  // (CLIENT-049) — a Card resized larger than that default grew the Group
  // just enough for the assumed footprint, not enough to actually contain
  // the real, bigger Card.
  it("grows a Group using the dragged Card's real (resized) footprint, not the fixed assumed one (CLIENT-056)", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({
          id: "card-1",
          position: { x: 50, y: 50 },
          groupId: "group-1",
          size: { width: 300, height: 200 },
        }),
      ],
      groups: [
        groupFixture({ id: "group-1", position: { x: 0, y: 0 }, size: { width: 500, height: 500 }, cardIds: ["card-1"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    // Real footprint's bottom-right corner is (700,600) — past the fixed
    // 240x120 assumption's (640,520), which would otherwise under-grow this
    // Group's bounds and leave the resized Card sticking out of it.
    moveCard(store, "card-1", { x: 400, y: 400 });

    const group = store.getState().canvas?.groups[0];
    expect(group?.cardIds).toEqual(["card-1"]);
    expect(group?.position).toEqual({ x: 0, y: 0 });
    expect(group?.size).toEqual({ width: 700, height: 600 });
  });
});

// CLIENT-032 (docs/data-model/Canvas.md: "updatedAt: Timestamp" is live, not
// frozen at creation). `mutateCanvas` is the one path every action above
// funnels its Canvas-content change through (undo/redo's own doc comment:
// "The sole path every Canvas-content action below goes through"), so
// bumping it there covers every one of these call sites in one place.
describe("canvas.updatedAt bumps on every canvas mutation (acceptance)", () => {
  const staleCanvas = () => ({ ...canvasFixture(), updatedAt: "2026-01-01T00:00:00.000Z" });
  const now = new Date("2026-02-15T08:00:00.000Z");

  it("createCard bumps canvas.updatedAt", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: staleCanvas() });

    createCard(store, cardFixture());

    expect(store.getState().canvas?.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
  });

  it("moveCard bumps canvas.updatedAt", () => {
    const canvas = { ...staleCanvas(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 9, y: 9 }, now);

    expect(store.getState().canvas?.updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });

  it("a patchCard-routed action (setCardColor) bumps canvas.updatedAt", () => {
    const canvas = { ...staleCanvas(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    setCardColor(store, "card-1", "#4287f5", now);

    expect(store.getState().canvas?.updatedAt).toBe("2026-02-15T08:00:00.000Z");
  });

  it("createEdge bumps canvas.updatedAt", () => {
    const canvas = { ...staleCanvas(), cards: [cardFixture({ id: "card-1" }), cardFixture({ id: "card-2" })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    createEdge(store, edgeFixture());

    expect(store.getState().canvas?.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
  });

  it("createGroup bumps canvas.updatedAt", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: staleCanvas() });

    createGroup(store, groupFixture());

    expect(store.getState().canvas?.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
  });

  it("moveGroupWithMembers bumps canvas.updatedAt", () => {
    const canvas = { ...staleCanvas(), groups: [groupFixture({ position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveGroupWithMembers(store, "group-1", { x: 50, y: 60 });

    expect(store.getState().canvas?.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
  });

  it("resizeGroup bumps canvas.updatedAt", () => {
    const canvas = { ...staleCanvas(), groups: [groupFixture({ position: { x: 0, y: 0 }, size: { width: 100, height: 100 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    resizeGroup(store, "group-1", { width: 200, height: 150 }, { x: 0, y: 0 });

    expect(store.getState().canvas?.updatedAt).not.toBe("2026-01-01T00:00:00.000Z");
  });

  it("is a no-op when no canvas is loaded", () => {
    const store = createAppStore();
    expect(() => moveCard(store, "card-1", { x: 1, y: 1 }, now)).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

// Undo/redo transaction system (docs/client/Client.md, "Undo / Redo": "Every
// user action is a transaction... Manual edits are individual transactions").
describe("undo / redo", () => {
  it("undo reverts the previous transaction (acceptance)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createCard(store, cardFixture());
    expect(store.getState().canvas?.cards).toEqual([cardFixture()]);

    undo(store);

    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("undo restores a deleted card along with its cascaded edge/group cleanup", () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", groupId: "group-1" })],
      edges: [edgeFixture({ id: "edge-1", fromId: "card-1", toId: "card-1" })],
      groups: [groupFixture({ id: "group-1", cardIds: ["card-1"] })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    deleteCard(store, "card-1");
    expect(store.getState().canvas?.cards).toEqual([]);

    undo(store);

    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);
    expect(store.getState().canvas?.edges.map((e) => e.id)).toEqual(["edge-1"]);
    expect(store.getState().canvas?.groups[0].cardIds).toEqual(["card-1"]);
  });

  it("undoes moveCard back to the previous position", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ position: { x: 0, y: 0 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    moveCard(store, "card-1", { x: 300, y: 200 });
    undo(store);

    expect(store.getState().canvas?.cards[0].position).toEqual({ x: 0, y: 0 });
  });

  it("undoes multiple actions in LIFO order", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createCard(store, cardFixture({ id: "card-1" }));
    createCard(store, cardFixture({ id: "card-2" }));

    undo(store);
    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);

    undo(store);
    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("redo re-applies an undone action", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createCard(store, cardFixture());
    undo(store);
    expect(store.getState().canvas?.cards).toEqual([]);

    redo(store);

    expect(store.getState().canvas?.cards).toEqual([cardFixture()]);
  });

  it("undo with no prior action is a no-op", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    expect(() => undo(store)).not.toThrow();
    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("selection changes are not undoable transactions — only Canvas content edits are", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    selectCard(store, "card-1");
    createCard(store, cardFixture({ id: "card-2" }));

    undo(store);

    // The one recorded transaction was createCard; undoing it removes
    // card-2, but does not touch the (untracked) selection state.
    expect(store.getState().canvas?.cards.map((c) => c.id)).toEqual(["card-1"]);
    expect(store.getState().selection.context).toEqual({ type: "card", id: "card-1" });
  });

  it("undo is a no-op while a generation is streaming/being reviewed (CLIENT-040 acceptance)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createCard(store, cardFixture());
    startPendingGeneration(store, false);
    expect(store.getState().pending.active).toBe(true);

    expect(() => undo(store)).not.toThrow();

    // The Real Canvas is untouched — the create-card transaction is still
    // on the undo stack, not reverted.
    expect(store.getState().canvas?.cards).toEqual([cardFixture()]);
  });

  it("redo is a no-op while a generation is streaming/being reviewed (CLIENT-040 acceptance)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    createCard(store, cardFixture());
    undo(store);
    expect(store.getState().canvas?.cards).toEqual([]);

    startPendingGeneration(store, false);
    expect(() => redo(store)).not.toThrow();

    expect(store.getState().canvas?.cards).toEqual([]);
  });

  it("redo with nothing undone is a no-op (CLIENT-040 acceptance: empty stack)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    expect(() => redo(store)).not.toThrow();
    expect(store.getState().canvas?.cards).toEqual([]);
  });
});

describe("startPendingGeneration / applyPendingToolCall", () => {
  it("clones the real Canvas into pending.canvas and never mutates the real one", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
    });

    expect(store.getState().canvas?.cards).toEqual([cardFixture()]); // real Canvas untouched
    expect(store.getState().pending.canvas?.cards).toHaveLength(2); // pending has both
  });

  it("is a no-op when no Canvas is loaded", () => {
    const store = createAppStore(createInitialAppState());
    startPendingGeneration(store, false);
    expect(store.getState().pending.active).toBe(false);
  });

  it("carries the Default Review Mode setting into every new AI Card", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    startPendingGeneration(store, true);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
    });
    expect(store.getState().pending.canvas?.cards[0].reviewEnabled).toBe(true);
  });

  it("mints real UUIDs and resolves tmp_ references across ops applied in order", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" },
    });
    applyPendingToolCall(store, {
      id: "tc-2",
      type: "create_card",
      payload: { id: "tmp_2", title: "IP", front: "f", back: "b" },
    });
    applyPendingToolCall(store, {
      id: "tc-3",
      type: "create_edge",
      payload: { id: "tmp_e1", from: "tmp_1", to: "tmp_2", type: "USES" },
    });

    const { pending } = store.getState();
    const [card1, card2] = pending.canvas!.cards;
    expect(card1.id).not.toMatch(/^tmp_/);
    expect(card2.id).not.toMatch(/^tmp_/);
    const edge = pending.canvas!.edges[0];
    expect(edge.fromId).toBe(card1.id);
    expect(edge.toId).toBe(card2.id);
  });

  it("applying a tool call before a generation has started is a no-op", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
    });
    expect(store.getState().pending.canvas).toBeNull();
  });

  // docs/client/Canvas.md, "Editing lock during generation": editing is
  // locked for the whole generation, so a Card the user was already
  // mid-edit on can't still be open the instant the lock engages.
  it("exits any Card that was mid-edit when the generation starts", () => {
    const card = cardFixture();
    const canvas = { ...canvasFixture(), cards: [card] };
    const store = createAppStore({
      ...createInitialAppState(),
      canvas,
      selection: { context: { type: "card", id: card.id }, editingCardId: card.id, editingTitleCardId: null },
    });

    startPendingGeneration(store, false);

    expect(store.getState().selection.editingCardId).toBeNull();
    // The selection context (which Card is selected) is untouched — only
    // editing mode itself ends.
    expect(store.getState().selection.context).toEqual({ type: "card", id: card.id });
  });

  it("exits title editing too, the same way (CLIENT-037)", () => {
    const card = cardFixture();
    const canvas = { ...canvasFixture(), cards: [card] };
    const store = createAppStore({
      ...createInitialAppState(),
      canvas,
      selection: { context: { type: "card", id: card.id }, editingCardId: null, editingTitleCardId: card.id },
    });

    startPendingGeneration(store, false);

    expect(store.getState().selection.editingTitleCardId).toBeNull();
    expect(store.getState().selection.context).toEqual({ type: "card", id: card.id });
  });

  it("leaves selection untouched when no Card was being edited", () => {
    const store = createAppStore({
      ...createInitialAppState(),
      canvas: canvasFixture(),
      selection: { context: { type: "none" }, editingCardId: null, editingTitleCardId: null },
    });

    startPendingGeneration(store, false);

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("finishPendingGeneration", () => {
  it("marks an active generation as partial (CHAT-006 acceptance: partial generations are labeled)", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    startPendingGeneration(store, false);

    finishPendingGeneration(store, true);

    expect(store.getState().pending.partial).toBe(true);
    expect(store.getState().pending.active).toBe(true);
  });

  it("marks a fully-completed generation as not partial", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    startPendingGeneration(store, false);

    finishPendingGeneration(store, false);

    expect(store.getState().pending.partial).toBe(false);
  });

  it("is a no-op when no generation is active", () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });

    finishPendingGeneration(store, true);

    expect(store.getState().pending).toEqual({
      active: false,
      canvas: null,
      refMap: {},
      layoutOriginX: 0,
      nextTempCardIndex: 0,
      defaultReviewMode: false,
      partial: false,
      sourceRequest: null,
    });
  });
});

describe("acceptPendingGeneration", () => {
  it("replaces the Real Canvas with Pending, saves it, and clears Pending (acceptance)", async () => {
    const { app, disk } = fakeApp();
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);

    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
    });
    const pendingCanvas = store.getState().pending.canvas;

    await acceptPendingGeneration(store, app, file);

    expect(store.getState().canvas).toEqual(pendingCanvas);
    expect(store.getState().canvas?.cards).toHaveLength(1);
    expect(store.getState().pending).toEqual({
      active: false,
      canvas: null,
      refMap: {},
      layoutOriginX: 0,
      nextTempCardIndex: 0,
      defaultReviewMode: false,
      partial: false,
      sourceRequest: null,
    });
    const onDisk = JSON.parse(disk.get("Marble/Physics.relief")!);
    expect(onDisk.nodes.filter((n: { type: string }) => n.type === "card")).toHaveLength(1);
  });

  it("undoes the whole generation as a single transaction (acceptance)", async () => {
    const { app } = fakeApp();
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);

    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" },
    });
    applyPendingToolCall(store, {
      id: "tc-2",
      type: "create_card",
      payload: { id: "tmp_2", title: "IP", front: "f", back: "b" },
    });
    applyPendingToolCall(store, {
      id: "tc-3",
      type: "create_edge",
      payload: { id: "tmp_e1", from: "tmp_1", to: "tmp_2", type: "USES" },
    });

    await acceptPendingGeneration(store, app, file);
    expect(store.getState().canvas?.cards).toHaveLength(2);
    expect(store.getState().canvas?.edges).toHaveLength(1);

    undo(store);

    expect(store.getState().canvas?.cards).toEqual([]);
    expect(store.getState().canvas?.edges).toEqual([]);
  });

  it("is a no-op when no generation is active", async () => {
    const { app, disk } = fakeApp();
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file);
    disk.clear();

    await acceptPendingGeneration(store, app, file);

    expect(store.getState().canvas).toEqual(canvas);
    expect(disk.has("Marble/Physics.relief")).toBe(false);
  });

  it("is a no-op when no Canvas is loaded", async () => {
    const { app } = fakeApp();
    const store = createAppStore(createInitialAppState());
    const file = { path: "Marble/Physics.relief" } as TFile;

    await acceptPendingGeneration(store, app, file);

    expect(store.getState().canvas).toBeNull();
  });
});

describe("rejectPendingGeneration", () => {
  it("discards Pending and leaves the Real Canvas unchanged (acceptance)", () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
    });

    rejectPendingGeneration(store);

    expect(store.getState().canvas).toEqual(canvas);
    expect(store.getState().pending).toEqual({
      active: false,
      canvas: null,
      refMap: {},
      layoutOriginX: 0,
      nextTempCardIndex: 0,
      defaultReviewMode: false,
      partial: false,
      sourceRequest: null,
    });
  });

  it("is a no-op (stays inactive, Real untouched) when no generation is active", () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    rejectPendingGeneration(store);

    expect(store.getState().canvas).toEqual(canvas);
    expect(store.getState().pending.active).toBe(false);
  });
});

describe("regeneratePendingGeneration (CLIENT-036)", () => {
  it("reissues the exact stored request, discarding the streamed-in Pending and building a genuinely new one from a fresh request (acceptance)", async () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture()] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const fetchMock = vi
      .fn()
      // First call: the original request — streams one tool call itself; a
      // further manual tool call (below) simulates additional progress
      // before Regenerate fires.
      .mockImplementationOnce(async () =>
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-0", type: "create_card", payload: { id: "tmp_0", title: "Original", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      )
      // Second call: what Regenerate reissues. A fresh Response per call —
      // a Response body stream can only be read once.
      .mockImplementationOnce(async () =>
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "Regenerated", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      );
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", "tok-123", { message: "map TCP/IP" }, false, "https://marble.example.com");
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "Streamed", front: "f", back: "b" },
    });
    expect(store.getState().pending.canvas?.cards.map((c) => c.title)).toEqual([cardFixture().title, "Original", "Streamed"]);
    fetchMock.mockClear();

    await regeneratePendingGeneration(store);

    // The exact stored request was reissued, not just a Real-clone reset.
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://marble.example.com/api/v1/ai/generate");
    expect(JSON.parse(init.body as string)).toEqual({ message: "map TCP/IP" });
    expect(store.getState().canvas).toEqual(canvas); // Real untouched
    expect(store.getState().pending.active).toBe(true);
    // The prior stream's "Original"/"Streamed" cards are gone; the freshly
    // reissued request's own card streamed into the new clone instead.
    expect(store.getState().pending.canvas?.cards.map((c) => c.title)).toEqual([cardFixture().title, "Regenerated"]);

    vi.unstubAllGlobals();
  });

  it("replays the original request's provider preference on Regenerate (CLIENT-200)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const fetchMock = vi.fn().mockImplementation(async () =>
      sseResponse([
        {
          type: "tool_call",
          payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "New", front: "f", back: "b" } },
        },
        { type: "done", payload: { partial: false } },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", "tok-1", { message: "hi" }, false, undefined, "claude");
    fetchMock.mockClear();

    await regeneratePendingGeneration(store);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ message: "hi", provider: "claude" });

    vi.unstubAllGlobals();
  });

  // CLIENT-217: without this, Regenerate would silently drop the Composer's
  // model/effort selection back to the provider's bare default, the same
  // gap the `provider` test right above this one already guards against.
  it("replays the original request's model/effort selection on Regenerate", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const fetchMock = vi.fn().mockImplementation(async () =>
      sseResponse([
        {
          type: "tool_call",
          payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "New", front: "f", back: "b" } },
        },
        { type: "done", payload: { partial: false } },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", "tok-1", { message: "hi" }, false, undefined, "claude", "claude-opus-5", "high");
    fetchMock.mockClear();

    await regeneratePendingGeneration(store);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({
      message: "hi",
      provider: "claude",
      model: "claude-opus-5",
      effort: "high",
    });

    vi.unstubAllGlobals();
  });

  it("carries the Pending's own Default Review Mode setting into the reissued request's fresh Pending", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () =>
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "New", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runPendingGeneration(store, "generate", "tok-1", { message: "hi" }, true);
    await regeneratePendingGeneration(store);

    expect(store.getState().pending.canvas?.cards[0].reviewEnabled).toBe(true);

    vi.unstubAllGlobals();
  });

  it("is a no-op (no request issued, Pending unchanged) when no reissuable request is stored", async () => {
    const store = createAppStore(createInitialAppState());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await regeneratePendingGeneration(store);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.getState().pending.active).toBe(false);
    expect(store.getState().pending.canvas).toBeNull();

    vi.unstubAllGlobals();
  });

  it("is a no-op for a Pending with no sourceRequest (e.g. recovered from a crash) even though it is active", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({
      ...createInitialAppState(),
      canvas,
      pending: {
        active: true,
        canvas: { ...canvas, cards: [cardFixture()] },
        refMap: {},
        layoutOriginX: 0,
        nextTempCardIndex: 0,
        defaultReviewMode: false,
        partial: false,
        sourceRequest: null,
      },
    });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await regeneratePendingGeneration(store);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.getState().pending.canvas?.cards).toEqual([cardFixture()]); // untouched, not reset

    vi.unstubAllGlobals();
  });
});

describe("autoArrangeCanvas", () => {
  const CARD_WIDTH = 240;
  const CARD_HEIGHT = 120;

  function overlaps(a: Card, b: Card): boolean {
    return (
      a.position.x < b.position.x + CARD_WIDTH &&
      a.position.x + CARD_WIDTH > b.position.x &&
      a.position.y < b.position.y + CARD_HEIGHT &&
      a.position.y + CARD_HEIGHT > b.position.y
    );
  }

  it("re-lays-out the Real Canvas when no generation is active, with no overlaps (acceptance)", async () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "card-1", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-2", position: { x: 0, y: 0 } }),
        cardFixture({ id: "card-3", position: { x: 0, y: 0 } }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    await autoArrangeCanvas(store);

    const cards = store.getState().canvas!.cards;
    expect(overlaps(cards[0], cards[1])).toBe(false);
    expect(overlaps(cards[0], cards[2])).toBe(false);
    expect(overlaps(cards[1], cards[2])).toBe(false);
  });

  it("clusters same-group cards together, separate from other groups (acceptance)", async () => {
    const canvas = {
      ...canvasFixture(),
      cards: [
        cardFixture({ id: "a1", groupId: "group-a", position: { x: 0, y: 0 } }),
        cardFixture({ id: "a2", groupId: "group-a", position: { x: 0, y: 0 } }),
        cardFixture({ id: "b1", groupId: "group-b", position: { x: 0, y: 0 } }),
      ],
      groups: [
        groupFixture({ id: "group-a", cardIds: ["a1", "a2"] }),
        groupFixture({ id: "group-b", cardIds: ["b1"] }),
      ],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    await autoArrangeCanvas(store);

    const resultCanvas = store.getState().canvas!;
    const groupA = resultCanvas.groups.find((g) => g.id === "group-a")!;
    const a1 = resultCanvas.cards.find((c) => c.id === "a1")!;
    const a2 = resultCanvas.cards.find((c) => c.id === "a2")!;
    const b1 = resultCanvas.cards.find((c) => c.id === "b1")!;

    const withinGroupA = (card: Card) =>
      card.position.x >= groupA.position.x &&
      card.position.y >= groupA.position.y &&
      card.position.x + CARD_WIDTH <= groupA.position.x + groupA.size.width &&
      card.position.y + CARD_HEIGHT <= groupA.position.y + groupA.size.height;

    expect(withinGroupA(a1)).toBe(true);
    expect(withinGroupA(a2)).toBe(true);
    expect(withinGroupA(b1)).toBe(false);
  });

  it("records the re-layout as a single undoable transaction on the Real Canvas", async () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 1, y: 1 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    await autoArrangeCanvas(store);
    expect(store.getState().canvas!.cards[0].position).not.toEqual({ x: 1, y: 1 });

    undo(store);
    expect(store.getState().canvas!.cards[0].position).toEqual({ x: 1, y: 1 });
  });

  // CLIENT-127 (docs/client/Canvas.md, "Auto-layout": "affected objects
  // animate smoothly from their old position/size to the new one... never
  // an instant snap"). The lower-level tween itself (interpolation math,
  // interruption) is covered by layoutAnimation.test.ts; this proves
  // `autoArrangeCanvas` actually drives it end to end -- a real elapsed
  // frame mid-flight shows a position that's neither the original nor the
  // final one, and awaiting the action to completion still lands on the
  // exact final laid-out position.
  it("animates the re-layout smoothly rather than snapping instantly to the new position (acceptance)", async () => {
    const canvas = {
      ...canvasFixture(),
      cards: [cardFixture({ id: "card-1", position: { x: 1, y: 1 } })],
    };
    const store = createAppStore({ ...createInitialAppState(), canvas });

    const done = autoArrangeCanvas(store);
    await new Promise((resolve) => setTimeout(resolve, 30));

    const midPosition = { ...store.getState().canvas!.cards[0].position };
    expect(midPosition).not.toEqual({ x: 1, y: 1 });

    await done;
    const finalPosition = store.getState().canvas!.cards[0].position;
    expect(midPosition).not.toEqual(finalPosition);
  });

  it("re-lays-out the Pending Canvas instead of Real when a generation is active", async () => {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", position: { x: 5, y: 5 } })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
    });
    const pendingBefore = store.getState().pending.canvas!.cards;

    await autoArrangeCanvas(store);

    expect(store.getState().canvas).toEqual(canvas); // Real untouched
    const pendingAfter = store.getState().pending.canvas!.cards;
    expect(overlaps(pendingAfter[0], pendingAfter[1])).toBe(false);
    expect(pendingAfter.map((c) => c.position)).not.toEqual(pendingBefore.map((c) => c.position));
  });

  it("is a no-op when no Canvas is loaded and no generation is active", async () => {
    const store = createAppStore(createInitialAppState());

    await autoArrangeCanvas(store);

    expect(store.getState().canvas).toBeNull();
    expect(store.getState().pending.active).toBe(false);
  });

  // CLIENT-211 acceptance: "A thrown error anywhere in the auto-arrange
  // layout computation or animation path surfaces a visible Notice, never a
  // silent no-op" + "New test coverage forces a layout-computation failure
  // (mocked elkjs throw) and asserts the visible-error path fires."
  describe("when the layout computation throws (CLIENT-211)", () => {
    afterEach(() => {
      vi.mocked(layoutEngine.computeAutoLayout).mockClear();
    });

    it("surfaces a Notice and logs to the console instead of silently doing nothing, leaving the Real Canvas untouched (acceptance)", async () => {
      const canvas = {
        ...canvasFixture(),
        cards: [cardFixture({ id: "card-1", position: { x: 5, y: 5 } })],
      };
      const store = createAppStore({ ...createInitialAppState(), canvas });
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(layoutEngine.computeAutoLayout).mockRejectedValueOnce(new Error("elkjs worker crashed"));
      const { showErrorNotice } = await import("../view/notice.js");
      vi.mocked(showErrorNotice).mockClear();

      const ok = await autoArrangeCanvas(store);

      expect(ok).toBe(false);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(showErrorNotice).toHaveBeenCalledTimes(1);
      expect(vi.mocked(showErrorNotice).mock.calls[0][0]).toContain("Auto-arrange failed");
      // Never a silent no-op that also corrupts state: the Real Canvas is
      // exactly as it was before the failed attempt.
      expect(store.getState().canvas).toEqual(canvas);

      consoleError.mockRestore();
    });

    it("surfaces a Notice and logs to the console when the Pending Canvas layout throws (generation reviewed / auto-arrange during Pending), leaving Pending untouched (acceptance)", async () => {
      const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", position: { x: 5, y: 5 } })] };
      const store = createAppStore({ ...createInitialAppState(), canvas });
      startPendingGeneration(store, false);
      applyPendingToolCall(store, {
        id: "tc-1",
        type: "create_card",
        payload: { id: "tmp_1", title: "New", front: "f", back: "b" },
      });
      const pendingBefore = store.getState().pending.canvas!;
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(layoutEngine.computeAutoLayout).mockRejectedValueOnce(new Error("elkjs worker crashed"));
      const { showErrorNotice } = await import("../view/notice.js");
      vi.mocked(showErrorNotice).mockClear();

      const ok = await autoArrangeCanvas(store);

      expect(ok).toBe(false);
      expect(consoleError).toHaveBeenCalledTimes(1);
      expect(showErrorNotice).toHaveBeenCalledTimes(1);
      expect(store.getState().pending.canvas).toEqual(pendingBefore);
      expect(store.getState().canvas).toEqual(canvas); // Real Canvas untouched either way

      consoleError.mockRestore();
    });
  });
});

/** Builds a `text/event-stream` Response from a fixed list of events, all
 * enqueued up front (mirrors api/client.test.ts's own `sseResponse` helper —
 * live in-order dispatch itself is CLIENT-017's own sse.test.ts coverage;
 * this file only needs a real Response to prove `runPendingGeneration`
 * wires each dispatched event to the right Pending/Chat action). */
function sseResponse(events: Array<{ type: string; payload: unknown }>, headers?: HeadersInit): Response {
  const encoder = new TextEncoder();
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(body));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers });
}

const CARD_WIDTH = 240;
const CARD_HEIGHT = 120;

function cardsOverlap(a: Card, b: Card): boolean {
  return (
    a.position.x < b.position.x + CARD_WIDTH &&
    a.position.x + CARD_WIDTH > b.position.x &&
    a.position.y < b.position.y + CARD_HEIGHT &&
    a.position.y + CARD_HEIGHT > b.position.y
  );
}

describe("runPendingGeneration (CLIENT-033)", () => {
  it("issues the request against /ai/<path> and applies streamed tool_call events to the Pending Canvas live, as they arrive (acceptance)", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    const fetchMock = vi.fn().mockResolvedValue(
      sseResponse([
        { type: "connected", payload: {} },
        { type: "generation_started", payload: {} },
        {
          type: "tool_call",
          payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
        },
        {
          type: "tool_call",
          payload: { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "IP", front: "f", back: "b" } },
        },
        { type: "done", payload: { partial: false } },
      ]),
    );
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", "tok-123", { message: "map TCP/IP" }, false);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:8000/api/v1/ai/generate");
    expect(JSON.parse(init.body as string)).toEqual({ message: "map TCP/IP" });
    expect(store.getState().canvas).toEqual(canvas); // Real Canvas untouched throughout
    expect(store.getState().pending.canvas?.cards.map((card) => card.title)).toEqual(["TCP", "IP"]);

    vi.unstubAllGlobals();
  });

  it("issues the request against a caller-supplied baseUrl instead of the hardcoded default (CLIENT-024: changing the endpoint affects requests)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", "tok-1", { message: "hi" }, false, "https://marble.example.com");

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://marble.example.com/api/v1/ai/generate");

    vi.unstubAllGlobals();
  });

  // CLIENT-200 acceptance: "Selecting a provider in Settings changes which
  // provider the server uses for the next generation."
  it("merges a given provider onto the request body (CLIENT-200)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", "tok-1", { message: "hi" }, false, undefined, "claude");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ message: "hi", provider: "claude" });

    vi.unstubAllGlobals();
  });

  it("retains the request that produced the Pending as pending.sourceRequest, for the Pending's lifetime (CLIENT-036 acceptance)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "New", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runPendingGeneration(store, "generate", "tok-1", { instruction: "Split networking" }, false, "https://marble.example.com");

    expect(store.getState().pending.sourceRequest).toEqual({
      path: "generate",
      token: "tok-1",
      body: { instruction: "Split networking" },
      baseUrl: "https://marble.example.com",
    });

    vi.unstubAllGlobals();
  });

  it("on the done event, runs autoArrangeCanvas on the Pending Canvas before it is eligible for Accept (acceptance)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: {
              id: "tc-1",
              type: "create_card",
              // Explicit, deliberately overlapping positions — streaming's own
              // simple-grid placement (services/pendingCanvas.ts) never
              // overlaps on its own, so this is the only way to prove the
              // post-done elkjs pass, not just streaming, moved these apart.
              payload: { id: "tmp_1", title: "TCP", front: "f", back: "b", position: { x: 0, y: 0 } },
            },
          },
          {
            type: "tool_call",
            payload: {
              id: "tc-2",
              type: "create_card",
              payload: { id: "tmp_2", title: "IP", front: "f", back: "b", position: { x: 0, y: 0 } },
            },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runPendingGeneration(store, "generate", "tok-1", {}, false);

    const cards = store.getState().pending.canvas!.cards;
    expect(cardsOverlap(cards[0], cards[1])).toBe(false);
    expect(store.getState().pending.partial).toBe(false);
    expect(store.getState().pending.active).toBe(true); // still reviewable — Accept/Reject/Regenerate, not auto-cleared

    vi.unstubAllGlobals();
  });

  it("marks the Pending Canvas partial when done(partial: true), same as a fully-completed generation otherwise", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
          },
          { type: "error", payload: { message: "Card #2 failed." } },
          { type: "done", payload: { partial: true } },
        ]),
      ),
    );

    await runPendingGeneration(store, "generate", "tok-1", {}, false);

    expect(store.getState().pending.partial).toBe(true);
    expect(store.getState().pending.canvas?.cards).toHaveLength(1); // whatever streamed in before the error stays applied
  });

  it("warning/error events surface as Chat messages without stopping already-applied progress (acceptance)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
          },
          { type: "warning", payload: { message: "Retrying operation..." } },
          { type: "error", payload: { message: "Card #2 failed." } },
          {
            type: "tool_call",
            payload: { id: "tc-2", type: "create_card", payload: { id: "tmp_2", title: "IP", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: true } },
        ]),
      ),
    );

    await runPendingGeneration(store, "generate", "tok-1", {}, false);

    const messages = store.getState().chat.messages;
    expect(messages.map((message) => [message.role, message.content])).toEqual([
      ["warning", "Retrying operation..."],
      ["error", "Card #2 failed."],
    ]);
    // Progress from both before and after the warning/error kept streaming in.
    expect(store.getState().pending.canvas?.cards.map((card) => card.title)).toEqual(["TCP", "IP"]);

    vi.unstubAllGlobals();
  });

  // CLIENT-202: with the backend unreachable, the optimistic Pending banner
  // must not be left claiming an Accept/Reject/Regenerate review over a
  // Canvas that never actually changed -- Reject's own no-op-if-inactive
  // guard mirrors this: nothing to review means nothing stays active.
  it("(CLIENT-202) clears Pending and surfaces a Chat error message on a transport-level stream failure that never applied a single tool call, and returns false", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(runPendingGeneration(store, "generate", "tok-1", {}, false)).resolves.toBe(false);

    const messages = store.getState().chat.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("error");
    expect(messages[0].content).toContain("500");
    expect(store.getState().pending.active).toBe(false); // no phantom review over an unchanged Canvas
    expect(store.getState().pending.canvas).toBeNull();
    expect(store.getState().canvas).toEqual(canvas); // Real Canvas was never touched

    vi.unstubAllGlobals();
  });

  // CLIENT-202: the connection can still drop *after* some tool calls already
  // landed (e.g. mid-stream network drop) -- that partial progress is real
  // and worth reviewing, so it stays active (like a `done(partial: true)`)
  // rather than being discarded outright, but is marked `partial` so the
  // banner's own "Partial generation" label reflects the failure.
  it("(CLIENT-202) keeps Pending active and marks it partial when a stream error arrives after at least one tool call already landed, and returns false", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const { response, push, close } = (() => {
      const encoder = new TextEncoder();
      let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start: (controller) => (controllerRef = controller) });
      return {
        response: new Response(stream, { status: 200 }),
        push: (event: { type: string; payload: unknown }) =>
          controllerRef.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
        close: () => controllerRef.error(new Error("connection dropped")),
      };
    })();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const pending = runPendingGeneration(store, "generate", "tok-1", {}, false);
    push({
      type: "tool_call",
      payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    close();

    await expect(pending).resolves.toBe(false);
    expect(store.getState().pending.active).toBe(true); // partial progress stays reviewable
    expect(store.getState().pending.partial).toBe(true);
    expect(store.getState().pending.canvas?.cards.map((card) => card.title)).toEqual(["TCP"]);
    const messages = store.getState().chat.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("error");

    vi.unstubAllGlobals();
  });

  it("(CLIENT-202) returns true on a clean completion (no transport-level failure)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await expect(runPendingGeneration(store, "generate", "tok-1", {}, false)).resolves.toBe(true);

    vi.unstubAllGlobals();
  });

  it("a thrown error while applying a tool call (CLIENT-023: AI fails) is caught and surfaced as a Chat message — review stays reviewable, nothing crashes", async () => {
    // services/pendingCanvas.ts's resolveId throws on a tmp id referenced
    // before it was created — a genuine protocol violation, not something
    // the backend's own streaming validation is expected to let through,
    // but exactly the kind of synchronous throw inside onToolCall that
    // api/sse.ts's consumeSseStream must not let escape uncaught
    // (docs/client/Client.md, "Error isolation": "If AI fails, review keeps
    // working").
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: {
              id: "tc-1",
              type: "create_edge",
              payload: { id: "tmp_e1", from: "tmp_never_created", to: "tmp_never_created", type: "RELATED_TO" },
            },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    // The synchronous throw is caught by api/sse.ts's consumeSseStream and
    // forwarded to onStreamError like any other broken stream (CLIENT-202),
    // so this returns false the same as a transport-level failure would.
    await expect(runPendingGeneration(store, "generate", "tok-1", {}, false)).resolves.toBe(false);

    const messages = store.getState().chat.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("error");
    expect(messages[0].content).toContain("Unresolved tmp id");
    // Pending is still whatever streamed in before the throw (nothing, here)
    // and is still active/reviewable — Accept/Reject/Regenerate all still work.
    expect(store.getState().pending.active).toBe(true);
    expect(store.getState().pending.canvas?.edges).toHaveLength(0);

    vi.unstubAllGlobals();
  });

  it("is a no-op (streamAiRequest never called) when no Canvas is loaded, matching startPendingGeneration's own no-op", async () => {
    const store = createAppStore(createInitialAppState());
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await runPendingGeneration(store, "generate", null, {}, false);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.getState().pending.active).toBe(false);

    vi.unstubAllGlobals();
  });

  it("clears Pending and surfaces a Chat message instead of leaving an empty review, when done arrives having applied zero tool calls (CLIENT-126 acceptance)", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }])));

    await runPendingGeneration(store, "generate", "tok-1", { instruction: "tidy this up" }, false);

    expect(store.getState().pending.active).toBe(false); // not left reviewable with nothing to review
    expect(store.getState().pending.canvas).toBeNull();
    expect(store.getState().canvas).toEqual(canvas); // Real Canvas untouched
    const messages = store.getState().chat.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("warning");
    expect(messages[0].content).toMatch(/no changes/i);

    vi.unstubAllGlobals();
  });

  it("does not surface the no-changes message or clear Pending when done arrives partial but at least one tool call already landed (CLIENT-126: distinct from the zero-change case)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: true } },
        ]),
      ),
    );

    await runPendingGeneration(store, "generate", "tok-1", { instruction: "add TCP" }, false);

    expect(store.getState().pending.active).toBe(true);
    expect(store.getState().pending.partial).toBe(true);
    expect(store.getState().pending.canvas?.cards.map((card) => card.title)).toEqual(["TCP"]);
    expect(store.getState().chat.messages).toHaveLength(0);

    vi.unstubAllGlobals();
  });
});

describe("runChatTurn (CLIENT-034)", () => {
  it("summarizes every canonical tool type with a compact provider-neutral label (CHAT-017)", () => {
    const cases = [
      [{ id: "1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "Transmission Control Protocol", back: "b" } }, "Created card: Transmission Control Protocol"],
      [{ id: "2", type: "update_card", payload: { id: "card", changes: { title: "TCP" } } }, "Updated card: TCP"],
      [{ id: "3", type: "move_card", payload: { id: "card", position: { x: 1, y: 2 } } }, "Moved card"],
      [{ id: "4", type: "delete_card", payload: { id: "card" } }, "Deleted card"],
      [{ id: "5", type: "create_edge", payload: { id: "tmp_e", from: "a", to: "b", type: "DEPENDS_ON", label: "depends on" } }, "Created edge: depends on"],
      [{ id: "6", type: "update_edge", payload: { id: "edge", changes: { description: "connects protocol layers" } } }, "Updated edge: connects protocol layers"],
      [{ id: "7", type: "delete_edge", payload: { id: "edge" } }, "Deleted edge"],
      [{ id: "8", type: "create_group", payload: { id: "tmp_g", title: "Transport", color: "blue" } }, "Created group: Transport"],
      [{ id: "9", type: "update_group", payload: { id: "group", changes: { title: "Network" } } }, "Updated group: Network"],
      [{ id: "10", type: "delete_group", payload: { id: "group" } }, "Deleted group"],
    ] as const;

    for (const [toolCall, expected] of cases) expect(summarizeToolCall(toolCall)).toBe(expected);
    expect(summarizeToolCall({
      id: "long",
      type: "create_card",
      payload: { id: "tmp_long", title: "Long", front: "x".repeat(80), back: "b" },
    })).toBe(`Created card: ${"x".repeat(72)}…`);
  });

  // CLIENT-200 acceptance: "Selecting a provider in Settings changes which
  // provider the server uses for the next generation."
  it("merges a given provider onto the request body (CLIENT-200)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const fetchMock = vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }]));
    vi.stubGlobal("fetch", fetchMock);

    await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false, undefined, "claude");

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ message: "hi", provider: "claude" });

    vi.unstubAllGlobals();
  });

  it("pipes text_delta payloads through begin/append/completeAssistantMessage so the reply builds incrementally (acceptance)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          { type: "connected", payload: {} },
          { type: "text_delta", payload: { text: "TCP " } },
          { type: "text_delta", payload: { text: "is a " } },
          { type: "text_delta", payload: { text: "transport protocol." } },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "what is TCP?" }, false);

    const messages = store.getState().chat.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("assistant");
    expect(messages[0].content).toBe("TCP is a transport protocol.");
    expect(messages[0].streaming).toBe(false); // completed once done fired

    vi.unstubAllGlobals();
  });

  it("a pure-conversation turn (text_delta only, no tool_call) creates no Pending Canvas (acceptance)", async () => {
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          { type: "text_delta", payload: { text: "Just an answer, no Canvas change." } },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "explain TCP" }, false);

    expect(store.getState().pending.active).toBe(false);
    expect(store.getState().pending.canvas).toBeNull();
    expect(store.getState().canvas).toEqual(canvas);

    vi.unstubAllGlobals();
  });

  it("a turn with tool_call events still applies them to Pending and runs auto-arrange on done (acceptance)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          { type: "text_delta", payload: { text: "Sure, adding that: " } },
          {
            type: "tool_call",
            payload: {
              id: "tc-1",
              type: "create_card",
              payload: { id: "tmp_1", title: "TCP", front: "f", back: "b", position: { x: 0, y: 0 } },
            },
          },
          {
            type: "tool_call",
            payload: {
              id: "tc-2",
              type: "create_card",
              payload: { id: "tmp_2", title: "IP", front: "f", back: "b", position: { x: 0, y: 0 } },
            },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "add TCP and IP" }, false);

    expect(store.getState().pending.active).toBe(true);
    const cards = store.getState().pending.canvas!.cards;
    expect(cards.map((card) => card.title)).toEqual(["TCP", "IP"]);
    expect(cardsOverlap(cards[0], cards[1])).toBe(false); // auto-arrange ran on done
    expect(store.getState().pending.partial).toBe(false);

    const assistantMessage = store.getState().chat.messages.find((m) => m.role === "assistant");
    expect(assistantMessage?.content).toBe("Sure, adding that: ");
    expect(assistantMessage?.streaming).toBe(false);
    expect(store.getState().chat.messages.filter((m) => m.toolCallSummary).map((m) => m.content)).toEqual([
      "Created card: f",
      "Created card: f",
    ]);
    expect(store.getState().chat.messages.filter((m) => m.toolCallSummary)).toHaveLength(2);

    vi.unstubAllGlobals();
  });

  it("stores the chat request as pending.sourceRequest once a tool_call lazily creates the Pending Canvas, so Regenerate can reissue it (CLIENT-036)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
          },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "add TCP" }, false, "https://marble.example.com");

    expect(store.getState().pending.sourceRequest).toEqual({
      path: "chat",
      token: "tok-1",
      body: { message: "add TCP" },
      baseUrl: "https://marble.example.com",
    });

    vi.unstubAllGlobals();
  });

  it("the persisted reply equals the in-order concatenation of the turn's text_delta payloads, even interleaved with tool calls (acceptance)", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          { type: "text_delta", payload: { text: "First " } },
          {
            type: "tool_call",
            payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
          },
          { type: "text_delta", payload: { text: "then " } },
          { type: "text_delta", payload: { text: "done." } },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false);

    const assistantMessage = store.getState().chat.messages.find((m) => m.role === "assistant");
    expect(assistantMessage?.content).toBe("First then done.");
  });

  it("warning/error events surface as Chat messages without stopping the streamed reply", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          { type: "text_delta", payload: { text: "Partial answer." } },
          { type: "warning", payload: { message: "Retrying operation..." } },
          { type: "error", payload: { message: "Tool failed." } },
          { type: "done", payload: { partial: true } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false);

    const messages = store.getState().chat.messages;
    expect(messages.map((m) => [m.role, m.content])).toEqual([
      ["assistant", "Partial answer."],
      ["warning", "Retrying operation..."],
      ["error", "Tool failed."],
    ]);
    expect(store.getState().pending.active).toBe(false); // no tool_call ever arrived

    vi.unstubAllGlobals();
  });

  it("surfaces a transport-level stream failure as a Chat error message and completes the streaming bubble instead of leaving it stuck", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500 }));

    await expect(runChatTurn(store, "chat", "tok-1", {}, false)).resolves.toBeUndefined();

    const messages = store.getState().chat.messages;
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("assistant");
    expect(messages[0].streaming).toBe(false);
    expect(messages[1].role).toBe("error");
    expect(messages[1].content).toContain("500");

    vi.unstubAllGlobals();
  });

  // Live-testing report 2026-09-08: after some chat turns, every Canvas
  // mutation (Card's Change Color, NoteNode editing, dragging a Group) went
  // simultaneously inert with no visible explanation -- `locked =
  // pending.active` (Canvas.tsx) gates all of them at once, and a genuine
  // mid-stream transport failure arriving *after* at least one tool_call had
  // already landed correctly leaves `pending.active` `true` (by design,
  // mirroring CLIENT-202's already-established `runPendingGeneration`
  // behavior above: the partial result stays reviewable via the always-
  // rendered ReviewBanner's Reject/Accept/Regenerate, never silently
  // discarded) -- but this handler previously never called
  // `finishPendingGeneration` at all on that path, so `pending.partial`
  // stayed at its prior/default value instead of correctly reflecting "this
  // stopped early," same gap CLIENT-202 already closed for `generate`,
  // just never mirrored onto `chat`.
  it("(2026-09-08) keeps Pending active and marks it partial when a stream error arrives mid-chat after a tool_call already landed", async () => {
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    const { response, push, close } = (() => {
      const encoder = new TextEncoder();
      let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start: (controller) => (controllerRef = controller) });
      return {
        response: new Response(stream, { status: 200 }),
        push: (event: { type: string; payload: unknown }) =>
          controllerRef.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
        close: () => controllerRef.error(new Error("connection dropped")),
      };
    })();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));

    const turn = runChatTurn(store, "chat", "tok-1", { message: "add a card" }, false);
    push({
      type: "tool_call",
      payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    close();
    await turn;

    // Locked (docs/client/Canvas.md, "Editing lock during generation") is
    // correct here -- there's a real, reviewable partial result -- but must
    // be resolvable: the ReviewBanner always renders while `pending.active`,
    // and its Reject button (state/actions.ts's `rejectPendingGeneration`)
    // unconditionally clears it, so this is never actually a permanent lock.
    expect(store.getState().pending.active).toBe(true);
    expect(store.getState().pending.partial).toBe(true);
    expect(store.getState().pending.canvas?.cards.map((card) => card.title)).toEqual(["TCP"]);

    vi.unstubAllGlobals();
  });

  it("is a no-op against the Pending Canvas when no Canvas is loaded, but still streams the assistant reply", async () => {
    const store = createAppStore(createInitialAppState());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        sseResponse([
          { type: "text_delta", payload: { text: "hi there" } },
          { type: "done", payload: { partial: false } },
        ]),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false);

    expect(store.getState().chat.messages[0]?.content).toBe("hi there");
    expect(store.getState().pending.active).toBe(false);

    vi.unstubAllGlobals();
  });

  // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): Escape
  // mid-stream aborts via `signal`. Mirrors the CLIENT-202 stream-error test
  // above (same controlled-stream idiom), but an abort is never a failure --
  // no `error` message, and the Pending Canvas stays reviewable marked
  // partial exactly like a naturally-partial generation, not rejected.
  describe("aborting via `signal` (CLIENT-217)", () => {
    it("marks the streaming Assistant message interrupted (not completed/errored), preserving whatever partial content already arrived", async () => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      const encoder = new TextEncoder();
      let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start: (controller) => (controllerRef = controller) });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
      const push = (event: { type: string; payload: unknown }) =>
        controllerRef.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));

      const controller = new AbortController();
      const turn = runChatTurn(store, "chat", "tok-1", { message: "hi" }, false, undefined, undefined, undefined, undefined, controller.signal);
      push({ type: "text_delta", payload: { text: "partial answer" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
      controller.abort();
      await turn;

      const messages = store.getState().chat.messages;
      expect(messages).toHaveLength(1); // no separate error message appended
      expect(messages[0]).toMatchObject({ role: "assistant", content: "partial answer", streaming: false, interrupted: true });

      vi.unstubAllGlobals();
    });

    it("keeps a Pending Canvas that already received a tool_call reviewable, marked partial, when aborted mid-stream", async () => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      const encoder = new TextEncoder();
      let controllerRef!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({ start: (controller) => (controllerRef = controller) });
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(stream, { status: 200 })));
      const push = (event: { type: string; payload: unknown }) =>
        controllerRef.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));

      const controller = new AbortController();
      const turn = runChatTurn(store, "chat", "tok-1", { message: "add TCP" }, false, undefined, undefined, undefined, undefined, controller.signal);
      push({
        type: "tool_call",
        payload: { id: "tc-1", type: "create_card", payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" } },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      controller.abort();
      await turn;

      expect(store.getState().pending.active).toBe(true); // reviewable, not rejected
      expect(store.getState().pending.partial).toBe(true);
      expect(store.getState().pending.canvas?.cards.map((card) => card.title)).toEqual(["TCP"]);

      vi.unstubAllGlobals();
    });

    it("does nothing (no interruption, no abort) when the request completes normally before the signal ever aborts", async () => {
      const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue(
          sseResponse([{ type: "text_delta", payload: { text: "hi" } }, { type: "done", payload: { partial: false } }]),
        ),
      );
      const controller = new AbortController();

      await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false, undefined, undefined, undefined, undefined, controller.signal);

      const messages = store.getState().chat.messages;
      expect(messages[0]).toMatchObject({ role: "assistant", content: "hi", streaming: false });
      expect(messages[0].interrupted).toBeUndefined();

      vi.unstubAllGlobals();
    });
  });

  // BACKEND-026: the server signals a degraded (lexical-fallback) retrieval
  // path via the `X-Marble-Retrieval-Degraded` response header
  // (`api/client.ts`); the client shows a Notice about it at most once per
  // session, not once per chat turn, even across multiple degraded turns.
  it("shows the retrieval-degraded Notice at most once across multiple degraded chat turns", async () => {
    const { showNotice } = await import("../view/notice.js");
    const callsBefore = vi.mocked(showNotice).mock.calls.length;

    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal(
      "fetch",
      // A fresh Response per call -- `sseResponse`'s body is a `ReadableStream`,
      // which `consumeSseStream` locks with `getReader()` and can only be read
      // once; reusing the same mocked Response object across two calls (e.g.
      // via `mockResolvedValue`) throws "ReadableStream is locked" on the
      // second `runChatTurn`.
      vi.fn().mockImplementation(async () =>
        sseResponse([{ type: "done", payload: { partial: false } }], { "X-Marble-Retrieval-Degraded": "true" }),
      ),
    );

    await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false);
    await runChatTurn(store, "chat", "tok-1", { message: "hi again" }, false);

    const calls = vi.mocked(showNotice).mock.calls;
    expect(calls.length - callsBefore).toBe(1);
    expect(calls[calls.length - 1][0]).toMatch(/keyword search/i);

    vi.unstubAllGlobals();
  });

  it("never shows the retrieval-degraded Notice when the response carries no X-Marble-Retrieval-Degraded header", async () => {
    const { showNotice } = await import("../view/notice.js");
    const callsBefore = vi.mocked(showNotice).mock.calls.length;

    const store = createAppStore({ ...createInitialAppState(), canvas: canvasFixture() });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(sseResponse([{ type: "done", payload: { partial: false } }])));

    await runChatTurn(store, "chat", "tok-1", { message: "hi" }, false);

    expect(vi.mocked(showNotice).mock.calls.length).toBe(callsBefore);

    vi.unstubAllGlobals();
  });
});

const wasmBytes = readFileSync(createRequire(import.meta.url).resolve("sql.js/dist/sql-wasm.wasm"));

/** Minimal in-memory stand-in for Obsidian's Vault adapter (binary files),
 * for the real `PluginDatabase` `attachCanvasPersistence` wires up to
 * (mirrors storage/pluginDb.test.ts's fakeApp()). */
function fakeDbApp(pluginDir: string) {
  const disk = new Map<string, ArrayBuffer>();
  disk.set(
    `${pluginDir}/sql-wasm.wasm`,
    wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
  );

  const app = {
    vault: {
      adapter: {
        async exists(path: string): Promise<boolean> {
          return disk.has(path);
        },
        async readBinary(path: string): Promise<ArrayBuffer> {
          const data = disk.get(path);
          if (!data) throw new Error(`no such file: ${path}`);
          return data;
        },
        async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
          disk.set(path, data);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;
  return { app, plugin };
}

describe("attachCanvasPersistence (CLIENT-030)", () => {
  it("wires undo history to plugin.db so it persists across a plugin reload", async () => {
    const { app, plugin } = fakeDbApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const canvas = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas });

    attachCanvasPersistence(store, db);
    createCard(store, cardFixture());

    expect(loadUndoHistory(db, canvas.id)).toHaveLength(1);

    // Simulate a plugin reload: flush, then load a fresh PluginDatabase
    // against the same underlying storage.
    await db.flush();
    const reopened = await PluginDatabase.load(app, plugin);
    expect(loadUndoHistory(reopened, canvas.id)).toEqual(loadUndoHistory(db, canvas.id));
  });

  it("wires review-session history to plugin.db so it persists across a plugin reload", async () => {
    const { app, plugin } = fakeDbApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const now = new Date("2026-01-10T00:00:00.000Z");
    const canvas = { ...canvasFixture(), cards: [cardFixture({ reviewEnabled: true })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(
      store,
      new Map([
        [
          "card-1",
          {
            stability: 0,
            difficulty: 0,
            dueDate: "2026-01-01T00:00:00.000Z",
            lastReview: "2026-01-01T00:00:00.000Z",
            repetitions: 0,
            lapses: 0,
          },
        ],
      ]),
    );

    attachCanvasPersistence(store, db);
    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(loadReviewHistory(db, canvas.id)).toHaveLength(1);

    await db.flush();
    const reopened = await PluginDatabase.load(app, plugin);
    expect(loadReviewHistory(reopened, canvas.id)).toEqual(loadReviewHistory(db, canvas.id));
  });

  it("rebinds undo persistence to the newly loaded Canvas's id when called again after a file switch", async () => {
    const { app, plugin } = fakeDbApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const canvasA = canvasFixture();
    const store = createAppStore({ ...createInitialAppState(), canvas: canvasA });

    attachCanvasPersistence(store, db);
    createCard(store, cardFixture({ id: "card-a" }));
    expect(loadUndoHistory(db, canvasA.id)).toHaveLength(1);

    const canvasB = { ...canvasFixture(), id: "canvas-2" };
    store.setState({ canvas: canvasB });
    attachCanvasPersistence(store, db);
    createCard(store, cardFixture({ id: "card-b" }));

    expect(loadUndoHistory(db, canvasA.id)).toHaveLength(1);
    expect(loadUndoHistory(db, canvasB.id)).toHaveLength(1);
  });

  it("is a no-op when no Canvas is loaded", async () => {
    const { app, plugin } = fakeDbApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const store = createAppStore(createInitialAppState());

    expect(() => attachCanvasPersistence(store, db)).not.toThrow();
  });
});

/** Combines fakeApp()'s string-keyed Vault (for `.relief` file I/O) with
 * fakeDbApp()'s binary-keyed Vault adapter (for the real sql.js-backed
 * PluginDatabase) on one fake `App`, since REVIEW-008's one-time import
 * needs both a `.relief` file to read and `plugin.db` to import into. */
function fakeFullApp(pluginDir: string) {
  const fileDisk = new Map<string, string>();
  const binaryDisk = new Map<string, ArrayBuffer>();
  binaryDisk.set(
    `${pluginDir}/sql-wasm.wasm`,
    wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
  );

  const app = {
    vault: {
      async read(file: TFile): Promise<string> {
        const data = fileDisk.get(file.path);
        if (data === undefined) throw new Error(`no such file: ${file.path}`);
        return data;
      },
      async modify(file: TFile, data: string): Promise<void> {
        fileDisk.set(file.path, data);
      },
      async create(path: string, data: string): Promise<TFile> {
        fileDisk.set(path, data);
        return { path } as TFile;
      },
      adapter: {
        async exists(path: string): Promise<boolean> {
          return binaryDisk.has(path);
        },
        async readBinary(path: string): Promise<ArrayBuffer> {
          const data = binaryDisk.get(path);
          if (!data) throw new Error(`no such file: ${path}`);
          return data;
        },
        async writeBinary(path: string, data: ArrayBuffer): Promise<void> {
          binaryDisk.set(path, data);
        },
      },
    },
  } as unknown as App;

  const plugin = { manifest: { dir: pluginDir } } as unknown as Plugin;
  return { app, plugin, fileDisk };
}

describe("loadCanvasIntoStore: legacy learning import (REVIEW-008)", () => {
  const pluginDir = ".obsidian/plugins/marble";
  const filePath = "Marble/Legacy.relief";

  /** A raw `.relief` file as written before REVIEW-008 removed `learning`
   * from the Card type — `cardToNode` no longer produces this shape, but a
   * file already on disk still has it. */
  function legacyReliefJson(cardId: string, dueDate: string): string {
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: cardId, reviewEnabled: true })] };
    const relief = canvasToRelief(canvas);
    const legacyNodes = relief.nodes.map((node) =>
      node.id === cardId
        ? {
            ...node,
            data: {
              ...node.data,
              learning: { stability: 2, difficulty: 1, dueDate, lastReview: dueDate, repetitions: 3, lapses: 1 },
            },
          }
        : node,
    );
    return JSON.stringify({ ...relief, nodes: legacyNodes });
  }

  it("imports embedded legacy learning into card_learning once, without crashing (acceptance)", async () => {
    const { app, plugin, fileDisk } = fakeFullApp(pluginDir);
    const db = await PluginDatabase.load(app, plugin);
    fileDisk.set(filePath, legacyReliefJson("card-1", "2026-01-01T00:00:00.000Z"));
    const file = { path: filePath } as TFile;
    const store = createAppStore();

    await expect(loadCanvasIntoStore(store, app, file, db)).resolves.not.toThrow();

    expect(store.getState().canvas?.cards[0]).not.toHaveProperty("learning");
    expect(getCardLearning(store, "card-1")).toEqual({
      stability: 2,
      difficulty: 1,
      dueDate: "2026-01-01T00:00:00.000Z",
      lastReview: "2026-01-01T00:00:00.000Z",
      repetitions: 3,
      lapses: 1,
    });
  });

  it("persists the import to SQLite, so it survives a plugin reload rather than only this session", async () => {
    const { app, plugin, fileDisk } = fakeFullApp(pluginDir);
    const db = await PluginDatabase.load(app, plugin);
    fileDisk.set(filePath, legacyReliefJson("card-1", "2026-01-01T00:00:00.000Z"));
    const file = { path: filePath } as TFile;
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);
    await db.flush();

    const reopened = await PluginDatabase.load(app, plugin);
    const freshStore = createAppStore();
    await loadCanvasIntoStore(freshStore, app, file, reopened);

    expect(getCardLearning(freshStore, "card-1")).toEqual(getCardLearning(store, "card-1"));
  });

  it("never re-imports over live scheduling data (existing scheduling isn't silently reset)", async () => {
    const { app, plugin, fileDisk } = fakeFullApp(pluginDir);
    const db = await PluginDatabase.load(app, plugin);
    fileDisk.set(filePath, legacyReliefJson("card-1", "2026-01-01T00:00:00.000Z"));
    const file = { path: filePath } as TFile;
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);
    // In the real app, CanvasView.onLoadFile always attaches persistence right
    // after loading — attach it here too so the live grade below actually
    // reaches SQLite, not just the in-memory map.
    attachCanvasPersistence(store, db);

    // Live review moves the card's real state forward...
    setCardLearning(store, "card-1", {
      stability: 9,
      difficulty: 9,
      dueDate: "2030-01-01T00:00:00.000Z",
      lastReview: "2029-01-01T00:00:00.000Z",
      repetitions: 10,
      lapses: 2,
    });

    // ...re-opening the same (still legacy-embedded) file must not roll it back.
    await loadCanvasIntoStore(store, app, file, db);

    expect(getCardLearning(store, "card-1")?.repetitions).toBe(10);
  });

  it("does not round-trip legacy learning back into the .relief file on save (acceptance)", async () => {
    const { app, plugin, fileDisk } = fakeFullApp(pluginDir);
    const db = await PluginDatabase.load(app, plugin);
    fileDisk.set(filePath, legacyReliefJson("card-1", "2026-01-01T00:00:00.000Z"));
    const file = { path: filePath } as TFile;
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);

    await saveCanvasFromStore(store, app, file);

    const onDisk = JSON.parse(fileDisk.get(filePath)!);
    const cardNode = onDisk.nodes.find((node: { id: string }) => node.id === "card-1");
    expect(cardNode.data).not.toHaveProperty("learning");
  });
});

describe("card_learning disable/resume + review log persistence (REVIEW-009)", () => {
  it("records a bounded review_log event per grade, persisted to plugin.db", async () => {
    const { app, plugin } = fakeDbApp(".obsidian/plugins/marble");
    const db = await PluginDatabase.load(app, plugin);
    const now = new Date("2026-01-10T00:00:00.000Z");
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true })] };
    const store = createAppStore({ ...createInitialAppState(), canvas });
    hydrateCardLearning(
      store,
      new Map([
        [
          "card-1",
          {
            stability: 0,
            difficulty: 0,
            dueDate: "2026-01-01T00:00:00.000Z",
            lastReview: "2026-01-01T00:00:00.000Z",
            repetitions: 0,
            lapses: 0,
          },
        ],
      ]),
    );

    attachCanvasPersistence(store, db);
    startReviewSession(store, now);
    gradeCurrentReviewCard(store, Rating.Good, now);

    expect(loadReviewEvents(db, "card-1")).toEqual([{ grade: Rating.Good, timestamp: now.toISOString() }]);

    await db.flush();
    const reopened = await PluginDatabase.load(app, plugin);
    expect(loadReviewEvents(reopened, "card-1")).toEqual(loadReviewEvents(db, "card-1"));
  });

  it("resuming within the grace window survives a plugin reload (acceptance: disable/re-enable persists)", async () => {
    const { app, plugin } = fakeFullApp(".obsidian/plugins/marble");
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true })] };
    const file = await createCanvasFile(app, "Marble/Grace.relief", canvas);
    const db = await PluginDatabase.load(app, plugin);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);
    attachCanvasPersistence(store, db);
    const learningBefore = {
      stability: 3,
      difficulty: 2,
      dueDate: "2026-06-01T00:00:00.000Z",
      lastReview: "2026-05-01T00:00:00.000Z",
      repetitions: 4,
      lapses: 1,
    };
    // Seeds the real card_learning row via the attached persistence sink
    // (not a bare in-memory hydrate), so disabling below has a real row to
    // tombstone.
    setCardLearning(store, "card-1", learningBefore);

    setCardReviewEnabled(store, "card-1", false, 2, new Date("2026-06-10T00:00:00.000Z"));
    await db.flush();

    // A plugin reload between disabling and re-enabling: fresh store, fresh
    // PluginDatabase, hydrated via loadCanvasIntoStore exactly as the real
    // app would on reopening the file, well within the grace window.
    const reopened = await PluginDatabase.load(app, plugin);
    const reloadedStore = createAppStore();
    await loadCanvasIntoStore(reloadedStore, app, file, reopened, 2, new Date("2026-06-11T00:00:00.000Z"));

    setCardReviewEnabled(reloadedStore, "card-1", true, 2, new Date("2026-06-11T00:00:00.000Z"));

    expect(getCardLearning(reloadedStore, "card-1")).toEqual(learningBefore);
  });

  it("opportunistic sweep on canvas load purges an expired tombstone before hydration, so re-enabling starts fresh (acceptance)", async () => {
    const { app, plugin } = fakeFullApp(".obsidian/plugins/marble");
    const canvas = { ...canvasFixture(), cards: [cardFixture({ id: "card-1", reviewEnabled: true })] };
    const file = await createCanvasFile(app, "Marble/Sweep.relief", canvas);
    const db = await PluginDatabase.load(app, plugin);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);
    attachCanvasPersistence(store, db);
    setCardLearning(store, "card-1", {
      stability: 3,
      difficulty: 2,
      dueDate: "2026-06-01T00:00:00.000Z",
      lastReview: "2026-05-01T00:00:00.000Z",
      repetitions: 4,
      lapses: 1,
    });
    setCardReviewEnabled(store, "card-1", false, 2, new Date("2026-06-10T00:00:00.000Z"));
    await db.flush();

    const reopened = await PluginDatabase.load(app, plugin);
    const freshStore = createAppStore();
    // Reloaded long after the grace window elapsed — the sweep purges the
    // tombstoned row before it's ever hydrated into the store.
    await loadCanvasIntoStore(freshStore, app, file, reopened, 2, new Date("2026-06-20T00:00:00.000Z"));
    expect(getCardLearning(freshStore, "card-1")).toBeUndefined();

    setCardReviewEnabled(freshStore, "card-1", true, 2, new Date("2026-06-20T00:00:00.000Z"));

    const learning = getCardLearning(freshStore, "card-1")!;
    expect(learning).toMatchObject({ stability: 0, difficulty: 0, repetitions: 0, lapses: 0 });
  });
});

describe("Pending crash recovery (CLIENT-022)", () => {
  const pluginDir = ".obsidian/plugins/marble";

  it("restores an in-flight Pending Canvas for review after a simulated crash (acceptance)", async () => {
    const { app, plugin } = fakeFullApp(pluginDir);
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const db = await PluginDatabase.load(app, plugin);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);
    attachCanvasPersistence(store, db);

    startPendingGeneration(store, true);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" },
    });
    applyPendingToolCall(store, {
      id: "tc-2",
      type: "create_card",
      payload: { id: "tmp_2", title: "IP", front: "f", back: "b" },
    });
    expect(store.getState().pending.canvas?.cards).toHaveLength(2);

    // Simulate a crash: no Accept/Reject/Regenerate ever ran, and the app
    // process ends here — flush what sql.js has buffered, then reopen a
    // fresh PluginDatabase against the same underlying storage (mirrors
    // attachCanvasPersistence's other "survives a plugin reload" tests).
    await db.flush();
    const reopenedDb = await PluginDatabase.load(app, plugin);
    const freshStore = createAppStore();
    await loadCanvasIntoStore(freshStore, app, file, reopenedDb);

    const restored = freshStore.getState().pending;
    expect(restored.active).toBe(true);
    expect(restored.defaultReviewMode).toBe(true);
    expect(restored.canvas?.cards).toHaveLength(2);
    expect(restored.canvas?.cards.map((c) => c.title).sort()).toEqual(["IP", "TCP"]);
    // The real Canvas itself was never touched by the interrupted generation.
    expect(freshStore.getState().canvas?.cards).toHaveLength(0);
  });

  it("does not restore anything once Accept/Reject/Regenerate has already cleared Pending", async () => {
    const { app, plugin } = fakeFullApp(pluginDir);
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const db = await PluginDatabase.load(app, plugin);
    const store = createAppStore();
    await loadCanvasIntoStore(store, app, file, db);
    attachCanvasPersistence(store, db);

    startPendingGeneration(store, false);
    applyPendingToolCall(store, {
      id: "tc-1",
      type: "create_card",
      payload: { id: "tmp_1", title: "TCP", front: "f", back: "b" },
    });
    rejectPendingGeneration(store);
    await db.flush();

    const reopenedDb = await PluginDatabase.load(app, plugin);
    const freshStore = createAppStore();
    await loadCanvasIntoStore(freshStore, app, file, reopenedDb);

    expect(freshStore.getState().pending.active).toBe(false);
    expect(freshStore.getState().pending.canvas).toBeNull();
  });

  it("is a no-op (no crash, no throw) when no db is available — Pending stays session-only", async () => {
    const { app } = fakeFullApp(pluginDir);
    const canvas = canvasFixture();
    const file = await createCanvasFile(app, "Marble/Physics.relief", canvas);
    const store = createAppStore();

    await expect(loadCanvasIntoStore(store, app, file)).resolves.not.toThrow();
    expect(store.getState().pending.active).toBe(false);
  });
});

// CLIENT-190 (docs/data-model/NoteNode.md). `fakeVaultApp` extends
// `fakeChatApp`'s own settings/auth-token adapter with the two vault-reading
// methods `placeNoteFromVault` needs (`getAbstractFileByPath`/`cachedRead`),
// keyed off a plain path->content map -- the same "minimal in-memory
// stand-in" convention every other fake app in this file already follows.
function fakeVaultApp(pluginDir: string, files: Record<string, string> = {}) {
  const { app, plugin, disk } = fakeChatApp(pluginDir);
  const vault = app.vault as unknown as {
    getAbstractFileByPath: (path: string) => TFile | null;
    cachedRead: (file: TFile) => Promise<string>;
  };
  vault.getAbstractFileByPath = (path: string) =>
    path in files ? ({ path, extension: path.split(".").pop() } as TFile) : null;
  vault.cachedRead = async (file: TFile) => files[file.path]!;
  return { app, plugin, disk };
}

describe("selectNote / moveNote / resizeNote / setNoteColor (CLIENT-190)", () => {
  it("selectNote replaces any other selection context with the NoteNode", () => {
    const store = createAppStore();
    selectCard(store, "card-1");

    selectNote(store, "note-1");

    expect(store.getState().selection).toEqual({
      context: { type: "note", id: "note-1" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });

  it("moveNote updates the NoteNode's position and bumps its updatedAt, as one undo transaction", () => {
    const store = createAppStore();
    store.setState({ canvas: { ...canvasFixture(), notes: [noteFixture({ position: { x: 0, y: 0 } })] } });

    moveNote(store, "note-1", { x: 40, y: 60 }, new Date("2026-02-01T00:00:00.000Z"));

    const note = store.getState().canvas?.notes[0];
    expect(note?.position).toEqual({ x: 40, y: 60 });
    expect(note?.updatedAt).toBe("2026-02-01T00:00:00.000Z");
    undo(store);
    expect(store.getState().canvas?.notes[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("resizeNote updates size and position together", () => {
    const store = createAppStore();
    store.setState({ canvas: { ...canvasFixture(), notes: [noteFixture()] } });

    resizeNote(store, "note-1", { width: 300, height: 150 }, { x: 5, y: 5 });

    const note = store.getState().canvas?.notes[0];
    expect(note?.size).toEqual({ width: 300, height: 150 });
    expect(note?.position).toEqual({ x: 5, y: 5 });
  });

  it("setNoteColor updates the NoteNode's color", () => {
    const store = createAppStore();
    store.setState({ canvas: { ...canvasFixture(), notes: [noteFixture()] } });

    setNoteColor(store, "note-1", "#ff00ff");

    expect(store.getState().canvas?.notes[0]?.color).toBe("#ff00ff");
  });

  it("is a no-op with no Canvas loaded", () => {
    const store = createAppStore();
    expect(() => moveNote(store, "note-1", { x: 1, y: 1 })).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});

describe("enterNoteEditMode / exitNoteEditMode (CLIENT-208, docs/data-model/NoteNode.md 'Editing')", () => {
  it("double-click: -> Editing, with the note also selected, mirroring enterCardEditMode", () => {
    const store = createAppStore();

    enterNoteEditMode(store, "note-1");

    expect(store.getState().selection).toEqual({
      context: { type: "note", id: "note-1" },
      editingCardId: null,
      editingTitleCardId: null,
      editingNoteId: "note-1",
    });
  });

  it("leaving the editor returns to Reading, not Selected, mirroring exitCardEditMode", () => {
    const store = createAppStore();
    enterNoteEditMode(store, "note-1");

    exitNoteEditMode(store);

    expect(store.getState().selection).toEqual({
      context: { type: "none" },
      editingCardId: null,
      editingTitleCardId: null,
    });
  });
});

describe("deleteNote (CLIENT-190 acceptance: 'deleting it never deletes its registered Source')", () => {
  it("removes the NoteNode from the Canvas but leaves its registered Source (and every other Source) untouched", () => {
    const store = createAppStore();
    store.setState({
      canvas: {
        ...canvasFixture(),
        notes: [noteFixture({ sourceId: "src-1" })],
        sources: [{ sourceId: "src-1" }],
      },
    });

    deleteNote(store, "note-1");

    expect(store.getState().canvas?.notes).toEqual([]);
    expect(store.getState().canvas?.sources).toEqual([{ sourceId: "src-1" }]);
  });

  it("cascades edges connected to the deleted NoteNode (Card<->Note and Note<->Note both valid endpoints, docs/data-model/Edge.md)", () => {
    const store = createAppStore();
    store.setState({
      canvas: {
        ...canvasFixture(),
        cards: [cardFixture({ id: "card-1" })],
        notes: [noteFixture({ id: "note-1" }), noteFixture({ id: "note-2" })],
        edges: [
          edgeFixture({ id: "edge-1", fromId: "card-1", toId: "note-1" }),
          edgeFixture({ id: "edge-2", fromId: "note-1", toId: "note-2" }),
          edgeFixture({ id: "edge-3", fromId: "note-2", toId: "note-2" }),
        ],
      },
    });

    deleteNote(store, "note-1");

    expect(store.getState().canvas?.edges.map((edge) => edge.id)).toEqual(["edge-3"]);
  });

  it("clears the selection when the deleted NoteNode was the active selection context", () => {
    const store = createAppStore();
    store.setState({ canvas: { ...canvasFixture(), notes: [noteFixture()] } });
    selectNote(store, "note-1");

    deleteNote(store, "note-1");

    expect(store.getState().selection.context).toEqual({ type: "none" });
  });

  it("is a no-op with no Canvas loaded", () => {
    const store = createAppStore();
    expect(() => deleteNote(store, "note-1")).not.toThrow();
  });
});

describe("placeNoteFromVault (CLIENT-190 acceptance)", () => {
  it("places the NoteNode immediately and registers it as a MARKDOWN Source in the same gesture, recording the returned source id", async () => {
    const { app, plugin } = fakeVaultApp(".obsidian/plugins/marble", { "Notes/Physics.md": "# Physics\n..." });
    await saveSettings(app, plugin, createDefaultSettings());
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ id: "src-9", title: "Physics", type: "MARKDOWN" }],
      });
    vi.stubGlobal("fetch", fetchMock);
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    await placeNoteFromVault(store, app, plugin, "Notes/Physics.md", { x: 10, y: 20 });

    const notes = store.getState().canvas?.notes;
    expect(notes).toHaveLength(1);
    expect(notes?.[0]).toMatchObject({ filePath: "Notes/Physics.md", position: { x: 10, y: 20 }, sourceId: "src-9" });
    expect(store.getState().selection.context).toEqual({ type: "note", id: notes![0]!.id });
    const [uploadUrl, uploadInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(uploadUrl).toContain("/sources/upload");
    expect(JSON.parse(uploadInit.body as string)).toEqual({
      canvasId: "canvas-1",
      type: "markdown",
      content: "# Physics\n...",
    });

    vi.unstubAllGlobals();
  });

  it("never writes the note's content into the saved .relief file (acceptance: 'Note content is never written into the .relief file')", async () => {
    const { app, plugin } = fakeVaultApp(".obsidian/plugins/marble", { "Notes/Physics.md": "# Physics\nSecret content" });
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ id: "src-9", status: "processing" }) })
        .mockResolvedValueOnce({ ok: true, json: async () => [] }),
    );
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    await placeNoteFromVault(store, app, plugin, "Notes/Physics.md", { x: 0, y: 0 });

    const relief = canvasToRelief(store.getState().canvas!);
    expect(JSON.stringify(relief)).not.toContain("Secret content");
    const noteNode = relief.nodes.find((node) => node.type === "note");
    expect(noteNode).toMatchObject({ type: "note", data: { filePath: "Notes/Physics.md" } });

    vi.unstubAllGlobals();
  });

  it("places the NoteNode even when the referenced file can't be read (still placed, no sourceId)", async () => {
    const { app, plugin } = fakeVaultApp(".obsidian/plugins/marble", {});
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    await placeNoteFromVault(store, app, plugin, "Notes/Missing.md", { x: 0, y: 0 });

    const notes = store.getState().canvas?.notes;
    expect(notes).toHaveLength(1);
    expect(notes?.[0]?.sourceId).toBeUndefined();
  });

  it("places the NoteNode and surfaces the existing login/offline path on an auth failure, without blocking placement", async () => {
    const { app, plugin } = fakeVaultApp(".obsidian/plugins/marble", { "Notes/Physics.md": "content" });
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    await placeNoteFromVault(store, app, plugin, "Notes/Physics.md", { x: 0, y: 0 });

    const notes = store.getState().canvas?.notes;
    expect(notes).toHaveLength(1);
    expect(notes?.[0]?.sourceId).toBeUndefined();
    expect(store.getState().sources.authRequired).toBe(true);

    vi.unstubAllGlobals();
  });

  it("places the NoteNode and does not block on a plain network failure (offline)", async () => {
    const { app, plugin } = fakeVaultApp(".obsidian/plugins/marble", { "Notes/Physics.md": "content" });
    await saveSettings(app, plugin, createDefaultSettings());
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    await expect(
      placeNoteFromVault(store, app, plugin, "Notes/Physics.md", { x: 0, y: 0 }),
    ).resolves.toBeUndefined();

    const notes = store.getState().canvas?.notes;
    expect(notes).toHaveLength(1);
    expect(notes?.[0]?.sourceId).toBeUndefined();
    expect(store.getState().sources.authRequired).toBe(false);

    vi.unstubAllGlobals();
  });

  it("is a no-op with no Canvas loaded", async () => {
    const { app, plugin } = fakeVaultApp(".obsidian/plugins/marble", {});
    const store = createAppStore();

    await placeNoteFromVault(store, app, plugin, "Notes/Physics.md", { x: 0, y: 0 });

    expect(store.getState().canvas).toBeNull();
  });
});

describe("importObsidianCanvas (CLIENT-256, docs/client/Canvas.md 'Importing an Obsidian Canvas')", () => {
  const SAMPLE_CANVAS_FILE = JSON.stringify({
    nodes: [
      { id: "n1", type: "text", text: "Imported card", x: 10, y: 20, width: 250, height: 60 },
      { id: "n2", type: "text", text: "Second card", x: 400, y: 20, width: 250, height: 60 },
    ],
    edges: [{ id: "e1", fromNode: "n1", toNode: "n2" }],
  });

  it("appends the converted content to the current Canvas's cards/groups/notes/edges, at the source file's own positions", () => {
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    importObsidianCanvas(store, SAMPLE_CANVAS_FILE, { resolveColor: () => "#000000" });

    const canvas = store.getState().canvas!;
    const imported = canvas.cards.filter((c) => c.front === "Imported card" || c.front === "Second card");
    expect(imported).toHaveLength(2);
    expect(imported.find((c) => c.front === "Imported card")?.position).toEqual({ x: 10, y: 20 });
    expect(canvas.edges.some((e) => e.type === "RELATED_TO")).toBe(true);
  });

  it("is additive, not a replace -- importing onto an already-populated Canvas keeps the existing cards", () => {
    const store = createAppStore();
    const existing = canvasFixture();
    store.setState({ canvas: existing });
    const originalCardCount = existing.cards.length;

    importObsidianCanvas(store, SAMPLE_CANVAS_FILE, { resolveColor: () => "#000000" });

    expect(store.getState().canvas!.cards.length).toBe(originalCardCount + 2);
  });

  it("mints fresh ids rather than reusing the source file's own node ids", () => {
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    importObsidianCanvas(store, SAMPLE_CANVAS_FILE, { resolveColor: () => "#000000" });

    const imported = store.getState().canvas!.cards.find((c) => c.front === "Imported card")!;
    expect(imported.id).not.toBe("n1");
  });

  it("records an undo transaction, same as every other Canvas mutation", () => {
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    importObsidianCanvas(store, SAMPLE_CANVAS_FILE, { resolveColor: () => "#000000" });

    undoLastTransaction(store);
    expect(store.getState().canvas!.cards.some((c) => c.front === "Imported card")).toBe(false);
  });

  it("is a no-op with no Canvas loaded", () => {
    const store = createAppStore();

    importObsidianCanvas(store, SAMPLE_CANVAS_FILE, { resolveColor: () => "#000000" });

    expect(store.getState().canvas).toBeNull();
  });

  it("throws a readable error (rather than silently importing nothing) when the file isn't valid JSON", () => {
    const store = createAppStore();
    store.setState({ canvas: canvasFixture() });

    expect(() => importObsidianCanvas(store, "not json{{{", { resolveColor: () => "#000000" })).toThrow(
      /not a valid \.canvas file/,
    );
  });
});

describe("renameNoteFilePath (CLIENT-190, docs/data-model/NoteNode.md 'File lifecycle': rename-follow)", () => {
  it("updates the filePath of every NoteNode referencing the old path", () => {
    const store = createAppStore();
    store.setState({ canvas: { ...canvasFixture(), notes: [noteFixture({ filePath: "Old/Path.md" })] } });

    renameNoteFilePath(store, "Old/Path.md", "New/Path.md");

    expect(store.getState().canvas?.notes[0]?.filePath).toBe("New/Path.md");
  });

  it("is a no-op when no NoteNode references the old path", () => {
    const store = createAppStore();
    const canvas = { ...canvasFixture(), notes: [noteFixture({ filePath: "Other.md" })] };
    store.setState({ canvas });

    renameNoteFilePath(store, "Old/Path.md", "New/Path.md");

    expect(store.getState().canvas?.notes[0]?.filePath).toBe("Other.md");
  });

  it("is not an undoable transaction -- it's automatic bookkeeping, not a manual edit (docs/client/Client.md, 'Undo / Redo')", () => {
    const store = createAppStore();
    store.setState({ canvas: { ...canvasFixture(), notes: [noteFixture({ filePath: "Old/Path.md" })] } });

    renameNoteFilePath(store, "Old/Path.md", "New/Path.md");
    undo(store);

    expect(store.getState().canvas?.notes[0]?.filePath).toBe("New/Path.md");
  });

  it("is a no-op with no Canvas loaded", () => {
    const store = createAppStore();
    expect(() => renameNoteFilePath(store, "Old/Path.md", "New/Path.md")).not.toThrow();
    expect(store.getState().canvas).toBeNull();
  });
});
