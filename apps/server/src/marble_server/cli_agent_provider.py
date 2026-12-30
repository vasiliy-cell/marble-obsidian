"""CLI-agent `LLMProvider`s (BACKEND-020, extended BACKEND-022, redesigned
BACKEND-031): let a self-hosted deployment reuse a coding-agent subscription
the user already has (e.g. a Claude Code or Codex CLI login) instead of a
metered vendor API key, for the same reason `docs/backend/Billing.md`'s free
local-host model exists at all -- the user pays for their own inference.

## Why not the Claude Agent SDK

The Claude Agent SDK was considered first and rejected: Anthropic's own SDK
terms disallow a third-party product from riding on a claude.ai subscription
through the SDK -- doing that would just make this "another metered API key
under a different name" and defeat the entire point. The `claude` CLI
binary, run as a subprocess and driven through its own `login` flow, *does*
respect a real subscription. This provider shells out to that binary. The
same reasoning applies to `codex` and its own subscription-backed login.

For the same reason, the claude-cli spec never passes `--bare`: that flag
forces "Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper... OAuth
and keychain are never read" (`claude --help`) -- i.e. it silently
re-introduces the exact API-key-only path this provider exists to avoid.

## Mechanism (BACKEND-031, replacing BACKEND-020/022's original MCP design --
project-owner decision 2026-12-12, logged in `docs/backend/AI.md` and
`progress.txt` DECISIONS)

The original design exposed Marble's 10 canonical tools
(`tool_calls.CANONICAL_TOOL_SCHEMAS`) as real MCP tools via a small stdio MCP
server (`mcp_tool_server.py`, now deleted) and parsed the CLI's own `tool_use`/
`mcp_tool_call` events back into canonical `ToolCall`s. Proven unreliable live
(2026-12-12): the model frequently narrated a fake tool call as plain chat
text instead of actually invoking the unfamiliar, narrow MCP surface -- even
after CHAT-013's forced-retry mitigation, which has no real teeth here (see
`generate_reply`'s own comment below).

The project owner's own personal Obsidian vault never has this problem,
because there Claude Code edits files with its own **native** Write/Edit
tools -- tools it is extremely reliably trained to invoke -- rather than a
bespoke MCP surface. This redesign gives CLI providers that same reliability
advantage without abandoning Marble's safety invariants: `docs/backend/
ToolCalls.md`'s "Tool-call mechanism" section already sanctions exactly this
class of change ("If a future provider lacks reliable native tool-calling,
its adapter may fall back to strict-JSON parsing -- the canonical interface
stays identical"). Nothing above this adapter (`tool_validator.py`,
`streaming.py`, the client Pending/Accept-Reject pipeline) changes at all --
it still only ever sees canonical `ToolCall`/`TextDelta`s, unchanged.

Per invocation, `_invoke`:

1. Creates a throwaway scratch directory (`_make_scratch_dir`, a fresh
   `tempfile.mkdtemp` per call -- never the real vault, never reused across
   requests, always removed in the surrounding `finally` regardless of how
   the call ends).
2. Appends `_OPERATIONS_FILE_INSTRUCTION` to the system prompt (CLI-specific
   -- spliced in only here, never touching the shared `CHAT_BASE_SYSTEM_
   PROMPT`/`EXPLAIN_BASE_SYSTEM_PROMPT` every other provider also uses):
   write a JSON array of `{"type": ..., "payload": {...}}` objects, using the
   exact canonical shapes already described earlier in the prompt, to a file
   named `operations.json` in the current working directory. `[]` or no file
   at all means no Canvas change is needed this turn.
3. Invokes the CLI with its native file-write tool enabled, confined to that
   one scratch directory (see "Hard security requirement" below).
4. Reads `operations.json` back after the subprocess exits
   (`_read_operations_file`) and converts each entry into a canonical
   `ToolCall` (`_parse_operations`) -- `id` is never synthesized by this
   adapter; it must equal `payload["id"]` exactly as the model's own entry
   wrote it (`ToolCall.__post_init__` enforces this), using the same
   `tmp_`-prefix minting discipline the shared base system prompt already
   instructs for every provider.
5. Tears the scratch directory down unconditionally.

A CLI's own event stream (`_parse_stream_json`/`_parse_codex_stream_json`)
now only ever carries the model's natural-language commentary (`TextDelta`)
plus usage/error -- there is no tool-call content in that stream anymore;
Canvas operations travel exclusively through the operations file. Since text
and tool calls no longer arrive interleaved in one stream, `generate_reply`
yields every `TextDelta` first, then every `ToolCall` -- a deliberate,
harmless ordering change (`generation.chat`'s narration check only
concatenates `TextDelta` text, and the client's Pending-apply pipeline
processes `ToolCall`s by their own list order, neither depends on
interleave-position relative to text).

What varies per CLI (`AgentCLISpec`): the argv builder, the JSONL stream
parser, and the not-logged-in matcher/login hint. Everything else (the
scratch-dir lifecycle, the operations-file instruction/read/parse, the
injected subprocess runner, the timeout, `CLIAgentUnavailable`, the
translation into canonical `ToolCall`s feeding `validate_stream`) is a single
shared `CLIAgentProvider` implementation, never duplicated per CLI.

## Hard security requirement

**claude-cli**: `--tools "Write"` enables exactly one built-in tool and
nothing else (confirmed via `claude --help`: `--tools` takes an explicit
allowlist of names, e.g. `"Bash,Edit,Read"` -- naming only `Write` excludes
Bash/Edit/Read/WebFetch/WebSearch/Glob/Grep/Task by omission, not a separate
deny-list). The subprocess's own `cwd` is set to the scratch directory and
`--add-dir` is **never** passed -- `--add-dir` is precisely the flag `claude
--help` describes as widening tool access *beyond* the default, so omitting
it keeps `Write` confined to that one throwaway directory. `--permission-mode
bypassPermissions` is still required (a headless invocation has no one to
answer a permission prompt, same as before) -- safe here for a *different*
reason than the old MCP design's ("nothing but no-op MCP tools can ever be
invoked"): `Write` is now a real, consequential tool, but its entire blast
radius is a directory containing nothing of value, deleted immediately after
this one call.

**codex-cli**: `--sandbox workspace-write` (upgraded from the original
design's `read-only`) is now the *only* lockdown lever codex has (it has no
`--allowedTools` equivalent) -- justified by the same reasoning as claude's
`Write` grant: the model now has a genuine, newly-necessary reason to write
(`operations.json`), and that write surface is `-C <scratch_dir>` (codex's
own "working root" flag) with `--add-dir` never passed, confining
`workspace-write` to that one directory (per `codex exec --help`: `--add-dir`
is what widens writability *beyond* `-C`'s root). `-c approval_policy=never`
keeps a headless invocation from hanging on a prompt no one can answer.
**This claim is NOT live-verified in this sandbox** (no `codex` binary, no
logged-in session) -- `docs/roadmap/tasks.json`'s BACKEND-022/BACKEND-031
entries require confirming, against a real logged-in `codex` CLI, that
`workspace-write` scoped this way behaves as documented before this is
trusted in production.
"""

import json
import logging
import shutil
import subprocess
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional, Protocol

from marble_server.llm_provider import LLMProvider, ReplyItem, TextDelta, Usage
from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall

logger = logging.getLogger("marble_server.ai")

OPERATIONS_FILENAME = "operations.json"

TIMEOUT_SECONDS_DEFAULT = 120.0

# BACKEND-031: appended only to the system prompt this adapter hands the CLI
# (never the shared CHAT_BASE_SYSTEM_PROMPT/EXPLAIN_BASE_SYSTEM_PROMPT every
# other provider also receives) -- this is the one CLI-specific instruction
# that replaces the old MCP tool-call mechanism. Deliberately references the
# canonical tool names by name rather than redefining their shapes, since the
# full schemas are already present earlier in the same prompt
# (`CANONICAL_TOOL_SCHEMAS`'s own descriptions, assembled by the Prompt
# Builder) -- this only tells the model *where* to put its answer.
#
# The explicit per-tool required-field checklist below exists because a
# native function-calling API (every other provider) structurally enforces a
# schema's own `required` array before a call is even accepted -- the model
# cannot omit a required field there even if it wanted to. Writing free-form
# JSON to a file has no such enforcement, and relying on the model to recall
# each tool's exact required fields from the schemas described earlier in
# the same (long) prompt proved unreliable in practice: live-tested
# (2026-12-12) that a bare "every required property must be present" sentence
# still let `create_card` entries ship without `title` (apparently reading
# the base prompt's "leave title empty" instruction as "omit the key" rather
# than "set it to an empty string"); live-tested again (2026-12-13), on a
# genuinely large generation (18+ cards and their edges in one Write call),
# that the SAME class of omission recurred for `create_edge`'s `from`/`to`
# fields specifically -- plausibly because a single giant JSON write
# degrades the model's own field-completeness discipline somewhere past the
# first several entries, well past where it could still lean on the earlier
# schema prose by memory. Restating every tool's exact required-key list
# directly adjacent to the write instruction itself (rather than trusting
# long-range recall of prose described earlier in the prompt) is the fix:
# both live-reproduced omissions, and any other tool's, are the same root
# cause, not independent one-off bugs to patch field-by-field forever.
_OPERATIONS_FILE_INSTRUCTION = (
    "\n\nTo change the Canvas, use your Write tool to create a file named "
    f'"{OPERATIONS_FILENAME}" in your current working directory. Its content '
    'must be a JSON array of operation objects, each shaped exactly like '
    '{"type": "<tool name>", "payload": {...}}. Every payload key listed as '
    "required below MUST be present, even if its value is an empty string -- "
    "never omit a required key entirely, no matter how many operations you "
    "are writing or how far into the file this one falls:\n"
    '- create_card: payload needs "id" (tmp_-prefixed), "title" (may be ""), '
    '"front", "back".\n'
    '- update_card: payload needs "id" (the real or tmp_ id being changed), '
    '"changes" (an object of only the fields actually changing).\n'
    '- delete_card: payload needs "id".\n'
    '- move_card: payload needs "id", "position" ({"x": number, "y": number}).\n'
    '- create_edge: payload needs "id" (tmp_-prefixed), "from" and "to" '
    "(each a real id from the Canvas context or a tmp_ id created earlier in "
    'this same file), "type" (one of RELATED_TO, USES, DEPENDS_ON, CAUSES, '
    'PART_OF, OPPOSITE_OF). A create_edge missing "from" or "to" is rejected '
    "outright -- double-check both are present and spelled exactly like the "
    "id you used when you created that card or edge earlier in this file. "
    '"from"/"to" must ALWAYS be card ids, never a group\'s id -- a "PART_OF" '
    "relationship between a card and the group it belongs to is expressed "
    "ONLY via that card's own update_card.changes.groupId (see the IMPORTANT "
    "note below), never as a create_edge pointing at the group. An edge "
    "pointing at a group id will not render as a connection -- it will "
    "silently break the auto-layout for the entire canvas instead.\n"
    '- update_edge: payload needs "id", "changes".\n'
    '- delete_edge: payload needs "id".\n'
    '- create_group: payload needs "id" (tmp_-prefixed), "title", "color" '
    '(may be "" if you are not accenting this group).\n'
    '- update_group: payload needs "id", "changes".\n'
    '- delete_group: payload needs "id".\n'
    "IMPORTANT: create_group by itself does NOT put any card inside that "
    "group -- a group starts with zero members no matter what you name it. "
    "To actually place a card in a group, you must ALSO write a separate "
    'update_card operation for that card with "changes": {"groupId": '
    '"<the group\'s id>"} -- one such update_card per card you want in the '
    "group, after both the card and the group already exist earlier in this "
    "same file. A conspectus with groups that never got any member assigned "
    "this way will render as empty boxes, which defeats the point of "
    "grouping the cards at all.\n"
    "List multiple operations in the order they should apply (e.g. every "
    "create_card before any create_edge that references one of them). If no "
    "Canvas change is needed, either don't create this file at all, or write "
    "an empty array []. Do not describe these operations in your visible "
    "reply -- write them only to the file; your visible reply should be "
    "your own natural-language response to the user, same as any other turn."
)


class CLIProcessRunner(Protocol):
    """Duck-typed slice of `subprocess.run` this adapter drives -- the
    `client`-equivalent injection point (`GeminiClient`/`ClaudeClient`
    follow the same pattern in `llm_provider.py`). Tests inject a fake here;
    `_RealCLIProcessRunner` wraps the real `subprocess` module. May raise
    `FileNotFoundError` (CLI not on PATH) or `subprocess.TimeoutExpired`
    (hard timeout) -- both real `subprocess.run` behaviors, not this
    module's own invention, so a fake runner can raise them directly."""

    def run(self, args: list[str], *, timeout: float, cwd: str) -> Any: ...

    # Returns an object shaped like `subprocess.CompletedProcess`:
    # `.returncode` (int), `.stdout` (str), `.stderr` (str).


class _RealCLIProcessRunner:
    def run(self, args: list[str], *, timeout: float, cwd: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            args, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL, cwd=cwd
        )


class CLIAgentUnavailable(RuntimeError):
    """Raised for every "the CLI can't run this request" case (BACKEND-020
    acceptance): not on PATH, not logged in, or a hard timeout. A clean,
    actionable message -- never a hang, crash, or silent fallback. Subclasses
    `RuntimeError` so it flows through the same `except Exception` handling
    in `ai_router.py`/`generation.py` that any other provider failure does;
    no call-site change needed to surface it."""


def _make_scratch_dir() -> str:
    """Create a fresh, empty, throwaway directory for one CLI invocation's
    own Write-tool output (BACKEND-031) -- never the real vault, never reused
    across requests. Its own function (not inlined) so a test could stub it
    if ever needed, though real `tempfile.mkdtemp` is plain local disk I/O
    and safe to call for real even under test (same precedent the original
    design's `_write_mcp_config` set)."""
    return tempfile.mkdtemp(prefix="marble-cli-ops-")


def _read_operations_file(scratch_dir: str) -> tuple[bool, list[Any], Optional[str]]:
    """Reads the model's own Write-tool output back from disk after the
    subprocess exits. Returns `(file_existed, parsed_entries, parse_problem)`:

    - Missing file: `(False, [], None)` -- the system prompt's own documented
      "no Canvas change needed" option, not an error.
    - A valid JSON array (possibly empty): `(True, <array>, None)`.
    - A file that exists but isn't valid JSON, or isn't a JSON array:
      `(True, [], "<human-readable reason>")` -- distinguished from the
      missing-file case so a caller can tell "nothing here" apart from
      "garbage here" (see `CLIAgentProvider._invoke`)."""
    path = Path(scratch_dir) / OPERATIONS_FILENAME
    if not path.exists():
        return False, [], None
    try:
        raw = path.read_text()
    except OSError as exc:
        return True, [], f"could not read {OPERATIONS_FILENAME}: {exc}"
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        return True, [], f"{OPERATIONS_FILENAME} is not valid JSON: {exc}"
    if not isinstance(parsed, list):
        return True, [], f"{OPERATIONS_FILENAME} must be a JSON array, got {type(parsed).__name__}"
    return True, parsed, None


def _parse_operations(raw_entries: list[Any]) -> tuple[list[ToolCall], list[str]]:
    """Converts the model's own raw operations-file entries into canonical
    `ToolCall`s. A malformed individual entry is skipped with a logged
    reason, never raised -- the same "one bad operation must not blank an
    entire generation" principle `tool_validator.validate_stream` already
    enforces one layer up for semantically-bad (but well-formed) calls; this
    is the layer below it, for entries that aren't even well-formed enough
    to construct a `ToolCall` from at all (a case that could never happen
    under the old MCP design, whose schema validation guaranteed well-formed
    input -- a free-text JSON file from `Write` has no such guarantee)."""
    calls: list[ToolCall] = []
    problems: list[str] = []
    for index, entry in enumerate(raw_entries):
        if not isinstance(entry, dict):
            problems.append(f"operation {index}: not a JSON object")
            continue
        call_type = entry.get("type")
        payload = entry.get("payload")
        if not isinstance(payload, dict):
            problems.append(f"operation {index}: missing or non-object 'payload'")
            continue
        call_id = payload.get("id")
        if call_id is None:
            problems.append(f"operation {index}: missing 'payload.id'")
            continue
        try:
            calls.append(ToolCall(id=call_id, type=call_type, payload=payload))
        except ValueError as exc:
            problems.append(f"operation {index}: {exc}")
    return calls, problems


def build_cli_args(
    *,
    cli_path: str,
    system_prompt: str,
    user_prompt: str,
    tool_schemas: list[dict],
    cwd: str,
    model: Optional[str],
    effort: Optional[str] = None,
) -> list[str]:
    """Build the exact `claude` invocation argv (BACKEND-031 acceptance:
    "claude-cli invocation enables exactly Write, no --add-dir, no
    --mcp-config/--allowedTools/--strict-mcp-config"). Pure function of its
    inputs so it's testable without touching the filesystem or a subprocess.
    `CLAUDE_CLI_SPEC.build_args`.

    `effort` (BACKEND-033) maps straight onto `claude`'s own `--effort <level>`
    flag (confirmed via `claude --help`: "low, medium, high, xhigh, max") --
    a real session-level option, distinct from the API-based Claude
    provider's `thinking.budget_tokens` mechanism (`llm_provider.py`'s
    `_claude_thinking_config`), which this CLI path never touches at all.

    `cwd` is accepted for signature parity with `AgentCLISpec.build_args`
    (codex's own builder turns it into a `-C` flag) but unused here -- claude
    has no "working directory" argv flag; `CLIAgentProvider._invoke` instead
    passes it straight to `CLIProcessRunner.run(..., cwd=cwd)`, and `Write`'s
    own file access is confined to that process `cwd` by Claude Code's own
    default behavior (module docstring, "Hard security requirement").
    `tool_schemas` is likewise accepted for signature parity but unused --
    there is no allowlist left to narrow; the model gets the full canonical
    schema set via the system prompt, same as every other provider."""
    del tool_schemas, cwd
    args = [
        cli_path,
        "--print",
        "--output-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
        "--tools",
        "Write",
        "--permission-mode",
        "bypassPermissions",
        "--system-prompt",
        system_prompt,
    ]
    if model:
        args += ["--model", model]
    if effort:
        args += ["--effort", effort]
    args.append(user_prompt)
    return args


def build_codex_args(
    *,
    cli_path: str,
    system_prompt: str,
    user_prompt: str,
    tool_schemas: list[dict],
    cwd: str,
    model: Optional[str],
    effort: Optional[str] = None,
) -> list[str]:
    """Build the exact `codex exec` invocation argv (BACKEND-031 acceptance:
    "codex-cli invocation uses -C <scratch_dir> + --sandbox workspace-write,
    no --add-dir, no mcp_servers.* overrides"). `CODEX_CLI_SPEC.build_args` --
    unlike claude-cli, codex has a real "working root" flag (`-C`), so `cwd`
    is threaded into argv directly rather than only via a subprocess kwarg.
    `tool_schemas` is accepted for signature parity with `AgentCLISpec.
    build_args` but unused -- same reasoning as `build_cli_args`.

    `effort` (BACKEND-033) maps onto codex's own `-c model_reasoning_effort=`
    config override (same `-c key=value` TOML-literal mechanism `model`
    already used above) -- `codex exec --help` doesn't enumerate accepted
    values the way claude's `--effort` does; `llm_provider.py`'s
    `CODEX_CLI_EFFORT_LEVELS` documents exactly where this set came from."""
    del tool_schemas
    args = [
        cli_path,
        "exec",
        "--json",
        "-C",
        cwd,
        "--sandbox",
        "workspace-write",
        "-c",
        "approval_policy=never",
    ]
    if model:
        args += ["-c", f'model="{model}"']
    if effort:
        args += ["-c", f'model_reasoning_effort="{effort}"']
    args.append(f"{system_prompt}\n\n{user_prompt}")
    return args


def _parse_stream_json(stdout: str) -> tuple[list[ReplyItem], Usage, Optional[str]]:
    """Parse `claude --output-format stream-json`'s newline-delimited JSON
    event stream (real shape captured live against `claude` 2.1.207, see
    `progress.txt` DECISIONS) into ordered `TextDelta`s, final usage, and an
    error message if the terminal `result` event reported one.
    `CLAUDE_CLI_SPEC.parse_stream`.

    BACKEND-031: this event stream no longer carries Canvas operations at
    all -- those arrive via the Write-tool-authored operations file, read
    separately by `CLIAgentProvider._invoke` after this function returns.
    Only the model's own natural-language commentary (`assistant` events'
    `text` content blocks) and the terminal `result` event's usage/error
    fields are extracted here; any `tool_use` content block (the model's own
    Write-tool invocation, or `system`/`user` events) is silently ignored --
    the resulting file is read directly from disk, never reconstructed from
    this event stream."""
    items: list[ReplyItem] = []
    usage = Usage()
    error_message: Optional[str] = None

    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue

        event_type = event.get("type")
        if event_type == "assistant":
            message = event.get("message") or {}
            for block in message.get("content") or []:
                if block.get("type") == "text":
                    text = block.get("text")
                    if text:
                        items.append(TextDelta(text=text))
        elif event_type == "result":
            result_usage = event.get("usage") or {}
            usage = Usage(
                input_tokens=result_usage.get("input_tokens", 0) or 0,
                output_tokens=result_usage.get("output_tokens", 0) or 0,
            )
            if event.get("is_error"):
                error_message = event.get("result") or "the CLI agent reported an error"

    return items, usage, error_message


def _parse_codex_stream_json(stdout: str) -> tuple[list[ReplyItem], Usage, Optional[str]]:
    """Parse `codex exec --json`'s JSONL event stream into ordered
    `TextDelta`s, final usage, and an error message if reported.
    `CODEX_CLI_SPEC.parse_stream`.

    BACKEND-031: no longer parses `mcp_tool_call` items -- Canvas operations
    arrive via the Write-tool-authored operations file instead (see
    `_parse_stream_json`'s own docstring for the shared reasoning). Only
    `item.completed` events with `item.type == "agent_message"` (the model's
    own commentary) and the terminal `turn.completed`/`error` events are
    extracted.

    **NOT live-verified against a real `codex` CLI in this sandbox** (no
    `codex` binary, no logged-in session -- same limitation BACKEND-020/022
    flagged before claude's own shape was captured live). Shape assumed per
    codex's own JSONL event documentation. If a future cycle observes a
    different real shape, fix here only -- callers only ever see canonical
    `TextDelta`s (`docs/roadmap/tasks.json` BACKEND-022/BACKEND-031
    `_human_verification`)."""
    items: list[ReplyItem] = []
    usage = Usage()
    error_message: Optional[str] = None

    for line in stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue

        event_type = event.get("type")
        if event_type == "item.completed":
            item = event.get("item") or {}
            if item.get("type") == "agent_message":
                text = item.get("text")
                if text:
                    items.append(TextDelta(text=text))
        elif event_type == "turn.completed":
            turn_usage = event.get("usage") or {}
            usage = Usage(
                input_tokens=turn_usage.get("input_tokens", 0) or 0,
                output_tokens=turn_usage.get("output_tokens", 0) or 0,
            )
        elif event_type == "error":
            error_message = event.get("message") or "the CLI agent reported an error"

    return items, usage, error_message


def _claude_is_not_logged_in(error_message: str) -> bool:
    """`CLAUDE_CLI_SPEC.is_not_logged_in` -- real captured shape from an
    unauthenticated `claude` 2.1.207 CLI is `"Not logged in · Please run
    /login"` (`progress.txt` DECISIONS)."""
    lowered = error_message.lower()
    return "not logged in" in lowered or "/login" in lowered


def _codex_is_not_logged_in(error_message: str) -> bool:
    """`CODEX_CLI_SPEC.is_not_logged_in` -- exact wording not live-verified
    (see `_parse_codex_stream_json`); matches the vocabulary a codex
    "please authenticate" error is expected to use, narrow enough not to
    misfire on an unrelated error message."""
    lowered = error_message.lower()
    return "not logged in" in lowered or "not authenticated" in lowered or "codex login" in lowered


@dataclass(frozen=True)
class AgentCLISpec:
    """Everything that varies between one CLI-mediated provider and another
    (BACKEND-022's extraction) -- the argv builder, the JSONL stream parser,
    and the not-logged-in matcher/login hint. Everything else is the shared
    skeleton in `CLIAgentProvider` and never varies per CLI (module
    docstring, "Mechanism")."""

    cli_name: str
    label: str
    default_cli_path: str
    install_hint: str
    login_command: str
    build_args: Callable[..., list[str]]
    parse_stream: Callable[[str], tuple[list[ReplyItem], Usage, Optional[str]]]
    is_not_logged_in: Callable[[str], bool]


CLAUDE_CLI_SPEC = AgentCLISpec(
    cli_name="claude",
    label="CLI agent (claude)",
    default_cli_path="claude",
    install_hint="Install Claude Code",
    login_command="claude login",
    build_args=build_cli_args,
    parse_stream=_parse_stream_json,
    is_not_logged_in=_claude_is_not_logged_in,
)

CODEX_CLI_SPEC = AgentCLISpec(
    cli_name="codex",
    label="CLI agent (codex)",
    default_cli_path="codex",
    install_hint="Install the Codex CLI",
    login_command="codex login",
    build_args=build_codex_args,
    parse_stream=_parse_codex_stream_json,
    is_not_logged_in=_codex_is_not_logged_in,
)


class CLIAgentProvider(LLMProvider):
    """`LLMProvider` backed by a subprocess CLI invocation instead of an
    in-process vendor SDK client -- the shared skeleton every `AgentCLISpec`
    (claude-cli, codex-cli) runs through unmodified. `runner` is the
    injection point (`CLIProcessRunner`) -- tests supply a fake, production
    leaves it unset to get a real `subprocess.run`-backed one. Marble is not
    responsible for installing/launching/authenticating the CLI (exactly
    like bring-your-own API key): if it's missing or not logged in, every
    call fails cleanly via `CLIAgentUnavailable` rather than hanging or
    silently falling back."""

    def __init__(
        self,
        runner: Optional[CLIProcessRunner] = None,
        *,
        spec: AgentCLISpec = CLAUDE_CLI_SPEC,
        provider_name: Optional[str] = None,
        cli_path: Optional[str] = None,
        model: Optional[str] = None,
        effort: Optional[str] = None,
        timeout: float = TIMEOUT_SECONDS_DEFAULT,
    ) -> None:
        self._runner = runner if runner is not None else _RealCLIProcessRunner()
        self._spec = spec
        self.name = provider_name if provider_name is not None else f"{spec.cli_name}-cli"
        self._cli_path = cli_path if cli_path is not None else spec.default_cli_path
        self._model = model
        self._effort = effort
        self._timeout = timeout

    def _invoke(self, *, system_prompt: str, user_prompt: str, tool_schemas: list[dict]) -> list[ReplyItem]:
        scratch_dir = _make_scratch_dir()
        try:
            args = self._spec.build_args(
                cli_path=self._cli_path,
                system_prompt=system_prompt + _OPERATIONS_FILE_INSTRUCTION,
                user_prompt=user_prompt,
                tool_schemas=tool_schemas,
                cwd=scratch_dir,
                model=self._model,
                effort=self._effort,
            )
            try:
                result = self._runner.run(args, timeout=self._timeout, cwd=scratch_dir)
            except FileNotFoundError as exc:
                raise CLIAgentUnavailable(
                    f"CLI agent provider: `{self._cli_path}` was not found on PATH. "
                    f"{self._spec.install_hint} and make sure it's on this host's PATH "
                    "(docs/backend/AI.md, provider table)."
                ) from exc
            except subprocess.TimeoutExpired as exc:
                raise CLIAgentUnavailable(
                    f"CLI agent provider: `{self._cli_path}` did not respond within "
                    f"{self._timeout}s and was aborted (hard timeout)."
                ) from exc

            items, usage, error_message = self._spec.parse_stream(result.stdout)
            if error_message is not None:
                if self._spec.is_not_logged_in(error_message):
                    raise CLIAgentUnavailable(
                        f"CLI agent provider: `{self._cli_path}` reported an error: {error_message}. "
                        f"If this is an authentication error, run `{self._spec.login_command}` on this "
                        "host and retry."
                    )
                raise CLIAgentUnavailable(
                    f"CLI agent provider: `{self._cli_path}` reported an error: {error_message}."
                )
            if not items and result.returncode != 0:
                detail = (result.stderr or "").strip() or f"exited {result.returncode} with no output"
                raise CLIAgentUnavailable(f"CLI agent provider: `{self._cli_path}` failed: {detail}")

            file_existed, raw_entries, parse_problem = _read_operations_file(scratch_dir)
            tool_calls, entry_problems = _parse_operations(raw_entries)
            problems = ([parse_problem] if parse_problem else []) + entry_problems
            if problems:
                logger.warning(
                    "CLI agent provider (%s): %d problem(s) in %s: %s",
                    self._cli_path,
                    len(problems),
                    OPERATIONS_FILENAME,
                    "; ".join(problems),
                )
            if file_existed and not tool_calls and not items and (parse_problem is not None or raw_entries):
                # The file existed and produced neither a usable tool call
                # nor any text either -- genuinely unusable output, not the
                # documented "no Canvas change needed" no-op (that case is
                # either a missing file or a valid, empty `[]`, neither of
                # which reaches here with `problems` populated this way).
                raise CLIAgentUnavailable(
                    f"CLI agent provider: `{self._cli_path}` wrote an unusable "
                    f"{OPERATIONS_FILENAME}: {'; '.join(problems)}"
                )
            items = items + tool_calls

            self._accumulate_usage(usage)
            return items
        finally:
            shutil.rmtree(scratch_dir, ignore_errors=True)

    def generate_tool_calls(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
    ) -> list[ToolCall]:
        items = self._invoke(system_prompt=system_prompt, user_prompt=user_prompt, tool_schemas=tool_schemas)
        return [item for item in items if isinstance(item, ToolCall)]

    def generate_reply(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        tool_schemas: list[dict] = CANONICAL_TOOL_SCHEMAS,
        force_tool_use: bool = False,
    ) -> Iterator[ReplyItem]:
        # CHAT-013: accepted for signature parity with every other
        # `LLMProvider.generate_reply` (see its own abstract-method comment,
        # llm_provider.py), but genuinely unused here -- no CLI exposes an
        # API-level `tool_choice: required` equivalent. BACKEND-031's
        # Write-only tool surface makes real tool use *more likely* (there's
        # nothing else for the model to reach for) but still not a hard
        # guarantee -- `generation.chat`'s retry still reaches this provider
        # with a strengthened system prompt (its own real lever here), it
        # just can't *force* compliance the way the Gemini/Claude SDK
        # providers now can.
        del force_tool_use
        items = self._invoke(system_prompt=system_prompt, user_prompt=user_prompt, tool_schemas=tool_schemas)
        yield from items
