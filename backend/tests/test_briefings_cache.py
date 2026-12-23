"""Tests for SWR cached briefing reads, history pagination, and public slug routes."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlmodel import Session, select

from app.models import Briefing, Source, TopicSource
from app.schemas import BriefingCard, BriefingOutput, SourceRef
from app.services import fetcher, summarizer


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


def test_clone_public_topic_copies_only_public_sources_and_no_briefings(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def _forbid_call(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("Public clone must never trigger network fetch or LLM calls")

    monkeypatch.setattr(fetcher, "fetch_source", _forbid_call)
    monkeypatch.setattr(summarizer, "summarize_items", _forbid_call)

    public_topic = client.post("/api/topics", json={"name": "Veille IA", "is_public": True}).json()
    client.post(
        f"/api/topics/{public_topic['id']}/sources",
        json={"url": "https://example.com/public-rss.xml", "title": "Flux public"},
    )
    client.post(
        f"/api/topics/{public_topic['id']}/sources",
        json={"url": "https://github.com/fastapi/fastapi", "is_private": False},
    )
    client.post(
        f"/api/topics/{public_topic['id']}/sources",
        json={"url": "https://example.com/private-notes.xml", "is_private": True},
    )
    db_session.add(
        Briefing(
            topic_id=public_topic["id"],
            overview="Synthèse privée potentielle",
            cards_json=_make_cards_json("Carte"),
            reading_time_min=2,
        )
    )
    db_session.commit()

    response = client.post(f"/api/public/{public_topic['slug']}/clone")
    assert response.status_code == 201
    cloned = response.json()

    assert cloned["id"] != public_topic["id"]
    assert cloned["name"] == "Veille IA (copie)"
    assert cloned["slug"] == "veille-ia-copie"
    assert cloned["is_public"] is False
    assert cloned["source_count"] == 2

    cloned_urls = {src["url"] for src in cloned["sources"]}
    assert cloned_urls == {
        "https://example.com/public-rss.xml",
        "https://github.com/fastapi/fastapi/releases.atom",
    }
    assert all(src["is_private"] is False for src in cloned["sources"])
    assert "https://example.com/private-notes.xml" not in cloned_urls

    # Shared Source rows are reused (3 total: 2 public + 1 private), not duplicated
    assert len(db_session.exec(select(Source)).all()) == 3
    cloned_links = db_session.exec(
        select(TopicSource).where(TopicSource.topic_id == cloned["id"])
    ).all()
    assert len(cloned_links) == 2
    assert all(link.is_private is False for link in cloned_links)

    # Briefings are not cloned
    assert client.get(f"/api/topics/{cloned['id']}/briefing").status_code == 204


def test_clone_public_topic_handles_name_and_slug_collisions(client: TestClient) -> None:
    public_topic = client.post("/api/topics", json={"name": "Python", "is_public": True}).json()

    clone1 = client.post(f"/api/public/{public_topic['slug']}/clone")
    assert clone1.status_code == 201
    assert clone1.json()["name"] == "Python (copie)"
    assert clone1.json()["slug"] == "python-copie"

    clone2 = client.post(f"/api/public/{public_topic['slug']}/clone")
    assert clone2.status_code == 201
    assert clone2.json()["name"] == "Python (copie 2)"
    assert clone2.json()["slug"] == "python-copie-2"

    # Making the first clone public and cloning it should not produce "(copie) (copie)"
    client.patch(f"/api/topics/{clone1.json()['id']}", json={"is_public": True})
    clone_of_clone = client.post(f"/api/public/{clone1.json()['slug']}/clone")
    assert clone_of_clone.status_code == 201
    assert clone_of_clone.json()["name"] == "Python (copie 3)"
    assert clone_of_clone.json()["slug"] == "python-copie-3"

    # Custom name colliding on slug only (different name, same slugified value)
    client.post("/api/topics", json={"name": "Ma veille !"})
    custom = client.post(
        f"/api/public/{public_topic['slug']}/clone",
        json={"name": "Ma veille"},
    )
    assert custom.status_code == 201
    assert custom.json()["name"] == "Ma veille"
    assert custom.json()["slug"] == "ma-veille-2"

    # Long name (120 chars) must stay within column bounds when suffixed
    long_name = "A" * 120
    long_public = client.post("/api/topics", json={"name": long_name, "is_public": True}).json()
    long_clone = client.post(f"/api/public/{long_public['slug']}/clone")
    assert long_clone.status_code == 201
    assert len(long_clone.json()["name"]) <= 120
    assert long_clone.json()["name"].endswith(" (copie)")
    assert len(long_clone.json()["slug"]) <= 140


def test_clone_public_topic_404_and_validation(client: TestClient) -> None:
    assert client.post("/api/public/inconnu/clone").status_code == 404

    private_topic = client.post("/api/topics", json={"name": "Secret", "is_public": False}).json()
    assert client.post(f"/api/public/{private_topic['slug']}/clone").status_code == 404

    # Public topic with only private sources clones cleanly with 0 sources
    only_private = client.post(
        "/api/topics",
        json={"name": "Notes", "is_public": True},
    ).json()
    client.post(
        f"/api/topics/{only_private['id']}/sources",
        json={"url": "https://example.com/only-private.xml", "is_private": True},
    )
    cloned_empty = client.post(f"/api/public/{only_private['slug']}/clone")
    assert cloned_empty.status_code == 201
    assert cloned_empty.json()["source_count"] == 0
    assert cloned_empty.json()["sources"] == []

    # Blank custom name rejected with 422
    invalid = client.post(
        f"/api/public/{only_private['slug']}/clone",
        json={"name": "   "},
    )
    assert invalid.status_code == 422


def test_shared_and_cloned_source_cache_headers_are_isolated_per_topic(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shared_url = "https://shared.example.com/feed.xml"
    topic_a = client.post("/api/topics", json={"name": "Sujet A", "is_public": True}).json()
    topic_b = client.post("/api/topics", json={"name": "Sujet B"}).json()

    src_a = client.post(f"/api/topics/{topic_a['id']}/sources", json={"url": shared_url}).json()
    src_b = client.post(f"/api/topics/{topic_b['id']}/sources", json={"url": shared_url}).json()
    assert src_a["id"] == src_b["id"]

    cloned = client.post(f"/api/public/{topic_a['slug']}/clone").json()

    seen_etags_by_call: list[str | None] = []
    item = fetcher.FetchedItem(
        url="https://shared.example.com/posts/1",
        title="Article partagé",
        content="Contenu complet.",
        published_at=datetime.now(UTC) - timedelta(hours=1),
        source_type="rss",
        is_paywall=False,
    )

    async def _conditional_fetch(
        target: fetcher.SourceTarget,
        **_kwargs: object,
    ) -> fetcher.FetchResult:
        seen_etags_by_call.append(target.etag)
        if target.etag == '"etag-shared-1"':
            return fetcher.FetchResult(
                source_url=target.url,
                source_type="rss",
                status="not_modified",
                etag='"etag-shared-1"',
            )
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            etag='"etag-shared-1"',
            last_modified="Wed, 23 Dec 2026 08:00:00 GMT",
            items=[item],
        )

    async def _fake_summarize(topic_name: str, *_args: object, **_kwargs: object) -> BriefingOutput:
        return BriefingOutput(
            overview=f"Édition {topic_name}",
            reading_time_min=1,
            cards=[
                BriefingCard(
                    title=f"Actu {topic_name}",
                    bullets=["Fait 1", "Fait 2"],
                    deep_dive="Détail.",
                    sources=[
                        SourceRef(
                            title="Shared",
                            url=item.url,
                            is_paywalled=False,
                            type="rss",
                        )
                    ],
                )
            ],
        )

    monkeypatch.setattr(fetcher, "fetch_source", _conditional_fetch)
    monkeypatch.setattr(summarizer, "summarize_items", _fake_summarize)

    # 1. Refresh Topic A -> sends etag=None, persists etag only for Topic A
    r_a1 = client.post(f"/api/topics/{topic_a['id']}/briefing/refresh")
    assert r_a1.status_code == 200
    assert client.get(f"/api/topics/{topic_a['id']}/briefing").status_code == 200

    # 2. Refresh Topic A again -> sends etag='"etag-shared-1"' and gets 304
    r_a2 = client.post(f"/api/topics/{topic_a['id']}/briefing/refresh")
    assert '"reason": "not_modified"' in r_a2.text

    # 3. Refresh Topic B (sharing same Source) -> sends etag=None and generates its own briefing!
    r_b = client.post(f"/api/topics/{topic_b['id']}/briefing/refresh")
    assert r_b.status_code == 200
    assert client.get(f"/api/topics/{topic_b['id']}/briefing").json()["overview"] == (
        "Édition Sujet B"
    )

    # 4. Refresh cloned topic -> also sends etag=None and generates its own briefing!
    r_clone = client.post(f"/api/topics/{cloned['id']}/briefing/refresh")
    assert r_clone.status_code == 200
    assert client.get(f"/api/topics/{cloned['id']}/briefing").json()["overview"] == (
        f"Édition {cloned['name']}"
    )

    assert seen_etags_by_call == [None, '"etag-shared-1"', None, None]

    # Verify API source read reflects each topic's own TopicSource cache metadata
    db_session.expire_all()
    for tid in (topic_a["id"], topic_b["id"], cloned["id"]):
        link = db_session.get(TopicSource, (tid, src_a["id"]))
        assert link is not None
        assert link.etag == '"etag-shared-1"'
        assert link.last_fetched_at is not None


def test_briefing_persistence_enforces_30_edition_retention_per_topic(
    client: TestClient,
    db_session: Session,
    test_engine: object,
) -> None:
    from sqlalchemy.engine import Engine

    from app.routers import briefings as briefings_router

    assert isinstance(test_engine, Engine)
    assert briefings_router.MAX_BRIEFINGS_PER_TOPIC == 30

    topic_a = client.post("/api/topics", json={"name": "Rétention A"}).json()
    topic_b = client.post("/api/topics", json={"name": "Rétention B"}).json()

    base = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)
    for idx in range(31):
        db_session.add(
            Briefing(
                topic_id=topic_a["id"],
                overview=f"Édition A-{idx}",
                cards_json=_make_cards_json(f"Carte A-{idx}"),
                reading_time_min=1,
                created_at=base + timedelta(hours=idx),
            )
        )
    db_session.add(
        Briefing(
            topic_id=topic_b["id"],
            overview="Édition B intacte",
            cards_json=_make_cards_json("Carte B"),
            reading_time_min=1,
            created_at=base,
        )
    )
    db_session.commit()

    # Persisting one more briefing (32nd) prunes the 2 oldest (A-0 and A-1) to keep 30
    saved = briefings_router._persist_briefing_and_sources(
        test_engine,
        topic_a["id"],
        BriefingOutput(
            overview="Édition A-31 (dernière)",
            reading_time_min=2,
            cards=[
                BriefingCard(
                    title="Dernière carte",
                    bullets=["Fait 1", "Fait 2"],
                    deep_dive="Détail.",
                    sources=[SourceRef(title="S", url="https://example.com/latest")],
                )
            ],
        ),
        [],
    )
    assert saved is not None

    history_a = client.get(f"/api/topics/{topic_a['id']}/briefings?limit=50").json()
    assert history_a["total"] == 30
    overviews_a = [item["overview"] for item in history_a["items"]]
    assert overviews_a[0] == "Édition A-31 (dernière)"
    assert overviews_a[-1] == "Édition A-2"
    assert "Édition A-0" not in overviews_a
    assert "Édition A-1" not in overviews_a

    # Other topic's briefings remain untouched
    history_b = client.get(f"/api/topics/{topic_b['id']}/briefings").json()
    assert history_b["total"] == 1
    assert history_b["items"][0]["overview"] == "Édition B intacte"
