"""Tests for themes (Theme -> subtopics -> sources), ordering, composition and public sharing."""

from __future__ import annotations

import asyncio
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlmodel import Session, select

from app.models import Briefing, Source, Theme, Topic, TopicSource
from app.schemas import (
    BriefingCard,
    BriefingOutput,
    BriefingSourcePick,
    LLMBriefingCard,
    LLMBriefingOutput,
    SourceRef,
    build_briefing_output_model,
    build_llm_briefing_output_model,
)
from app.services import fetcher, summarizer

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _card(title: str, url: str = "https://example.com/article") -> BriefingCard:
    return BriefingCard(
        title=title,
        bullets=["Premier fait marquant", "Deuxième impact concret"],
        deep_dive="Détail complet affiché au clic sur le bouton +.",
        sources=[SourceRef(title="Source officielle", url=url, type="rss")],
    )


def _seed_briefing(
    db_session: Session,
    topic_id: int,
    *,
    overview: str,
    reading_time_min: int = 2,
    created_at: datetime | None = None,
) -> None:
    db_session.add(
        Briefing(
            topic_id=topic_id,
            overview=overview,
            cards_json=json.dumps([_card(overview).model_dump(mode="json")]),
            reading_time_min=reading_time_min,
            created_at=created_at or datetime.now(UTC),
        )
    )
    db_session.commit()


def _create_theme(client: TestClient, name: str, **extra: Any) -> dict[str, Any]:
    response = client.post("/api/themes", json={"name": name, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def _create_topic(client: TestClient, name: str, **extra: Any) -> dict[str, Any]:
    response = client.post("/api/topics", json={"name": name, **extra})
    assert response.status_code == 201, response.text
    return response.json()


def _forbid_network_and_llm(monkeypatch: pytest.MonkeyPatch) -> None:
    def _forbid_call(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("Theme routes must never trigger network fetch or LLM calls")

    monkeypatch.setattr(fetcher, "fetch_source", _forbid_call)
    monkeypatch.setattr(summarizer, "summarize_items", _forbid_call)


# ---------------------------------------------------------------------------
# Theme CRUD & subtopics
# ---------------------------------------------------------------------------


def test_theme_crud_unique_slugs_and_ordered_listing(client: TestClient) -> None:
    politics = _create_theme(client, "Actualité politique")
    assert politics["slug"] == "actualite-politique"
    assert politics["is_public"] is False
    assert politics["topic_count"] == 0
    assert politics["topics"] == []

    duplicate = _create_theme(client, "Actualité politique")
    assert duplicate["slug"] == "actualite-politique-2"
    assert duplicate["position"] > politics["position"]

    renamed = client.patch(f"/api/themes/{duplicate['id']}", json={"name": "Tech & IA"})
    assert renamed.status_code == 200
    assert renamed.json()["slug"] == "tech-ia"

    listing = client.get("/api/themes")
    assert listing.status_code == 200
    assert [theme["name"] for theme in listing.json()] == ["Actualité politique", "Tech & IA"]

    assert client.patch("/api/themes/9999", json={"name": "X"}).status_code == 404
    assert client.get("/api/themes/9999").status_code == 404
    assert client.post("/api/themes", json={"name": "   "}).status_code == 422


def test_subtopic_defaults_to_concise_cards_and_standalone_to_standard(
    client: TestClient,
) -> None:
    theme = _create_theme(client, "Actualité politique")

    standalone = _create_topic(client, "Veille Python")
    assert standalone["theme_id"] is None
    assert standalone["max_cards"] == 5

    national = _create_topic(client, "Nationale", theme_id=theme["id"])
    international = _create_topic(client, "Internationale", theme_id=theme["id"])
    assert national["theme_id"] == theme["id"]
    assert national["max_cards"] == 3
    assert international["position"] > national["position"]

    explicit = _create_topic(client, "Europe", theme_id=theme["id"], max_cards=5)
    assert explicit["max_cards"] == 5

    assert (
        client.post("/api/topics", json={"name": "Orphelin", "theme_id": 9999}).status_code
        == 404
    )
    assert client.post("/api/topics", json={"name": "Trop", "max_cards": 6}).status_code == 422
    assert client.post("/api/topics", json={"name": "Vide", "max_cards": 0}).status_code == 422

    listed_theme = next(t for t in client.get("/api/themes").json() if t["id"] == theme["id"])
    assert listed_theme["topic_count"] == 3
    assert [t["name"] for t in listed_theme["topics"]] == ["Nationale", "Internationale", "Europe"]

    detail = client.get(f"/api/topics/{national['id']}").json()
    assert detail["theme_id"] == theme["id"]
    assert detail["max_cards"] == 3


def test_patch_topic_moves_between_theme_and_standalone(client: TestClient) -> None:
    theme = _create_theme(client, "Économie")
    existing = _create_topic(client, "Marchés", theme_id=theme["id"])
    standalone = _create_topic(client, "Crypto")

    moved = client.patch(f"/api/topics/{standalone['id']}", json={"theme_id": theme["id"]})
    assert moved.status_code == 200
    assert moved.json()["theme_id"] == theme["id"]
    assert moved.json()["position"] > existing["position"]
    # Moving does not silently change the card cap
    assert moved.json()["max_cards"] == 5

    # Updating something else keeps the theme (theme_id absent from payload)
    concise = client.patch(f"/api/topics/{standalone['id']}", json={"max_cards": 3})
    assert concise.status_code == 200
    assert concise.json()["theme_id"] == theme["id"]
    assert concise.json()["max_cards"] == 3

    detached = client.patch(f"/api/topics/{standalone['id']}", json={"theme_id": None})
    assert detached.status_code == 200
    assert detached.json()["theme_id"] is None

    assert (
        client.patch(f"/api/topics/{standalone['id']}", json={"theme_id": 9999}).status_code
        == 404
    )
    assert (
        client.patch(f"/api/topics/{standalone['id']}", json={"max_cards": 9}).status_code == 422
    )


def test_reorder_themes_and_topics(client: TestClient) -> None:
    a = _create_theme(client, "A")
    b = _create_theme(client, "B")
    c = _create_theme(client, "C")

    reordered = client.put("/api/themes/reorder", json={"theme_ids": [c["id"], a["id"], b["id"]]})
    assert reordered.status_code == 200
    assert [t["name"] for t in reordered.json()] == ["C", "A", "B"]
    assert [t["name"] for t in client.get("/api/themes").json()] == ["C", "A", "B"]

    # Not a full permutation -> 422
    assert client.put("/api/themes/reorder", json={"theme_ids": [a["id"]]}).status_code == 422
    assert (
        client.put(
            "/api/themes/reorder", json={"theme_ids": [a["id"], a["id"], b["id"]]}
        ).status_code
        == 422
    )

    t1 = _create_topic(client, "Un", theme_id=a["id"])
    t2 = _create_topic(client, "Deux", theme_id=a["id"])
    t3 = _create_topic(client, "Trois", theme_id=a["id"])
    s1 = _create_topic(client, "Solo 1")
    s2 = _create_topic(client, "Solo 2")

    topics_reordered = client.put(
        "/api/topics/reorder",
        json={"theme_id": a["id"], "topic_ids": [t3["id"], t1["id"], t2["id"]]},
    )
    assert topics_reordered.status_code == 200
    assert [t["name"] for t in topics_reordered.json()] == ["Trois", "Un", "Deux"]
    theme_a = next(t for t in client.get("/api/themes").json() if t["id"] == a["id"])
    assert [t["name"] for t in theme_a["topics"]] == ["Trois", "Un", "Deux"]

    standalone_reordered = client.put(
        "/api/topics/reorder", json={"theme_id": None, "topic_ids": [s2["id"], s1["id"]]}
    )
    assert standalone_reordered.status_code == 200
    standalone_names = [
        t["name"] for t in client.get("/api/topics").json() if t["theme_id"] is None
    ]
    assert standalone_names == ["Solo 2", "Solo 1"]

    # Mixing groups or partial lists -> 422 ; unknown theme -> 404
    assert (
        client.put(
            "/api/topics/reorder",
            json={"theme_id": a["id"], "topic_ids": [t1["id"], t2["id"], s1["id"]]},
        ).status_code
        == 422
    )
    assert (
        client.put(
            "/api/topics/reorder", json={"theme_id": 9999, "topic_ids": [t1["id"]]}
        ).status_code
        == 404
    )


def test_move_topic_atomically_across_and_within_groups(client: TestClient) -> None:
    theme_a = _create_theme(client, "Thème A")
    theme_b = _create_theme(client, "Thème B")

    a1 = _create_topic(client, "A1", theme_id=theme_a["id"])
    a2 = _create_topic(client, "A2", theme_id=theme_a["id"])
    a3 = _create_topic(client, "A3", theme_id=theme_a["id"])
    b1 = _create_topic(client, "B1", theme_id=theme_b["id"])
    b2 = _create_topic(client, "B2", theme_id=theme_b["id"])
    s1 = _create_topic(client, "Solo 1")
    s2 = _create_topic(client, "Solo 2")

    # Move within same theme (A3 -> index 1)
    moved_same = client.put(
        f"/api/topics/{a3['id']}/move",
        json={"theme_id": theme_a["id"], "position": 1},
    )
    assert moved_same.status_code == 200
    assert moved_same.json()["position"] == 1
    themes_by_id = {t["id"]: t for t in client.get("/api/themes").json()}
    assert [t["id"] for t in themes_by_id[theme_a["id"]]["topics"]] == [
        a1["id"],
        a3["id"],
        a2["id"],
    ]

    # Move across themes at exact position (A3 -> Theme B at index 1, clamping source positions)
    moved_cross = client.put(
        f"/api/topics/{a3['id']}/move",
        json={"theme_id": theme_b["id"], "position": 1},
    )
    assert moved_cross.status_code == 200
    assert moved_cross.json()["theme_id"] == theme_b["id"]
    assert moved_cross.json()["position"] == 1
    themes_by_id = {t["id"]: t for t in client.get("/api/themes").json()}
    assert [(t["id"], t["position"]) for t in themes_by_id[theme_a["id"]]["topics"]] == [
        (a1["id"], 0),
        (a2["id"], 1),
    ]
    assert [(t["id"], t["position"]) for t in themes_by_id[theme_b["id"]]["topics"]] == [
        (b1["id"], 0),
        (a3["id"], 1),
        (b2["id"], 2),
    ]

    # Detach to standalone at position 1
    detached = client.put(
        f"/api/topics/{b2['id']}/move",
        json={"theme_id": None, "position": 1},
    )
    assert detached.status_code == 200
    assert detached.json()["theme_id"] is None
    assert detached.json()["position"] == 1
    standalone = [t for t in client.get("/api/topics").json() if t["theme_id"] is None]
    assert [(t["id"], t["position"]) for t in standalone] == [
        (s1["id"], 0),
        (b2["id"], 1),
        (s2["id"], 2),
    ]

    # Out-of-bounds position clamps to end; negative / missing entities rejected
    clamped = client.put(
        f"/api/topics/{s1['id']}/move",
        json={"theme_id": theme_a["id"], "position": 99},
    )
    assert clamped.status_code == 200
    assert clamped.json()["position"] == 2
    assert (
        client.put(
            f"/api/topics/{s1['id']}/move", json={"theme_id": 9999, "position": 0}
        ).status_code
        == 404
    )
    assert (
        client.put("/api/topics/9999/move", json={"theme_id": None, "position": 0}).status_code
        == 404
    )
    assert (
        client.put(
            f"/api/topics/{s1['id']}/move", json={"theme_id": None, "position": -1}
        ).status_code
        == 422
    )


def test_create_theme_from_standalone_topics_preserves_sources_and_briefings(
    client: TestClient, db_session: Session
) -> None:
    first = _create_topic(client, "IA Générative", is_public=True)
    second = _create_topic(client, "Open Source", is_public=False)
    remaining = _create_topic(client, "Rust")

    client.post(f"/api/topics/{first['id']}/sources", json={"url": "https://example.com/ai.xml"})
    _seed_briefing(db_session, first["id"], overview="Édition IA")
    _seed_briefing(db_session, second["id"], overview="Édition OSS")

    created = client.post(
        "/api/themes/from-topics",
        json={
            "name": "Tech & IA",
            "is_public": False,
            "target_topic_id": first["id"],
            "moved_topic_id": second["id"],
        },
    )
    assert created.status_code == 201, created.text
    theme = created.json()
    assert theme["name"] == "Tech & IA"
    assert theme["slug"] == "tech-ia"
    assert theme["is_public"] is False
    assert theme["topic_count"] == 2
    assert [(t["id"], t["position"], t["max_cards"]) for t in theme["topics"]] == [
        (first["id"], 0, 5),
        (second["id"], 1, 5),
    ]
    assert theme["topics"][0]["source_count"] == 1
    assert theme["topics"][0]["is_public"] is True

    # Briefings remain intact and appear in the composed theme detail
    composed = client.get(f"/api/themes/{theme['id']}").json()
    assert [s["briefing"]["overview"] for s in composed["sections"]] == [
        "Édition IA",
        "Édition OSS",
    ]

    # Remaining standalone topics are renumbered cleanly
    standalone = [t for t in client.get("/api/topics").json() if t["theme_id"] is None]
    assert [(t["id"], t["position"]) for t in standalone] == [(remaining["id"], 0)]

    # Validation errors: same topic, non-standalone topic, unknown topic
    assert (
        client.post(
            "/api/themes/from-topics",
            json={
                "name": "Doublon",
                "target_topic_id": remaining["id"],
                "moved_topic_id": remaining["id"],
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/themes/from-topics",
            json={
                "name": "Déjà groupé",
                "target_topic_id": first["id"],
                "moved_topic_id": remaining["id"],
            },
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/themes/from-topics",
            json={
                "name": "Inconnu",
                "target_topic_id": 9999,
                "moved_topic_id": remaining["id"],
            },
        ).status_code
        == 404
    )


def test_delete_theme_detaches_subtopics_by_default(
    client: TestClient, db_session: Session
) -> None:
    theme = _create_theme(client, "Sport")
    sub = _create_topic(client, "Football", theme_id=theme["id"])
    client.post(f"/api/topics/{sub['id']}/sources", json={"url": "https://example.com/foot.xml"})
    _seed_briefing(db_session, sub["id"], overview="Édition foot")

    assert client.delete(f"/api/themes/{theme['id']}").status_code == 204
    assert client.get(f"/api/themes/{theme['id']}").status_code == 404

    kept = client.get(f"/api/topics/{sub['id']}")
    assert kept.status_code == 200
    assert kept.json()["theme_id"] is None
    assert kept.json()["source_count"] == 1
    assert client.get(f"/api/topics/{sub['id']}/briefing").json()["overview"] == "Édition foot"


def test_delete_theme_with_subtopics_cascades_but_keeps_shared_sources(
    client: TestClient, db_session: Session
) -> None:
    theme = _create_theme(client, "Culture")
    sub = _create_topic(client, "Cinéma", theme_id=theme["id"])
    other = _create_topic(client, "Autre sujet")
    shared_url = "https://example.com/shared.xml"
    exclusive_url = "https://example.com/cinema-only.xml"
    client.post(f"/api/topics/{sub['id']}/sources", json={"url": shared_url})
    client.post(f"/api/topics/{sub['id']}/sources", json={"url": exclusive_url})
    client.post(f"/api/topics/{other['id']}/sources", json={"url": shared_url})
    _seed_briefing(db_session, sub["id"], overview="Édition cinéma")

    response = client.delete(f"/api/themes/{theme['id']}?delete_subtopics=true")
    assert response.status_code == 204

    assert client.get(f"/api/topics/{sub['id']}").status_code == 404
    assert db_session.exec(select(Briefing).where(Briefing.topic_id == sub["id"])).all() == []
    assert db_session.exec(select(Theme)).all() == []
    remaining_sources = db_session.exec(select(Source)).all()
    assert [src.url for src in remaining_sources] == [shared_url]
    links = db_session.exec(select(TopicSource)).all()
    assert [link.topic_id for link in links] == [other["id"]]


def test_get_theme_composes_sections_with_latest_briefings(
    client: TestClient, db_session: Session
) -> None:
    theme = _create_theme(client, "Actualité politique")
    national = _create_topic(client, "Nationale", theme_id=theme["id"])
    international = _create_topic(client, "Internationale", theme_id=theme["id"])
    empty = _create_topic(client, "Institutions", theme_id=theme["id"])
    _create_topic(client, "Hors thème")
    client.post(
        f"/api/topics/{national['id']}/sources", json={"url": "https://example.com/fr.xml"}
    )

    base = datetime(2026, 12, 20, 8, 0, tzinfo=UTC)
    _seed_briefing(db_session, national["id"], overview="Ancienne nationale", created_at=base)
    _seed_briefing(
        db_session,
        national["id"],
        overview="Nationale fraîche",
        reading_time_min=2,
        created_at=base + timedelta(hours=1),
    )
    _seed_briefing(db_session, international["id"], overview="Monde", reading_time_min=3)

    response = client.get(f"/api/themes/{theme['id']}")
    assert response.status_code == 200
    data = response.json()
    assert data["name"] == "Actualité politique"
    assert [section["topic"]["name"] for section in data["sections"]] == [
        "Nationale",
        "Internationale",
        "Institutions",
    ]
    first, second, third = data["sections"]
    assert first["briefing"]["overview"] == "Nationale fraîche"
    assert first["topic"]["source_count"] == 1
    assert first["topic"]["sources"][0]["url"] == "https://example.com/fr.xml"
    assert first["topic"]["max_cards"] == 3
    assert second["briefing"]["overview"] == "Monde"
    assert third["briefing"] is None
    assert third["topic"]["id"] == empty["id"]
    assert data["total_reading_time_min"] == 5


# ---------------------------------------------------------------------------
# Public sharing & cloning
# ---------------------------------------------------------------------------


def test_public_theme_exposes_only_public_subtopics_and_sources(
    client: TestClient, db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    _forbid_network_and_llm(monkeypatch)

    private_theme = _create_theme(client, "Privé")
    assert client.get(f"/api/public/themes/{private_theme['slug']}").status_code == 404

    theme = _create_theme(client, "Actualité politique", is_public=True)
    public_sub = _create_topic(client, "Nationale", theme_id=theme["id"], is_public=True)
    private_sub = _create_topic(client, "Notes internes", theme_id=theme["id"])
    client.post(
        f"/api/topics/{public_sub['id']}/sources",
        json={"url": "https://example.com/public.xml"},
    )
    client.post(
        f"/api/topics/{public_sub['id']}/sources",
        json={"url": "https://example.com/secret.xml", "is_private": True},
    )
    client.post(
        f"/api/topics/{private_sub['id']}/sources",
        json={"url": "https://example.com/internal.xml"},
    )
    _seed_briefing(db_session, public_sub["id"], overview="Édition publique", reading_time_min=2)
    _seed_briefing(db_session, private_sub["id"], overview="Édition privée", reading_time_min=3)

    response = client.get(f"/api/public/themes/{theme['slug']}")
    assert response.status_code == 200
    data = response.json()
    assert data["name"] == "Actualité politique"
    assert [section["name"] for section in data["sections"]] == ["Nationale"]
    section = data["sections"][0]
    assert section["max_cards"] == 3
    assert [src["url"] for src in section["sources"]] == ["https://example.com/public.xml"]
    assert "is_private" not in section["sources"][0]
    assert section["briefing"]["overview"] == "Édition publique"
    assert data["total_reading_time_min"] == 2

    # Unpublishing the theme hides both the theme and its subtopics from /api/public/*
    client.patch(f"/api/themes/{theme['id']}", json={"is_public": False})
    assert client.get(f"/api/public/themes/{theme['slug']}").status_code == 404
    assert client.get(f"/api/public/{public_sub['slug']}").status_code == 404
    assert client.post(f"/api/public/{public_sub['slug']}/clone").status_code == 404


def test_theme_visibility_can_cascade_to_subtopics(client: TestClient) -> None:
    theme = _create_theme(client, "Sciences")
    a = _create_topic(client, "Espace", theme_id=theme["id"])
    b = _create_topic(client, "Climat", theme_id=theme["id"])
    outsider = _create_topic(client, "Hors thème")

    published = client.patch(
        f"/api/themes/{theme['id']}",
        json={"is_public": True, "apply_visibility_to_subtopics": True},
    )
    assert published.status_code == 200
    assert published.json()["is_public"] is True
    assert all(topic["is_public"] for topic in published.json()["topics"])
    assert client.get(f"/api/topics/{a['id']}").json()["is_public"] is True
    assert client.get(f"/api/topics/{b['id']}").json()["is_public"] is True
    assert client.get(f"/api/topics/{outsider['id']}").json()["is_public"] is False

    # Without the flag, subtopic visibility is left untouched
    renamed = client.patch(f"/api/themes/{theme['id']}", json={"is_public": False})
    assert renamed.json()["is_public"] is False
    assert all(topic["is_public"] for topic in renamed.json()["topics"])


def test_clone_public_theme_copies_public_subtopics_without_briefings(
    client: TestClient, db_session: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    _forbid_network_and_llm(monkeypatch)

    theme = _create_theme(client, "Actualité politique", is_public=True)
    national = _create_topic(client, "Nationale", theme_id=theme["id"], is_public=True)
    international = _create_topic(
        client, "Internationale", theme_id=theme["id"], is_public=True, max_cards=5
    )
    hidden = _create_topic(client, "Brouillon", theme_id=theme["id"])
    client.put(
        "/api/topics/reorder",
        json={
            "theme_id": theme["id"],
            "topic_ids": [international["id"], hidden["id"], national["id"]],
        },
    )
    client.post(
        f"/api/topics/{national['id']}/sources", json={"url": "https://example.com/fr.xml"}
    )
    client.post(
        f"/api/topics/{national['id']}/sources",
        json={"url": "https://example.com/private.xml", "is_private": True},
    )
    client.post(
        f"/api/topics/{international['id']}/sources",
        json={"url": "https://example.com/world.xml"},
    )
    _seed_briefing(db_session, national["id"], overview="Édition source")

    response = client.post(f"/api/public/themes/{theme['slug']}/clone")
    assert response.status_code == 201
    cloned = response.json()
    assert cloned["id"] != theme["id"]
    assert cloned["name"] == "Actualité politique (copie)"
    assert cloned["slug"] == "actualite-politique-copie"
    assert cloned["is_public"] is False
    assert [topic["name"] for topic in cloned["topics"]] == ["Internationale", "Nationale"]
    assert all(topic["is_public"] is False for topic in cloned["topics"])
    assert all(topic["theme_id"] == cloned["id"] for topic in cloned["topics"])
    cloned_international, cloned_national = cloned["topics"]
    assert cloned_international["max_cards"] == 5
    assert cloned_national["max_cards"] == 3
    assert cloned_national["source_count"] == 1
    assert cloned_international["source_count"] == 1
    assert cloned_national["slug"] != national["slug"]

    # Briefings are never cloned; private sources are never copied
    assert client.get(f"/api/topics/{cloned_national['id']}/briefing").status_code == 204
    cloned_links = db_session.exec(
        select(TopicSource).where(TopicSource.topic_id == cloned_national["id"])
    ).all()
    assert len(cloned_links) == 1
    assert cloned_links[0].is_private is False

    # Second clone with custom name + collision handling
    custom = client.post(
        f"/api/public/themes/{theme['slug']}/clone", json={"name": "Ma politique"}
    )
    assert custom.status_code == 201
    assert custom.json()["name"] == "Ma politique"
    again = client.post(f"/api/public/themes/{theme['slug']}/clone")
    assert again.json()["name"] == "Actualité politique (copie 2)"

    # Private theme cannot be cloned
    private_theme = _create_theme(client, "Secret")
    assert client.post(f"/api/public/themes/{private_theme['slug']}/clone").status_code == 404


def test_clone_public_topic_preserves_card_cap_and_stays_standalone(
    client: TestClient, db_session: Session
) -> None:
    private_theme = _create_theme(client, "Brouillon privé", is_public=False)
    blocked_sub = _create_topic(
        client, "Confidentiel", theme_id=private_theme["id"], is_public=True
    )
    assert client.get(f"/api/public/{blocked_sub['slug']}").status_code == 404
    assert client.post(f"/api/public/{blocked_sub['slug']}/clone").status_code == 404

    theme = _create_theme(client, "Tech", is_public=True)
    sub = _create_topic(client, "IA", theme_id=theme["id"], is_public=True)
    assert sub["max_cards"] == 3

    cloned = client.post(f"/api/public/{sub['slug']}/clone")
    assert cloned.status_code == 201
    payload = cloned.json()
    assert payload["theme_id"] is None
    assert payload["max_cards"] == 3
    row = db_session.get(Topic, payload["id"])
    assert row is not None and row.theme_id is None


def test_theme_slug_fallback_reserved_topic_slugs_and_delete_lock_guard(
    client: TestClient, test_engine: Any
) -> None:
    from app.routers import briefings as briefings_router
    from app.routers import topics as topics_router

    emoji_theme = _create_theme(client, "🗞️")
    assert emoji_theme["slug"] == "theme"

    reserved_topic = _create_topic(client, "Thème")
    assert reserved_topic["slug"] == "theme-2"

    sub = _create_topic(client, "Édition live", theme_id=emoji_theme["id"])
    lock = topics_router.get_topic_refresh_lock(sub["id"])

    async def _exercise_locked_deletes() -> None:
        async with lock:
            assert client.delete(f"/api/topics/{sub['id']}").status_code == 409
            assert (
                client.delete(f"/api/themes/{emoji_theme['id']}?delete_subtopics=true").status_code
                == 409
            )

    asyncio.run(_exercise_locked_deletes())

    # Detaching subtopics when deleting a theme remains allowed, and persisting a briefing
    # for a deleted topic returns None cleanly instead of raising a ForeignKey IntegrityError.
    assert client.delete(f"/api/topics/{sub['id']}").status_code == 204
    saved = briefings_router._persist_briefing_and_sources(
        test_engine,
        sub["id"],
        BriefingOutput(overview="Orphelin", reading_time_min=1, cards=[_card("X")]),
        [],
    )
    assert saved is None


# ---------------------------------------------------------------------------
# Card cap enforcement in the summarizer and SSE refresh
# ---------------------------------------------------------------------------


def test_build_briefing_output_model_caps_cards() -> None:
    assert build_briefing_output_model(5) is BriefingOutput
    assert build_briefing_output_model(3) is build_briefing_output_model(3)
    capped = build_briefing_output_model(3)
    assert issubclass(capped, BriefingOutput)

    capped(overview="Ok", reading_time_min=1, cards=[_card("A")] * 3)
    with pytest.raises(ValidationError):
        capped(overview="Trop", reading_time_min=1, cards=[_card("A")] * 4)
    with pytest.raises(ValueError):
        build_briefing_output_model(0)


class _FakeAsyncModels:
    def __init__(self, payloads: list[str]) -> None:
        self._payloads = payloads
        self.calls: list[dict[str, Any]] = []

    async def generate_content(self, *, model: str, contents: str, config: Any) -> Any:
        self.calls.append({"model": model, "contents": contents, "config": config})
        index = min(len(self.calls) - 1, len(self._payloads) - 1)
        return SimpleNamespace(text=self._payloads[index])


class _FakeClient:
    def __init__(self, payloads: list[str]) -> None:
        self.models = _FakeAsyncModels(payloads)
        self.aio = SimpleNamespace(models=self.models)


def _item(url: str) -> fetcher.FetchedItem:
    return fetcher.FetchedItem(
        url=url,
        title=f"Article {url}",
        content="Contenu détaillé.",
        published_at=datetime.now(UTC) - timedelta(hours=1),
        source_type="rss",
        is_paywall=False,
        external_id=url,
    )


def _llm_card(title: str, source_id: int = 1) -> LLMBriefingCard:
    return LLMBriefingCard(
        title=title,
        bullets=["Point factuel 1.", "Point factuel 2."],
        deep_dive="Développement détaillé.",
        sources=[BriefingSourcePick(source_id=source_id, title="Source officielle")],
    )


def _output_json(count: int) -> str:
    return LLMBriefingOutput(
        overview="Résumé.",
        reading_time_min=2,
        cards=[_llm_card(f"Carte {idx}", source_id=idx + 1) for idx in range(count)],
    ).model_dump_json()


def test_summarizer_enforces_max_cards_in_schema_prompt_and_validation() -> None:
    urls = [f"https://example.com/news/{idx}" for idx in range(4)]
    items = [_item(url) for url in urls]

    ok_client = _FakeClient([_output_json(3)])
    result = asyncio.run(
        summarizer.summarize_items("Nationale", items, client=ok_client, max_cards=3)
    )
    assert result is not None
    assert type(result) is BriefingOutput
    assert len(result.cards) == 3
    config = ok_client.models.calls[0]["config"]
    assert config.response_schema is build_llm_briefing_output_model(3)
    assert "1 à 3 cartes maximum" in config.system_instruction
    assert "Mode concis" in config.system_instruction

    too_many_client = _FakeClient([_output_json(4)])
    with pytest.raises(summarizer.SummarizerOutputError):
        asyncio.run(
            summarizer.summarize_items("Nationale", items, client=too_many_client, max_cards=3)
        )
    assert len(too_many_client.models.calls) == 2  # one bounded retry

    default_client = _FakeClient([_output_json(4)])
    default_result = asyncio.run(summarizer.summarize_items("Tech", items, client=default_client))
    assert default_result is not None and len(default_result.cards) == 4
    default_config = default_client.models.calls[0]["config"]
    assert default_config.response_schema is LLMBriefingOutput
    assert default_config.system_instruction == summarizer.SYSTEM_INSTRUCTION
    assert "1 à 5 cartes maximum" in summarizer.SYSTEM_INSTRUCTION
    assert "Mode concis" not in summarizer.SYSTEM_INSTRUCTION


def test_sse_refresh_passes_topic_max_cards_to_summarizer(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    theme = _create_theme(client, "Actualité politique")
    topic = _create_topic(client, "Nationale", theme_id=theme["id"])
    client.post(f"/api/topics/{topic['id']}/sources", json={"url": "https://example.com/fr.xml"})

    async def _fake_fetch(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            items=[_item("https://example.com/news/1")],
        )

    captured: dict[str, Any] = {}

    async def _fake_summarize(topic_name: str, items: Any, **kwargs: Any) -> BriefingOutput:
        captured["topic_name"] = topic_name
        captured.update(kwargs)
        return BriefingOutput(
            overview="Synthèse.",
            reading_time_min=1,
            cards=[_card("Carte", url="https://example.com/news/1")],
        )

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch)
    monkeypatch.setattr(summarizer, "summarize_items", _fake_summarize)

    response = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert response.status_code == 200
    assert "event: done" in response.text
    assert captured["topic_name"] == "Nationale"
    assert captured["max_cards"] == 3
