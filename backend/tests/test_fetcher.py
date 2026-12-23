"""Offline unit tests for services/fetcher.py (no real DNS or HTTP traffic)."""

import asyncio
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from unittest.mock import patch

import httpx
import pytest

from app.services import fetcher
from app.services.fetcher import (
    FULL_RSS_CONTENT_THRESHOLD,
    MAX_ITEM_CHARS,
    SourceTarget,
    SSRFBlockedError,
    fetch_source,
    fetch_sources,
    truncate_text,
    validate_url_ssrf,
)


def _recent_iso(hours_ago: int = 2) -> str:
    return (datetime.now(UTC) - timedelta(hours=hours_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


def _recent_rfc2822(hours_ago: int = 2) -> str:
    return format_datetime(datetime.now(UTC) - timedelta(hours=hours_ago), usegmt=True)


GITHUB_ATOM_FIXTURE = f"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from fastapi</title>
  <entry>
    <id>tag:github.com,2008:Repository/160919119/0.120.0</id>
    <title>0.120.0</title>
    <updated>{_recent_iso(3)}</updated>
    <link rel="alternate" type="text/html"
          href="https://github.com/fastapi/fastapi/releases/tag/0.120.0"/>
    <content type="html">
      &lt;p&gt;Added faster routing validation and improved OpenAPI 3.1 schema support.&lt;/p&gt;
    </content>
  </entry>
</feed>
""".encode()

RSS_FIXTURE = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Journal Tech</title>
    <item>
      <title>Nouveau moteur Python</title>
      <link>https://news.example.com/articles/python-engine</link>
      <guid>article-1</guid>
      <description>Chapô RSS résumant l'annonce majeure du jour.</description>
      <pubDate>{_recent_rfc2822(2)}</pubDate>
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


def test_complete_newsletter_in_rss_skips_article_fetch() -> None:
    long_newsletter_text = " ".join(["newsletter"] * 200)
    assert len(long_newsletter_text) > MAX_ITEM_CHARS
    assert len(long_newsletter_text) >= FULL_RSS_CONTENT_THRESHOLD

    newsletter_rss = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Newsletter Hebdo</title>
    <item>
      <title>Édition complète</title>
      <link>https://newsletter.example.com/p/edition-42</link>
      <guid>nl-42</guid>
      <description>Petit résumé.</description>
      <content:encoded><![CDATA[<p>{long_newsletter_text}</p>]]></content:encoded>
    </item>
  </channel>
</rss>
""".encode()

    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if str(request.url).endswith("/feed.xml"):
            return httpx.Response(200, content=newsletter_rss)
        # Would simulate a Cloudflare 403 if mistakenly fetched
        return httpx.Response(403, content=b"Cloudflare block")

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://newsletter.example.com/feed.xml",
                client=client,
                resolver=_public_dns,
            )

        assert requested_urls == ["https://newsletter.example.com/feed.xml"]
        assert result.status == "ok"
        assert len(result.items) == 1
        item = result.items[0]
        assert item.is_paywall is False
        assert len(item.content) <= MAX_ITEM_CHARS
        assert item.content.startswith("newsletter")

    asyncio.run(run())


def test_google_news_rss_skips_wrapper_scrape_and_uses_feed_metadata() -> None:
    google_news_rss = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>"FastAPI" - Google Actualités</title>
    <item>
      <title>FastAPI dépasse les attentes en 2026 - Journal du Net</title>
      <link>https://news.google.com/rss/articles/CBMiTestWrapper123?oc=5</link>
      <guid isPermaLink="false">CBMiTestWrapper123</guid>
      <pubDate>{_recent_rfc2822(1)}</pubDate>
      <description>
        &lt;p&gt;Une adoption massive dans les architectures Python modernes.&lt;/p&gt;
      </description>
      <source url="https://www.journaldunet.com">Journal du Net</source>
    </item>
  </channel>
</rss>
""".encode()

    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if "/rss/search" in str(request.url):
            return httpx.Response(200, content=google_news_rss)
        raise AssertionError(f"Unexpected wrapper scrape for {request.url}")

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://news.google.com/rss/search?q=FastAPI&hl=fr&gl=FR&ceid=FR:fr",
                client=client,
                resolver=_public_dns,
            )

        assert requested_urls == [
            "https://news.google.com/rss/search?q=FastAPI&hl=fr&gl=FR&ceid=FR:fr"
        ]
        assert result.status == "ok"
        assert len(result.items) == 1
        item = result.items[0]
        assert item.is_paywall is False
        assert "FastAPI dépasse les attentes en 2026" in item.content
        assert "Une adoption massive dans les architectures Python modernes." in item.content
        assert "Journal du Net" in item.content

    asyncio.run(run())


def test_fetch_source_extracts_articles_concurrently_with_semaphore_bound() -> None:
    items_xml = "\n".join(
        f"""
    <item>
      <title>Article {i}</title>
      <link>https://news.example.com/articles/{i}</link>
      <guid>art-{i}</guid>
      <description>Chapô court {i}.</description>
    </item>"""
        for i in range(6)
    )
    rss_payload = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Multi</title>{items_xml}</channel></rss>
""".encode()

    in_flight = 0
    max_in_flight = 0

    async def handler(request: httpx.Request) -> httpx.Response:
        nonlocal in_flight, max_in_flight
        url = str(request.url)
        if url.endswith("/rss.xml"):
            return httpx.Response(200, content=rss_payload)

        in_flight += 1
        max_in_flight = max(max_in_flight, in_flight)
        try:
            await asyncio.sleep(0.03)
            article_id = url.rsplit("/", 1)[-1]
            html_body = (
                f"<html><body><article><p>Contenu détaillé de l'article {article_id} "
                + ("texte " * 30)
                + "</p></article></body></html>"
            )
            return httpx.Response(200, content=html_body.encode())
        finally:
            in_flight -= 1

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with patch.object(
                fetcher.trafilatura,
                "extract",
                side_effect=lambda raw_html, **_kwargs: (
                    raw_html.split("<p>", 1)[1].split("</p>", 1)[0]
                    if "<p>" in raw_html
                    else None
                ),
            ):
                result = await fetch_source(
                    "https://news.example.com/rss.xml",
                    client=client,
                    article_concurrency=3,
                    resolver=_public_dns,
                )

        assert result.status == "ok"
        assert [item.title for item in result.items] == [f"Article {i}" for i in range(6)]
        assert max_in_flight > 1
        assert max_in_flight <= 3

    asyncio.run(run())


def test_trafilatura_failure_and_short_content_do_not_trigger_false_paywall() -> None:
    rss_payload = """<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Journal Ouvert</title>
    <item>
      <title>Page JS sans paywall</title>
      <link>https://news.example.com/articles/spa-page</link>
      <guid>spa-1</guid>
      <description>
        Résumé RSS détaillé de la page rendue côté client sans aucun mur payant.
      </description>
    </item>
    <item>
      <title>Brève courte</title>
      <link>https://news.example.com/articles/short-note</link>
      <guid>short-1</guid>
      <description>
        Chapô RSS assez long décrivant cette brève ouverte à tous les lecteurs.
      </description>
    </item>
    <item>
      <title>Article payant réel</title>
      <link>https://news.example.com/articles/real-paywall</link>
      <guid>pw-1</guid>
      <description>Début de l'enquête disponible gratuitement.</description>
    </item>
    <item>
      <title>Article payant overlay</title>
      <link>https://news.example.com/articles/overlay-paywall</link>
      <guid>pw-2</guid>
      <description>Chapô ouvert du flux RSS.</description>
    </item>
  </channel>
</rss>
""".encode()

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url.endswith("/rss.xml"):
            return httpx.Response(200, content=rss_payload)
        if url.endswith("/spa-page"):
            return httpx.Response(200, content=b"<html><body><div id='app'></div></body></html>")
        if url.endswith("/short-note"):
            return httpx.Response(200, content=b"<html><body><p>Note rapide.</p></body></html>")
        if url.endswith("/real-paywall"):
            return httpx.Response(
                200,
                content=(
                    b"<html><body><p>Cet article est "
                    b"r\xc3\xa9serv\xc3\xa9 aux abonn\xc3\xa9s.</p></body></html>"
                ),
            )
        if url.endswith("/overlay-paywall"):
            return httpx.Response(
                200,
                content=b"<html><body><div>Subscribers only</div></body></html>",
            )
        return httpx.Response(404)

    def fake_extract(raw_html: str, **_kwargs: object) -> str | None:
        if "id='app'" in raw_html or "Subscribers only" in raw_html:
            return None
        if "Note rapide." in raw_html:
            return "Note rapide."
        if "abonnés" in raw_html:
            return "Cet article est réservé aux abonnés."
        return None

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with patch.object(fetcher.trafilatura, "extract", side_effect=fake_extract):
                result = await fetch_source(
                    "https://news.example.com/rss.xml",
                    client=client,
                    resolver=_public_dns,
                )

        assert result.status == "ok"
        assert len(result.items) == 4

        spa_item, short_item, paywall_item, overlay_item = result.items
        assert spa_item.is_paywall is False
        assert "Résumé RSS détaillé" in spa_item.content

        assert short_item.is_paywall is False
        assert "Chapô RSS assez long" in short_item.content

        assert paywall_item.is_paywall is True
        assert "Début de l'enquête" in paywall_item.content

        assert overlay_item.is_paywall is True
        assert "Chapô ouvert du flux RSS." in overlay_item.content

    asyncio.run(run())


def test_fetch_source_sorts_by_published_at_filters_stale_and_strips_tracking() -> None:
    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
    rss_payload = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Flux Désordonné</title>
    <item>
      <title>Article trop ancien</title>
      <link>https://news.example.com/articles/stale</link>
      <pubDate>{format_datetime(now - timedelta(days=10), usegmt=True)}</pubDate>
      <description>Archive trop vieille.</description>
    </item>
    <item>
      <title>Article sans date</title>
      <link>https://news.example.com/articles/undated?utm_source=rss</link>
      <description>Entrée sans date conservée en fallback.</description>
    </item>
    <item>
      <title>Article moins récent</title>
      <link>https://news.example.com/articles/older?utm_medium=social&amp;id=2</link>
      <pubDate>{format_datetime(now - timedelta(days=2), usegmt=True)}</pubDate>
      <description>Publié il y a 2 jours.</description>
    </item>
    <item>
      <title>Article le plus récent</title>
      <link>https://news.example.com/articles/newest?fbclid=track123</link>
      <pubDate>{format_datetime(now - timedelta(hours=3), usegmt=True)}</pubDate>
      <description>Publié il y a 3 heures.</description>
    </item>
    <item>
      <title>Doublon tracking du plus récent</title>
      <link>https://news.example.com/articles/newest?utm_source=newsletter</link>
      <pubDate>{format_datetime(now - timedelta(hours=3), usegmt=True)}</pubDate>
      <description>Doublon qui ne doit pas passer.</description>
    </item>
  </channel>
</rss>
""".encode()

    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if str(request.url).endswith("/rss.xml"):
            return httpx.Response(200, content=rss_payload)
        return httpx.Response(404)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            result = await fetch_source(
                "https://news.example.com/rss.xml",
                client=client,
                max_age=timedelta(days=7),
                now=now,
                fetch_articles=False,
                resolver=_public_dns,
            )

        assert result.status == "ok"
        assert [item.title for item in result.items] == [
            "Article le plus récent",
            "Article moins récent",
            "Article sans date",
        ]
        assert [item.url for item in result.items] == [
            "https://news.example.com/articles/newest",
            "https://news.example.com/articles/older?id=2",
            "https://news.example.com/articles/undated",
        ]

    asyncio.run(run())


def test_fetch_source_rejects_html_and_malformed_empty_feeds_as_errors() -> None:
    html_page = (
        b"<!DOCTYPE html><html><head><title>Home</title></head>"
        b"<body><h1>Blog</h1></body></html>"
    )
    xhtml_page = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<html xmlns="http://www.w3.org/1999/xhtml">'
        b"<head><title>XHTML Home</title></head><body><p>Not a feed</p></body></html>"
    )
    broken_xml = b'<?xml version="1.0"?><rss version="2.0"><channel><item><title>Broken'
    empty_valid_atom = (
        b'<?xml version="1.0" encoding="UTF-8"?>'
        b'<feed xmlns="http://www.w3.org/2005/Atom"><title>Empty Repo</title></feed>'
    )
    bozo_with_entry = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Slightly Malformed</title>
    <item>
      <title>Valid entry & unescaped ampersand</title>
      <link>https://news.example.com/articles/bozo-ok</link>
      <pubDate>{_recent_rfc2822(1)}</pubDate>
      <description>Résumé malgré une erreur XML mineure.</description>
    </item>
  </channel>
</rss>
""".encode()

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path == "/html":
            return httpx.Response(200, headers={"Content-Type": "text/html"}, content=html_page)
        if path == "/xhtml":
            return httpx.Response(
                200,
                headers={"Content-Type": "application/xhtml+xml"},
                content=xhtml_page,
            )
        if path == "/broken":
            return httpx.Response(
                200,
                headers={"Content-Type": "application/xml"},
                content=broken_xml,
            )
        if path == "/empty-atom":
            return httpx.Response(
                200,
                headers={"Content-Type": "application/atom+xml"},
                content=empty_valid_atom,
            )
        if path == "/bozo-ok":
            return httpx.Response(
                200,
                headers={"Content-Type": "application/rss+xml"},
                content=bozo_with_entry,
            )
        return httpx.Response(404)

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            html_res = await fetch_source(
                "https://news.example.com/html",
                client=client,
                fetch_articles=False,
                resolver=_public_dns,
            )
            xhtml_res = await fetch_source(
                "https://news.example.com/xhtml",
                client=client,
                fetch_articles=False,
                resolver=_public_dns,
            )
            broken_res = await fetch_source(
                "https://news.example.com/broken",
                client=client,
                fetch_articles=False,
                resolver=_public_dns,
            )
            empty_res = await fetch_source(
                "https://news.example.com/empty-atom",
                client=client,
                fetch_articles=False,
                resolver=_public_dns,
            )
            bozo_ok_res = await fetch_source(
                "https://news.example.com/bozo-ok",
                client=client,
                fetch_articles=False,
                resolver=_public_dns,
            )

        assert html_res.status == "error"
        assert html_res.status_code == 200
        assert html_res.error is not None and "HTML" in html_res.error

        assert xhtml_res.status == "error"
        assert xhtml_res.status_code == 200
        assert xhtml_res.error is not None and "HTML" in xhtml_res.error

        assert broken_res.status == "error"
        assert broken_res.status_code == 200
        assert broken_res.error is not None and "invalide" in broken_res.error.lower()

        assert empty_res.status == "ok"
        assert empty_res.feed_title == "Empty Repo"
        assert empty_res.items == []

        assert bozo_ok_res.status == "ok"
        assert len(bozo_ok_res.items) == 1
        assert bozo_ok_res.items[0].url == "https://news.example.com/articles/bozo-ok"

    asyncio.run(run())


def test_fetch_source_skips_known_urls_before_article_html_fetch() -> None:
    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
    rss_payload = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Flux Actu</title>
    <item>
      <title>Déjà vu 1</title>
      <link>https://news.example.com/articles/already-seen-1?utm_source=rss</link>
      <pubDate>{format_datetime(now - timedelta(hours=1), usegmt=True)}</pubDate>
      <description>Chapô court.</description>
    </item>
    <item>
      <title>Déjà vu 2</title>
      <link>https://news.example.com/articles/already-seen-2?fbclid=xyz</link>
      <pubDate>{format_datetime(now - timedelta(hours=2), usegmt=True)}</pubDate>
      <description>Chapô court.</description>
    </item>
    <item>
      <title>Nouvel article</title>
      <link>https://news.example.com/articles/fresh-story?utm_medium=feed</link>
      <pubDate>{format_datetime(now - timedelta(hours=3), usegmt=True)}</pubDate>
      <description>Chapô court.</description>
    </item>
  </channel>
</rss>
""".encode()

    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if str(request.url).endswith("/rss.xml"):
            return httpx.Response(200, content=rss_payload)
        if str(request.url).endswith("/fresh-story"):
            return httpx.Response(
                200,
                content=b"<html><body><article><p>Texte complet frais.</p></article></body></html>",
            )
        raise AssertionError(f"Unexpected article fetch for already-known URL: {request.url}")

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with patch.object(
                fetcher.trafilatura,
                "extract",
                return_value="Texte complet frais.",
            ) as mock_extract:
                result = await fetch_source(
                    "https://news.example.com/rss.xml",
                    client=client,
                    max_items=1,
                    now=now,
                    skip_urls={
                        "https://news.example.com/articles/already-seen-1?fbclid=old",
                        "https://news.example.com/articles/already-seen-2",
                    },
                    resolver=_public_dns,
                )

        assert result.status == "ok"
        assert requested_urls == [
            "https://news.example.com/rss.xml",
            "https://news.example.com/articles/fresh-story",
        ]
        assert mock_extract.call_count == 1
        assert [item.url for item in result.items] == [
            "https://news.example.com/articles/fresh-story"
        ]
        assert result.items[0].content == "Texte complet frais."

    asyncio.run(run())


def test_fetch_source_canonical_skip_matches_www_and_trailing_slash_while_preserving_link() -> None:
    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
    rss_payload = f"""<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Flux www</title>
    <item>
      <title>Déjà vu avec www et slash</title>
      <link>https://www.example.com/articles/seen/?utm_source=rss</link>
      <pubDate>{format_datetime(now - timedelta(hours=1), usegmt=True)}</pubDate>
      <description>Chapô.</description>
    </item>
    <item>
      <title>Nouvel article www</title>
      <link>https://www.example.com/articles/fresh/?fbclid=abc</link>
      <pubDate>{format_datetime(now - timedelta(hours=2), usegmt=True)}</pubDate>
      <description>Chapô.</description>
    </item>
  </channel>
</rss>
""".encode()

    requested_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requested_urls.append(str(request.url))
        if str(request.url).endswith("/rss.xml"):
            return httpx.Response(200, content=rss_payload)
        if str(request.url) == "https://www.example.com/articles/fresh/":
            return httpx.Response(
                200,
                content=b"<html><body><article><p>Texte frais www.</p></article></body></html>",
            )
        raise AssertionError(f"Unexpected request URL: {request.url}")

    async def run() -> None:
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
            with patch.object(fetcher.trafilatura, "extract", return_value="Texte frais www."):
                result = await fetch_source(
                    "https://www.example.com/rss.xml",
                    client=client,
                    now=now,
                    skip_urls={"https://example.com/articles/seen"},
                    resolver=_public_dns,
                )

        assert result.status == "ok"
        assert requested_urls == [
            "https://www.example.com/rss.xml",
            "https://www.example.com/articles/fresh/",
        ]
        assert [item.url for item in result.items] == [
            "https://www.example.com/articles/fresh/"
        ]

    asyncio.run(run())
