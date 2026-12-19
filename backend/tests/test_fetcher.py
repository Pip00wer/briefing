"""Offline unit tests for services/fetcher.py (no real DNS or HTTP traffic)."""

import asyncio
from collections.abc import AsyncIterator
from unittest.mock import patch

import httpx
import pytest

from app.services import fetcher
from app.services.fetcher import (
    MAX_ITEM_CHARS,
    SourceTarget,
    SSRFBlockedError,
    fetch_source,
    fetch_sources,
    truncate_text,
    validate_url_ssrf,
)

GITHUB_ATOM_FIXTURE = b"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from fastapi</title>
  <entry>
    <id>tag:github.com,2008:Repository/160919119/0.120.0</id>
    <title>0.120.0</title>
    <updated>2026-12-18T10:00:00Z</updated>
    <link rel="alternate" type="text/html"
          href="https://github.com/fastapi/fastapi/releases/tag/0.120.0"/>
    <content type="html">
      &lt;p&gt;Added faster routing validation and improved OpenAPI 3.1 schema support.&lt;/p&gt;
    </content>
  </entry>
</feed>
"""

RSS_FIXTURE = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Journal Tech</title>
    <item>
      <title>Nouveau moteur Python</title>
      <link>https://news.example.com/articles/python-engine</link>
      <guid>article-1</guid>
      <description>Chapô RSS résumant l'annonce majeure du jour.</description>
      <pubDate>Sat, 19 Dec 2026 08:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>
""".encode()


async def _public_dns(_host: str, _port: int) -> list[str]:
    return ["93.184.216.34"]


class _OversizedStream(httpx.AsyncByteStream):
    def __init__(self, chunk_size: int, count: int) -> None:
        self._chunk = b"a" * chunk_size
        self._count = count

    async def __aiter__(self) -> AsyncIterator[bytes]:
        for _ in range(self._count):
            yield self._chunk


def test_github_url_normalizes_and_parses_releases_atom() -> None:
    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        return httpx.Response(
            200,
            headers={"ETag": '"gh-etag-1"', "Content-Type": "application/atom+xml"},
            content=GITHUB_ATOM_FIXTURE,
        )

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://github.com/fastapi/fastapi",
                client=client,
                resolver=_public_dns,
            )

        assert requested_urls == ["https://github.com/fastapi/fastapi/releases.atom"]
        assert result.status == "ok"
        assert result.source_type == "github_release"
        assert result.feed_title == "Release notes from fastapi"
        assert result.etag == '"gh-etag-1"'
        assert len(result.items) == 1
        item = result.items[0]
        assert item.title == "0.120.0"
        assert item.is_paywall is False
        assert "OpenAPI 3.1" in item.content

    asyncio.run(run())


def test_304_not_modified_sends_conditional_headers_and_skips_parsing() -> None:
    captured_headers: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured_headers.update({k.lower(): v for k, v in request.headers.items()})
        return httpx.Response(304, headers={"ETag": '"etag-v1"'})

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with (
                patch.object(fetcher.feedparser, "parse") as mock_parse,
                patch.object(fetcher.trafilatura, "extract") as mock_extract,
            ):
                result = await fetch_source(
                    SourceTarget(
                        url="https://news.example.com/rss.xml",
                        etag='"etag-v1"',
                        last_modified="Sat, 19 Dec 2026 07:00:00 GMT",
                    ),
                    client=client,
                    resolver=_public_dns,
                )
                mock_parse.assert_not_called()
                mock_extract.assert_not_called()

        assert captured_headers["if-none-match"] == '"etag-v1"'
        assert captured_headers["if-modified-since"] == "Sat, 19 Dec 2026 07:00:00 GMT"
        assert result.status == "not_modified"
        assert result.status_code == 304
        assert result.items == []

    asyncio.run(run())


@pytest.mark.parametrize(
    "blocked_url",
    [
        "file:///etc/passwd",
        "ftp://example.com/feed.xml",
        "http://user:pass@example.com/feed.xml",
        "http://127.0.0.1/feed.xml",
        "http://10.0.0.5/internal",
        "http://192.168.1.10/rss",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::1]/feed.xml",
        "http://[::ffff:127.0.0.1]/feed.xml",
    ],
)
def test_ssrf_blocks_disallowed_schemes_and_literal_ips(blocked_url: str) -> None:
    async def run() -> None:
        with pytest.raises(SSRFBlockedError):
            await validate_url_ssrf(blocked_url, resolver=_public_dns)

    asyncio.run(run())


def test_ssrf_blocks_dns_returning_private_ip_and_redirect_to_private_ip() -> None:
    requested_urls: list[str] = []

    async def mixed_dns(host: str, _port: int) -> list[str]:
        if host == "public.example.com":
            return ["93.184.216.34"]
        if host == "dualstack.example.com":
            return ["93.184.216.34", "10.1.2.3"]
        if host == "internal.example.local":
            return ["192.168.0.42"]
        return ["93.184.216.34"]

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        return httpx.Response(302, headers={"Location": "http://internal.example.local/secret"})

    async def run() -> None:
        with pytest.raises(SSRFBlockedError):
            await validate_url_ssrf("https://dualstack.example.com/feed.xml", resolver=mixed_dns)

        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://public.example.com/feed.xml",
                client=client,
                resolver=mixed_dns,
            )

        assert result.status == "error"
        assert result.error is not None
        assert "Blocked non-public IP" in result.error
        # Second hop must NEVER be requested
        assert requested_urls == ["https://public.example.com/feed.xml"]

    asyncio.run(run())


def test_redirect_limit_is_enforced_at_five() -> None:
    hops = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal hops
        hops += 1
        return httpx.Response(302, headers={"Location": f"https://public.example.com/hop-{hops}"})

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://public.example.com/start",
                client=client,
                resolver=_public_dns,
            )

        assert result.status == "error"
        assert result.error is not None
        assert "redirect limit" in result.error.lower()
        assert hops == 6  # initial request + 5 redirects allowed

    asyncio.run(run())


def test_response_size_limit_enforced_on_streamed_body() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        # No Content-Length header, streams > 2 MiB
        return httpx.Response(200, stream=_OversizedStream(chunk_size=512 * 1024, count=5))

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://news.example.com/huge.xml",
                client=client,
                resolver=_public_dns,
            )

        assert result.status == "error"
        assert result.error is not None
        assert "maximum allowed size" in result.error.lower()

    asyncio.run(run())


def test_article_extraction_is_truncated_to_1200_chars() -> None:
    long_article_body = " ".join(["mot"] * 600)
    article_html = f"<html><body><article><p>{long_article_body}</p></article></body></html>"

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url).endswith("/rss.xml"):
            return httpx.Response(200, content=RSS_FIXTURE)
        return httpx.Response(200, content=article_html.encode())

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with patch.object(
                fetcher.trafilatura, "extract", return_value=long_article_body
            ):
                result = await fetch_source(
                    "https://news.example.com/rss.xml",
                    client=client,
                    resolver=_public_dns,
                )

        assert result.status == "ok"
        assert len(result.items) == 1
        item = result.items[0]
        assert len(item.content) <= MAX_ITEM_CHARS
        assert item.content.endswith("…")
        assert item.is_paywall is False

    asyncio.run(run())
    assert len(truncate_text("a" * 2000)) == MAX_ITEM_CHARS


def test_paywall_sets_flag_without_bypass_and_keeps_rss_summary() -> None:
    article_requests = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal article_requests
        if str(request.url).endswith("/rss.xml"):
            return httpx.Response(200, content=RSS_FIXTURE)
        article_requests += 1
        return httpx.Response(403, content=b"Forbidden")

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://news.example.com/rss.xml",
                client=client,
                resolver=_public_dns,
            )

        assert result.status == "ok"
        assert article_requests == 1  # No retry / no bypass attempt
        item = result.items[0]
        assert item.is_paywall is True
        assert item.url == "https://news.example.com/articles/python-engine"
        assert "Chapô RSS" in item.content

    asyncio.run(run())


def test_fetch_sources_isolates_failing_source() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "broken.example.com" in str(request.url):
            return httpx.Response(500, content=b"Server error")
        return httpx.Response(200, content=GITHUB_ATOM_FIXTURE)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            results = await fetch_sources(
                [
                    "https://broken.example.com/rss.xml",
                    "https://github.com/fastapi/fastapi",
                ],
                client=client,
                resolver=_public_dns,
            )

        assert len(results) == 2
        assert results[0].status == "error"
        assert results[0].status_code == 500
        assert results[1].status == "ok"
        assert len(results[1].items) == 1

    asyncio.run(run())
