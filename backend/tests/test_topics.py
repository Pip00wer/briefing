"""Tests for topics CRUD, slug uniqueness, source sharing, and GitHub URL normalization."""

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.models import Briefing, Source, TopicSource
from app.utils import build_google_news_rss_url, normalize_article_url, normalize_source_url


@pytest.mark.parametrize(
    ("raw_url", "expected_url", "expected_type"),
    [
        (
            "https://github.com/fastapi/fastapi",
            "https://github.com/fastapi/fastapi/releases.atom",
            "github_release",
        ),
        (
            "https://github.com/tiangolo/sqlmodel/",
            "https://github.com/tiangolo/sqlmodel/releases.atom",
            "github_release",
        ),
        (
            "https://github.com/astral-sh/uv.git",
            "https://github.com/astral-sh/uv/releases.atom",
            "github_release",
        ),
        (
            "https://github.com/pydantic/pydantic/releases",
            "https://github.com/pydantic/pydantic/releases.atom",
            "github_release",
        ),
        (
            "https://example.com/feed.xml",
            "https://example.com/feed.xml",
            "rss",
        ),
    ],
)
def test_normalize_source_url(raw_url: str, expected_url: str, expected_type: str) -> None:
    assert normalize_source_url(raw_url) == (expected_url, expected_type)


@pytest.mark.parametrize(
    ("raw_url", "expected_url"),
    [
        (
            "https://example.com/news/story?utm_source=rss&utm_medium=feed&fbclid=IwAR123",
            "https://example.com/news/story",
        ),
        (
            "HTTPS://Example.COM:443/article?id=42&UTM_CAMPAIGN=spring&gclid=abc#comments",
            "https://example.com/article?id=42",
        ),
        (
            "http://example.com:80/post?lang=fr&mc_cid=1&mc_eid=2&igshid=xyz",
            "http://example.com/post?lang=fr",
        ),
        (
            "https://example.com:8443/post?ref_src=twsrc&keep=yes",
            "https://example.com:8443/post?keep=yes",
        ),
        (
            "https://news.google.com/rss/articles/CBMiTestWrapper123?oc=5",
            "https://news.google.com/rss/articles/CBMiTestWrapper123?oc=5",
        ),
        (
            "https://WWW.Example.com/news/story/?utm_source=rss#top",
            "https://example.com/news/story",
        ),
        (
            "https://www.lemonde.fr/tech/article///",
            "https://lemonde.fr/tech/article",
        ),
        (
            "https://www.example.com/",
            "https://example.com/",
        ),
        (
            "https://www.com/path/",
            "https://www.com/path",
        ),
    ],
)
def test_normalize_article_url(raw_url: str, expected_url: str) -> None:
    assert normalize_article_url(raw_url) == expected_url


def test_normalize_article_url_non_canonical_preserves_www_and_trailing_slash() -> None:
    assert (
        normalize_article_url(
            "HTTPS://WWW.Example.com:443/news/story/?utm_source=rss&id=7#section",
            canonical=False,
        )
        == "https://www.example.com/news/story/?id=7"
    )


def test_topics_crud_and_unique_slugs(client: TestClient) -> None:
    first = client.post("/api/topics", json={"name": "Tech & IA"})
    assert first.status_code == 201
    t1 = first.json()
    assert t1["slug"] == "tech-ia"
    assert t1["is_public"] is False
    assert t1["source_count"] == 0

    second = client.post("/api/topics", json={"name": "Tech & IA", "is_public": True})
    assert second.status_code == 201
    t2 = second.json()
    assert t2["slug"] == "tech-ia-2"
    assert t2["is_public"] is True

    listing = client.get("/api/topics")
    assert listing.status_code == 200
    assert len(listing.json()) == 2

    updated = client.patch(f"/api/topics/{t1['id']}", json={"name": "Veille Python"})
    assert updated.status_code == 200
    assert updated.json()["slug"] == "veille-python"

    deleted = client.delete(f"/api/topics/{t2['id']}")
    assert deleted.status_code == 204
    assert client.get(f"/api/topics/{t2['id']}").status_code == 404


def test_shared_source_reuse_and_safe_cascade(client: TestClient, db_session: Session) -> None:
    t1 = client.post("/api/topics", json={"name": "Python"}).json()
    t2 = client.post("/api/topics", json={"name": "Backend"}).json()

    s1 = client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://github.com/fastapi/fastapi", "title": "FastAPI"},
    )
    assert s1.status_code == 201
    src1 = s1.json()
    assert src1["url"] == "https://github.com/fastapi/fastapi/releases.atom"
    assert src1["type"] == "github_release"

    # Duplicate attachment on same topic -> 409 Conflict
    dup = client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://github.com/fastapi/fastapi/releases.atom"},
    )
    assert dup.status_code == 409

    # Same URL on another topic -> reuses the exact same Source row (shared cache)
    s2 = client.post(
        f"/api/topics/{t2['id']}/sources",
        json={"url": "https://github.com/fastapi/fastapi", "is_private": True},
    )
    assert s2.status_code == 201
    src2 = s2.json()
    assert src2["id"] == src1["id"]
    assert src2["is_private"] is True

    # Add a briefing to topic 1 to confirm cascade delete removes it
    db_session.add(
        Briefing(
            topic_id=t1["id"],
            overview="Synthèse test",
            cards_json="[]",
            reading_time_min=1,
        )
    )
    db_session.commit()

    # Delete topic 1 -> cascades its link & briefing, keeps shared source and topic 2's link
    assert client.delete(f"/api/topics/{t1['id']}").status_code == 204
    assert db_session.exec(select(Source)).all() != []
    assert len(db_session.exec(select(Source)).all()) == 1
    remaining_links = db_session.exec(select(TopicSource)).all()
    assert len(remaining_links) == 1
    assert remaining_links[0].topic_id == t2["id"]
    assert db_session.exec(select(Briefing).where(Briefing.topic_id == t1["id"])).all() == []


def test_attach_source_rejects_non_http_urls(client: TestClient) -> None:
    topic = client.post("/api/topics", json={"name": "Security"}).json()
    for bad_url in ["ftp://example.com/feed.xml", "file:///etc/passwd", "not-a-url"]:
        response = client.post(f"/api/topics/{topic['id']}/sources", json={"url": bad_url})
        assert response.status_code == 422


@pytest.mark.parametrize(
    ("query", "lang", "expected_url"),
    [
        (
            "émulation GTA VI",
            "fr",
            "https://news.google.com/rss/search?q=%C3%A9mulation+GTA+VI&hl=fr&gl=FR&ceid=FR:fr",
        ),
        (
            "  émulation GTA VI  ",
            "en",
            "https://news.google.com/rss/search?q=%C3%A9mulation+GTA+VI&hl=en-US&gl=US&ceid=US:en",
        ),
        (
            "AI & robotics",
            "en",
            "https://news.google.com/rss/search?q=AI+%26+robotics&hl=en-US&gl=US&ceid=US:en",
        ),
    ],
)
def test_build_google_news_rss_url(query: str, lang: str, expected_url: str) -> None:
    assert build_google_news_rss_url(query, lang=lang) == expected_url


def test_build_google_news_rss_url_validation() -> None:
    assert build_google_news_rss_url("Python") == (
        "https://news.google.com/rss/search?q=Python&hl=fr&gl=FR&ceid=FR:fr"
    )
    with pytest.raises(ValueError, match="blank"):
        build_google_news_rss_url("   ")
    with pytest.raises(ValueError, match="Unsupported language"):
        build_google_news_rss_url("Python", lang="de")


def test_attach_keyword_source_endpoint(client: TestClient) -> None:
    topic = client.post("/api/topics", json={"name": "Jeux vidéo"}).json()

    created = client.post(
        f"/api/topics/{topic['id']}/sources/keyword",
        json={"query": "émulation GTA VI", "lang": "fr"},
    )
    assert created.status_code == 201
    src = created.json()
    assert src["type"] == "rss"
    assert src["title"] == "émulation GTA VI"
    assert (
        src["url"]
        == "https://news.google.com/rss/search?q=%C3%A9mulation+GTA+VI&hl=fr&gl=FR&ceid=FR:fr"
    )

    # Duplicate keyword + lang on same topic -> 409 Conflict
    dup = client.post(
        f"/api/topics/{topic['id']}/sources/keyword",
        json={"query": "émulation GTA VI", "lang": "fr"},
    )
    assert dup.status_code == 409

    # English feed with custom label
    created_en = client.post(
        f"/api/topics/{topic['id']}/sources/keyword",
        json={"query": "GTA VI", "lang": "en", "label": "GTA VI (EN)", "is_private": True},
    )
    assert created_en.status_code == 201
    src_en = created_en.json()
    assert src_en["title"] == "GTA VI (EN)"
    assert src_en["is_private"] is True
    assert src_en["url"] == "https://news.google.com/rss/search?q=GTA+VI&hl=en-US&gl=US&ceid=US:en"

    # Blank query -> 422 Unprocessable Entity
    invalid = client.post(
        f"/api/topics/{topic['id']}/sources/keyword",
        json={"query": "   ", "lang": "fr"},
    )
    assert invalid.status_code == 422


def test_patch_topic_source_updates_title_and_privacy_without_detaching(
    client: TestClient,
    db_session: Session,
) -> None:
    topic = client.post("/api/topics", json={"name": "Veille", "is_public": True}).json()
    attached = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/feed.xml", "title": "Flux initial"},
    ).json()
    assert attached["is_private"] is False
    assert attached["last_error"] is None
    assert attached["last_error_at"] is None

    # Rename only -> keeps is_private intact
    renamed = client.patch(
        f"/api/topics/{topic['id']}/sources/{attached['id']}",
        json={"title": "  Flux renommé  "},
    )
    assert renamed.status_code == 200
    assert renamed.json()["id"] == attached["id"]
    assert renamed.json()["title"] == "Flux renommé"
    assert renamed.json()["is_private"] is False

    # Toggle is_private only -> keeps title intact and hides from public playlist
    made_private = client.patch(
        f"/api/topics/{topic['id']}/sources/{attached['id']}",
        json={"is_private": True},
    )
    assert made_private.status_code == 200
    assert made_private.json()["title"] == "Flux renommé"
    assert made_private.json()["is_private"] is True

    public_view = client.get(f"/api/public/{topic['slug']}")
    assert public_view.status_code == 200
    assert public_view.json()["sources"] == []

    # Blank title clears custom title back to None without detaching source
    cleared = client.patch(
        f"/api/topics/{topic['id']}/sources/{attached['id']}",
        json={"title": "   ", "is_private": False},
    )
    assert cleared.status_code == 200
    assert cleared.json()["title"] is None
    assert cleared.json()["is_private"] is False

    public_view_after = client.get(f"/api/public/{topic['slug']}")
    assert len(public_view_after.json()["sources"]) == 1

    # Source remains attached with same link
    links = db_session.exec(
        select(TopicSource).where(TopicSource.topic_id == topic["id"])
    ).all()
    assert len(links) == 1
    assert links[0].source_id == attached["id"]

    # Missing topic or source link -> 404
    assert (
        client.patch(
            f"/api/topics/9999/sources/{attached['id']}",
            json={"title": "X"},
        ).status_code
        == 404
    )
    assert (
        client.patch(
            f"/api/topics/{topic['id']}/sources/9999",
            json={"title": "X"},
        ).status_code
        == 404
    )


def test_orphan_sources_are_purged_on_detach_and_topic_delete(
    client: TestClient,
    db_session: Session,
) -> None:
    t1 = client.post("/api/topics", json={"name": "Sujet 1"}).json()
    t2 = client.post("/api/topics", json={"name": "Sujet 2"}).json()

    exclusive_1 = client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://example.com/only-t1.xml"},
    ).json()
    exclusive_2 = client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://example.com/only-t1-delete.xml"},
    ).json()
    shared = client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://example.com/shared.xml"},
    ).json()
    client.post(
        f"/api/topics/{t2['id']}/sources",
        json={"url": "https://example.com/shared.xml"},
    )

    # 1. Detach exclusive source -> Source row is purged immediately
    assert client.delete(f"/api/topics/{t1['id']}/sources/{exclusive_1['id']}").status_code == 204
    db_session.expire_all()
    assert db_session.get(Source, exclusive_1["id"]) is None

    # 2. Delete topic 1 -> purges exclusive_2, keeps shared (still linked to topic 2)
    assert client.delete(f"/api/topics/{t1['id']}").status_code == 204
    db_session.expire_all()
    assert db_session.get(Source, exclusive_2["id"]) is None
    assert db_session.get(Source, shared["id"]) is not None

    # 3. Detach shared from the last remaining topic -> Source row is now purged
    assert client.delete(f"/api/topics/{t2['id']}/sources/{shared['id']}").status_code == 204
    db_session.expire_all()
    assert db_session.get(Source, shared["id"]) is None
    assert db_session.exec(select(Source)).all() == []


def test_topic_editorial_focus_and_language_crud(client: TestClient) -> None:
    default_topic = client.post("/api/topics", json={"name": "Actu"}).json()
    assert default_topic["editorial_focus"] is None
    assert default_topic["language"] == "fr"

    custom_resp = client.post(
        "/api/topics",
        json={
            "name": "AI Research",
            "editorial_focus": "  Focus   technique & business,\nignorer les rumeurs  ",
            "language": "en",
        },
    )
    assert custom_resp.status_code == 201
    custom = custom_resp.json()
    assert custom["editorial_focus"] == "Focus technique & business, ignorer les rumeurs"
    assert custom["language"] == "en"

    # PATCH language alone preserves editorial_focus
    patched_lang = client.patch(f"/api/topics/{custom['id']}", json={"language": "fr"})
    assert patched_lang.status_code == 200
    assert patched_lang.json()["language"] == "fr"
    assert patched_lang.json()["editorial_focus"] == (
        "Focus technique & business, ignorer les rumeurs"
    )

    # PATCH editorial_focus with null clears it; blank string also clears it
    cleared = client.patch(f"/api/topics/{custom['id']}", json={"editorial_focus": None})
    assert cleared.status_code == 200
    assert cleared.json()["editorial_focus"] is None

    updated = client.patch(
        f"/api/topics/{custom['id']}",
        json={"editorial_focus": "Ignorer la tech grand public"},
    )
    assert updated.status_code == 200
    assert updated.json()["editorial_focus"] == "Ignorer la tech grand public"

    blank_cleared = client.patch(f"/api/topics/{custom['id']}", json={"editorial_focus": "   "})
    assert blank_cleared.status_code == 200
    assert blank_cleared.json()["editorial_focus"] is None

    # Invalid language or overlong editorial_focus -> 422
    assert (
        client.patch(f"/api/topics/{custom['id']}", json={"language": "de"}).status_code == 422
    )
    assert (
        client.patch(
            f"/api/topics/{custom['id']}",
            json={"editorial_focus": "x" * 301},
        ).status_code
        == 422
    )


def test_shared_with_topics_metadata_and_public_privacy(client: TestClient) -> None:
    theme = client.post("/api/themes", json={"name": "Presse"}).json()
    t1 = client.post(
        "/api/topics",
        json={
            "name": "Généraliste",
            "is_public": True,
            "editorial_focus": "Consigne privée",
        },
    ).json()
    t2 = client.post(
        "/api/topics",
        json={"name": "Tech & IA", "theme_id": theme["id"]},
    ).json()

    s1 = client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://example.com/shared-feed.xml", "title": "Le Monde"},
    )
    assert s1.status_code == 201
    assert s1.json()["shared_with_topics"] == []

    # Attaching same URL to second topic immediately reports the first topic
    s2 = client.post(
        f"/api/topics/{t2['id']}/sources",
        json={"url": "https://example.com/shared-feed.xml"},
    )
    assert s2.status_code == 201
    assert s2.json()["shared_with_topics"] == ["Généraliste"]

    # GET /topics/{id}, PATCH source, and GET /themes/{id} all expose shared_with_topics
    t1_detail = client.get(f"/api/topics/{t1['id']}").json()
    assert t1_detail["sources"][0]["shared_with_topics"] == ["Tech & IA"]

    patched = client.patch(
        f"/api/topics/{t1['id']}/sources/{s1.json()['id']}",
        json={"title": "Le Monde RSS"},
    )
    assert patched.status_code == 200
    assert patched.json()["shared_with_topics"] == ["Tech & IA"]

    theme_detail = client.get(f"/api/themes/{theme['id']}").json()
    assert theme_detail["sections"][0]["topic"]["sources"][0]["shared_with_topics"] == [
        "Généraliste"
    ]

    # Public endpoint must never expose shared_with_topics or editorial_focus
    public_view = client.get(f"/api/public/{t1['slug']}").json()
    assert "editorial_focus" not in public_view
    assert "shared_with_topics" not in public_view["sources"][0]

    # Detaching from t2 clears shared_with_topics on t1
    assert client.delete(f"/api/topics/{t2['id']}/sources/{s2.json()['id']}").status_code == 204
    t1_after = client.get(f"/api/topics/{t1['id']}").json()
    assert t1_after["sources"][0]["shared_with_topics"] == []
