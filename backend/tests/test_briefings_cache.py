"""Tests for SWR cached briefing reads, history pagination, and public slug routes."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlmodel import Session

from app.models import Briefing
from app.schemas import BriefingCard, BriefingOutput, SourceRef


def _make_cards_json(title: str, has_paywall: bool = False) -> str:
    card = BriefingCard(
        title=title,
        bullets=["Premier fait marquant", "Deuxième impact concret"],
        deep_dive="Détail complet affiché au clic sur le bouton +.",
        sources=[
            SourceRef(
                title="Source officielle",
                url="https://example.com/article",
                is_paywalled=has_paywall,
                type="rss",
            )
        ],
        has_paywall=has_paywall,
    )
    return f"[{card.model_dump_json()}]"


def test_briefing_output_enforces_product_limits() -> None:
    valid_card = BriefingCard(
        title="Sortie FastAPI",
        bullets=["Point 1", "Point 2"],
        deep_dive="Explication détaillée.",
        sources=[SourceRef(title="Release", url="https://github.com/fastapi/fastapi/releases")],
    )
    output = BriefingOutput(overview="Résumé court.", reading_time_min=2, cards=[valid_card])
    assert len(output.cards) == 1

    # > 5 cards forbidden
    with pytest.raises(ValidationError):
        BriefingOutput(overview="Trop de cartes", reading_time_min=3, cards=[valid_card] * 6)

    # < 2 bullets forbidden
    with pytest.raises(ValidationError):
        BriefingCard(
            title="Trop court",
            bullets=["Un seul point"],
            deep_dive="Détail",
            sources=[SourceRef(title="Source", url="https://example.com")],
        )


def test_swr_briefing_read_and_history_pagination(client: TestClient, db_session: Session) -> None:
    topic = client.post("/api/topics", json={"name": "Mon Journal"}).json()

    # Empty cache -> 204 No Content
    assert client.get(f"/api/topics/{topic['id']}/briefing").status_code == 204

    base_time = datetime(2026, 12, 19, 8, 0, tzinfo=UTC)
    db_session.add(
        Briefing(
            topic_id=topic["id"],
            overview="Édition ancienne",
            cards_json=_make_cards_json("Carte v1"),
            reading_time_min=2,
            created_at=base_time,
        )
    )
    db_session.add(
        Briefing(
            topic_id=topic["id"],
            overview="Édition fraîche",
            cards_json=_make_cards_json("Carte v2", has_paywall=True),
            reading_time_min=3,
            created_at=base_time + timedelta(hours=2),
        )
    )
    db_session.commit()

    current = client.get(f"/api/topics/{topic['id']}/briefing")
    assert current.status_code == 200
    data = current.json()
    assert data["overview"] == "Édition fraîche"
    assert data["cards"][0]["title"] == "Carte v2"
    assert data["cards"][0]["has_paywall"] is True

    history = client.get(f"/api/topics/{topic['id']}/briefings?limit=1&offset=1")
    assert history.status_code == 200
    hist = history.json()
    assert hist["total"] == 2
    assert len(hist["items"]) == 1
    assert hist["items"][0]["overview"] == "Édition ancienne"


def test_public_slug_is_read_only_and_hides_private_topics_and_sources(
    client: TestClient, db_session: Session
) -> None:
    private_topic = client.post("/api/topics", json={"name": "Privé", "is_public": False}).json()
    assert client.get(f"/api/public/{private_topic['slug']}").status_code == 404

    public_topic = client.post("/api/topics", json={"name": "Veille IA", "is_public": True}).json()
    client.post(
        f"/api/topics/{public_topic['id']}/sources",
        json={"url": "https://example.com/public.xml", "is_private": False},
    )
    client.post(
        f"/api/topics/{public_topic['id']}/sources",
        json={"url": "https://example.com/secret.xml", "is_private": True},
    )
    db_session.add(
        Briefing(
            topic_id=public_topic["id"],
            overview="Briefing public",
            cards_json=_make_cards_json("Actu publique"),
            reading_time_min=2,
        )
    )
    db_session.commit()

    response = client.get(f"/api/public/{public_topic['slug']}")
    assert response.status_code == 200
    payload = response.json()
    assert payload["slug"] == "veille-ia"
    assert len(payload["sources"]) == 1
    assert payload["sources"][0]["url"] == "https://example.com/public.xml"
    assert payload["briefing"]["overview"] == "Briefing public"
