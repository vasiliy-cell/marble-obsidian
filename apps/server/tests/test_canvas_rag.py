from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from sqlalchemy.orm import sessionmaker

from marble_server.canvas_rag import retrieve_cards
from marble_server.models import Chunk, Embedding

SERVER_ROOT = Path(__file__).resolve().parents[1]


def _migrate(db_url: str, monkeypatch) -> None:
    config = Config(str(SERVER_ROOT / "alembic.ini"))
    config.set_main_option("script_location", str(SERVER_ROOT / "migrations"))
    monkeypatch.setenv("DATABASE_URL", db_url)
    command.upgrade(config, "head")


def _card(card_id: str, title: str, front: str, back: str = "") -> dict:
    return {"id": card_id, "title": title, "front": front, "back": back}


def test_retrieval_returns_complete_cards_never_fragments():
    long_front = "Mitochondria are the powerhouse of the cell. " * 300
    cards = [
        _card("card-1", "Mitochondria", long_front, back="They generate ATP."),
        _card(
            "card-2",
            "Stock markets",
            "Stock markets react to interest rate changes.",
            back="Volatility follows news.",
        ),
    ]

    results = retrieve_cards(cards, query="mitochondria powerhouse cell", top_k=5)

    assert len(results) >= 1
    top = results[0]
    assert top["id"] == "card-1"
    # The full card is returned, not a chunk fragment: all original fields present.
    assert top["title"] == "Mitochondria"
    assert top["front"] == long_front
    assert top["back"] == "They generate ATP."


def test_card_with_multiple_matching_chunks_is_returned_once():
    long_front = "Photosynthesis converts light energy into chemical energy. " * 300
    cards = [_card("card-1", "Photosynthesis", long_front, back="Chlorophyll absorbs light energy too.")]

    results = retrieve_cards(cards, query="light energy", top_k=5)

    assert [r["id"] for r in results] == ["card-1"]


def test_retrieval_ranks_by_relevance_and_respects_top_k():
    cards = [
        _card("card-1", "Photosynthesis", "Plants convert light into chemical energy."),
        _card("card-2", "Stock markets", "Stock markets react to interest rate changes."),
        _card("card-3", "Cellular respiration", "Cells convert glucose into usable energy."),
    ]

    results = retrieve_cards(cards, query="how do plants make energy from light", top_k=1)

    assert len(results) == 1
    assert results[0]["id"] == "card-1"


def test_cards_with_no_text_content_are_skipped():
    cards = [_card("card-1", "", "", back="")]

    results = retrieve_cards(cards, query="anything", top_k=5)

    assert results == []


def test_empty_query_returns_no_cards():
    cards = [_card("card-1", "Title", "Some front text.")]

    assert retrieve_cards(cards, query="", top_k=5) == []
    assert retrieve_cards(cards, query="   ", top_k=5) == []


def test_no_canvas_embeddings_persist_after_the_request(tmp_path, monkeypatch):
    db_url = f"sqlite:///{tmp_path / 'canvas_rag.db'}"
    _migrate(db_url, monkeypatch)

    cards = [
        _card("card-1", "Photosynthesis", "Plants convert light into chemical energy."),
        _card("card-2", "Stock markets", "Stock markets react to interest rate changes."),
    ]

    results = retrieve_cards(cards, query="light energy", top_k=5)
    assert results

    engine = sa.create_engine(db_url)
    with sessionmaker(bind=engine)() as session:
        assert session.query(Chunk).count() == 0
        assert session.query(Embedding).count() == 0
