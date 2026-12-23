"""Offline unit tests for services/discoverer.py and POST /api/topics/{id}/sources/discover."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import get_settings
from app.services import discoverer, fetcher, summarizer

_VALID_RSS_BYTES = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Flux Officiel</title>
    <item>
      <title>Premier billet</title>
      <link>https://example.com/posts/1</link>
      <description>Resume du premier billet.</description>
    </item>
  </channel>
</rss>
"""

_VALID_ATOM_BYTES = b"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Pydantic Releases</title>
  <entry>
    <id>tag:github.com,2008:Repository/1/v2.10.0</id>
    <title>v2.10.0</title>
    <link href="https://github.com/pydantic/pydantic/releases/tag/v2.10.0"/>
    <content type="html">&lt;p&gt;Release notes.&lt;/p&gt;</content>
  </entry>
</feed>
"""


def _make_valid_feed_http_client(
    requested_urls: list[str] | None = None,
) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if requested_urls is not None:
            requested_urls.append(url)
        if url.endswith("/releases.atom"):
            return httpx.Response(
                200,
                headers={"Content-Type": "application/atom+xml"},
                content=_VALID_ATOM_BYTES,
            )
        return httpx.Response(
            200,
            headers={"Content-Type": "application/rss+xml"},
            content=_VALID_RSS_BYTES,
        )

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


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

    probed_urls: list[str] = []

    async def _run() -> tuple[list[Any], bool, str | None]:
        async with _make_valid_feed_http_client(probed_urls) as http_client:
            return await discoverer.discover_sources(
                query="Python",
                topic_name="Écosystème Python",
                lang="fr",
                max_results=6,
                existing_urls=["https://github.com/fastapi/fastapi/releases.atom"],
                client=fake_client,
                http_client=http_client,
                resolver=_mixed_dns,
            )

    suggestions, grounding_used, notice = asyncio.run(_run())

    assert grounding_used is True
    assert notice is None
    assert len(fake_client.models.calls) == 1
    first_config = fake_client.models.calls[0]["config"]
    assert first_config.tools is not None
    assert len(first_config.tools) == 1
    assert first_config.tools[0].google_search is not None

    # Only unique non-SSRF, non-existing candidates are probed (no duplicate GitHub probe)
    assert probed_urls == [
        "https://github.com/pydantic/pydantic/releases.atom",
        "https://blog.python.org/feeds/posts/default",
    ]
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

    async def _run() -> tuple[list[Any], bool, str | None]:
        async with _make_valid_feed_http_client() as http_client:
            return await discoverer.discover_sources(
                query="Rust",
                topic_name="Rust",
                lang="en",
                client=fake_client,
                http_client=http_client,
                resolver=_mixed_dns,
            )

    suggestions, grounding_used, notice = asyncio.run(_run())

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

    async def _fake_probe(
        target: fetcher.SourceTarget | str,
        **_kw: Any,
    ) -> fetcher.FetchResult:
        url = target if isinstance(target, str) else target.url
        return fetcher.FetchResult(
            source_url=url,
            source_type="rss",
            status="ok",
            feed_title="Krebs on Security",
            items=[
                fetcher.FetchedItem(
                    url="https://krebsonsecurity.com/post-1",
                    title="Post 1",
                    content="Résumé.",
                    published_at=None,
                    source_type="rss",
                )
            ],
        )

    monkeypatch.setattr(fetcher, "fetch_source", _fake_probe)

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

        async def _run() -> tuple[list[Any], bool, str | None]:
            async with _make_valid_feed_http_client() as http_client:
                return await discoverer.discover_sources(
                    query="Rust",
                    topic_name="Rust",
                    client=fake_client,
                    http_client=http_client,
                    resolver=_mixed_dns,
                )

        suggestions, grounding_used, _notice = asyncio.run(_run())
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

    async def _run() -> tuple[list[Any], bool, str | None]:
        async with _make_valid_feed_http_client() as http_client:
            return await discoverer.discover_sources(
                query="Python",
                topic_name="Python",
                client=fake_client,
                http_client=http_client,
                resolver=_mixed_dns,
            )

    suggestions, grounding_used, notice = asyncio.run(_run())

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


def test_discover_sources_probes_feeds_filters_broken_empty_and_recovers_title(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(discoverer, "PROBE_CONCURRENCY", 2)

    old_valid_rss = b"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Vrai Titre RSS</title>
    <item>
      <title>Ancien article toujours actif</title>
      <link>https://valid.example.com/posts/old-but-active</link>
      <pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate>
      <description>Billet ancien conserve car max_age=None lors de la sonde.</description>
    </item>
  </channel>
</rss>
"""
    empty_atom = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<feed xmlns="http://www.w3.org/2005/Atom"><title>Repo Sans Releases</title></feed>'
    )
    html_page = b"<!DOCTYPE html><html><head><title>Site Web</title></head><body>Hi</body></html>"
    broken_xml = b"<?xml version='1.0'?><rss><channel><broken"

    in_flight = 0
    max_in_flight = 0
    requested_urls: list[str] = []

    async def probe_handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, max_in_flight
        url = str(request.url)
        requested_urls.append(url)
        in_flight += 1
        max_in_flight = max(max_in_flight, in_flight)
        try:
            await asyncio.sleep(0.02)
            if "not-found.example.com" in url:
                return httpx.Response(404, content=b"Not Found")
            if "html.example.com" in url:
                return httpx.Response(
                    200,
                    headers={"Content-Type": "text/html"},
                    content=html_page,
                )
            if "broken.example.com" in url:
                return httpx.Response(
                    200,
                    headers={"Content-Type": "application/xml"},
                    content=broken_xml,
                )
            if "timeout.example.com" in url:
                raise httpx.ReadTimeout("Simulated timeout")
            if "github.com/org/no-releases" in url:
                return httpx.Response(
                    200,
                    headers={"Content-Type": "application/atom+xml"},
                    content=empty_atom,
                )
            if "valid.example.com" in url:
                return httpx.Response(
                    200,
                    headers={"Content-Type": "application/rss+xml"},
                    content=old_valid_rss,
                )
            if "github.com/pydantic/pydantic" in url:
                return httpx.Response(
                    200,
                    headers={"Content-Type": "application/atom+xml"},
                    content=_VALID_ATOM_BYTES,
                )
            return httpx.Response(500)
        finally:
            in_flight -= 1

    fake_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(
            text=json.dumps(
                {
                    "suggestions": [
                        {"title": "Lien mort", "url": "https://not-found.example.com/feed.xml"},
                        {"title": "Page HTML", "url": "https://html.example.com/blog"},
                        {"title": "XML cassé", "url": "https://broken.example.com/rss"},
                        {"title": "Trop lent", "url": "https://timeout.example.com/feed"},
                        {"title": "Sans release", "url": "https://github.com/org/no-releases"},
                        {
                            "title": "   ",
                            "url": "https://valid.example.com/rss.xml",
                            "description": "Titre vide remplacé par celui du flux.",
                        },
                        {
                            "url": "https://github.com/pydantic/pydantic",
                            "description": "Titre omis remplacé par celui du flux Atom.",
                        },
                    ]
                }
            ),
            candidates=[
                SimpleNamespace(
                    grounding_metadata=SimpleNamespace(
                        web_search_queries=["test"],
                        grounding_chunks=[],
                    )
                )
            ],
        )
    )

    async def _run() -> tuple[list[Any], bool, str | None]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(probe_handler)) as http_client:
            return await discoverer.discover_sources(
                query="Python",
                topic_name="Python",
                client=fake_client,
                http_client=http_client,
                resolver=_mixed_dns,
            )

    suggestions, grounding_used, notice = asyncio.run(_run())

    assert grounding_used is True
    assert notice is None
    assert max_in_flight == 2
    # Must never fetch article HTML links inside the probed feeds
    assert "https://valid.example.com/posts/old-but-active" not in requested_urls
    assert [(s.url, s.title, s.type) for s in suggestions] == [
        ("https://valid.example.com/rss.xml", "Vrai Titre RSS", "rss"),
        (
            "https://github.com/pydantic/pydantic/releases.atom",
            "Pydantic Releases",
            "github_release",
        ),
    ]

    # When every LLM suggestion fails live probing, return a clear French notice
    all_dead_client = _FakeGenAIClient(
        lambda **_kw: SimpleNamespace(
            text=json.dumps(
                {
                    "suggestions": [
                        {"title": "Mort", "url": "https://not-found.example.com/feed.xml"},
                    ]
                }
            ),
            candidates=[
                SimpleNamespace(
                    grounding_metadata=SimpleNamespace(
                        web_search_queries=["dead"],
                        grounding_chunks=[],
                    )
                )
            ],
        )
    )

    async def _run_all_dead() -> tuple[list[Any], bool, str | None]:
        async with httpx.AsyncClient(transport=httpx.MockTransport(probe_handler)) as http_client:
            return await discoverer.discover_sources(
                query="Dead",
                topic_name="Dead",
                client=all_dead_client,
                http_client=http_client,
                resolver=_mixed_dns,
            )

    dead_suggestions, _, dead_notice = asyncio.run(_run_all_dead())
    assert dead_suggestions == []
    assert dead_notice is not None
    assert "flux RSS/Atom actif" in dead_notice


def test_discover_topic_sources_excludes_urls_attached_to_other_topics(
    client: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    t1 = client.post("/api/topics", json={"name": "Tech"}).json()
    t2 = client.post("/api/topics", json={"name": "Généraliste"}).json()

    client.post(
        f"/api/topics/{t1['id']}/sources",
        json={"url": "https://example.com/already-in-tech.xml"},
    )
    client.post(
        f"/api/topics/{t2['id']}/sources",
        json={"url": "https://example.com/already-in-general.xml"},
    )

    captured_existing: list[set[str]] = []

    async def _fake_discover(**kwargs: Any) -> tuple[list[Any], bool, str | None]:
        captured_existing.append(set(kwargs.get("existing_urls") or ()))
        return [], True, None

    monkeypatch.setattr(discoverer, "discover_sources", _fake_discover)

    resp = client.post(
        f"/api/topics/{t2['id']}/sources/discover",
        json={"query": "actualité tech", "lang": "fr"},
    )
    assert resp.status_code == 200
    assert captured_existing == [
        {
            "https://example.com/already-in-tech.xml",
            "https://example.com/already-in-general.xml",
        }
    ]
