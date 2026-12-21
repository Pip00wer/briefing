"""Offline unit and integration tests for AI model discovery, selection, limits, and usage."""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.config import get_settings
from app.models import AIUsageLog
from app.schemas import BriefingCard, BriefingOutput, SourceRef
from app.services import ai_models, fetcher, summarizer


class _FakeAsyncPager:
    def __init__(self, items: list[Any]) -> None:
        self._items = items

    async def __aiter__(self) -> AsyncIterator[Any]:
        for item in self._items:
            yield item


class _FakeAsyncModels:
    def __init__(
        self,
        *,
        models_list: list[Any] | Callable[[], list[Any]] | None = None,
        list_error: Exception | None = None,
        generate_handler: Callable[..., Any] | None = None,
    ) -> None:
        self._models_list = models_list
        self._list_error = list_error
        self._generate_handler = generate_handler
        self.list_calls = 0
        self.generate_calls: list[dict[str, Any]] = []

    async def list(self, *, config: Any = None) -> _FakeAsyncPager:  # noqa: ARG002
        self.list_calls += 1
        if self._list_error is not None:
            raise self._list_error
        items = self._models_list() if callable(self._models_list) else (self._models_list or [])
        return _FakeAsyncPager(items)

    async def generate_content(
        self,
        *,
        model: str,
        contents: str,
        config: Any,
    ) -> Any:
        self.generate_calls.append({"model": model, "contents": contents, "config": config})
        if self._generate_handler is None:
            raise RuntimeError("No generate handler configured")
        result = self._generate_handler(
            model=model,
            contents=contents,
            config=config,
            call_no=len(self.generate_calls),
        )
        if isinstance(result, Exception):
            raise result
        return result


class _FakeGenAIClient:
    def __init__(self, models_service: _FakeAsyncModels) -> None:
        self.models = models_service
        self.aio = SimpleNamespace(models=models_service)


def _raw_model(
    name: str,
    *,
    display_name: str | None = None,
    supported_actions: list[str] | None = None,
    input_token_limit: int = 1_048_576,
    output_token_limit: int = 8192,
    thinking: bool = False,
) -> SimpleNamespace:
    return SimpleNamespace(
        name=name,
        display_name=display_name or name.removeprefix("models/"),
        description=f"Description for {name}",
        version="1.0",
        supported_actions=(
            supported_actions if supported_actions is not None else ["generateContent"]
        ),
        input_token_limit=input_token_limit,
        output_token_limit=output_token_limit,
        thinking=thinking,
    )


@pytest.fixture(autouse=True)
def _reset_state(monkeypatch: pytest.MonkeyPatch) -> None:
    ai_models.clear_model_list_cache()
    summarizer.clear_client_cache()
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyFakeModelsTestKey12345")
    monkeypatch.setenv("GEMINI_MODEL", "gemini-2.5-flash")
    monkeypatch.setenv("GEMINI_FALLBACK_MODEL", "gemini-2.5-flash-lite")
    get_settings.cache_clear()


def test_list_models_filters_non_text_and_caches(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_models = _FakeAsyncModels(
        models_list=[
            _raw_model("models/gemini-2.5-flash", display_name="Gemini 2.5 Flash", thinking=True),
            _raw_model("models/gemini-2.5-flash-lite", display_name="Gemini 2.5 Flash-Lite"),
            _raw_model("models/gemini-2.5-flash-image", display_name="Gemini Image"),
            _raw_model("models/gemini-2.5-flash-tts", display_name="Gemini TTS"),
            _raw_model("models/gemma-3-27b-it", display_name="Gemma 3"),
            _raw_model(
                "models/gemini-embedding-001",
                display_name="Gemini Embedding",
                supported_actions=["embedContent"],
            ),
            _raw_model("models/imagen-3.0-generate-002", display_name="Imagen 3"),
        ]
    )
    fake_client = _FakeGenAIClient(fake_models)
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: fake_client)

    res1 = client.get("/api/models")
    assert res1.status_code == 200
    body1 = res1.json()
    assert body1["list_source"] == "api"
    assert body1["primary_model"] == "gemini-2.5-flash"
    assert body1["fallback_model"] == "gemini-2.5-flash-lite"
    assert [m["id"] for m in body1["models"]] == ["gemini-2.5-flash", "gemini-2.5-flash-lite"]
    assert body1["models"][0]["thinking_supported"] is True
    assert fake_models.list_calls == 1

    # Second call uses TTL cache
    res2 = client.get("/api/models")
    assert res2.status_code == 200
    assert res2.json()["list_source"] == "cache"
    assert fake_models.list_calls == 1

    # Explicit refresh=true hits API again
    res3 = client.get("/api/models?refresh=true")
    assert res3.status_code == 200
    assert res3.json()["list_source"] == "api"
    assert fake_models.list_calls == 2


def test_select_and_reset_models_and_manual_limits(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_models = _FakeAsyncModels(
        models_list=[
            _raw_model("models/gemini-2.5-flash", display_name="Gemini 2.5 Flash", thinking=True),
            _raw_model("models/gemini-2.5-pro", display_name="Gemini 2.5 Pro", thinking=True),
            _raw_model("models/gemini-2.5-flash-lite", display_name="Gemini 2.5 Flash-Lite"),
        ]
    )
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: _FakeGenAIClient(fake_models))

    # Reject unknown model
    bad_res = client.put(
        "/api/models/selection",
        json={"primary_model": "gemini-does-not-exist", "fallback_model": None},
    )
    assert bad_res.status_code == 422

    # Save valid custom selection with explicit fallback disabled (null)
    put_res = client.put(
        "/api/models/selection",
        json={"primary_model": "gemini-2.5-pro", "fallback_model": None},
    )
    assert put_res.status_code == 200
    put_body = put_res.json()
    assert put_body["primary_model"] == "gemini-2.5-pro"
    assert put_body["fallback_model"] is None
    assert put_body["configured_primary_model"] == "gemini-2.5-pro"

    # Update manual limits for gemini-2.5-pro
    lim_res = client.put(
        "/api/models/gemini-2.5-pro/limits",
        json={"rpm_limit": 5, "tpm_limit": 250000, "rpd_limit": 100},
    )
    assert lim_res.status_code == 200
    pro_entry = next(m for m in lim_res.json()["models"] if m["id"] == "gemini-2.5-pro")
    assert pro_entry["rpm_limit"] == 5
    assert pro_entry["tpm_limit"] == 250000
    assert pro_entry["rpd_limit"] == 100

    # Clear manual limits
    clear_lim = client.put(
        "/api/models/gemini-2.5-pro/limits",
        json={"rpm_limit": None, "tpm_limit": None, "rpd_limit": None},
    )
    assert clear_lim.status_code == 200
    pro_cleared = next(m for m in clear_lim.json()["models"] if m["id"] == "gemini-2.5-pro")
    assert pro_cleared["rpm_limit"] is None
    assert pro_cleared["tpm_limit"] is None
    assert pro_cleared["rpd_limit"] is None

    # Unknown model limit -> 404
    unknown_lim = client.put(
        "/api/models/gemini-unknown/limits",
        json={"rpm_limit": 10, "tpm_limit": None, "rpd_limit": None},
    )
    assert unknown_lim.status_code == 404

    # Reset selection to .env defaults
    del_res = client.delete("/api/models/selection")
    assert del_res.status_code == 200
    del_body = del_res.json()
    assert del_body["primary_model"] == "gemini-2.5-flash"
    assert del_body["fallback_model"] == "gemini-2.5-flash-lite"
    assert del_body["configured_primary_model"] is None


def test_pacific_day_start_and_usage_windows(db_session: Session) -> None:
    # 2026-12-21 15:00 UTC is 2026-12-21 07:00 PST (UTC-8) -> midnight PST = 08:00 UTC
    now = datetime(2026, 12, 21, 15, 0, 0, tzinfo=UTC)
    pacific_start = ai_models.compute_pacific_day_start_utc(now)
    assert pacific_start == datetime(2026, 12, 21, 8, 0, 0, tzinfo=UTC)

    logs = [
        # Within 60s & Pacific day
        AIUsageLog(
            created_at=now - timedelta(seconds=20),
            model_name="gemini-2.5-flash",
            operation="summarize",
            status="ok",
            prompt_tokens=100,
            candidates_tokens=50,
            total_tokens=150,
        ),
        # Within 60s & Pacific day (503 error)
        AIUsageLog(
            created_at=now - timedelta(seconds=10),
            model_name="gemini-2.5-flash",
            operation="summarize",
            status="unavailable",
            error_code="503",
        ),
        # Older than 60s, still within Pacific day
        AIUsageLog(
            created_at=now - timedelta(hours=2),
            model_name="gemini-2.5-flash",
            operation="discover",
            status="rate_limited",
            error_code="429",
        ),
        # Before Pacific midnight (07:30 UTC) but still within 24h window
        AIUsageLog(
            created_at=now - timedelta(hours=7, minutes=30),
            model_name="gemini-2.5-flash",
            operation="summarize",
            status="ok",
            prompt_tokens=200,
            candidates_tokens=100,
            total_tokens=300,
        ),
    ]
    for item in logs:
        db_session.add(item)
    db_session.commit()

    usage_map = ai_models.get_models_usage_map(db_session, now=now)
    usage = usage_map["gemini-2.5-flash"]
    assert usage.rpm_used == 2
    assert usage.tpm_used == 150
    assert usage.rpd_used == 3
    assert usage.total_requests_24h == 4
    assert usage.total_tokens_24h == 450
    assert usage.ok_24h == 2
    assert usage.unavailable_24h == 1
    assert usage.rate_limited_24h == 1
    assert usage.last_error_status == "unavailable"


def test_refresh_and_discover_use_selected_models_and_record_usage(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(summarizer, "TRANSIENT_RETRY_DELAYS", (0.0,))
    monkeypatch.setattr(summarizer, "RATE_LIMIT_RETRY_DELAYS", (0.0,))

    output_json = BriefingOutput(
        overview="Résumé du jour.",
        reading_time_min=1,
        cards=[
            BriefingCard(
                title="Nouvelle sortie",
                bullets=["Point 1", "Point 2"],
                deep_dive="Détail complet.",
                sources=[
                    SourceRef(
                        title="Article",
                        url="https://example.com/post-1",
                        is_paywalled=False,
                        type="rss",
                    )
                ],
                has_paywall=False,
            )
        ],
    ).model_dump_json()

    def _handle_generate(*, model: str, **_kwargs: Any) -> Any:
        if model == "gemini-2.5-pro":
            err = RuntimeError("503 UNAVAILABLE")
            err.code = 503  # type: ignore[attr-defined]
            raise err
        return SimpleNamespace(
            text=output_json,
            usage_metadata=SimpleNamespace(
                prompt_token_count=400,
                candidates_token_count=120,
                thoughts_token_count=10,
                total_token_count=530,
            ),
        )

    fake_models = _FakeAsyncModels(
        models_list=[
            _raw_model("models/gemini-2.5-pro", display_name="Gemini 2.5 Pro", thinking=True),
            _raw_model("models/gemini-2.5-flash", display_name="Gemini 2.5 Flash", thinking=True),
        ],
        generate_handler=_handle_generate,
    )
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: _FakeGenAIClient(fake_models))

    # Select pro as primary and flash as fallback
    sel_res = client.put(
        "/api/models/selection",
        json={"primary_model": "gemini-2.5-pro", "fallback_model": "gemini-2.5-flash"},
    )
    assert sel_res.status_code == 200

    # Create topic & attach a mocked RSS source
    topic = client.post("/api/topics", json={"name": "Veille Tech"}).json()
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://example.com/feed.xml", "title": "Blog Tech"},
    )

    async def _fake_fetch_source(target: Any, **_kwargs: Any) -> fetcher.FetchResult:
        url = target.url if hasattr(target, "url") else str(target)
        return fetcher.FetchResult(
            source_url=url,
            source_type="rss",
            status="ok",
            items=[
                fetcher.FetchedItem(
                    url="https://example.com/post-1",
                    title="Article",
                    content="Contenu complet",
                    published_at=datetime.now(UTC) - timedelta(hours=1),
                    source_type="rss",
                )
            ],
        )

    monkeypatch.setattr(fetcher, "fetch_source", _fake_fetch_source)

    refresh_res = client.post(f"/api/topics/{topic['id']}/briefing/refresh")
    assert refresh_res.status_code == 200
    assert "event: done" in refresh_res.text

    # Primary failed twice with 503 (1 initial + 1 retry), then fallback succeeded
    assert [c["model"] for c in fake_models.generate_calls] == [
        "gemini-2.5-pro",
        "gemini-2.5-pro",
        "gemini-2.5-flash",
    ]

    logs = list(db_session.exec(select(AIUsageLog).order_by(AIUsageLog.id)).all())
    assert [(row.model_name, row.status, row.total_tokens) for row in logs] == [
        ("gemini-2.5-pro", "unavailable", 0),
        ("gemini-2.5-pro", "unavailable", 0),
        ("gemini-2.5-flash", "ok", 530),
    ]

    overview = client.get("/api/models").json()
    by_id = {m["id"]: m for m in overview["models"]}
    assert by_id["gemini-2.5-pro"]["usage"]["unavailable_24h"] == 2
    assert by_id["gemini-2.5-flash"]["usage"]["ok_24h"] == 1
    assert by_id["gemini-2.5-flash"]["usage"]["total_tokens_24h"] == 530


def test_list_models_falls_back_gracefully_on_transient_api_error(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    err = RuntimeError("503 UNAVAILABLE")
    err.code = 503  # type: ignore[attr-defined]
    fake_models = _FakeAsyncModels(list_error=err)
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: _FakeGenAIClient(fake_models))

    res = client.get("/api/models")
    assert res.status_code == 200
    body = res.json()
    assert body["list_source"] == "fallback"
    assert body["notice"] is not None
    assert {m["id"] for m in body["models"]} == {"gemini-2.5-flash", "gemini-2.5-flash-lite"}
    assert all(m["from_api"] is False for m in body["models"])


def test_discover_sources_uses_selected_model_and_records_usage(
    client: TestClient,
    db_session: Session,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake_models = _FakeAsyncModels(
        models_list=[
            _raw_model("models/gemini-2.5-flash", display_name="Gemini 2.5 Flash"),
            _raw_model("models/gemini-2.5-pro", display_name="Gemini 2.5 Pro"),
        ],
        generate_handler=lambda **_kwargs: SimpleNamespace(
            text=(
                '{"suggestions": [{"title": "Python Blog", '
                '"url": "https://blog.python.org/feeds/posts/default", '
                '"description": "Blog officiel."}]}'
            ),
            candidates=[
                SimpleNamespace(
                    grounding_metadata=SimpleNamespace(
                        web_search_queries=["python rss"],
                        grounding_chunks=[SimpleNamespace()],
                    )
                )
            ],
            usage_metadata=SimpleNamespace(
                prompt_token_count=120,
                candidates_token_count=80,
                thoughts_token_count=0,
                total_token_count=200,
            ),
        ),
    )
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: _FakeGenAIClient(fake_models))

    async def _public_dns(_host: str, _port: int) -> list[str]:
        return ["93.184.216.34"]

    monkeypatch.setattr(fetcher, "_default_dns_resolve", _public_dns)

    client.put(
        "/api/models/selection",
        json={"primary_model": "gemini-2.5-pro", "fallback_model": None},
    )
    topic = client.post("/api/topics", json={"name": "Python"}).json()

    res = client.post(
        f"/api/topics/{topic['id']}/sources/discover",
        json={"query": "python blog", "lang": "en"},
    )
    assert res.status_code == 200
    assert fake_models.generate_calls[0]["model"] == "gemini-2.5-pro"

    logs = list(db_session.exec(select(AIUsageLog)).all())
    assert len(logs) == 1
    assert logs[0].operation == "discover"
    assert logs[0].model_name == "gemini-2.5-pro"
    assert logs[0].status == "ok"
    assert logs[0].total_tokens == 200
