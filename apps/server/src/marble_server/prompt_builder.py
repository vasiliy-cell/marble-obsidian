"""Prompt Builder: combine Base System Prompt + User Prompt Overrides +
Retrieved Context + Conversation History into the two strings the LLM
Provider consumes (`docs/backend/AI.md`, "Prompt architecture"):

    System Prompt  +  Retrieved Context  +  User Prompt  +  Conversation History  ->  LLM

AI.md is explicit that retrieval already happened upstream, in the Context
Builder (`context_builder.build_context`, BACKEND-010) / RAG
(`backend/RAG.md`): "The Prompt Builder only combines inputs; it never
performs retrieval." This module therefore takes an already-assembled
`context_builder.BuiltContext` and never a `session`/`query`/`owner_id` —
there is nothing here to look anything up with, and no import of
`retrieval`, `canvas_rag`, or `sqlalchemy`.

`llm_provider.LLMProvider.generate_tool_calls` takes a flat `system_prompt`
and `user_prompt` string (both vendor adapters collapse to that pair at the
call boundary). `build_prompt` produces exactly that pair:

- `system_prompt` = Base System Prompt + User Prompt Overrides (AI.md:
  "Final prompt = Base + User Overrides"). The base half is bundled with the
  app and never touched by callers; overrides are the user's own
  customization (`storage/Storage.md`), passed through as opaque text.
- `user_prompt` = Retrieved Context (serialized) + Conversation History
  (serialized) + the current turn's request text — the parts of the prompt
  that vary per request rather than per user settings.
"""
import json
from dataclasses import dataclass
from typing import Optional

from marble_server.context_builder import BuiltContext


@dataclass(frozen=True)
class ConversationTurn:
    """One prior turn in a Canvas's independent conversation (`client/Chat.md`:
    contexts are never mixed across canvases — callers pass only the history
    belonging to the current Canvas)."""

    role: str
    content: str


@dataclass(frozen=True)
class Prompt:
    system_prompt: str
    user_prompt: str


def _format_context(context: BuiltContext) -> str:
    sections: list[str] = []
    if context.source is not None:
        sections.append("## Source Context\n" + context.source.as_text())
    if context.canvas is not None:
        sections.append("## Canvas Context\n" + json.dumps(context.canvas))
    if context.learning is not None:
        sections.append("## Learning Context\n" + json.dumps(context.learning))
    if context.local is not None:
        sections.append("## Local Context\n" + json.dumps(context.local))
    return "\n\n".join(sections)


def _format_history(history: list[ConversationTurn]) -> str:
    if not history:
        return ""
    lines = [f"{turn.role}: {turn.content}" for turn in history]
    return "## Conversation History\n" + "\n".join(lines)


def build_prompt(
    *,
    base_system_prompt: str,
    request: str,
    user_overrides: str = "",
    context: Optional[BuiltContext] = None,
    history: Optional[list[ConversationTurn]] = None,
    language_reminder: str = "",
) -> Prompt:
    """Combine base + overrides + context + history into the final Prompt.

    Pure assembly: given the same inputs this always returns the same
    output, and nothing here queries a database or vector store.

    `language_reminder`, when given, is appended *after* `user_overrides` --
    live-testing report (2026-12-24, recurring ~every-other-turn): a
    language-mirroring instruction placed only at the *start* of
    `base_system_prompt` was reliably overridden whenever `user_overrides`
    (e.g. a Russian-language `system_prompt.md`) was non-trivial, since it
    then became the *last* text before generation -- the same recency
    concern `generation.py`'s own `_FORCED_TOOL_USE_RETRY_SUFFIX` is built
    around for a different reliability problem. Restating the instruction
    here, after everything else, gives it the same positional weight as
    whatever it's competing with instead of losing by default."""
    system_prompt = base_system_prompt
    if user_overrides:
        system_prompt = f"{base_system_prompt}\n\n{user_overrides}"
    if language_reminder:
        system_prompt = f"{system_prompt}\n\n{language_reminder}"

    parts = [
        text for text in (_format_context(context or BuiltContext()), _format_history(history or [])) if text
    ]
    parts.append(request)

    return Prompt(system_prompt=system_prompt, user_prompt="\n\n".join(parts))
