import json
import subprocess
from pathlib import Path

import pytest

from marble_server.cli_agent_provider import (
    CLAUDE_CLI_SPEC,
    CODEX_CLI_SPEC,
    OPERATIONS_FILENAME,
    CLIAgentProvider,
    CLIAgentUnavailable,
    _parse_codex_stream_json,
    _parse_operations,
    _parse_stream_json,
    build_cli_args,
    build_codex_args,
)
from marble_server.llm_provider import LLMProvider, TextDelta, Usage, create_provider
from marble_server.tool_calls import CANONICAL_TOOL_SCHEMAS, ToolCall
from marble_server.tool_validator import validate_stream

# Tools that must never appear in claude-cli's `--tools` allowlist
# (BACKEND-031's hard security requirement) -- `Write` is now intentionally
# the one tool enabled, unlike the original BACKEND-020 design.
_TOOLS_THAT_MUST_STAY_DISABLED = {"Bash", "Edit", "Read", "WebFetch", "WebSearch", "Glob", "Grep", "Task"}


# ---------------------------------------------------------------------------
# Fake subprocess runner -- no real CLI, no network. `operations`/
# `operations_raw` simulate the real CLI's own Write-tool side effect: by the
# time `_invoke` reads `operations.json` back, something has to have written
# it, since the fake runner never spawns a real subprocess that could.
# ---------------------------------------------------------------------------


class _FakeCompletedProcess:
    def __init__(self, returncode: int, stdout: str = "", stderr: str = ""):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


class _FakeRunner:
    def __init__(self, *, result=None, raise_exc=None, operations=None, operations_raw: str | None = None):
        self._result = result
        self._raise_exc = raise_exc
        self._operations = operations
        self._operations_raw = operations_raw
        self.received_args: list[str] | None = None
        self.received_timeout: float | None = None
        self.received_cwd: str | None = None

    def run(self, args, *, timeout, cwd):
        self.received_args = args
        self.received_timeout = timeout
        self.received_cwd = cwd
        if self._raise_exc is not None:
            raise self._raise_exc
        if self._operations_raw is not None:
            (Path(cwd) / OPERATIONS_FILENAME).write_text(self._operations_raw)
        elif self._operations is not None:
            (Path(cwd) / OPERATIONS_FILENAME).write_text(json.dumps(self._operations))
        return self._result


def _stream_json(*lines: dict) -> str:
    return "\n".join(json.dumps(line) for line in lines)


def _assistant_text(text: str) -> dict:
    return {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}


def _result(*, is_error=False, result="", input_tokens=0, output_tokens=0) -> dict:
    return {
        "type": "result",
        "is_error": is_error,
        "result": result,
        "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens},
    }


# ---------------------------------------------------------------------------
# create_provider(name="cli-agent") -- no call-site change in ai_router.py.
# ---------------------------------------------------------------------------


def test_create_provider_by_name_returns_cli_agent_provider_with_no_client():
    provider = create_provider(name="cli-agent")

    assert isinstance(provider, CLIAgentProvider)
    assert isinstance(provider, LLMProvider)
    assert provider.name == "cli-agent"


def test_create_provider_by_name_accepts_a_fake_runner_as_client():
    runner = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())))
    provider = create_provider(runner, name="cli-agent")

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert runner.received_args is not None


# ---------------------------------------------------------------------------
# Exact invocation arguments + hard security requirement (BACKEND-031).
# ---------------------------------------------------------------------------


def test_build_cli_args_enables_only_write_tool():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    tools_index = args.index("--tools")
    allowed = args[tools_index + 1]

    assert allowed == "Write"
    assert not (_TOOLS_THAT_MUST_STAY_DISABLED & {allowed})


def test_build_cli_args_never_passes_add_dir():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    assert "--add-dir" not in args


def test_build_cli_args_no_longer_builds_an_mcp_or_allowlist_flag():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    assert "--mcp-config" not in args
    assert "--allowedTools" not in args
    assert "--strict-mcp-config" not in args


def test_build_cli_args_uses_a_non_interactive_permission_mode():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    mode_index = args.index("--permission-mode")
    assert args[mode_index + 1] == "bypassPermissions"
    assert "--no-session-persistence" in args
    assert "--bare" not in args


def test_build_cli_args_puts_system_prompt_and_user_prompt_in_the_right_slots():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="be terse",
        user_prompt="generate a card",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    sp_index = args.index("--system-prompt")
    assert args[sp_index + 1] == "be terse"
    assert args[-1] == "generate a card"


# BACKEND-033: `--effort <level>`, confirmed against `claude --help`'s own
# documented enum ("low, medium, high, xhigh, max").
def test_build_cli_args_appends_effort_flag_when_set():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="be terse",
        user_prompt="generate a card",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
        effort="high",
    )

    effort_index = args.index("--effort")
    assert args[effort_index + 1] == "high"


def test_build_cli_args_omits_effort_flag_when_none():
    args = build_cli_args(
        cli_path="claude",
        system_prompt="be terse",
        user_prompt="generate a card",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
        effort=None,
    )

    assert "--effort" not in args


# ---------------------------------------------------------------------------
# Parsing the stream-json event stream: text/usage/error only (BACKEND-031 --
# Canvas operations no longer travel through this event stream at all).
# ---------------------------------------------------------------------------


def test_parse_stream_json_extracts_text_only():
    stdout = _stream_json(_assistant_text("Sure, adding a card."), _result(input_tokens=10, output_tokens=5))

    items, usage, error = _parse_stream_json(stdout)

    assert items == [TextDelta(text="Sure, adding a card.")]
    assert usage == Usage(input_tokens=10, output_tokens=5)
    assert error is None


def test_parse_stream_json_surfaces_error_from_result_event():
    stdout = _stream_json(
        _assistant_text("Not logged in · Please run /login"),
        _result(is_error=True, result="Not logged in · Please run /login"),
    )

    items, _usage, error = _parse_stream_json(stdout)

    assert error == "Not logged in · Please run /login"


# ---------------------------------------------------------------------------
# Operations file: the model's own Write-tool output, read after the
# subprocess returns (BACKEND-031's core new mechanism).
# ---------------------------------------------------------------------------


def test_parse_operations_builds_tool_calls_from_well_formed_entries():
    payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    entries = [{"type": "create_card", "payload": payload}]

    calls, problems = _parse_operations(entries)

    assert calls == [ToolCall(id="tmp_1", type="create_card", payload=payload)]
    assert problems == []


def test_parse_operations_skips_unknown_tool_type_without_crashing():
    entries = [{"type": "delete_the_universe", "payload": {"id": "x"}}]

    calls, problems = _parse_operations(entries)

    assert calls == []
    assert len(problems) == 1


def test_parse_operations_skips_missing_payload_id_without_crashing():
    good_payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    entries = [{"type": "create_card", "payload": {}}, {"type": "create_card", "payload": good_payload}]

    calls, problems = _parse_operations(entries)

    assert calls == [ToolCall(id="tmp_1", type="create_card", payload=good_payload)]
    assert len(problems) == 1


def test_parse_operations_skips_non_object_entry_without_crashing():
    calls, problems = _parse_operations(["not an object"])

    assert calls == []
    assert len(problems) == 1


def test_invoke_reads_operations_file_written_by_the_fake_runner_into_tool_calls():
    payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    runner = _FakeRunner(
        result=_FakeCompletedProcess(0, _stream_json(_result())),
        operations=[{"type": "create_card", "payload": payload}],
    )
    provider = CLIAgentProvider(runner)

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="generate a card")

    assert calls == [ToolCall(id="tmp_1", type="create_card", payload=payload)]


def test_invoke_with_no_operations_file_returns_no_tool_calls_and_is_not_an_error():
    runner = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())), operations=None)
    provider = CLIAgentProvider(runner)

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="just answer")

    assert calls == []


def test_invoke_with_empty_operations_array_returns_no_tool_calls():
    runner = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())), operations=[])
    provider = CLIAgentProvider(runner)

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="just answer")

    assert calls == []


def test_malformed_operations_file_with_no_other_output_raises_cleanly():
    runner = _FakeRunner(
        result=_FakeCompletedProcess(0, _stream_json(_result())), operations_raw="not valid json {{{"
    )
    provider = CLIAgentProvider(runner)

    with pytest.raises(CLIAgentUnavailable, match="unusable"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="generate a card")


def test_malformed_operations_file_with_other_valid_content_degrades_not_crashes():
    """A file with one unusable entry and one good one: the good one must
    still survive (same 'one bad operation never blanks the whole
    generation' principle `tool_validator.validate_stream` already enforces
    one layer up)."""
    good_payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    operations = [
        {"type": "not_a_real_tool", "payload": {"id": "x"}},
        {"type": "create_card", "payload": good_payload},
    ]
    runner = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())), operations=operations)
    provider = CLIAgentProvider(runner)

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="generate a card")

    assert calls == [ToolCall(id="tmp_1", type="create_card", payload=good_payload)]


def test_scratch_dir_is_created_with_the_documented_prefix_and_removed_after_the_call():
    import os

    captured_cwd = {}

    class _CapturingRunner(_FakeRunner):
        def run(self, args, *, timeout, cwd):
            captured_cwd["path"] = cwd
            assert os.path.isdir(cwd)
            return super().run(args, timeout=timeout, cwd=cwd)

    runner = _CapturingRunner(result=_FakeCompletedProcess(0, _stream_json(_result())))
    provider = CLIAgentProvider(runner)

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert os.path.basename(captured_cwd["path"]).startswith("marble-cli-ops-")
    assert not os.path.exists(captured_cwd["path"])


def test_scratch_dir_is_removed_even_when_the_runner_raises():
    import os

    captured_cwd = {}

    class _CapturingRunner(_FakeRunner):
        def run(self, args, *, timeout, cwd):
            captured_cwd["path"] = cwd
            raise FileNotFoundError()

    provider = CLIAgentProvider(_CapturingRunner())

    with pytest.raises(CLIAgentUnavailable):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert not os.path.exists(captured_cwd["path"])


def test_generate_reply_yields_text_deltas_before_tool_calls():
    """BACKEND-031: text and tool calls no longer arrive interleaved from one
    event stream -- Canvas operations come from a separate file, read after
    the whole event stream is already parsed. Documents the resulting
    (harmless) ordering: every `TextDelta` first, then every `ToolCall`."""
    payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    runner = _FakeRunner(
        result=_FakeCompletedProcess(0, _stream_json(_assistant_text("Sure, adding a card."), _result())),
        operations=[{"type": "create_card", "payload": payload}],
    )
    provider = CLIAgentProvider(runner)

    items = list(provider.generate_reply(system_prompt="sys", user_prompt="hello"))

    assert items == [
        TextDelta(text="Sure, adding a card."),
        ToolCall(id="tmp_1", type="create_card", payload=payload),
    ]


def test_generated_tool_calls_flow_through_validate_stream_unchanged():
    """BACKEND-020/031 acceptance: parsed ToolCalls must flow through the
    existing `tool_validator.validate_stream` pipeline unmodified, regardless
    of which mechanism produced them."""
    payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    runner = _FakeRunner(
        result=_FakeCompletedProcess(0, _stream_json(_result())),
        operations=[{"type": "create_card", "payload": payload}],
    )
    provider = CLIAgentProvider(runner)

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="generate a card")
    validated = validate_stream(calls)

    assert validated.accepted == calls
    assert validated.rejected == []


def test_provider_usage_accumulates_from_the_result_events_usage_field():
    stdout = _stream_json(_result(input_tokens=42, output_tokens=7))
    provider = CLIAgentProvider(_FakeRunner(result=_FakeCompletedProcess(0, stdout)))

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert provider.usage() == Usage(input_tokens=42, output_tokens=7)


# ---------------------------------------------------------------------------
# Clean failure modes: never a hang, crash, or silent fallback.
# ---------------------------------------------------------------------------


def test_missing_cli_surfaces_as_clean_provider_error():
    provider = CLIAgentProvider(_FakeRunner(raise_exc=FileNotFoundError()))

    with pytest.raises(CLIAgentUnavailable, match="was not found on PATH"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_not_logged_in_surfaces_as_clean_actionable_provider_error():
    """Real captured output shape from an unauthenticated `claude` 2.1.207
    CLI in this sandbox (`progress.txt` DECISIONS) -- exit code 1, a
    `result` event with `is_error: true`."""
    stdout = _stream_json(
        {
            "type": "assistant",
            "message": {"content": [{"type": "text", "text": "Not logged in · Please run /login"}]},
            "error": "authentication_failed",
        },
        _result(is_error=True, result="Not logged in · Please run /login"),
    )
    provider = CLIAgentProvider(_FakeRunner(result=_FakeCompletedProcess(1, stdout)))

    with pytest.raises(CLIAgentUnavailable, match="claude login"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_hard_timeout_surfaces_as_a_normal_generation_failure():
    provider = CLIAgentProvider(
        _FakeRunner(raise_exc=subprocess.TimeoutExpired(cmd=["claude"], timeout=120.0)), timeout=120.0
    )

    with pytest.raises(CLIAgentUnavailable, match="hard timeout"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_timeout_is_passed_through_to_the_runner():
    runner = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())))
    provider = CLIAgentProvider(runner, timeout=45.0)

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert runner.received_timeout == 45.0


def test_crash_with_no_result_event_surfaces_as_clean_error_not_silent_success():
    provider = CLIAgentProvider(_FakeRunner(result=_FakeCompletedProcess(2, "", "boom")))

    with pytest.raises(CLIAgentUnavailable, match="boom"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_no_network_or_real_subprocess_is_ever_touched_by_these_tests():
    """Sanity check on the test doubles themselves -- `_FakeRunner` never
    shells out, so nothing above it can either."""
    runner = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())))
    provider = CLIAgentProvider(runner)

    provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert runner.received_args[0] == "claude"


# ---------------------------------------------------------------------------
# BACKEND-022: AgentCLISpec refactor -- claude-cli is byte-identical to the
# pre-refactor `cli-agent` behavior above; `cli-agent` remains a working
# alias; codex-cli is a second CLI-mediated provider over the same shared
# skeleton.
# ---------------------------------------------------------------------------


def test_default_spec_is_claude_and_matches_pre_refactor_behavior():
    """Constructing `CLIAgentProvider` with no `spec` (every test above this
    marker does exactly that) must still drive the claude-cli spec -- the
    refactor changes nothing about the default construction path."""
    provider = CLIAgentProvider()

    assert provider.name == "claude-cli"
    assert provider._spec is CLAUDE_CLI_SPEC


def test_create_provider_claude_cli_and_cli_agent_alias_build_identical_argv():
    """Acceptance: "'cli-agent' alias resolves to the same provider" --
    both registry names drive `CLAUDE_CLI_SPEC`, so the actual CLI
    invocation they produce is identical regardless of which name a caller
    used to select the provider. BACKEND-031: no more per-call tempfile path
    to strip out before comparing -- both argvs are now fully identical."""
    runner_claude_cli = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())))
    runner_cli_agent = _FakeRunner(result=_FakeCompletedProcess(0, _stream_json(_result())))

    provider_claude_cli = create_provider(runner_claude_cli, name="claude-cli")
    provider_cli_agent = create_provider(runner_cli_agent, name="cli-agent")

    provider_claude_cli.generate_tool_calls(system_prompt="sys", user_prompt="do it")
    provider_cli_agent.generate_tool_calls(system_prompt="sys", user_prompt="do it")

    assert provider_claude_cli.name == "claude-cli"
    assert provider_cli_agent.name == "cli-agent"
    assert runner_claude_cli.received_args == runner_cli_agent.received_args


def test_create_provider_codex_cli_returns_cli_agent_provider_with_codex_spec():
    provider = create_provider(name="codex-cli")

    assert isinstance(provider, CLIAgentProvider)
    assert provider.name == "codex-cli"
    assert provider._spec is CODEX_CLI_SPEC


# ---------------------------------------------------------------------------
# codex-cli: exact invocation argv (BACKEND-022/031 acceptance).
# ---------------------------------------------------------------------------


def test_build_codex_args_uses_non_interactive_jsonl_mode():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    assert args[:3] == ["codex", "exec", "--json"]


def test_build_codex_args_passes_cd_flag_scoped_to_the_scratch_dir():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/marble-cli-ops-xyz",
        model=None,
    )

    cd_index = args.index("-C")
    assert args[cd_index + 1] == "/tmp/marble-cli-ops-xyz"


def test_build_codex_args_never_passes_add_dir():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    assert "--add-dir" not in args


def test_build_codex_args_uses_workspace_write_sandbox_and_never_approval_policy():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    sandbox_index = args.index("--sandbox")
    assert args[sandbox_index + 1] == "workspace-write"
    overrides = [args[i + 1] for i, a in enumerate(args) if a == "-c"]
    assert "approval_policy=never" in overrides


def test_build_codex_args_has_no_mcp_server_overrides():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    overrides = [args[i + 1] for i, a in enumerate(args) if a == "-c"]
    assert not any(o.startswith("mcp_servers.") for o in overrides)


def test_build_codex_args_has_no_allowedtools_flag():
    """codex has no `--allowedTools` equivalent -- `--sandbox workspace-write`
    scoped to `-C`'s directory is the lockdown instead, not an allowlist."""
    args = build_codex_args(
        cli_path="codex",
        system_prompt="sys",
        user_prompt="do it",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    assert "--allowedTools" not in args


def test_build_codex_args_puts_system_and_user_prompt_in_the_final_arg():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="be terse",
        user_prompt="generate a card",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
    )

    assert "be terse" in args[-1]
    assert "generate a card" in args[-1]


# BACKEND-033: `-c model_reasoning_effort="<level>"`, same `-c key=value`
# TOML-literal mechanism `model` already used.
def test_build_codex_args_appends_model_reasoning_effort_override_when_set():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="be terse",
        user_prompt="generate a card",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
        effort="high",
    )

    c_index = args.index("model_reasoning_effort=\"high\"")
    assert args[c_index - 1] == "-c"


def test_build_codex_args_omits_model_reasoning_effort_override_when_none():
    args = build_codex_args(
        cli_path="codex",
        system_prompt="be terse",
        user_prompt="generate a card",
        tool_schemas=CANONICAL_TOOL_SCHEMAS,
        cwd="/tmp/scratch",
        model=None,
        effort=None,
    )

    assert not any("model_reasoning_effort" in arg for arg in args)


# ---------------------------------------------------------------------------
# codex-cli: parsing a fixture of captured-shape JSONL `item.*` events --
# text/usage/error only (BACKEND-031, same reasoning as claude's own parser).
# ---------------------------------------------------------------------------


def _codex_agent_message(text: str) -> dict:
    return {"type": "item.completed", "item": {"type": "agent_message", "text": text}}


def _codex_turn_completed(*, input_tokens: int = 0, output_tokens: int = 0) -> dict:
    return {"type": "turn.completed", "usage": {"input_tokens": input_tokens, "output_tokens": output_tokens}}


def _codex_error(message: str) -> dict:
    return {"type": "error", "message": message}


def test_parse_codex_stream_json_extracts_text_only():
    stdout = _stream_json(
        _codex_agent_message("Sure, adding a card."), _codex_turn_completed(input_tokens=10, output_tokens=5)
    )

    items, usage, error = _parse_codex_stream_json(stdout)

    assert items == [TextDelta(text="Sure, adding a card.")]
    assert usage == Usage(input_tokens=10, output_tokens=5)
    assert error is None


def test_parse_codex_stream_json_surfaces_error_from_error_event():
    stdout = _stream_json(_codex_error("Not logged in. Run `codex login` and retry."))

    _items, _usage, error = _parse_codex_stream_json(stdout)

    assert error == "Not logged in. Run `codex login` and retry."


def test_codex_generated_tool_calls_flow_through_validate_stream_unchanged():
    """BACKEND-022/031 acceptance: a fixture of captured Codex JSONL text
    events plus a fake-runner-written operations file parses into canonical
    ToolCalls flowing through `validate_stream` unchanged -- same guarantee
    `test_generated_tool_calls_flow_through_validate_stream_unchanged`
    proves for claude-cli."""
    payload = {"id": "tmp_1", "title": "t", "front": "f", "back": "b"}
    runner = _FakeRunner(
        result=_FakeCompletedProcess(0, _stream_json(_codex_turn_completed())),
        operations=[{"type": "create_card", "payload": payload}],
    )
    provider = CLIAgentProvider(runner, spec=CODEX_CLI_SPEC, provider_name="codex-cli")

    calls = provider.generate_tool_calls(system_prompt="sys", user_prompt="generate a card")
    validated = validate_stream(calls)

    assert validated.accepted == calls
    assert validated.rejected == []


# ---------------------------------------------------------------------------
# codex-cli: clean failure modes -- never a hang (BACKEND-022 acceptance).
# ---------------------------------------------------------------------------


def test_codex_missing_cli_surfaces_as_clean_provider_error():
    provider = CLIAgentProvider(
        _FakeRunner(raise_exc=FileNotFoundError()), spec=CODEX_CLI_SPEC, provider_name="codex-cli"
    )

    with pytest.raises(CLIAgentUnavailable, match="was not found on PATH"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_codex_not_logged_in_surfaces_as_clean_actionable_provider_error():
    stdout = _stream_json(_codex_error("Not logged in. Run `codex login` and retry."))
    provider = CLIAgentProvider(
        _FakeRunner(result=_FakeCompletedProcess(1, stdout)), spec=CODEX_CLI_SPEC, provider_name="codex-cli"
    )

    with pytest.raises(CLIAgentUnavailable, match="codex login"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_codex_hard_timeout_surfaces_as_a_clean_error_never_a_hang():
    provider = CLIAgentProvider(
        _FakeRunner(raise_exc=subprocess.TimeoutExpired(cmd=["codex"], timeout=120.0)),
        spec=CODEX_CLI_SPEC,
        provider_name="codex-cli",
        timeout=120.0,
    )

    with pytest.raises(CLIAgentUnavailable, match="hard timeout"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")


def test_codex_crash_with_no_result_event_surfaces_as_clean_error_not_silent_success():
    provider = CLIAgentProvider(
        _FakeRunner(result=_FakeCompletedProcess(2, "", "boom")),
        spec=CODEX_CLI_SPEC,
        provider_name="codex-cli",
    )

    with pytest.raises(CLIAgentUnavailable, match="boom"):
        provider.generate_tool_calls(system_prompt="sys", user_prompt="do it")
