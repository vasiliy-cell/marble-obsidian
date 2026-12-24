import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChatMessages } from "./ChatMessages.js";
import { createAppStore, type AppStore } from "../state/appStore.js";
import { createInitialAppState } from "../state/types.js";
import type { ChatMessage } from "../state/types.js";
import { AppStoreProvider } from "../state/context.js";
import { appendAssistantMessageChunk, beginAssistantMessage, completeAssistantMessage } from "../state/actions.js";

function withContainer(run: (container: HTMLElement, root: Root) => void | Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return Promise.resolve(run(container, root)).finally(() => {
    act(() => root.unmount());
    container.remove();
  });
}

function renderMessages(container: HTMLElement, root: Root, store: AppStore) {
  return act(async () => {
    root.render(
      <AppStoreProvider store={store}>
        <ChatMessages />
      </AppStoreProvider>,
    );
  }).then(() => container);
}

function storeWithMessages(messages: ChatMessage[]): AppStore {
  return createAppStore({ ...createInitialAppState(), chat: { messages, pills: [], model: null, effort: null } });
}

describe("ChatMessages", () => {
  it("renders nothing when the Chat Session has no messages", async () => {
    await withContainer(async (container, root) => {
      await renderMessages(container, root, createAppStore());
      expect(container.querySelectorAll(".marble-chat-message")).toHaveLength(0);
    });
  });

  it("renders every message type (docs/client/Chat.md: User, Assistant, Thinking, Warning, Error)", async () => {
    const messages: ChatMessage[] = [
      { id: "m-user", role: "user", content: "Explain TCP.", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "m-assistant", role: "assistant", content: "TCP is a transport protocol.", createdAt: "2026-01-01T00:00:01.000Z" },
      { id: "m-thinking", role: "thinking", content: "Considering the handshake...", createdAt: "2026-01-01T00:00:02.000Z" },
      { id: "m-warning", role: "warning", content: "Retrying operation...", createdAt: "2026-01-01T00:00:03.000Z" },
      { id: "m-error", role: "error", content: "Card #11 failed.", createdAt: "2026-01-01T00:00:04.000Z" },
    ];

    await withContainer(async (container, root) => {
      await renderMessages(container, root, storeWithMessages(messages));

      for (const message of messages) {
        const el = container.querySelector(`[data-message-id="${message.id}"]`);
        expect(el).not.toBeNull();
        expect(el?.className).toContain(`marble-chat-message--${message.role}`);
        expect(el?.textContent).toContain(message.content);
      }
    });
  });

  it("renders messages in Chat Session order", async () => {
    const messages: ChatMessage[] = [
      { id: "first", role: "user", content: "First", createdAt: "2026-01-01T00:00:00.000Z" },
      { id: "second", role: "assistant", content: "Second", createdAt: "2026-01-01T00:00:01.000Z" },
    ];

    await withContainer(async (container, root) => {
      await renderMessages(container, root, storeWithMessages(messages));
      const ids = Array.from(container.querySelectorAll(".marble-chat-message")).map((el) =>
        el.getAttribute("data-message-id"),
      );
      expect(ids).toEqual(["first", "second"]);
    });
  });

  it("marks a streaming Assistant message and clears the marker once complete", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderMessages(container, root, store);

      act(() => beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z")));
      let el = container.querySelector('[data-message-id="reply-1"]');
      expect(el?.className).toContain("marble-chat-message--streaming");
      expect(el?.querySelector(".marble-chat-message__content")?.textContent).toBe("");

      act(() => appendAssistantMessageChunk(store, "reply-1", "TCP "));
      el = container.querySelector('[data-message-id="reply-1"]');
      expect(el?.querySelector(".marble-chat-message__content")?.textContent).toBe("TCP ");

      act(() => appendAssistantMessageChunk(store, "reply-1", "is a protocol."));
      el = container.querySelector('[data-message-id="reply-1"]');
      expect(el?.querySelector(".marble-chat-message__content")?.textContent).toBe("TCP is a protocol.");
      expect(el?.className).toContain("marble-chat-message--streaming");

      act(() => completeAssistantMessage(store, "reply-1"));
      el = container.querySelector('[data-message-id="reply-1"]');
      expect(el?.className).not.toContain("marble-chat-message--streaming");
      expect(el?.querySelector(".marble-chat-message__content")?.textContent).toBe("TCP is a protocol.");
    });
  });

  it("shows three animated thinking dots until the first assistant content appears", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderMessages(container, root, store);

      act(() => {
        store.setState({ chat: { ...store.getState().chat, messages: [
          { id: "thinking", role: "thinking", content: "", createdAt: "2026-01-01T00:00:00.000Z" },
          { id: "reply", role: "assistant", content: "", createdAt: "2026-01-01T00:00:00.000Z", streaming: true },
        ] } });
      });
      expect(container.querySelector('[role="status"][aria-label="Thinking"]')).not.toBeNull();
      expect(container.querySelectorAll(".marble-chat-thinking > span")).toHaveLength(3);
      expect(container.querySelector('[data-message-id="reply"]')).toBeNull();

      act(() => {
        store.setState({ chat: { ...store.getState().chat, messages: [
          { id: "reply", role: "assistant", content: "Hello", createdAt: "2026-01-01T00:00:00.000Z", streaming: true },
        ] } });
      });
      expect(container.querySelector('[role="status"]')).toBeNull();
      expect(container.querySelector('[data-message-id="reply"]')?.textContent).toContain("Hello");
    });
  });

  // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): an Escape-
  // interrupted Assistant message is marked distinctly from a normal reply,
  // but never reuses the `error` role's own class/label.
  it("marks an interrupted Assistant message distinctly, not as an error", async () => {
    const messages: ChatMessage[] = [
      {
        id: "reply-1",
        role: "assistant",
        content: "TCP is a tran",
        createdAt: "2026-01-01T00:00:00.000Z",
        streaming: false,
        interrupted: true,
      },
    ];

    await withContainer(async (container, root) => {
      await renderMessages(container, root, storeWithMessages(messages));

      const el = container.querySelector('[data-message-id="reply-1"]');
      expect(el?.className).toContain("marble-chat-message--interrupted");
      expect(el?.className).not.toContain("marble-chat-message--error");
      expect(el?.querySelector(".marble-chat-message__role")?.textContent).toContain("(interrupted)");
    });
  });

  it("makes message content explicitly selectable/copyable, but not the role label (CLIENT-061)", async () => {
    const messages: ChatMessage[] = [
      { id: "m-user", role: "user", content: "Explain TCP.", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    await withContainer(async (container, root) => {
      await renderMessages(container, root, storeWithMessages(messages));

      const content = container.querySelector(".marble-chat-message__content") as HTMLElement | null;
      expect(content?.style.userSelect).toBe("text");
      expect(content?.style.cursor).toBe("text");

      const roleLabel = container.querySelector(".marble-chat-message__role") as HTMLElement | null;
      expect(roleLabel?.style.userSelect).not.toBe("text");
    });
  });

  it("appends streamed chunks as new DOM text nodes instead of replacing the content node's data, so an in-progress selection isn't collapsed (CLIENT-061)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderMessages(container, root, store);

      act(() => beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z")));
      act(() => appendAssistantMessageChunk(store, "reply-1", "TCP "));

      const content = container.querySelector('[data-message-id="reply-1"] .marble-chat-message__content');
      const firstTextNode = content?.firstChild;
      expect(firstTextNode?.nodeValue).toBe("TCP ");

      act(() => appendAssistantMessageChunk(store, "reply-1", "is a protocol."));

      // The original Text node (where a mid-drag selection would be
      // anchored) must still be attached and untouched -- a new sibling
      // Text node carries the new chunk, rather than the first node's
      // `.data` being overwritten wholesale.
      expect(content?.contains(firstTextNode ?? null)).toBe(true);
      expect(firstTextNode?.nodeValue).toBe("TCP ");
      expect(content?.childNodes.length).toBe(2);
      expect(content?.textContent).toBe("TCP is a protocol.");
    });
  });

  it("renders Markdown (bold, headings, lists, horizontal rules) as formatted rich text, not raw syntax characters (CLIENT-119, docs/client/Chat.md: 'Message content renders Markdown ... never raw, unparsed syntax characters')", async () => {
    const messages: ChatMessage[] = [
      {
        id: "m-assistant",
        role: "assistant",
        content: "# Heading\n\n**bold text**\n\n- item one\n- item two\n\n---\n",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    await withContainer(async (container, root) => {
      await renderMessages(container, root, storeWithMessages(messages));

      const content = container.querySelector('[data-message-id="m-assistant"] .marble-chat-message__content');
      expect(content?.querySelector("h1")?.textContent).toBe("Heading");
      expect(content?.querySelector("strong")?.textContent).toBe("bold text");
      expect(content?.querySelectorAll("li")).toHaveLength(2);
      expect(content?.querySelector("hr")).not.toBeNull();
      // Not present as literal, unparsed syntax characters anywhere in the text.
      expect(content?.textContent).not.toContain("**");
      expect(content?.textContent).not.toContain("# Heading");
    });
  });

  it("renders Markdown in User messages too, not just Assistant (CLIENT-119)", async () => {
    const messages: ChatMessage[] = [
      { id: "m-user", role: "user", content: "**please** explain TCP", createdAt: "2026-01-01T00:00:00.000Z" },
    ];

    await withContainer(async (container, root) => {
      await renderMessages(container, root, storeWithMessages(messages));

      const content = container.querySelector('[data-message-id="m-user"] .marble-chat-message__content');
      expect(content?.querySelector("strong")?.textContent).toBe("please");
    });
  });

  it("still renders raw text incrementally while a message is streaming, and upgrades to rendered Markdown once it completes (CLIENT-119 + CLIENT-061)", async () => {
    await withContainer(async (container, root) => {
      const store = createAppStore();
      await renderMessages(container, root, store);

      act(() => beginAssistantMessage(store, "reply-1", new Date("2026-01-01T00:00:00.000Z")));
      act(() => appendAssistantMessageChunk(store, "reply-1", "**TCP"));

      let content = container.querySelector('[data-message-id="reply-1"] .marble-chat-message__content');
      expect(content?.querySelector("strong")).toBeNull();
      expect(content?.textContent).toBe("**TCP");

      act(() => appendAssistantMessageChunk(store, "reply-1", "** is a protocol."));
      act(() => completeAssistantMessage(store, "reply-1"));

      content = container.querySelector('[data-message-id="reply-1"] .marble-chat-message__content');
      expect(content?.querySelector("strong")?.textContent).toBe("TCP");
      expect(content?.textContent).toBe("TCP is a protocol.");
    });
  });

  // CHAT-018 (project-owner request: a per-message Copy button, the same
  // convention other AI chat UIs already have).
  describe("per-message Copy button (CHAT-018)", () => {
    it("copies the message's own raw content (not rendered HTML) to the clipboard and shows brief feedback", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

      await withContainer(async (container, root) => {
        const messages: ChatMessage[] = [
          { id: "m-assistant", role: "assistant", content: "**TCP** is a protocol.", createdAt: "2026-01-01T00:00:00.000Z" },
        ];
        await renderMessages(container, root, storeWithMessages(messages));

        const button = container.querySelector<HTMLButtonElement>(
          '[data-message-id="m-assistant"] .marble-chat-message__copy',
        );
        expect(button).not.toBeNull();
        expect(button?.getAttribute("aria-label")).toBe("Copy message");

        await act(async () => {
          button!.click();
        });

        expect(writeText).toHaveBeenCalledWith("**TCP** is a protocol.");
        expect(button?.getAttribute("aria-label")).toBe("Copied");
      });

      vi.unstubAllGlobals();
    });

    it("never renders a Copy button on the Thinking indicator", async () => {
      await withContainer(async (container, root) => {
        const messages: ChatMessage[] = [
          { id: "m-thinking", role: "thinking", content: "", createdAt: "2026-01-01T00:00:00.000Z" },
        ];
        await renderMessages(container, root, storeWithMessages(messages));

        expect(
          container.querySelector('[data-message-id="m-thinking"] .marble-chat-message__copy'),
        ).toBeNull();
      });
    });
  });

  describe("grouping consecutive tool-call summaries (live-testing report 2026-12-24)", () => {
    function toolCallMessage(id: string, content: string): ChatMessage {
      return { id, role: "assistant", content, createdAt: "2026-01-01T00:00:00.000Z", toolCallSummary: true };
    }

    it("renders a lone tool-call summary exactly like any other message, not grouped", async () => {
      await withContainer(async (container, root) => {
        const messages = [toolCallMessage("tc-1", "Created card: Photosynthesis")];
        await renderMessages(container, root, storeWithMessages(messages));

        expect(container.querySelectorAll(".marble-chat-message")).toHaveLength(1);
        expect(container.querySelector('[data-message-id="tc-1"]')).not.toBeNull();
        expect(container.querySelector(".marble-chat-message--tool-call-summary-group")).toBeNull();
      });
    });

    it("collapses 2+ consecutive tool-call summaries into one group with a single role label and Copy button", async () => {
      await withContainer(async (container, root) => {
        const messages = [
          toolCallMessage("tc-1", "Created card: Photosynthesis"),
          toolCallMessage("tc-2", "Created card: Respiration"),
          toolCallMessage("tc-3", "Created edge: RELATED_TO"),
        ];
        await renderMessages(container, root, storeWithMessages(messages));

        const groups = container.querySelectorAll(".marble-chat-message--tool-call-summary-group");
        expect(groups).toHaveLength(1);
        expect(groups[0].querySelectorAll(".marble-chat-message__role")).toHaveLength(1);
        expect(groups[0].querySelectorAll(".marble-chat-message__copy")).toHaveLength(1);
        for (const id of ["tc-1", "tc-2", "tc-3"]) {
          expect(groups[0].querySelector(`[data-message-id="${id}"]`)).not.toBeNull();
        }
      });
    });

    it("the group's Copy button copies every line, newline-joined", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

      await withContainer(async (container, root) => {
        const messages = [
          toolCallMessage("tc-1", "Created card: Photosynthesis"),
          toolCallMessage("tc-2", "Created card: Respiration"),
        ];
        await renderMessages(container, root, storeWithMessages(messages));

        const button = container.querySelector<HTMLButtonElement>(
          ".marble-chat-message--tool-call-summary-group .marble-chat-message__copy",
        );
        await act(async () => button!.click());

        expect(writeText).toHaveBeenCalledWith("Created card: Photosynthesis\nCreated card: Respiration");
      });

      vi.unstubAllGlobals();
    });

    it("a real conversational message between two tool-call runs splits them into separate groups", async () => {
      await withContainer(async (container, root) => {
        const messages: ChatMessage[] = [
          toolCallMessage("tc-1", "Created card: Photosynthesis"),
          toolCallMessage("tc-2", "Created card: Respiration"),
          { id: "a-1", role: "assistant", content: "Anything else?", createdAt: "2026-01-01T00:00:01.000Z" },
          toolCallMessage("tc-3", "Created card: Osmosis"),
          toolCallMessage("tc-4", "Created card: Diffusion"),
        ];
        await renderMessages(container, root, storeWithMessages(messages));

        expect(container.querySelectorAll(".marble-chat-message--tool-call-summary-group")).toHaveLength(2);
        expect(container.querySelector('[data-message-id="a-1"]')).not.toBeNull();
      });
    });
  });
});
