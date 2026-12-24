import inspect

from marble_server import prompt_builder
from marble_server.context_builder import BuiltContext
from marble_server.prompt_builder import ConversationTurn, build_prompt
from marble_server.retrieval import RetrievedContext


def test_final_prompt_combines_base_overrides_context_and_history():
    context = BuiltContext(
        source=RetrievedContext(query="q", chunks=[]),
        canvas=[{"id": "c1", "title": "Card One"}],
        learning={"masteredCount": 3},
        local={"selectedCardId": "c1"},
    )
    history = [
        ConversationTurn(role="user", content="What is this map about?"),
        ConversationTurn(role="assistant", content="It's about photosynthesis."),
    ]

    prompt = build_prompt(
        base_system_prompt="BASE_SYSTEM_PROMPT",
        user_overrides="Keep cards short.",
        context=context,
        history=history,
        request="Add a card about chlorophyll.",
    )

    # system_prompt = base + user overrides
    assert prompt.system_prompt == "BASE_SYSTEM_PROMPT\n\nKeep cards short."

    # user_prompt = context + history + request, in that order
    assert "Card One" in prompt.user_prompt
    assert "masteredCount" in prompt.user_prompt
    assert "selectedCardId" in prompt.user_prompt
    assert "What is this map about?" in prompt.user_prompt
    assert "It's about photosynthesis." in prompt.user_prompt
    assert prompt.user_prompt.endswith("Add a card about chlorophyll.")

    context_pos = prompt.user_prompt.index("Card One")
    history_pos = prompt.user_prompt.index("What is this map about?")
    request_pos = prompt.user_prompt.index("Add a card about chlorophyll.")
    assert context_pos < history_pos < request_pos


def test_no_user_overrides_omits_them_from_system_prompt():
    prompt = build_prompt(base_system_prompt="BASE_ONLY", request="Do the thing.")
    assert prompt.system_prompt == "BASE_ONLY"


def test_no_context_or_history_still_includes_request():
    prompt = build_prompt(base_system_prompt="BASE", request="Just the request.")
    assert prompt.user_prompt == "Just the request."


def test_only_requested_contexts_appear_in_user_prompt():
    context = BuiltContext(canvas=[{"id": "c1"}])
    prompt = build_prompt(base_system_prompt="BASE", context=context, request="req")
    assert "Canvas Context" in prompt.user_prompt
    assert "Source Context" not in prompt.user_prompt


def test_language_reminder_appended_after_user_overrides():
    """Live-testing report 2026-12-24: a language-mirroring instruction only
    at the *start* of the system prompt was unreliably overridden whenever
    `user_overrides` (e.g. a non-English `system_prompt.md`) followed it --
    `language_reminder` restates it *last*, after the overrides, so it has
    the same positional weight instead of losing to recency by default."""
    prompt = build_prompt(
        base_system_prompt="BASE reply in English.",
        user_overrides="Пиши карточки покороче.",
        language_reminder="Reminder: reply in the user's own language.",
        request="req",
    )

    assert prompt.system_prompt == (
        "BASE reply in English.\n\nПиши карточки покороче.\n\nReminder: reply in the user's own language."
    )
    overrides_pos = prompt.system_prompt.index("покороче")
    reminder_pos = prompt.system_prompt.index("Reminder")
    assert overrides_pos < reminder_pos


def test_no_language_reminder_omits_it_from_system_prompt():
    prompt = build_prompt(base_system_prompt="BASE", user_overrides="Custom.", request="req")
    assert prompt.system_prompt == "BASE\n\nCustom."
    assert "Learning Context" not in prompt.user_prompt
    assert "Local Context" not in prompt.user_prompt


def test_prompt_builder_performs_no_retrieval():
    # No session/query/owner_id/source_id parameter exists to retrieve with.
    params = set(inspect.signature(build_prompt).parameters)
    assert not params & {"session", "query", "owner_id", "source_id", "cards"}

    # The module never imports anything capable of querying a database or
    # vector store -- it only combines whatever BuiltContext it is handed.
    module_names = {
        name
        for name, value in vars(prompt_builder).items()
        if inspect.ismodule(value) or inspect.isfunction(value)
    }
    assert "sqlalchemy" not in module_names
    assert "retrieve_context" not in module_names
    assert "retrieve_cards" not in module_names
