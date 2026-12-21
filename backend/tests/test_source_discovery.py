"""Offline unit tests for services/discoverer.py and POST /api/topics/{id}/sources/discover."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.services import discoverer, fetcher, summarizer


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


async def _mixed_dns(host: str, _port: int) -> list[str]:
    if host == "private-dns.example.com":
        return ["192.168.1.50"]
    if host == "unresolvable.example.invalid":
        raise fetcher.SSRFBlockedError("DNS resolution failed")
    return ["93.184.216.34"]


@pytest.fixture(autouse=True)
def _reset_caches(monkeypatch: pytest.MonkeyPatch) -> None:
    summarizer.clear_client_cache()
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaSyFakeDiscoveryKeyForTests123")
    get_settings.cache_clear()


def test_discover_sources_filters_ssrf_duplicates_and_normalizes_github() -> None:
    fenced_json = (
        "Voici les sources trouvées :\n```json\n"
        + json.dumps(
            {
                "suggestions": [
                    {
                        "title": "Déjà attachée",
                        "url": "https://github.com/fastapi/fastapi",
                        "description": "Doublon via normalisation releases.atom.",
                    },
                    {
                        "title": "Localhost SSRF",
                        "url": "http://localhost:8000/feed.xml",
                        "description": "Doit être bloquée.",
                    },
                    {
                        "title": "Loopback IP SSRF",
                        "url": "http://127.0.0.1/rss",
                        "description": "Doit être bloquée.",
                    },
                    {
                        "title": "Metadata SSRF",
                        "url": "http://169.254.169.254/latest/meta-data/",
                        "description": "Doit être bloquée.",
                    },
                    {
                        "title": "Private DNS SSRF",
                        "url": "https://private-dns.example.com/feed.xml",
                        "description": "Doit être bloquée.",
                    },
                    {
                        "title": "Unresolvable host",
                        "url": "https://unresolvable.example.invalid/rss",
                        "description": "Domaine inexistant.",
                    },
                    {
                        "title": "Redirect proxy",
                        "url": "https://vertexaisearch.cloud.google.com/grounding-api-redirect/xyz",
                        "description": "Lien interne de grounding.",
                    },
                    {
                        "title": "FTP invalid scheme",
                        "url": "ftp://files.example.com/feed.xml",
                        "description": "Schéma interdit.",
                    },
                    {
                        "title": "Pydantic Releases",
                        "url": "https://github.com/pydantic/pydantic",
                        "description": "Suivi des nouvelles versions de Pydantic.",
                    },
                    {
                        "title": "Pydantic Releases (doublon)",
                        "url": "https://github.com/pydantic/pydantic/releases.atom",
                        "description": "Doublon dans la même réponse.",
                    },
                    {
                        "title": "Python Insider",
                        "url": "https://blog.python.org/feeds/posts/default",
                        "description": "Blog officiel de l'équipe Python.",
                    },
                ]
            },
            ensure_ascii=False,
        )
        + "\n```"
    )

    fake_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(
            text=fenced_json,
            candidates=[
                SimpleNamespace(
                    grounding_metadata=SimpleNamespace(
                        web_search_queries=["python rss feeds"],
                        grounding_chunks=[],
                    )
                )
            ],
        )
    )

    suggestions, grounding_used, notice = asyncio.run(
        discoverer.discover_sources(
            query="Python",
            topic_name="Écosystème Python",
            lang="fr",
            max_results=6,
            existing_urls=["https://github.com/fastapi/fastapi/releases.atom"],
            client=fake_client,
            resolver=_mixed_dns,
        )
    )

    assert grounding_used is True
    assert notice is None
    assert len(fake_client.models.calls) == 1
    first_config = fake_client.models.calls[0]["config"]
    assert first_config.tools is not None
    assert len(first_config.tools) == 1
    assert first_config.tools[0].google_search is not None

    assert [item.url for item in suggestions] == [
        "https://github.com/pydantic/pydantic/releases.atom",
        "https://blog.python.org/feeds/posts/default",
    ]
    assert [item.type for item in suggestions] == ["github_release", "rss"]
    assert suggestions[0].title == "Pydantic Releases"
    assert suggestions[0].description == "Suivi des nouvelles versions de Pydantic."


def test_discover_sources_falls_back_cleanly_when_grounding_is_unavailable() -> None:
    def handler(*, call_no: int, config: Any, **_kw: Any) -> Any:
        if call_no == 1:
            assert config.tools is not None
            return RuntimeError("400 INVALID_ARGUMENT: Search grounding is not supported")
        assert config.tools is None
        assert config.response_mime_type == "application/json"
        return SimpleNamespace(
            text=json.dumps(
                {
                    "suggestions": [
                        {
                            "title": "Rust Blog",
                            "url": "https://blog.rust-lang.org/feed.xml",
                            "description": "Annonces officielles du langage Rust.",
                        }
                    ]
                }
            )
        )

    fake_client = _FakeGenAIClient(handler)
    suggestions, grounding_used, notice = asyncio.run(
        discoverer.discover_sources(
            query="Rust",
            topic_name="Rust",
            lang="en",
            client=fake_client,
            resolver=_mixed_dns,
        )
    )

    assert len(fake_client.models.calls) == 2
    assert grounding_used is False
    assert notice is not None
    assert "Grounding" in notice
    assert len(suggestions) == 1
    assert suggestions[0].url == "https://blog.rust-lang.org/feed.xml"


def test_discover_endpoint_success_defaults_to_topic_name_and_filters_attached(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "Cybersécurité"}).json()
    client.post(
        f"/api/topics/{topic['id']}/sources",
        json={"url": "https://cert.ssi.gouv.fr/feed/", "title": "CERT-FR"},
    )

    fake_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(
            text=json.dumps(
                {
                    "suggestions": [
                        {
                            "title": "CERT-FR",
                            "url": "https://cert.ssi.gouv.fr/feed/",
                            "description": "Déjà attachée.",
                        },
                        {
                            "title": "Krebs on Security",
                            "url": "https://krebsonsecurity.com/feed/",
                            "description": "Analyses approfondies sur la sécurité informatique.",
                        },
                    ]
                }
            )
        )
    )

    monkeypatch.setattr(summarizer, "_get_client", lambda _key: fake_client)
    monkeypatch.setattr(fetcher, "_default_dns_resolve", _mixed_dns)

    resp = client.post(f"/api/topics/{topic['id']}/sources/discover", json={})
    assert resp.status_code == 200
    body = resp.json()
    assert body["query"] == "Cybersécurité"
    assert body["grounding_used"] is True
    assert len(body["suggestions"]) == 1
    assert body["suggestions"][0]["url"] == "https://krebsonsecurity.com/feed/"
    assert body["suggestions"][0]["type"] == "rss"

    # Non-existent topic -> 404
    missing = client.post("/api/topics/99999/sources/discover", json={"query": "Rust"})
    assert missing.status_code == 404


def test_discover_endpoint_handles_missing_key_auth_error_and_bad_json(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    topic = client.post("/api/topics", json={"name": "IA Ouverte"}).json()

    # 1. Missing API key -> 503 without leaking secrets
    monkeypatch.setenv("GEMINI_API_KEY", "")
    get_settings.cache_clear()
    missing_resp = client.post(
        f"/api/topics/{topic['id']}/sources/discover",
        json={"query": "LLM open weights", "lang": "en"},
    )
    assert missing_resp.status_code == 503
    assert "GEMINI_API_KEY" in missing_resp.json()["detail"]

    # 2. Invalid API key -> 502 and secret redacted
    fake_secret = "AIzaSySuperSecretKey987654321"
    monkeypatch.setenv("GEMINI_API_KEY", fake_secret)
    get_settings.cache_clear()
    auth_client = _FakeGenAIClient(
        lambda **_kw: (_ for _ in ()).throw(
            RuntimeError(f"401 UNAUTHENTICATED: API key not valid: {fake_secret}")
        )
    )
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: auth_client)

    auth_resp = client.post(f"/api/topics/{topic['id']}/sources/discover", json={})
    assert auth_resp.status_code == 502
    assert fake_secret not in auth_resp.json()["detail"]
    assert "invalide" in auth_resp.json()["detail"].lower()

    # 3. Malformed JSON output -> 502 cleanly
    broken_client = _FakeGenAIClient(lambda **_kw: SimpleNamespace(text="not-json-at-all"))
    monkeypatch.setattr(summarizer, "_get_client", lambda _key: broken_client)

    broken_resp = client.post(f"/api/topics/{topic['id']}/sources/discover", json={})
    assert broken_resp.status_code == 502
    assert "format attendu" in broken_resp.json()["detail"]


def test_discover_sources_uses_minimal_thinking_on_gemini_3_and_retries_400(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from google.genai import errors as genai_errors
    from google.genai import types

    try:
        monkeypatch.setenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
        monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        get_settings.cache_clear()

        def handler(*, call_no: int, config: Any, **_kw: Any) -> Any:
            if call_no == 1:
                assert config.thinking_config is not None
                assert config.thinking_config.thinking_level == types.ThinkingLevel.MINIMAL
                assert config.thinking_config.thinking_budget is None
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
            assert config.tools is not None
            return SimpleNamespace(
                text=json.dumps(
                    {
                        "suggestions": [
                            {
                                "title": "Rust Blog",
                                "url": "https://blog.rust-lang.org/feed.xml",
                                "description": "Blog officiel Rust.",
                            }
                        ]
                    }
                )
            )

        fake_client = _FakeGenAIClient(handler)
        suggestions, grounding_used, _notice = asyncio.run(
            discoverer.discover_sources(
                query="Rust",
                topic_name="Rust",
                client=fake_client,
                resolver=_mixed_dns,
            )
        )
        assert len(fake_client.models.calls) == 2
        assert grounding_used is True
        assert [s.url for s in suggestions] == ["https://blog.rust-lang.org/feed.xml"]
    finally:
        monkeypatch.delenv("GEMINI_MODEL", raising=False)
        monkeypatch.delenv("GEMINI_THINKING_BUDGET", raising=False)
        get_settings.cache_clear()


def test_discover_sources_falls_back_when_grounding_hits_429_rate_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from google.genai import errors as genai_errors

    monkeypatch.setattr(summarizer, "RATE_LIMIT_RETRY_DELAYS", (0.0, 0.0))

    def _err_429() -> genai_errors.ClientError:
        return genai_errors.ClientError(
            429,
            {
                "error": {
                    "code": 429,
                    "message": "You exceeded your current quota.",
                    "status": "RESOURCE_EXHAUSTED",
                }
            },
            None,
        )

    def handler(*, config: Any, **_kw: Any) -> Any:
        if config.tools is not None:
            return _err_429()
        assert config.response_mime_type == "application/json"
        return SimpleNamespace(
            text=json.dumps(
                {
                    "suggestions": [
                        {
                            "title": "Python Insider",
                            "url": "https://blog.python.org/feeds/posts/default",
                            "description": "Blog officiel Python.",
                        }
                    ]
                }
            )
        )

    fake_client = _FakeGenAIClient(handler)
    suggestions, grounding_used, notice = asyncio.run(
        discoverer.discover_sources(
            query="Python",
            topic_name="Python",
            client=fake_client,
            resolver=_mixed_dns,
        )
    )

    assert grounding_used is False
    assert notice is not None
    assert "quota" in notice.lower()
    assert [s.url for s in suggestions] == ["https://blog.python.org/feeds/posts/default"]

    # If even the non-grounded retry hits 429, a clean French SummarizerAPIError is raised
    always_429_client = _FakeGenAIClient(lambda **_kw: _err_429())
    with pytest.raises(summarizer.SummarizerAPIError) as exc_info:
        asyncio.run(
            discoverer.discover_sources(
                query="Python",
                topic_name="Python",
                client=always_429_client,
                resolver=_mixed_dns,
            )
        )
    assert exc_info.value.code == "rate_limited"
    assert "{'error'" not in str(exc_info.value)
