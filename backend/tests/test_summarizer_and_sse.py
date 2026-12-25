"""Offline unit tests for services/summarizer.py and POST /api/topics/{id}/briefing/refresh."""

from __future__ import annotations

import json
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.models import Briefing, Source, TopicSource
from app.schemas import (
    BriefingCard,
    BriefingOutput,
    BriefingSourcePick,
    LLMBriefingCard,
    LLMBriefingOutput,
    SourceRef,
)
from app.services import fetcher, summarizer


def _parse_sse(raw_body: str) -> list[tuple[str, dict[str, Any]]]:
    """Parse raw text/event-stream body into (event_name, json_payload) pairs."""
    events: list[tuple[str, dict[str, Any]]] = []
    for block in raw_body.strip().split("\n\n"):
        if not block.strip():
            continue
        event_name = "message"
        data_lines: list[str] = []
        for line in block.splitlines():
            if line.startswith("event:"):
                event_name = line[len("event:") :].strip()
            elif line.startswith("data:"):
                data_lines.append(line[len("data:") :].strip())
        if data_lines:
            events.append((event_name, json.loads("\n".join(data_lines))))
    return events


class _FakeAsyncModels:
    def __init__(self, handler: Callable[..., Any]) -> None:
        self._handler = handler
        self.calls: list[dict[str, Any]] = []

    async def generate_content(
        self,
        *,
        model: str,
        contents: str,
        config: Any,
    ) -> Any:
        self.calls.append({"model": model, "contents": contents, "config": config})
        result = self._handler(
            model=model,
            contents=contents,
            config=config,
            call_no=len(self.calls),
        )
        if isinstance(result, Exception):
            raise result
        return result


class _FakeGenAIClient:
    def __init__(self, handler: Callable[..., Any]) -> None:
        self.models = _FakeAsyncModels(handler)
        self.aio = SimpleNamespace(models=self.models)


def _sample_item(
    url: str = "https://example.com/news/1",
    *,
    title: str = "Annonce majeure",
    content: str = "Contenu détaillé de l'article.",
    source_type: str = "rss",
    is_paywall: bool = False,
    published_at: datetime | None = ...,  # type: ignore[assignment]
) -> fetcher.FetchedItem:
    resolved_published = (
        datetime.now(UTC) - timedelta(hours=1) if published_at is ... else published_at
    )
    return fetcher.FetchedItem(
        url=url,
        title=title,
        content=content,
        published_at=resolved_published,
        source_type=source_type,  # type: ignore[arg-type]
        is_paywall=is_paywall,
        external_id=url,
    )


def _sample_llm_output_json(
    source_id: int = 1,
    *,
    title: str = "Carte synthétisée",
    source_title: str = "Article officiel",
) -> str:
    output = LLMBriefingOutput(
        overview="Résumé exécutif de l'édition.",
        reading_time_min=2,
        cards=[
            LLMBriefingCard(
                title=title,
                bullets=["Premier point factuel.", "Deuxième impact concret."],
                deep_dive="Développement affiché au clic sur le bouton +.",
                sources=[BriefingSourcePick(source_id=source_id, title=source_title)],
            )
        ],
    )
    return output.model_dump_json()


def _sample_output_json(
    url: str = "https://example.com/news/1",
    *,
    is_paywalled: bool = False,
    has_paywall: bool = False,
    source_type: str = "rss",
    title: str = "Carte synthétisée",
) -> str:
    output = BriefingOutput(
        overview="Résumé exécutif de l'édition.",
        reading_time_min=2,
        cards=[
            BriefingCard(
                title=title,
                bullets=["Premier point factuel.", "Deuxième impact concret."],
                deep_dive="Développement affiché au clic sur le bouton +.",
                sources=[
                    SourceRef(
                        title="Article officiel",
                        url=url,
                        is_paywalled=is_paywalled,
                        type=source_type,  # type: ignore[arg-type]
                    )
                ],
                has_paywall=has_paywall,
            )
        ],
    )
    return output.model_dump_json()


@pytest.fixture(autouse=True)
def _reset_client_cache() -> None:
    summarizer.clear_client_cache()


def test_summarizer_maps_is_paywall_and_truncates_content() -> None:
    long_content = "mot " * 600  # > 1200 chars
    paywalled_item = _sample_item(
        url="https://press.example.com/paywalled",
        title="Article abonnés",
        content=long_content,
        is_paywall=True,
    )
    prompt = summarizer.build_user_prompt("Veille Éco", [paywalled_item])
    assert '"is_paywalled": true' in prompt
    # Extracted JSON content length must stay bounded at MAX_ITEM_CHARS
    json_block = prompt.split("Sources :\n", 1)[1]
    parsed_sources = json.loads(json_block)
    assert len(parsed_sources) == 1
    assert parsed_sources[0]["id"] == 1
    assert parsed_sources[0]["is_paywalled"] is True
    assert len(parsed_sources[0]["content"]) <= fetcher.MAX_ITEM_CHARS

    # Summarizer deterministically enforces is_paywall from the fetched item via source_id.
    fake_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(text=_sample_llm_output_json(source_id=1))
    )

    import asyncio

    result = asyncio.run(
        summarizer.summarize_items(
            "Veille Éco",
            [paywalled_item],
            client=fake_client,
        )
    )
    assert result is not None
    assert len(fake_client.models.calls) == 1
    assert result.cards[0].sources[0].is_paywalled is True
    assert result.cards[0].has_paywall is True


def test_summarizer_skips_gemini_when_no_items() -> None:
    import asyncio

    fake_client = _FakeGenAIClient(
        lambda **_kw: (_ for _ in ()).throw(AssertionError("Gemini must not be called"))
    )
    # Also works even when api_key is empty/missing.
    result = asyncio.run(
        summarizer.summarize_items("Vide", [], api_key="", client=None)
    )
    assert result is None
    assert fake_client.models.calls == []


def test_summarizer_retries_once_on_invalid_json_and_rejects_hallucinated_source_ids() -> None:
    import asyncio

    item = _sample_item(url="https://example.com/real")

    def _flaky_handler(*, call_no: int, contents: str, **_kw: Any) -> Any:
        if call_no == 1:
            # First call references an out-of-range source_id -> must trigger retry
            return SimpleNamespace(text=_sample_llm_output_json(source_id=99))
        assert "Correction obligatoire" in contents
        return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

    fake_client = _FakeGenAIClient(_flaky_handler)
    result = asyncio.run(summarizer.summarize_items("Tech", [item], client=fake_client))
    assert result is not None
    assert len(fake_client.models.calls) == 2
    assert result.cards[0].sources[0].url == item.url

    # Two consecutive invalid payloads -> clean SummarizerOutputError
    broken_client = _FakeGenAIClient(lambda **_kw: SimpleNamespace(text="{not valid json"))
    with pytest.raises(summarizer.SummarizerOutputError):
        asyncio.run(summarizer.summarize_items("Tech", [item], client=broken_client))
    assert len(broken_client.models.calls) == 2


def test_summarizer_missing_and_invalid_key_never_leak_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    fake_secret = "AIzaSySecretTestKey1234567890"
    item = _sample_item()

    # Missing key
    monkeypatch.setenv("GEMINI_API_KEY", "")
    from app.config import get_settings

    get_settings.cache_clear()
    try:
        with pytest.raises(summarizer.SummarizerConfigError) as missing_exc:
            asyncio.run(summarizer.summarize_items("Tech", [item]))
        assert "GEMINI_API_KEY" in str(missing_exc.value)
        assert fake_secret not in str(missing_exc.value)

        # Invalid key returned by SDK containing the raw secret
        def _auth_fail(**_kw: Any) -> Any:
            raise RuntimeError(f"401 UNAUTHENTICATED: API key not valid: {fake_secret}")

        fake_client = _FakeGenAIClient(_auth_fail)
        with pytest.raises(summarizer.SummarizerAuthError) as auth_exc:
            asyncio.run(
                summarizer.summarize_items(
                    "Tech",
                    [item],
                    api_key=fake_secret,
                    client=fake_client,
                )
            )
        assert fake_secret not in str(auth_exc.value)
        assert "Traceback" not in str(auth_exc.value)

        # Generic API error containing key -> redacted
        def _api_fail(**_kw: Any) -> Any:
            raise RuntimeError(f"Upstream failure for ?key={fake_secret}")

        api_client = _FakeGenAIClient(_api_fail)
        with pytest.raises(summarizer.SummarizerAPIError) as api_exc:
            asyncio.run(
                summarizer.summarize_items(
                    "Tech",
                    [item],
                    api_key=fake_secret,
                    client=api_client,
                )
            )
        assert fake_secret not in str(api_exc.value)
        assert "[REDACTED]" in str(api_exc.value)
    finally:
        get_settings.cache_clear()


def test_sse_refresh_skips_gemini_when_all_sources_304_or_empty(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Python"}).json()
    attached = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/feed.xml"},
    ).json()

    # Seed existing briefing
    existing = Briefing(
        topic_id=topic["id"],
        overview="Ancienne édition",
        cards_json=json.dumps(
            [
                BriefingCard(
                    title="Ancienne carte",
                    bullets=["Fait A", "Fait B"],
                    deep_dive="Détail.",
                    sources=[
                        SourceRef(
                            title="Déjà vu",
                            url="https://example.com/old-article",
                            is_paywalled=False,
                            type="rss",
                        )
                    ],
                    has_paywall=False,
                ).model_dump(mode="json")
            ]
        ),
        reading_time_min=1,
    )
    db_session.add(existing)
    db_session.commit()

    fetched_at = datetime(2026, 12, 20, 10, 0, tzinfo=UTC)

    async def _fake_fetch_304(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="not_modified",
            etag='"etag-304"',
            last_modified="Sun, 20 Dec 2026 10:00:00 GMT",
            fetched_at=fetched_at,
        )

    gemini_called = False

    async def _fail_if_called(*_args: Any, **_kwargs: Any) -> Any:
        nonlocal gemini_called
        gemini_called = True
        raise AssertionError("Gemini must not be called on 304 Not Modified")

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch_304)
    monkeypatch.setattr(summarizer, "summarize_items", _fail_if_called)

    response = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")

    events = _parse_sse(response.text)
    event_names = [name for name, _ in events]
    assert event_names == ["status", "source_done", "status", "done"]
    assert events[-1][1]["skipped"] is True
    assert events[-1][1]["reason"] == "not_modified"
    assert events[-1][1]["briefing"]["overview"] == "Ancienne édition"
    assert gemini_called is False

    # Verify per-topic source cache metadata was updated on TopicSource
    db_session.expire_all()
    link_row = db_session.get(TopicSource, (topic["id"], attached["id"]))
    assert link_row is not None
    assert link_row.last_fetched_at is not None
    assert link_row.etag == '"etag-304"'

    # Also test 200 OK containing only already-known URL -> still no Gemini call
    async def _fake_fetch_known(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            items=[_sample_item(url="https://example.com/old-article")],
            etag='"etag-same"',
            fetched_at=fetched_at,
        )

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch_known)
    response2 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    events2 = _parse_sse(response2.text)
    assert events2[-1][1]["skipped"] is True
    assert events2[-1][1]["reason"] == "no_new_items"
    assert gemini_called is False


def test_sse_refresh_streams_cards_persists_briefing_and_updates_cache(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Veille Tech"}).json()
    rss_src = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://press.example.com/rss.xml"},
    ).json()
    gh_src = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://github.com/fastapi/fastapi"},
    ).json()

    # Unknown topic -> 404 before opening stream
    assert client.post("/api/topics/9999/briefing/refresh").status_code == 404

    paywalled_item = _sample_item(
        url="https://press.example.com/story-locked",
        title="Enquête réservée aux abonnés",
        content="Chapô RSS uniquement.",
        source_type="rss",
        is_paywall=True,
    )
    release_item = _sample_item(
        url="https://github.com/fastapi/fastapi/releases/tag/0.116.0",
        title="FastAPI 0.116.0",
        content="Amélioration des performances et corrections de bugs.",
        source_type="github_release",
        is_paywall=False,
    )

    async def _fake_fetch(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        if "github.com" in target.url:
            return fetcher.FetchResult(
                source_url=target.url,
                source_type="github_release",
                status="ok",
                feed_title="FastAPI Releases",
                etag='"gh-etag-1"',
                last_modified="Sun, 20 Dec 2026 09:30:00 GMT",
                items=[release_item],
            )
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            feed_title="Press Feed",
            etag='"rss-etag-1"',
            last_modified="Sun, 20 Dec 2026 09:45:00 GMT",
            items=[paywalled_item],
        )

    def _fake_gemini(*, contents: str, **_kw: Any) -> Any:
        sent_sources = json.loads(contents.split("Sources :\n", 1)[1])
        id_by_url = {entry["url"]: entry["id"] for entry in sent_sources}
        payload = LLMBriefingOutput(
            overview="Deux actualités majeures aujourd'hui.",
            reading_time_min=2,
            cards=[
                LLMBriefingCard(
                    title="Enquête abonnés",
                    bullets=["Signal issu du chapô RSS.", "Détails réservés aux abonnés."],
                    deep_dive="Contenu non contourné, lien officiel conservé.",
                    sources=[
                        BriefingSourcePick(
                            source_id=id_by_url[paywalled_item.url],
                            title="Press Feed",
                        )
                    ],
                ),
                LLMBriefingCard(
                    title="FastAPI 0.116.0 améliore les performances",
                    bullets=["Gains de rapidité notables.", "Correctifs de stabilité inclus."],
                    deep_dive="Version recommandée pour la production.",
                    sources=[
                        BriefingSourcePick(
                            source_id=id_by_url[release_item.url],
                            title="FastAPI Releases",
                        )
                    ],
                ),
            ],
        ).model_dump_json()
        return SimpleNamespace(text=payload)

    fake_client = _FakeGenAIClient(_fake_gemini)
    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch)
    monkeypatch.setattr(summarizer, "_resolve_api_key", lambda _k: "fake-key-for-test")
    monkeypatch.setattr(summarizer, "_get_client", lambda _k: fake_client)

    response = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert response.status_code == 200
    events = _parse_sse(response.text)
    names = [name for name, _ in events]

    assert names[0] == "status"
    assert names.count("source_done") == 2
    assert names.count("card") == 2
    assert names[-1] == "done"
    assert names.index("status") < names.index("card") < names.index("done")

    card_events = [payload for name, payload in events if name == "card"]
    assert card_events[0]["card"]["has_paywall"] is True
    assert card_events[0]["card"]["sources"][0]["is_paywalled"] is True
    assert card_events[1]["card"]["sources"][0]["type"] == "github_release"

    done_payload = events[-1][1]
    assert done_payload["skipped"] is False
    saved_id = done_payload["briefing"]["id"]

    # Confirm persisted briefing is returned by SWR endpoint
    current = client.get(f"/api/topics/{topic['id']}/briefing")
    assert current.status_code == 200
    assert current.json()["id"] == saved_id
    assert len(current.json()["cards"]) == 2

    # Confirm per-topic cache headers on TopicSource and feed titles on Source were persisted
    db_session.expire_all()
    sources_in_db = {
        row.id: row for row in db_session.exec(select(Source)).all()
    }
    links_in_db = {
        row.source_id: row
        for row in db_session.exec(
            select(TopicSource).where(TopicSource.topic_id == topic["id"])
        ).all()
    }
    assert links_in_db[rss_src["id"]].etag == '"rss-etag-1"'
    assert links_in_db[rss_src["id"]].last_modified == "Sun, 20 Dec 2026 09:45:00 GMT"
    assert links_in_db[rss_src["id"]].last_fetched_at is not None
    assert sources_in_db[rss_src["id"]].title == "Press Feed"
    assert links_in_db[gh_src["id"]].etag == '"gh-etag-1"'
    assert sources_in_db[gh_src["id"]].title == "FastAPI Releases"


def test_sse_refresh_error_hides_secret_and_preserves_cache_and_etag(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    secret_key = "AIzaSyTopSecretNeverLeak987654"
    topic = client.post("/api/topics", json={"name": "Sécurité"}).json()
    src = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://sec.example.com/feed.xml"},
    ).json()

    # Existing valid briefing that must remain untouched on error
    db_session.add(
        Briefing(
            topic_id=topic["id"],
            overview="Édition valide conservée",
            cards_json=json.dumps(
                [
                    BriefingCard(
                        title="Carte existante",
                        bullets=["Point 1", "Point 2"],
                        deep_dive="Détail.",
                        sources=[SourceRef(title="S", url="https://sec.example.com/old")],
                    ).model_dump(mode="json")
                ]
            ),
            reading_time_min=1,
        )
    )
    db_session.commit()

    async def _fake_fetch(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            etag='"new-etag-should-not-persist"',
            last_modified="Sun, 20 Dec 2026 11:00:00 GMT",
            items=[_sample_item(url="https://sec.example.com/new")],
        )

    def _boom(**_kw: Any) -> Any:
        raise RuntimeError(f"403 PERMISSION_DENIED using key={secret_key}")

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch)
    monkeypatch.setattr(summarizer, "_resolve_api_key", lambda _k: secret_key)
    monkeypatch.setattr(summarizer, "_get_client", lambda _k: _FakeGenAIClient(_boom))

    response = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert response.status_code == 200
    assert secret_key not in response.text
    assert "Traceback" not in response.text

    events = _parse_sse(response.text)
    assert events[-1][0] == "error"
    assert events[-1][1]["code"] == "invalid_api_key"
    assert secret_key not in events[-1][1]["message"]

    # Existing briefing stays current and source etag was NOT advanced
    assert (
        client.get(f"/api/topics/{topic['id']}/briefing").json()["overview"]
        == "Édition valide conservée"
    )
    db_session.expire_all()
    link_row = db_session.get(TopicSource, (topic["id"], src["id"]))
    assert link_row is not None
    assert link_row.etag is None


def test_public_slug_never_calls_fetcher_or_summarizer(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Playlist Publique", "is_public": True}).json()
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/public.xml"},
    )

    async def _forbidden_fetch(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("fetcher must never be called on /api/public/{slug}")

    async def _forbidden_summarize(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("summarizer must never be called on /api/public/{slug}")

    monkeypatch.setattr(fetcher, "fetch_source", _forbidden_fetch)
    monkeypatch.setattr(summarizer, "summarize_items", _forbidden_summarize)

    response = client.get(f"/api/public/{topic['slug']}")
    assert response.status_code == 200
    assert response.json()["slug"] == topic["slug"]


def test_summarizer_sets_thinking_budget_default_and_respects_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    from pydantic import ValidationError

    from app.config import Settings, get_settings

    item = _sample_item()

    def _run_with_env(thinking_budget_env: str | None) -> Any:
        if thinking_budget_env is None:
            monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        else:
            monkeypatch.setenv("GEMINI_THINKING_BUDGET", thinking_budget_env)
        get_settings.cache_clear()
        fake_client = _FakeGenAIClient(
            lambda **_kw: SimpleNamespace(text=_sample_llm_output_json(source_id=1))
        )
        asyncio.run(summarizer.summarize_items("Tech", [item], client=fake_client))
        return fake_client.models.calls[0]["config"]

    try:
        default_config = _run_with_env(None)
        assert default_config.thinking_config is not None
        assert default_config.thinking_config.thinking_budget == 0

        capped_config = _run_with_env("512")
        assert capped_config.thinking_config is not None
        assert capped_config.thinking_config.thinking_budget == 512

        unset_config = _run_with_env("")
        assert unset_config.thinking_config is None

        with pytest.raises(ValidationError):
            Settings(gemini_thinking_budget=-2)  # type: ignore[arg-type]
    finally:
        monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        get_settings.cache_clear()


def test_summarizer_adapts_thinking_config_for_gemini_3_and_retries_on_400(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    from google.genai import errors as genai_errors
    from google.genai import types

    from app.config import get_settings

    item = _sample_item()

    try:
        # 1. Gemini 3.5+ with default budget=0 maps to ThinkingLevel.MINIMAL (no thinking_budget=0)
        monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
        monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        get_settings.cache_clear()

        fake_35_client = _FakeGenAIClient(
            lambda **_kw: SimpleNamespace(text=_sample_llm_output_json(source_id=1))
        )
        asyncio.run(summarizer.summarize_items("Tech", [item], client=fake_35_client))
        cfg_35 = fake_35_client.models.calls[0]["config"]
        assert cfg_35.thinking_config is not None
        assert cfg_35.thinking_config.thinking_budget is None
        assert cfg_35.thinking_config.thinking_level == types.ThinkingLevel.MINIMAL

        # 2. Legacy Gemini 2.0 disables thinking_config altogether
        assert summarizer.build_thinking_config("gemini-2.0-flash", 0) is None

        # 3. Any model rejecting thinking_config with 400 INVALID_ARGUMENT retries without it
        monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-pro")
        monkeypatch.setenv("GEMINI_THINKING_BUDGET", "0")
        get_settings.cache_clear()

        def _reject_thinking_then_succeed(*, call_no: int, config: Any, **_kw: Any) -> Any:
            if call_no == 1:
                assert config.thinking_config is not None
                return genai_errors.ClientError(
                    400,
                    {
                        "error": {
                            "code": 400,
                            "message": "Request contains an invalid argument.",
                            "status": "INVALID_ARGUMENT",
                        }
                    },
                    None,
                )
            assert config.thinking_config is None
            return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

        retry_client = _FakeGenAIClient(_reject_thinking_then_succeed)
        result = asyncio.run(summarizer.summarize_items("Tech", [item], client=retry_client))
        assert result is not None
        assert len(retry_client.models.calls) == 2
    finally:
        monkeypatch.delenv("GEMINI_MODEL", raising=False)
        monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        get_settings.cache_clear()


def test_summarizer_retries_503_and_uses_fallback_model(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    from google.genai import errors as genai_errors
    from google.genai import types

    from app.config import get_settings

    item = _sample_item()

    def _err_503() -> genai_errors.ServerError:
        return genai_errors.ServerError(
            503,
            {
                "error": {
                    "code": 503,
                    "message": "This model is currently experiencing high demand.",
                    "status": "UNAVAILABLE",
                }
            },
            None,
        )

    monkeypatch.setattr(summarizer, "TRANSIENT_RETRY_DELAYS", (0.0, 0.0))

    try:
        # 1. Transient 503 recovers on retry without needing fallback model
        monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
        monkeypatch.delenv("GEMINI_FALLBACK_MODEL", raising=False)
        get_settings.cache_clear()

        def _transient_then_ok(*, call_no: int, **_kw: Any) -> Any:
            if call_no == 1:
                return _err_503()
            return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

        transient_client = _FakeGenAIClient(_transient_then_ok)
        ok_res = asyncio.run(summarizer.summarize_items("Tech", [item], client=transient_client))
        assert ok_res is not None
        assert len(transient_client.models.calls) == 2

        # 2. Persistent 503 without fallback raises clear French error after bounded retries
        always_503_client = _FakeGenAIClient(lambda **_kw: _err_503())
        with pytest.raises(summarizer.SummarizerAPIError) as exc_info:
            asyncio.run(summarizer.summarize_items("Tech", [item], client=always_503_client))
        assert len(always_503_client.models.calls) == 3
        assert "503 UNAVAILABLE" in str(exc_info.value)
        assert "surchargé" in str(exc_info.value)

        # 3. Persistent 503 on primary fails over to GEMINI_FALLBACK_MODEL
        monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-flash")
        monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite")
        monkeypatch.setenv("GEMINI_THINKING_BUDGET", "0")
        get_settings.cache_clear()

        def _primary_503_fallback_ok(*, model: str, config: Any, **_kw: Any) -> Any:
            if model == "gemini-2.5-flash":
                assert config.thinking_config.thinking_budget == 0
                return _err_503()
            assert model == "gemini-3.1-flash-lite"
            assert config.thinking_config is not None
            assert config.thinking_config.thinking_level == types.ThinkingLevel.MINIMAL
            assert config.thinking_config.thinking_budget is None
            return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

        fallback_client = _FakeGenAIClient(_primary_503_fallback_ok)
        fb_res = asyncio.run(summarizer.summarize_items("Tech", [item], client=fallback_client))
        assert fb_res is not None
        assert [c["model"] for c in fallback_client.models.calls] == [
            "gemini-2.5-flash",
            "gemini-2.5-flash",
            "gemini-2.5-flash",
            "gemini-3.1-flash-lite",
        ]
    finally:
        monkeypatch.delenv("GEMINI_MODEL", raising=False)
        monkeypatch.delenv("GEMINI_FALLBACK_MODEL", raising=False)
        monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        get_settings.cache_clear()


def test_collect_new_items_normalizes_urls_filters_stale_and_sorts_newest_first() -> None:
    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
    results = [
        fetcher.FetchResult(
            source_url="https://feed1.example.com/rss.xml",
            source_type="rss",
            status="ok",
            items=[
                _sample_item(
                    url="https://example.com/already-seen?utm_source=feed1",
                    published_at=now - timedelta(hours=2),
                ),
                _sample_item(
                    url="https://example.com/too-old",
                    published_at=now - timedelta(days=5),
                ),
                _sample_item(
                    url="https://example.com/older-fresh?id=1&utm_campaign=fall",
                    title="Moins récent",
                    published_at=now - timedelta(hours=20),
                ),
                _sample_item(
                    url="https://example.com/undated",
                    title="Sans date",
                    published_at=None,
                ),
            ],
        ),
        fetcher.FetchResult(
            source_url="https://feed2.example.com/rss.xml",
            source_type="rss",
            status="ok",
            items=[
                _sample_item(
                    url="https://example.com/older-fresh?id=1&fbclid=dup999",
                    title="Doublon inter-flux",
                    published_at=now - timedelta(hours=10),
                ),
                _sample_item(
                    url="https://example.com/newest",
                    title="Tout frais",
                    published_at=now - timedelta(minutes=30),
                ),
            ],
        ),
    ]

    fresh = summarizer.collect_new_items(
        results,
        known_urls={"https://example.com/already-seen?fbclid=old"},
        max_age=timedelta(hours=72),
        now=now,
    )
    assert [item.title for item in fresh] == ["Tout frais", "Moins récent", "Sans date"]


def test_reconcile_llm_output_hydrates_long_urls_and_handles_partial_cards() -> None:
    import asyncio

    # 1. Long opaque Google News base64 URL + press tracking params are hydrated deterministically
    gnews_url = (
        "https://news.google.com/rss/articles/"
        "CBMisAFBVV95cUxQYk9XZm5aQ0xXNVd6c2d3Wk1nY1d2Z2x6S1E5T1Z2c2d3Wk1nY1d2?oc=5"
    )
    press_item = _sample_item(
        url="https://www.lequipe.fr/Football/Actualites/match-123?xtor=RSS-1&at_medium=RSS",
        title="L'Équipe — Match",
        is_paywall=True,
    )
    gnews_item = _sample_item(url=gnews_url, title="Actu Google News")

    gemini_json = LLMBriefingOutput(
        overview="Synthèse Football.",
        reading_time_min=2,
        cards=[
            LLMBriefingCard(
                title="Choc de Ligue 1",
                bullets=["Point 1.", "Point 2."],
                deep_dive="Contexte complet.",
                sources=[
                    BriefingSourcePick(source_id=1, title="L'Équipe"),
                    BriefingSourcePick(source_id=1, title="Doublon ignoré"),
                    BriefingSourcePick(source_id=2, title="Google News"),
                ],
            )
        ],
    ).model_dump_json()

    # Also verify optional markdown JSON fences are stripped cleanly
    fenced_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(text=f"```json\n{gemini_json}\n```")
    )
    output = asyncio.run(
        summarizer.summarize_items("Football", [press_item, gnews_item], client=fenced_client)
    )
    assert output is not None
    assert len(fenced_client.models.calls) == 1
    assert len(output.cards[0].sources) == 2
    assert output.cards[0].sources[0].url == "https://www.lequipe.fr/Football/Actualites/match-123"
    assert output.cards[0].sources[0].is_paywalled is True
    assert output.cards[0].sources[1].url == gnews_url
    assert output.cards[0].has_paywall is True

    # 2. If one card out of two has an invalid source_id on every attempt, retry once then
    # drop only the ungrounded card instead of failing the entire briefing.
    partial_json = LLMBriefingOutput(
        overview="Édition internationale.",
        reading_time_min=2,
        cards=[
            LLMBriefingCard(
                title="Carte valide",
                bullets=["Fait sourcé 1.", "Fait sourcé 2."],
                deep_dive="Détail sourcé.",
                sources=[BriefingSourcePick(source_id=2, title="Google News")],
            ),
            LLMBriefingCard(
                title="Carte non sourcée",
                bullets=["Fait douteux 1.", "Fait douteux 2."],
                deep_dive="Détail non sourcé.",
                sources=[BriefingSourcePick(source_id=99, title="Source inconnue")],
            ),
        ],
    ).model_dump_json()

    partial_client = _FakeGenAIClient(lambda **_kw: SimpleNamespace(text=partial_json))
    partial_output = asyncio.run(
        summarizer.summarize_items(
            "Internationale", [press_item, gnews_item], client=partial_client
        )
    )
    assert partial_output is not None
    assert len(partial_client.models.calls) == 2
    assert len(partial_output.cards) == 1
    assert partial_output.cards[0].title == "Carte valide"
    assert partial_output.cards[0].sources[0].url == gnews_url

    # 3. If attempt 1 yields a valid partial briefing and attempt 2 returns invalid JSON,
    # fall back to the valid grounded partial briefing from attempt 1.
    def _partial_then_broken(*, call_no: int, **_kw: Any) -> Any:
        if call_no == 1:
            return SimpleNamespace(text=partial_json)
        return SimpleNamespace(text="{broken json")

    fallback_partial_client = _FakeGenAIClient(_partial_then_broken)
    recovered_output = asyncio.run(
        summarizer.summarize_items(
            "Internationale",
            [press_item, gnews_item],
            client=fallback_partial_client,
        )
    )
    assert recovered_output is not None
    assert len(recovered_output.cards) == 1
    assert recovered_output.cards[0].title == "Carte valide"


def test_sse_refresh_deduplicates_across_n_editions_and_uncited_items(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.routers import briefings as briefings_router

    topic = client.post("/api/topics", json={"name": "Dédup N Éditions"}).json()
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/feed.xml"},
    )

    now = datetime.now(UTC)
    cited_1 = _sample_item(
        url="https://example.com/cited-1?utm_source=rss",
        title="Article cité édition 1",
        published_at=now - timedelta(hours=5),
    )
    uncited_1 = _sample_item(
        url="https://example.com/uncited-1?utm_medium=email",
        title="Article ignoré par Gemini",
        published_at=now - timedelta(hours=6),
    )
    cited_2 = _sample_item(
        url="https://example.com/cited-2",
        title="Article cité édition 2",
        published_at=now - timedelta(hours=1),
    )

    current_batch: list[fetcher.FetchedItem] = [cited_1, uncited_1]
    gemini_calls = 0

    async def _fake_fetch(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            items=current_batch,
        )

    def _fake_gemini(*, contents: str, **_kw: Any) -> Any:
        nonlocal gemini_calls
        gemini_calls += 1
        return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch)
    monkeypatch.setattr(summarizer, "_resolve_api_key", lambda _k: "fake-key")
    monkeypatch.setattr(summarizer, "_get_client", lambda _k: _FakeGenAIClient(_fake_gemini))

    # Refresh 1: Gemini receives cited_1 and uncited_1, cites only cited_1.
    r1 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert _parse_sse(r1.text)[-1][1]["skipped"] is False
    assert gemini_calls == 1

    # Refresh 2: feed returns cited_2 + old items -> Gemini receives only cited_2.
    current_batch = [cited_2, cited_1, uncited_1]
    r2 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert _parse_sse(r2.text)[-1][1]["skipped"] is False
    assert gemini_calls == 2

    # Refresh 3: feed returns cited_1 (from N-2) with fbclid + uncited_1 + cited_2 -> skipped!
    current_batch = [
        _sample_item(url="https://example.com/cited-1?fbclid=new_click", published_at=now),
        _sample_item(url="https://example.com/uncited-1?fbclid=another", published_at=now),
        cited_2,
    ]
    r3 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    done3 = _parse_sse(r3.text)[-1][1]
    assert done3["skipped"] is True
    assert done3["reason"] == "no_new_items"
    assert gemini_calls == 2

    # Confirm lookback window limit (N editions): with limit=1, edition 1 URLs fall out.
    monkeypatch.setattr(briefings_router, "DEFAULT_KNOWN_URLS_EDITIONS", 1)
    current_batch = [_sample_item(url="https://example.com/cited-1", published_at=now)]
    r4 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert _parse_sse(r4.text)[-1][1]["skipped"] is False
    assert gemini_calls == 3


def test_collect_new_items_caps_and_samples_round_robin_preserving_freshness() -> None:
    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)

    # Noisy Google News feed: 30 items, provided intentionally out of chronological order.
    noisy_items = [
        _sample_item(
            url=f"https://gnews.example.com/{i}",
            title=f"GNews-{i}",
            published_at=now - timedelta(hours=i),
        )
        for i in reversed(range(1, 31))
    ]
    # Weekly newsletter: 3 older items (still within 72h max_age) + 1 duplicate with GNews-1.
    newsletter_items = [
        _sample_item(
            url="https://gnews.example.com/1?utm_source=newsletter",
            title="Duplicate GNews-1",
            published_at=now - timedelta(hours=1),
        ),
        _sample_item(
            url="https://newsletter.example.com/issue-3",
            title="Newsletter-Oldest",
            published_at=now - timedelta(hours=60),
        ),
        _sample_item(
            url="https://newsletter.example.com/issue-1",
            title="Newsletter-Newest",
            published_at=now - timedelta(hours=40),
        ),
        _sample_item(
            url="https://newsletter.example.com/issue-2",
            title="Newsletter-Middle",
            published_at=now - timedelta(hours=50),
        ),
    ]

    results = [
        fetcher.FetchResult(
            source_url="https://gnews.example.com/rss",
            source_type="rss",
            status="ok",
            items=noisy_items,
        ),
        fetcher.FetchResult(
            source_url="https://newsletter.example.com/rss",
            source_type="rss",
            status="ok",
            items=newsletter_items,
        ),
    ]

    # Default global cap (MAX_PROMPT_ITEMS): newsletter is not drowned by Google News.
    default_selected = summarizer.collect_new_items(
        results,
        max_age=timedelta(hours=72),
        now=now,
    )
    assert len(default_selected) == summarizer.MAX_PROMPT_ITEMS
    titles = [item.title for item in default_selected]
    assert "Newsletter-Newest" in titles
    assert "Newsletter-Middle" in titles
    assert "Newsletter-Oldest" in titles
    # Global freshness order preserved: newest GNews items first, then newsletter items.
    timestamps = [item.published_at for item in default_selected]
    assert all(ts is not None for ts in timestamps)
    assert timestamps == sorted(timestamps, reverse=True)  # type: ignore[type-var]

    # Tight cap (max_items=4): picks 2 newest from GNews + 2 newest from Newsletter
    # (skipping the duplicate GNews-1 on Newsletter without starving it), then sorts newest-first.
    tight_selected = summarizer.collect_new_items(
        results,
        max_age=timedelta(hours=72),
        now=now,
        max_items=4,
    )
    assert [item.title for item in tight_selected] == [
        "GNews-1",
        "GNews-2",
        "Newsletter-Newest",
        "Newsletter-Middle",
    ]


def test_sse_refresh_seen_urls_records_only_items_sent_to_gemini(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Cap & Seen URLs"}).json()
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://noisy.example.com/rss.xml"},
    )
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://weekly.example.com/rss.xml"},
    )

    now = datetime.now(UTC)
    noisy_items = [
        _sample_item(
            url=f"https://noisy.example.com/item-{i}",
            title=f"Noisy {i}",
            published_at=now - timedelta(hours=i),
        )
        for i in range(1, 6)
    ]
    weekly_items = [
        _sample_item(
            url=f"https://weekly.example.com/post-{i}",
            title=f"Weekly {i}",
            published_at=now - timedelta(hours=20 + i),
        )
        for i in range(1, 4)
    ]

    async def _fake_fetch(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        if "noisy" in target.url:
            return fetcher.FetchResult(
                source_url=target.url,
                source_type="rss",
                status="ok",
                items=noisy_items,
            )
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            items=weekly_items,
        )

    prompts_seen: list[list[str]] = []

    def _fake_gemini(*, contents: str, **_kw: Any) -> Any:
        json_block = contents.split("Sources :\n", 1)[1]
        sent_urls = [entry["url"] for entry in json.loads(json_block)]
        prompts_seen.append(sent_urls)
        return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch)
    monkeypatch.setattr(summarizer, "_resolve_api_key", lambda _k: "fake-key")
    monkeypatch.setattr(summarizer, "_get_client", lambda _k: _FakeGenAIClient(_fake_gemini))

    # Cap collect_new_items to 4 items total via summarizer.MAX_PROMPT_ITEMS + default arg
    orig_collect = summarizer.collect_new_items
    monkeypatch.setattr(
        summarizer,
        "collect_new_items",
        lambda results, **kw: orig_collect(results, **{**kw, "max_items": 4}),
    )

    # Refresh 1: 4 items selected round-robin (2 noisy + 2 weekly); 4 others dropped.
    r1 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    done1 = _parse_sse(r1.text)[-1][1]
    assert done1["skipped"] is False
    assert len(prompts_seen) == 1
    assert len(prompts_seen[0]) == 4
    assert set(prompts_seen[0]) == {
        "https://noisy.example.com/item-1",
        "https://noisy.example.com/item-2",
        "https://weekly.example.com/post-1",
        "https://weekly.example.com/post-2",
    }

    db_session.expire_all()
    b1 = db_session.exec(
        select(Briefing).where(Briefing.topic_id == topic["id"])
    ).first()
    assert b1 is not None
    assert b1.seen_urls_json is not None
    assert set(json.loads(b1.seen_urls_json)) == set(prompts_seen[0])

    # Refresh 2 with the exact same feeds: the 4 previously-dropped items are still eligible!
    r2 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    done2 = _parse_sse(r2.text)[-1][1]
    assert done2["skipped"] is False
    assert len(prompts_seen) == 2
    assert set(prompts_seen[1]) == {
        "https://noisy.example.com/item-3",
        "https://noisy.example.com/item-4",
        "https://noisy.example.com/item-5",
        "https://weekly.example.com/post-3",
    }

    # Refresh 3: all 8 items have now been seen -> skipped with zero extra Gemini calls.
    r3 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    done3 = _parse_sse(r3.text)[-1][1]
    assert done3["skipped"] is True
    assert done3["reason"] == "no_new_items"
    assert len(prompts_seen) == 2


def test_summarize_items_enforces_max_prompt_items_directly() -> None:
    import asyncio

    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
    items = [
        _sample_item(
            url=f"https://example.com/item-{i}",
            title=f"Item {i}",
            published_at=now - timedelta(minutes=i),
        )
        for i in range(summarizer.MAX_PROMPT_ITEMS + 10)
    ]

    prompts_seen: list[list[str]] = []

    def _fake_gemini(*, contents: str, **_kw: Any) -> Any:
        json_block = contents.split("Sources :\n", 1)[1]
        sent_urls = [entry["url"] for entry in json.loads(json_block)]
        prompts_seen.append(sent_urls)
        return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

    fake_client = _FakeGenAIClient(_fake_gemini)
    output = asyncio.run(summarizer.summarize_items("Tech", items, client=fake_client))
    assert output is not None
    assert len(prompts_seen) == 1
    assert len(prompts_seen[0]) == summarizer.MAX_PROMPT_ITEMS


def test_sse_refresh_persists_and_clears_source_health_errors(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Santé sources"}).json()
    failing_src = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://broken.example.com/rss.xml"},
    ).json()
    healthy_src = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://ok.example.com/rss.xml"},
    ).json()

    err_time_1 = datetime(2026, 12, 21, 9, 0, tzinfo=UTC)
    err_time_2 = datetime(2026, 12, 21, 10, 0, tzinfo=UTC)
    ok_time = datetime(2026, 12, 21, 11, 0, tzinfo=UTC)

    # Phase 1: ALL sources fail -> last_error & last_error_at are still persisted for both
    async def _all_fail(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="error",
            error=f"Timeout pour {target.url}",
            fetched_at=err_time_1,
        )

    monkeypatch.setattr(fetcher, "fetch_source", _all_fail)
    r_all_fail = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert _parse_sse(r_all_fail.text)[-1][1]["reason"] == "fetch_error"

    detail_after_all_fail = client.get(f"/api/topics/{topic['id']}").json()
    by_id = {src["id"]: src for src in detail_after_all_fail["sources"]}
    assert by_id[failing_src["id"]]["last_error"] == "Timeout pour https://broken.example.com/rss.xml"
    assert by_id[failing_src["id"]]["last_error_at"] is not None
    assert by_id[healthy_src["id"]]["last_error"] == "Timeout pour https://ok.example.com/rss.xml"

    # Phase 2: healthy_src succeeds with 200 OK while failing_src still errors ->
    # healthy_src error is cleared, failing_src error is updated.
    async def _partial_recover(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        if "broken" in target.url:
            return fetcher.FetchResult(
                source_url=target.url,
                source_type="rss",
                status="error",
                error="HTTP 502 Bad Gateway",
                fetched_at=err_time_2,
            )
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            etag='"ok-etag"',
            items=[_sample_item(url="https://ok.example.com/post-1")],
            fetched_at=ok_time,
        )

    fake_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(text=_sample_llm_output_json(source_id=1))
    )
    monkeypatch.setattr(fetcher, "fetch_source", _partial_recover)
    monkeypatch.setattr(summarizer, "_resolve_api_key", lambda _k: "fake-key")
    monkeypatch.setattr(summarizer, "_get_client", lambda _k: fake_client)

    r_partial = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert _parse_sse(r_partial.text)[-1][1]["skipped"] is False

    detail_after_partial = client.get(f"/api/topics/{topic['id']}").json()
    by_id = {src["id"]: src for src in detail_after_partial["sources"]}
    assert by_id[healthy_src["id"]]["last_error"] is None
    assert by_id[healthy_src["id"]]["last_error_at"] is None
    assert by_id[healthy_src["id"]]["last_fetched_at"] is not None
    assert by_id[failing_src["id"]]["last_error"] == "HTTP 502 Bad Gateway"
    assert by_id[failing_src["id"]]["last_error_at"] is not None
    assert by_id[failing_src["id"]]["last_fetched_at"] is None

    # Phase 3: failing_src recovers via 304 Not Modified -> error is cleared too
    async def _all_304(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="not_modified",
            etag='"recovered-304"',
            fetched_at=ok_time,
        )

    monkeypatch.setattr(fetcher, "fetch_source", _all_304)
    r_304 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert _parse_sse(r_304.text)[-1][1]["reason"] == "not_modified"

    db_session.expire_all()
    recovered = db_session.get(Source, failing_src["id"])
    assert recovered is not None
    assert recovered.last_error is None
    assert recovered.last_error_at is None
    recovered_link = db_session.get(TopicSource, (topic["id"], failing_src["id"]))
    assert recovered_link is not None
    assert recovered_link.last_fetched_at is not None


def test_summarizer_retries_429_with_backoff_fallback_and_clean_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    from google.genai import errors as genai_errors

    from app.config import get_settings

    item = _sample_item()

    def _err_429(*, message: str = "You exceeded your current quota.") -> genai_errors.ClientError:
        return genai_errors.ClientError(
            429,
            {
                "error": {
                    "code": 429,
                    "message": message,
                    "status": "RESOURCE_EXHAUSTED",
                }
            },
            None,
        )

    assert summarizer._extract_retry_delay_seconds(RuntimeError("Please retry in 3.5s")) == 3.5
    assert summarizer._extract_retry_delay_seconds(RuntimeError("retryDelay: '42s'")) == 15.0
    assert summarizer._is_hard_zero_quota_error(RuntimeError("limit: 0")) is True

    monkeypatch.setattr(summarizer, "RATE_LIMIT_RETRY_DELAYS", (0.0, 0.0))

    try:
        # 1. Transient 429 without fallback recovers on retry
        monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
        monkeypatch.delenv("GEMINI_FALLBACK_MODEL", raising=False)
        get_settings.cache_clear()

        def _transient_429_then_ok(*, call_no: int, **_kw: Any) -> Any:
            if call_no == 1:
                return _err_429()
            return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

        transient_client = _FakeGenAIClient(_transient_429_then_ok)
        ok_res = asyncio.run(summarizer.summarize_items("Tech", [item], client=transient_client))
        assert ok_res is not None
        assert len(transient_client.models.calls) == 2

        # 2. Persistent 429 raises clean French error without raw dict dump
        always_429_client = _FakeGenAIClient(lambda **_kw: _err_429())
        with pytest.raises(summarizer.SummarizerAPIError) as exc_info:
            asyncio.run(summarizer.summarize_items("Tech", [item], client=always_429_client))
        assert len(always_429_client.models.calls) == 3
        assert exc_info.value.code == "rate_limited"
        assert "429 RESOURCE_EXHAUSTED" in str(exc_info.value)
        assert "{'error'" not in str(exc_info.value)

        # 3. Hard zero quota skips retry sleep when no fallback exists
        zero_client = _FakeGenAIClient(lambda **_kw: _err_429(message="Quota exceeded, limit: 0"))
        with pytest.raises(summarizer.SummarizerAPIError):
            asyncio.run(summarizer.summarize_items("Tech", [item], client=zero_client))
        assert len(zero_client.models.calls) == 1

        # 4. With GEMINI_FALLBACK_MODEL, 429 fails over immediately to fallback, then retries
        monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
        monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite")
        get_settings.cache_clear()

        def _primary_429_fallback_recovers(*, model: str, call_no: int, **_kw: Any) -> Any:
            if model == "gemini-3.5-flash-lite":
                return _err_429()
            if call_no == 2:
                return _err_429()
            return SimpleNamespace(text=_sample_llm_output_json(source_id=1))

        fb_client = _FakeGenAIClient(_primary_429_fallback_recovers)
        fb_res = asyncio.run(summarizer.summarize_items("Tech", [item], client=fb_client))
        assert fb_res is not None
        assert [c["model"] for c in fb_client.models.calls] == [
            "gemini-3.5-flash-lite",
            "gemini-3.1-flash-lite",
            "gemini-3.1-flash-lite",
        ]
    finally:
        monkeypatch.delenv("GEMINI_MODEL", raising=False)
        monkeypatch.delenv("GEMINI_FALLBACK_MODEL", raising=False)
        get_settings.cache_clear()


def test_sse_refresh_rejects_concurrent_refresh_on_same_topic(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import asyncio

    from app.routers import briefings as briefings_router

    topic = client.post("/api/topics", json={"name": "Verrou"}).json()
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/rss.xml"},
    )

    fetch_calls = 0

    async def _fail_if_called(*_args: Any, **_kwargs: Any) -> Any:
        nonlocal fetch_calls
        fetch_calls += 1
        raise AssertionError("Concurrent locked refresh must not fetch")

    monkeypatch.setattr(fetcher, "fetch_source", _fail_if_called)

    lock = briefings_router._get_topic_refresh_lock(topic["id"])

    async def _hold_lock_and_request() -> int:
        async with lock:
            resp = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
            assert "déjà en cours" in resp.json()["detail"]
            return resp.status_code

    status_code = asyncio.run(_hold_lock_and_request())
    assert status_code == 409
    assert fetch_calls == 0

    # Once unlocked, refresh proceeds normally
    async def _ok_304(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="not_modified",
        )

    monkeypatch.setattr(fetcher, "fetch_source", _ok_304)
    unlocked_resp = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert unlocked_resp.status_code == 200
    assert _parse_sse(unlocked_resp.text)[-1][1]["reason"] == "not_modified"


def test_sse_refresh_passes_known_urls_to_fetcher_and_persists_html_feed_error(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Incrémental"}).json()
    src = client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/feed.xml"},
    ).json()

    db_session.add(
        Briefing(
            topic_id=topic["id"],
            overview="Édition précédente",
            cards_json=json.dumps(
                [
                    BriefingCard(
                        title="Déjà couvert",
                        bullets=["Point A", "Point B"],
                        deep_dive="Détail.",
                        sources=[
                            SourceRef(
                                title="Ancien",
                                url="https://example.com/articles/cited?utm_source=old",
                                is_paywalled=False,
                                type="rss",
                            )
                        ],
                        has_paywall=False,
                    ).model_dump(mode="json")
                ]
            ),
            seen_urls_json=json.dumps(["https://example.com/articles/seen-only"]),
            reading_time_min=1,
        )
    )
    db_session.commit()

    real_fetch_source = fetcher.fetch_source
    captured_skip_urls: list[set[str]] = []

    async def _capture_skip_urls(
        target: fetcher.SourceTarget,
        **kwargs: Any,
    ) -> fetcher.FetchResult:
        captured_skip_urls.append(set(kwargs.get("skip_urls", ())))
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            items=[],
        )

    monkeypatch.setattr(fetcher, "fetch_source", _capture_skip_urls)
    r1 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert r1.status_code == 200
    assert _parse_sse(r1.text)[-1][1]["reason"] == "no_new_items"
    assert captured_skip_urls == [
        {
            "https://example.com/articles/cited",
            "https://example.com/articles/seen-only",
        }
    ]

    # When a source returns an HTML 200 page, fetch_source marks it as error -> Source.last_error.
    import httpx

    async def _public_dns(_host: str, _port: int) -> list[str]:
        return ["93.184.216.34"]

    def _html_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"Content-Type": "text/html; charset=utf-8"},
            content=b"<!DOCTYPE html><html><body><h1>Not a feed</h1></body></html>",
        )

    async def _fetch_against_html(
        target: fetcher.SourceTarget,
        **kwargs: Any,
    ) -> fetcher.FetchResult:
        kwargs.pop("client", None)
        async with httpx.AsyncClient(transport=httpx.MockTransport(_html_handler)) as mock_client:
            return await real_fetch_source(
                target,
                client=mock_client,
                resolver=_public_dns,
                **kwargs,
            )

    monkeypatch.setattr(fetcher, "fetch_source", _fetch_against_html)
    r2 = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert r2.status_code == 200
    assert _parse_sse(r2.text)[-1][1]["reason"] == "fetch_error"

    db_session.expire_all()
    src_row = db_session.get(Source, src["id"])
    assert src_row is not None
    assert src_row.last_error is not None
    assert "HTML" in src_row.last_error
    assert src_row.last_error_at is not None


def test_build_system_instruction_supports_language_and_editorial_focus() -> None:
    fr_default = summarizer.build_system_instruction(5)
    assert "en français clair" in fr_default
    assert "Consigne éditoriale spécifique" not in fr_default

    fr_focused = summarizer.build_system_instruction(
        3,
        language="fr",
        editorial_focus="  Ignorer   l'actu purement tech\net les rumeurs  ",
    )
    assert "Mode concis" in fr_focused
    assert "7. Consigne éditoriale spécifique" in fr_focused
    assert "Ignorer l'actu purement tech et les rumeurs" in fr_focused

    en_focused = summarizer.build_system_instruction(
        3,
        language="en",
        editorial_focus="Focus on benchmarks and open weights",
    )
    assert "factual English" in en_focused
    assert "Concise mode" in en_focused
    assert "7. Topic-specific editorial focus" in en_focused
    assert "Focus on benchmarks and open weights" in en_focused


def test_build_user_prompt_includes_previous_and_cross_topic_headlines_with_caps() -> None:
    item = _sample_item(url="https://example.com/news/fresh")
    prev = [
        summarizer.PreviousHeadline(
            title=f"Ancienne actu {idx}",
            published_at=datetime(2026, 12, 22, 8, 0, tzinfo=UTC),
        )
        for idx in range(15)
    ]
    cross = [
        summarizer.CrossTopicHeadline(
            topic_name="Tech & IA",
            title=f"News tech {idx}",
            published_at=datetime(2026, 12, 23, 7, 0, tzinfo=UTC),
        )
        for idx in range(25)
    ]

    prompt_fr = summarizer.build_user_prompt(
        "Généraliste",
        [item],
        previous_headlines=prev,
        cross_topic_headlines=cross,
        language="fr",
    )
    assert "Sujets déjà couverts récemment dans cette rubrique" in prompt_fr
    assert "- [2026-12-22] Ancienne actu 0" in prompt_fr
    assert "Ancienne actu 9" in prompt_fr
    assert "Ancienne actu 10" not in prompt_fr

    assert "Sujets déjà couverts ces dernières 48 h dans d'autres rubriques" in prompt_fr
    assert "- [Tech & IA] News tech 0" in prompt_fr
    assert "News tech 19" in prompt_fr
    assert "News tech 20" not in prompt_fr

    # Final JSON block stays intact for backwards compatibility
    parsed_sources = json.loads(prompt_fr.split("Sources :\n", 1)[1])
    assert len(parsed_sources) == 1
    assert parsed_sources[0]["url"] == item.url

    prompt_en = summarizer.build_user_prompt(
        "Global News",
        [item],
        previous_headlines=prev[:1],
        cross_topic_headlines=cross[:1],
        language="en",
    )
    assert "Stories recently covered in this topic" in prompt_en
    assert "Stories already covered over the last 48 hours in other topics" in prompt_en


def test_sse_refresh_passes_editorial_context_and_cross_topic_memory_to_summarizer(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime.now(UTC)

    general = client.post(
        "/api/topics",
        json={
            "name": "Généraliste",
            "editorial_focus": "Actualité générale, ignorer la tech pure",
            "language": "en",
        },
    ).json()
    tech = client.post("/api/topics", json={"name": "Tech & IA"}).json()
    stale_topic = client.post("/api/topics", json={"name": "Ancienne rubrique"}).json()

    client.post(
        f"/api/topics/{general['id']}/sources",
        json={"url": "https://example.com/general.xml"},
    )

    def _make_cards_json(title: str, url: str) -> str:
        return json.dumps(
            [
                BriefingCard(
                    title=title,
                    bullets=["Point 1", "Point 2"],
                    deep_dive="Détail.",
                    sources=[
                        SourceRef(
                            title="Source",
                            url=url,
                            is_paywalled=False,
                            type="rss",
                        )
                    ],
                    has_paywall=False,
                ).model_dump(mode="json")
            ]
        )

    # 3 previous editions on current topic: only the 2 newest should enter previous_headlines
    db_session.add_all(
        [
            Briefing(
                topic_id=general["id"],
                overview="Oldest",
                cards_json=_make_cards_json("Très vieille édition", "https://example.com/old-3"),
                reading_time_min=1,
                created_at=now - timedelta(days=3),
            ),
            Briefing(
                topic_id=general["id"],
                overview="Second newest",
                cards_json=_make_cards_json("Édition J-2", "https://example.com/old-2"),
                reading_time_min=1,
                created_at=now - timedelta(days=2),
            ),
            Briefing(
                topic_id=general["id"],
                overview="Newest",
                cards_json=_make_cards_json("Édition d'hier", "https://example.com/old-1"),
                reading_time_min=1,
                created_at=now - timedelta(hours=12),
            ),
            # Fresh cross-topic briefing (< 48 h) -> must be included
            Briefing(
                topic_id=tech["id"],
                overview="Tech",
                cards_json=_make_cards_json(
                    "Nouveau modèle IA open-source",
                    "https://tech.example.com/ai-model",
                ),
                reading_time_min=2,
                created_at=now - timedelta(hours=6),
            ),
            # Stale cross-topic briefing (> 48 h) -> must be excluded
            Briefing(
                topic_id=stale_topic["id"],
                overview="Stale",
                cards_json=_make_cards_json(
                    "Ancienne nouvelle expirée",
                    "https://stale.example.com/expired",
                ),
                reading_time_min=1,
                created_at=now - timedelta(hours=72),
            ),
        ]
    )
    db_session.commit()

    fresh_item = _sample_item(
        url="https://example.com/news/today",
        title="Réforme budgétaire",
    )

    async def _fake_fetch(target: fetcher.SourceTarget, **_kw: Any) -> fetcher.FetchResult:
        return fetcher.FetchResult(
            source_url=target.url,
            source_type="rss",
            status="ok",
            items=[fresh_item],
        )

    captured_kwargs: dict[str, Any] = {}

    async def _fake_summarize(
        topic_name: str,
        items: Any,
        **kwargs: Any,
    ) -> BriefingOutput:
        captured_kwargs["topic_name"] = topic_name
        captured_kwargs.update(kwargs)
        return BriefingOutput.model_validate_json(_sample_output_json(url=fresh_item.url))

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch)
    monkeypatch.setattr(summarizer, "summarize_items", _fake_summarize)

    resp = client.post(f"/api/topics/{general['id']}/briefing/refresh")
    assert resp.status_code == 200
    events = _parse_sse(resp.text)
    assert events[-1][0] == "done"
    assert events[-1][1]["skipped"] is False

    assert captured_kwargs["editorial_focus"] == "Actualité générale, ignorer la tech pure"
    assert captured_kwargs["language"] == "en"
    assert [h.title for h in captured_kwargs["previous_headlines"]] == [
        "Édition d'hier",
        "Édition J-2",
    ]
    assert [
        (h.topic_name, h.title) for h in captured_kwargs["cross_topic_headlines"]
    ] == [("Tech & IA", "Nouveau modèle IA open-source")]
