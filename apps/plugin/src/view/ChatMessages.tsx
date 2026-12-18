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
      el.innerHTML = renderMarkdown(content);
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

export function ChatMessages(): React.JSX.Element {
  const messages = useAppState((state) => state.chat.messages);
  const hasThinkingIndicator = messages.some((message) => message.role === "thinking" && message.content.length === 0);

  return (
    <div className="marble-chat-messages">
      {messages.filter((message) => !(hasThinkingIndicator && message.role === "assistant" && message.streaming && !message.content)).map((message) => (
        <ChatMessageItem key={message.id} message={message} />
      ))}
    </div>
  );
}
