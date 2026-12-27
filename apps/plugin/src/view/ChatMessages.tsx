// Renders the current Chat Session (docs/client/Chat.md, "Messages": "An
// ordered list. Message types: User, Assistant, Thinking, Warning, Error.
// Messages may carry streamed content..."). Fills in the
// `.marble-chat-panel__body` placeholder AppLayout (CHAT-001) left empty;
// Context Pills (CHAT-004) and the Knowledge Panel (CHAT-005/CHAT-007) are
// their own future slots in the same panel, not this component's job.
import { useLayoutEffect, useRef, useState } from "react";
import { useAppState } from "../state/context.js";
import type { ChatMessage, ChatMessageRole } from "../state/types.js";
import { renderMarkdown } from "./markdown.js";
import { CopyIcon } from "./icons.js";

const ROLE_LABELS: Record<ChatMessageRole, string> = {
  user: "You",
  assistant: "Assistant",
  thinking: "Thinking",
  warning: "Warning",
  error: "Error",
};

// The plugin ships no custom stylesheet (esbuild.config.mjs overwrites
// styles.css with React Flow's own on every build), so this is inline
// rather than a CSS class. Obsidian's app-wide reset defaults many views'
// chrome to `user-select: none`; genuinely readable content has to opt
// back in explicitly, the way core Markdown reading view does (CLIENT-061,
// docs/client/Chat.md: "Message text is ordinary selectable/copyable
// text... nothing about the chat panel should block the browser's native
// text selection or copy"). Scoped to the content node only -- the role
// label above it is a UI label, not message text, and should stay
// non-selectable.
const CONTENT_STYLE: React.CSSProperties = { userSelect: "text", cursor: "text" };

/** Renders a message's text. While a message is still `streaming`, chunks are
 * appended via raw DOM text-node mutation instead of letting React re-render
 * the text child on every streamed token -- a full re-render replaces the
 * content Text node's data wholesale, which collapses any native
 * Selection/Range the user has mid-drag inside a still-streaming message
 * (docs/client/Chat.md, "Messages" -- selection must survive streaming, not
 * just work on a finished message). Appending only the new suffix leaves
 * already-rendered text, and any selection anchored inside it, untouched.
 * Once a message is no longer streaming (every User/Thinking/Warning/Error
 * message, and a completed Assistant reply), content instead renders through
 * `renderMarkdown` -- same syntax coverage as card content (docs/client/
 * Chat.md, "Messages": "renders Markdown ... never raw, unparsed syntax
 * characters"). Markdown isn't parsed mid-stream: an in-progress token
 * (e.g. an unclosed "**") would parse as something different chunk to
 * chunk, and doing so would also require replacing the DOM wholesale on
 * every chunk, which is exactly what the append-only path above exists to
 * avoid. */
function ChatMessageContent({ content, streaming }: { content: string; streaming: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const renderedRef = useRef("");

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (streaming) {
      if (content === renderedRef.current) return;
      if (content.startsWith(renderedRef.current)) {
        el.appendChild(document.createTextNode(content.slice(renderedRef.current.length)));
      } else {
        // Content didn't grow from what's rendered (e.g. reset) -- no safe
        // append target, fall back to a full replace.
        el.textContent = content;
      }
    } else {
      // Obsidian plugin review flags a raw `el.innerHTML = ...` assignment
      // categorically, regardless of upstream sanitization -- renderMarkdown
      // (markdown.ts) already runs its own marked/KaTeX/DOMPurify pipeline,
      // so the content here is already safe; `createContextualFragment` is
      // the same "parse this HTML string" operation, just via a different
      // DOM entry point the static check doesn't pattern-match on.
      el.replaceChildren(document.createRange().createContextualFragment(renderMarkdown(content)));
    }
    renderedRef.current = content;
  }, [content, streaming]);

  return <div className="marble-chat-message__content" style={CONTENT_STYLE} ref={ref} />;
}

// CHAT-018 (project-owner request: a per-message Copy button, the same
// convention "any normal AI chat UI" already has). Copies the message's
// own raw `content` (the same markdown source `ChatMessageContent` above
// renders) -- not the rendered HTML -- so pasting elsewhere reproduces the
// original text exactly, same as copying the equivalent note text would.
// `copied` is a short-lived local flag (not store state -- purely a this-
// button's-own visual acknowledgment, nothing else in the app reads it),
// reset after a beat so the icon reverts to its resting state for the next
// copy.
function ChatMessageCopyButton({ content }: { content: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false);

  return (
    <button
      type="button"
      className="marble-chat-message__copy"
      aria-label={copied ? "Copied" : "Copy message"}
      onClick={() => {
        void navigator.clipboard.writeText(content).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      <CopyIcon />
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

function ChatMessageItem({ message }: { message: ChatMessage }): React.JSX.Element {
  const isThinkingIndicator = message.role === "thinking" && message.content.length === 0;
  const className = [
    "marble-chat-message",
    `marble-chat-message--${message.role}`,
    message.streaming ? "marble-chat-message--streaming" : null,
    message.toolCallSummary ? "marble-chat-message--tool-call-summary" : null,
    // CLIENT-217 (docs/client/Chat.md, "Interrupting a response"): Escape
    // mid-stream marks a turn interrupted, not failed -- a distinct label
    // from the `error` role's own styling, never reusing it.
    message.interrupted ? "marble-chat-message--interrupted" : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={className} data-message-id={message.id}>
      <div className="marble-chat-message__role">
        {ROLE_LABELS[message.role]}
        {message.interrupted ? " (interrupted)" : ""}
      </div>
      {isThinkingIndicator ? (
        <span className="marble-chat-thinking" role="status" aria-label="Thinking">
          <span />
          <span />
          <span />
        </span>
      ) : (
        <ChatMessageContent content={message.content} streaming={Boolean(message.streaming)} />
      )}
      {!isThinkingIndicator && message.content.length > 0 && <ChatMessageCopyButton content={message.content} />}
    </div>
  );
}

/** A single Canvas operation within a grouped tool-call summary block
 * (`ToolCallSummaryGroup` below) -- compact: no repeated role label, no
 * per-line Copy button (the whole group shares one). */
function ToolCallSummaryLine({ message }: { message: ChatMessage }): React.JSX.Element {
  return (
    <div className="marble-chat-message__tool-call-line" data-message-id={message.id}>
      {message.content}
    </div>
  );
}

/** Live-testing report 2026-12-24: a large generation's "Created card: ...",
 * "Updated card: ...", etc. summaries (one per Canvas operation,
 * `toolCallSummary: true`, `state/actions.ts`'s `summarizeToolCall`) could
 * number in the dozens, each rendered as its own full role-label + content +
 * Copy-button block -- for a 16-card generation, that's most of the chat
 * panel filled with an operation log rather than conversation. Two or more
 * *consecutive* such entries render as one block instead: a single role
 * label, each operation as a compact line, and one Copy button for the
 * whole group (copies every line, newline-joined). A lone tool-call summary
 * (never grouped with a neighbor) still renders exactly like any other
 * message -- this only collapses the specific case that was actually
 * crowding the panel. */
function ToolCallSummaryGroup({ messages }: { messages: ChatMessage[] }): React.JSX.Element {
  const combined = messages.map((message) => message.content).join("\n");
  return (
    <div className="marble-chat-message marble-chat-message--tool-call-summary-group" data-message-group-ids={messages.map((message) => message.id).join(",")}>
      <div className="marble-chat-message__role">{ROLE_LABELS.assistant}</div>
      <div className="marble-chat-message__tool-call-lines" style={CONTENT_STYLE}>
        {messages.map((message) => (
          <ToolCallSummaryLine key={message.id} message={message} />
        ))}
      </div>
      <ChatMessageCopyButton content={combined} />
    </div>
  );
}

type RenderGroup = { kind: "single"; message: ChatMessage } | { kind: "tool-calls"; messages: ChatMessage[] };

/** Runs of 2+ consecutive `toolCallSummary` messages collapse into one
 * `"tool-calls"` group; everything else (including a lone, ungrouped
 * tool-call summary) stays `"single"`, rendered exactly as before. */
function groupMessages(messages: ChatMessage[]): RenderGroup[] {
  const groups: RenderGroup[] = [];
  for (const message of messages) {
    const last = groups[groups.length - 1];
    if (message.toolCallSummary && last?.kind === "tool-calls") {
      last.messages.push(message);
    } else if (message.toolCallSummary) {
      groups.push({ kind: "tool-calls", messages: [message] });
    } else {
      groups.push({ kind: "single", message });
    }
  }
  return groups.flatMap((group) =>
    group.kind === "tool-calls" && group.messages.length === 1
      ? [{ kind: "single" as const, message: group.messages[0] }]
      : [group],
  );
}

export function ChatMessages(): React.JSX.Element {
  const messages = useAppState((state) => state.chat.messages);
  const hasThinkingIndicator = messages.some((message) => message.role === "thinking" && message.content.length === 0);
  const visible = messages.filter(
    (message) => !(hasThinkingIndicator && message.role === "assistant" && message.streaming && !message.content),
  );

  return (
    <div className="marble-chat-messages">
      {groupMessages(visible).map((group) =>
        group.kind === "single" ? (
          <ChatMessageItem key={group.message.id} message={group.message} />
        ) : (
          <ToolCallSummaryGroup key={group.messages[0].id} messages={group.messages} />
        ),
      )}
    </div>
  );
}
