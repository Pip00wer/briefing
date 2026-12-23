"""SSRF-safe async feed fetcher with conditional caching, trafilatura, and paywall handling."""

from __future__ import annotations

import argparse
import asyncio
import calendar
import html
import ipaddress
import json
import re
import socket
from collections.abc import Awaitable, Callable, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from html.parser import HTMLParser
from typing import Literal
from urllib.parse import urljoin, urlparse

import feedparser
import httpx
import trafilatura

from app.utils import SourceType, normalize_article_url, normalize_source_url

DEFAULT_TIMEOUT_SECONDS = 10.0
MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # ~2 MiB
MAX_REDIRECTS = 5
MAX_ITEM_CHARS = 1200
FULL_RSS_CONTENT_THRESHOLD = 800
DEFAULT_MAX_ITEMS_PER_SOURCE = 10
DEFAULT_MAX_ITEM_AGE = timedelta(days=7)
DEFAULT_CONCURRENCY = 5
USER_AGENT = "BriefingPersonnel/0.1 (+self-hosted personal briefing reader)"

_GOOGLE_NEWS_HOST = "news.google.com"
_GOOGLE_NEWS_ARTICLE_PREFIXES = (
    "/rss/articles/",
    "/articles/",
    "/__i/rss/rd/articles/",
)

_REDIRECT_STATUS_CODES = frozenset({301, 302, 303, 307, 308})
_PAYWALL_STATUS_CODES = frozenset({401, 402, 403, 451})

_PAYWALL_PATTERNS = re.compile(
    r"("
    r"subscribers?\s+only|"
    r"subscribe\s+to\s+(?:continue\s+)?read|"
    r"sign\s+in\s+to\s+(?:continue\s+)?read|"
    r"already\s+a\s+subscriber|"
    r"unlock\s+this\s+article|"
    r"r[eé]serv[eé]\s+aux\s+abonn[eé]s|"
    r"contenu\s+r[eé]serv[eé]|"
    r"pour\s+lire\s+la\s+suite.{0,40}abonn|"
    r"d[eé]j[aà]\s+abonn[eé]|"
    r"abonne[zr]-vous\s+pour\s+lire"
    r")",
    re.IGNORECASE,
)

DnsResolver = Callable[[str, int], Awaitable[list[str]]]


# ---------------------------------------------------------------------------
# Exceptions
# ---------------------------------------------------------------------------


class FetcherError(Exception):
    """Base error raised by the fetcher service."""


class SSRFBlockedError(FetcherError):
    """Raised when a URL targets a disallowed scheme or non-public IP address."""


class ResponseTooLargeError(FetcherError):
    """Raised when an HTTP response body exceeds the configured byte limit."""


class TooManyRedirectsError(FetcherError):
    """Raised when a redirect chain exceeds MAX_REDIRECTS."""


# ---------------------------------------------------------------------------
# Data models
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class SourceTarget:
    """Input descriptor representing a source row to fetch incrementally."""

    url: str
    etag: str | None = None
    last_modified: str | None = None


@dataclass(frozen=True)
class SafeResponse:
    """Bounded HTTP response returned by safe_get."""

    status_code: int
    url: str
    headers: dict[str, str]
    content: bytes


@dataclass(frozen=True)
class FetchedItem:
    """Normalized, truncated feed entry ready for downstream summarization."""

    url: str
    title: str
    content: str
    published_at: datetime | None
    source_type: SourceType
    is_paywall: bool = False
    external_id: str | None = None


@dataclass(frozen=True)
class FetchResult:
    """Outcome of fetching a single source (errors are isolated per source)."""

    source_url: str
    source_type: SourceType
    status: Literal["ok", "not_modified", "error"]
    feed_title: str | None = None
    etag: str | None = None
    last_modified: str | None = None
    items: list[FetchedItem] = field(default_factory=list)
    error: str | None = None
    status_code: int | None = None
    fetched_at: datetime = field(default_factory=lambda: datetime.now(UTC))


# ---------------------------------------------------------------------------
# HTML & text helpers
# ---------------------------------------------------------------------------


class _PlainTextHTMLParser(HTMLParser):
    """Minimal HTML-to-text converter skipping script and style tags."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() in {"script", "style", "noscript"}:
            self._skip_depth += 1
        elif tag.lower() in {"p", "br", "li", "h1", "h2", "h3", "h4", "div"}:
            self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in {"script", "style", "noscript"} and self._skip_depth > 0:
            self._skip_depth -= 1

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def get_text(self) -> str:
        return "".join(self._parts)


def _strip_html(raw_html: str) -> str:
    if not raw_html:
        return ""
    parser = _PlainTextHTMLParser()
    parser.feed(raw_html)
    return html.unescape(parser.get_text())


def _normalize_whitespace(text: str) -> str:
    normalized = re.sub(r"[^\S\n]+", " ", text)
    normalized = re.sub(r"\n{3,}", "\n\n", normalized)
    return "\n".join(line.strip() for line in normalized.splitlines()).strip()


def truncate_text(text: str, max_chars: int = MAX_ITEM_CHARS) -> str:
    """Normalize whitespace and truncate text to at most max_chars characters."""
    normalized = _normalize_whitespace(text)
    if len(normalized) <= max_chars:
        return normalized
    if max_chars <= 1:
        return normalized[:max_chars]

    cutoff = normalized[: max_chars - 1]
    last_space = cutoff.rfind(" ")
    if last_space >= int((max_chars - 1) * 0.75):
        cutoff = cutoff[:last_space]
    return cutoff.rstrip(" ,;:-") + "…"


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _parse_entry_datetime(entry: feedparser.FeedParserDict) -> datetime | None:
    parsed = entry.get("published_parsed") or entry.get("updated_parsed")
    if parsed is None:
        return None
    try:
        return datetime.fromtimestamp(calendar.timegm(parsed), tz=UTC)
    except (OverflowError, TypeError, ValueError):
        return None


def _extract_entry_html(entry: feedparser.FeedParserDict) -> str:
    content_blocks = entry.get("content")
    if isinstance(content_blocks, list) and content_blocks:
        first_val = content_blocks[0].get("value") if isinstance(content_blocks[0], dict) else None
        if isinstance(first_val, str) and first_val.strip():
            return first_val
    summary = entry.get("summary") or entry.get("description") or ""
    return summary if isinstance(summary, str) else ""


def _extract_entry_publisher(entry: feedparser.FeedParserDict) -> str | None:
    source = entry.get("source")
    if isinstance(source, dict):
        raw = source.get("title")
        if isinstance(raw, str) and raw.strip():
            cleaned = _normalize_whitespace(_strip_html(raw))
            return cleaned or None
    return None


def _is_google_news_article_url(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    return host == _GOOGLE_NEWS_HOST and parsed.path.startswith(_GOOGLE_NEWS_ARTICLE_PREFIXES)


def _build_google_news_content(
    title: str,
    rss_text: str,
    publisher: str | None,
) -> str:
    parts: list[str] = [title] if title else []
    if rss_text and rss_text.casefold() != title.casefold():
        parts.append(rss_text)
    if publisher:
        parts.append(f"Éditeur : {publisher}")
    return "\n".join(parts) or title


def _extract_text_with_trafilatura(raw_html: str, url: str | None = None) -> str | None:
    extracted = trafilatura.extract(
        raw_html,
        url=url,
        include_comments=False,
        include_tables=False,
        no_fallback=False,
    )
    if not extracted:
        return None
    cleaned = extracted.strip()
    return cleaned or None


def _looks_paywalled(text: str) -> bool:
    return bool(_PAYWALL_PATTERNS.search(text))


def _has_usable_entry(parsed: feedparser.FeedParserDict) -> bool:
    for entry in parsed.entries:
        raw_link = entry.get("link") or entry.get("id") or ""
        if (
            isinstance(raw_link, str)
            and urlparse(raw_link.strip()).scheme.lower() in {"http", "https"}
        ):
            return True
    return False


def _validate_parsed_feed(
    parsed: feedparser.FeedParserDict,
    *,
    content_type: str | None = None,
) -> str | None:
    """Return a user-readable error if a 200 OK body is not a valid RSS/Atom feed."""
    if parsed.entries and _has_usable_entry(parsed):
        return None
    is_html = "html" in (content_type or "").lower()
    if parsed.bozo:
        if is_html:
            return "La réponse HTTP 200 est une page HTML et non un flux RSS/Atom valide."
        bozo_exc = parsed.get("bozo_exception")
        detail = type(bozo_exc).__name__ if bozo_exc is not None else "XML invalide"
        return f"Flux RSS/Atom invalide ou malformé ({detail})."
    if not parsed.version:
        if is_html:
            return "La réponse HTTP 200 est une page HTML et non un flux RSS/Atom valide."
        return "Le document retourné n'est pas un flux RSS/Atom valide."
    return None


# ---------------------------------------------------------------------------
# Strict anti-SSRF validation & bounded HTTP client
# ---------------------------------------------------------------------------


def _validate_ip_address(ip_str: str) -> None:
    """Reject loopback, private, link-local, multicast, reserved, or non-global IPs."""
    try:
        addr = ipaddress.ip_address(ip_str)
    except ValueError as exc:
        raise SSRFBlockedError(f"Invalid resolved IP address: {ip_str}") from exc

    if isinstance(addr, ipaddress.IPv6Address) and addr.ipv4_mapped is not None:
        addr = addr.ipv4_mapped

    if (
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_multicast
        or addr.is_reserved
        or addr.is_unspecified
        or not addr.is_global
    ):
        raise SSRFBlockedError(f"Blocked non-public IP address: {addr}")


async def _default_dns_resolve(host: str, port: int) -> list[str]:
    def _resolve() -> list[str]:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        return list(dict.fromkeys(str(info[4][0]) for info in infos))

    try:
        return await asyncio.to_thread(_resolve)
    except socket.gaierror as exc:
        raise SSRFBlockedError(f"DNS resolution failed for host: {host}") from exc


async def validate_url_ssrf(url: str, resolver: DnsResolver = _default_dns_resolve) -> str:
    """Ensure URL uses http/https and resolves exclusively to public global IP addresses."""
    parsed = urlparse(url.strip())
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"}:
        raise SSRFBlockedError(f"Disallowed URL scheme: {scheme or '<missing>'}")
    if not parsed.hostname:
        raise SSRFBlockedError("URL is missing a valid hostname")
    if parsed.username is not None or parsed.password is not None:
        raise SSRFBlockedError("Credentials embedded in URL are not allowed")

    host = parsed.hostname
    port = parsed.port or (443 if scheme == "https" else 80)

    # Literal IP address: validate directly without DNS lookup
    is_literal_ip = True
    try:
        ipaddress.ip_address(host)
    except ValueError:
        is_literal_ip = False

    if is_literal_ip:
        _validate_ip_address(host)
    else:
        resolved_ips = await resolver(host, port)
        if not resolved_ips:
            raise SSRFBlockedError(f"No IP addresses resolved for host: {host}")
        for ip_str in resolved_ips:
            _validate_ip_address(ip_str)

    return url.strip()


def _header_get(headers: httpx.Headers, name: str) -> str | None:
    value = headers.get(name)
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


async def safe_get(
    client: httpx.AsyncClient,
    url: str,
    *,
    headers: dict[str, str] | None = None,
    max_bytes: int = MAX_RESPONSE_BYTES,
    max_redirects: int = MAX_REDIRECTS,
    resolver: DnsResolver = _default_dns_resolve,
) -> SafeResponse:
    """Perform a GET request with SSRF validation on every hop and a strict byte limit."""
    current_url = url
    request_headers = {"User-Agent": USER_AGENT, **(headers or {})}

    for hop in range(max_redirects + 1):
        current_url = await validate_url_ssrf(current_url, resolver=resolver)

        async with client.stream(
            "GET",
            current_url,
            headers=request_headers,
            follow_redirects=False,
        ) as response:
            status_code = response.status_code

            if status_code in _REDIRECT_STATUS_CODES:
                location = _header_get(response.headers, "location")
                if not location:
                    raise FetcherError(f"Redirect response ({status_code}) missing Location")
                if hop >= max_redirects:
                    raise TooManyRedirectsError(
                        f"Exceeded maximum redirect limit ({max_redirects})"
                    )
                current_url = urljoin(current_url, location)
                continue

            resp_headers = {k.lower(): v for k, v in response.headers.items()}
            if status_code == 304:
                return SafeResponse(
                    status_code=304,
                    url=current_url,
                    headers=resp_headers,
                    content=b"",
                )

            content_length_raw = _header_get(response.headers, "content-length")
            if content_length_raw is not None:
                try:
                    content_length = int(content_length_raw)
                except ValueError:
                    content_length = 0
                if content_length > max_bytes:
                    raise ResponseTooLargeError(
                        f"Content-Length ({content_length} bytes) exceeds limit ({max_bytes})"
                    )

            chunks = bytearray()
            async for chunk in response.aiter_bytes():
                if len(chunks) + len(chunk) > max_bytes:
                    raise ResponseTooLargeError(
                        f"Response body exceeded maximum allowed size ({max_bytes} bytes)"
                    )
                chunks.extend(chunk)

            return SafeResponse(
                status_code=status_code,
                url=current_url,
                headers=resp_headers,
                content=bytes(chunks),
            )

    raise TooManyRedirectsError(f"Exceeded maximum redirect limit ({max_redirects})")


# ---------------------------------------------------------------------------
# Feed parsing & article extraction
# ---------------------------------------------------------------------------


async def _extract_item_content(
    client: httpx.AsyncClient,
    *,
    entry_url: str,
    title: str,
    entry_html: str,
    source_type: SourceType,
    fetch_articles: bool,
    max_bytes: int,
    max_redirects: int,
    max_chars: int,
    resolver: DnsResolver,
    publisher: str | None = None,
) -> tuple[str, bool]:
    """Return (truncated_content, is_paywall) without ever bypassing paywalls."""
    rss_text = _normalize_whitespace(_strip_html(entry_html))
    rss_paywall = _looks_paywalled(rss_text)

    if source_type == "github_release":
        extracted = await asyncio.to_thread(_extract_text_with_trafilatura, entry_html, entry_url)
        body = extracted if extracted and len(extracted) >= 40 else (rss_text or title)
        return truncate_text(body, max_chars), False

    # Google News links point to JS redirect wrappers; rely directly on feed metadata.
    if _is_google_news_article_url(entry_url):
        body = _build_google_news_content(title, rss_text, publisher)
        return truncate_text(body, max_chars), rss_paywall

    if not fetch_articles:
        return truncate_text(rss_text or title, max_chars), rss_paywall

    # Complete newsletters in RSS need no extra HTML fetch (avoids latency and Cloudflare 403s).
    full_rss_threshold = min(FULL_RSS_CONTENT_THRESHOLD, max_chars)
    if len(rss_text) >= full_rss_threshold:
        return truncate_text(rss_text, max_chars), rss_paywall

    try:
        article_resp = await safe_get(
            client,
            entry_url,
            max_bytes=max_bytes,
            max_redirects=max_redirects,
            resolver=resolver,
        )
    except FetcherError:
        return truncate_text(rss_text or title, max_chars), rss_paywall
    except httpx.HTTPError:
        return truncate_text(rss_text or title, max_chars), rss_paywall

    if article_resp.status_code in _PAYWALL_STATUS_CODES:
        return truncate_text(rss_text or title, max_chars), True

    if article_resp.status_code >= 400:
        return truncate_text(rss_text or title, max_chars), rss_paywall

    article_html = article_resp.content.decode("utf-8", errors="replace")
    extracted = await asyncio.to_thread(_extract_text_with_trafilatura, article_html, entry_url)

    if not extracted:
        html_paywall = _looks_paywalled(_strip_html(article_html))
        return truncate_text(rss_text or title, max_chars), (rss_paywall or html_paywall)

    is_paywall = rss_paywall or _looks_paywalled(extracted)
    best_text = rss_text if len(rss_text) > len(extracted) else extracted
    return truncate_text(best_text or title, max_chars), is_paywall


async def fetch_source(
    target: SourceTarget | str,
    *,
    client: httpx.AsyncClient | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_RESPONSE_BYTES,
    max_redirects: int = MAX_REDIRECTS,
    max_chars: int = MAX_ITEM_CHARS,
    max_items: int = DEFAULT_MAX_ITEMS_PER_SOURCE,
    max_age: timedelta | None = DEFAULT_MAX_ITEM_AGE,
    now: datetime | None = None,
    article_concurrency: int = DEFAULT_CONCURRENCY,
    fetch_articles: bool = True,
    skip_urls: AbstractSet[str] = frozenset(),
    resolver: DnsResolver = _default_dns_resolve,
) -> FetchResult:
    """Fetch, conditionally cache, parse, and truncate a single public feed source."""
    source = SourceTarget(url=target) if isinstance(target, str) else target

    try:
        normalized_url, source_type = normalize_source_url(source.url)
    except ValueError as exc:
        return FetchResult(
            source_url=source.url,
            source_type="rss",
            status="error",
            error=str(exc),
        )

    conditional_headers: dict[str, str] = {}
    if source.etag:
        conditional_headers["If-None-Match"] = source.etag
    if source.last_modified:
        conditional_headers["If-Modified-Since"] = source.last_modified

    owns_client = client is None
    active_client = client or httpx.AsyncClient(
        timeout=httpx.Timeout(timeout),
        follow_redirects=False,
        headers={"User-Agent": USER_AGENT},
    )

    try:
        response = await safe_get(
            active_client,
            normalized_url,
            headers=conditional_headers,
            max_bytes=max_bytes,
            max_redirects=max_redirects,
            resolver=resolver,
        )

        if response.status_code == 304:
            return FetchResult(
                source_url=normalized_url,
                source_type=source_type,
                status="not_modified",
                etag=response.headers.get("etag", source.etag),
                last_modified=response.headers.get("last-modified", source.last_modified),
                status_code=304,
            )

        if response.status_code >= 400:
            return FetchResult(
                source_url=normalized_url,
                source_type=source_type,
                status="error",
                status_code=response.status_code,
                error=f"HTTP {response.status_code} while fetching feed",
            )

        parsed = await asyncio.to_thread(feedparser.parse, response.content)
        feed_error = _validate_parsed_feed(
            parsed,
            content_type=response.headers.get("content-type"),
        )
        if feed_error is not None:
            return FetchResult(
                source_url=normalized_url,
                source_type=source_type,
                status="error",
                status_code=response.status_code,
                error=feed_error,
            )

        feed_title_raw = parsed.feed.get("title")
        feed_title = (
            feed_title_raw.strip() if isinstance(feed_title_raw, str) and feed_title_raw else None
        )

        cutoff: datetime | None = None
        if max_age is not None:
            reference_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
            cutoff = reference_now - max_age

        normalized_skip_urls = (
            {norm for raw in skip_urls if (norm := normalize_article_url(raw))}
            if skip_urls
            else frozenset()
        )
        candidates: list[tuple[str, str, str, str | None, datetime | None, str | None]] = []
        seen_urls: set[str] = set()
        for entry in parsed.entries:
            raw_link = entry.get("link") or entry.get("id") or ""
            raw_url = raw_link.strip() if isinstance(raw_link, str) else ""
            if not raw_url or urlparse(raw_url).scheme.lower() not in {"http", "https"}:
                continue
            entry_key = normalize_article_url(raw_url)
            entry_url = normalize_article_url(raw_url, canonical=False)
            if (
                not entry_key
                or not entry_url
                or entry_key in seen_urls
                or entry_key in normalized_skip_urls
            ):
                continue
            seen_urls.add(entry_key)

            published_at = _parse_entry_datetime(entry)
            if cutoff is not None and published_at is not None and published_at < cutoff:
                continue

            raw_title = entry.get("title")
            title = truncate_text(_strip_html(str(raw_title or "")), max_chars=240) or entry_url
            entry_html = _extract_entry_html(entry)
            publisher = _extract_entry_publisher(entry)
            external_id = entry.get("id")
            candidates.append(
                (
                    entry_url,
                    title,
                    entry_html,
                    publisher,
                    published_at,
                    str(external_id) if external_id else None,
                )
            )

        # Keep dated items newest-first; undated entries stay at the end in feed order.
        dated_entries = [entry for entry in candidates if entry[4] is not None]
        undated_entries = [entry for entry in candidates if entry[4] is None]
        dated_entries.sort(key=lambda entry: _ensure_utc(entry[4]), reverse=True)  # type: ignore[arg-type]
        pending_entries = (dated_entries + undated_entries)[:max_items]

        semaphore = asyncio.Semaphore(max(1, article_concurrency))

        async def _extract_one(
            entry_url: str,
            title: str,
            entry_html: str,
            publisher: str | None,
            published_at: datetime | None,
            external_id: str | None,
        ) -> FetchedItem:
            async with semaphore:
                content, is_paywall = await _extract_item_content(
                    active_client,
                    entry_url=entry_url,
                    title=title,
                    entry_html=entry_html,
                    source_type=source_type,
                    fetch_articles=fetch_articles,
                    max_bytes=max_bytes,
                    max_redirects=max_redirects,
                    max_chars=max_chars,
                    resolver=resolver,
                    publisher=publisher,
                )
            return FetchedItem(
                url=entry_url,
                title=title,
                content=content,
                published_at=published_at,
                source_type=source_type,
                is_paywall=is_paywall,
                external_id=external_id,
            )

        items = list(
            await asyncio.gather(*(_extract_one(*entry_data) for entry_data in pending_entries))
        )

        return FetchResult(
            source_url=normalized_url,
            source_type=source_type,
            status="ok",
            feed_title=feed_title,
            etag=response.headers.get("etag"),
            last_modified=response.headers.get("last-modified"),
            items=items,
            status_code=response.status_code,
        )
    except FetcherError as exc:
        return FetchResult(
            source_url=normalized_url,
            source_type=source_type,
            status="error",
            error=str(exc),
        )
    except httpx.TimeoutException:
        return FetchResult(
            source_url=normalized_url,
            source_type=source_type,
            status="error",
            error=f"Request timed out after {timeout}s",
        )
    except httpx.HTTPError as exc:
        return FetchResult(
            source_url=normalized_url,
            source_type=source_type,
            status="error",
            error=f"HTTP error: {exc}",
        )
    finally:
        if owns_client:
            await active_client.aclose()


async def fetch_sources(
    targets: Sequence[SourceTarget | str],
    *,
    client: httpx.AsyncClient | None = None,
    timeout: float = DEFAULT_TIMEOUT_SECONDS,
    max_bytes: int = MAX_RESPONSE_BYTES,
    max_redirects: int = MAX_REDIRECTS,
    max_chars: int = MAX_ITEM_CHARS,
    max_items: int = DEFAULT_MAX_ITEMS_PER_SOURCE,
    max_age: timedelta | None = DEFAULT_MAX_ITEM_AGE,
    now: datetime | None = None,
    max_concurrency: int = DEFAULT_CONCURRENCY,
    fetch_articles: bool = True,
    skip_urls: AbstractSet[str] = frozenset(),
    resolver: DnsResolver = _default_dns_resolve,
) -> list[FetchResult]:
    """Fetch multiple sources concurrently while isolating failures per source."""
    semaphore = asyncio.Semaphore(max(1, max_concurrency))
    owns_client = client is None
    active_client = client or httpx.AsyncClient(
        timeout=httpx.Timeout(timeout),
        follow_redirects=False,
        headers={"User-Agent": USER_AGENT},
    )

    async def _run_one(item: SourceTarget | str) -> FetchResult:
        async with semaphore:
            return await fetch_source(
                item,
                client=active_client,
                timeout=timeout,
                max_bytes=max_bytes,
                max_redirects=max_redirects,
                max_chars=max_chars,
                max_items=max_items,
                max_age=max_age,
                now=now,
                fetch_articles=fetch_articles,
                skip_urls=skip_urls,
                resolver=resolver,
            )

    try:
        return list(await asyncio.gather(*(_run_one(target) for target in targets)))
    finally:
        if owns_client:
            await active_client.aclose()


def _cli_main() -> None:
    parser = argparse.ArgumentParser(description="Dry-run fetcher for a public RSS/GitHub URL.")
    parser.add_argument("--dry-run", metavar="URL", required=True, help="Feed or GitHub repo URL")
    parser.add_argument("--no-articles", action="store_true", help="Do not fetch article HTML")
    args = parser.parse_args()

    result = asyncio.run(fetch_source(args.dry_run, fetch_articles=not args.no_articles))
    payload = {
        "source_url": result.source_url,
        "source_type": result.source_type,
        "status": result.status,
        "feed_title": result.feed_title,
        "etag": result.etag,
        "last_modified": result.last_modified,
        "error": result.error,
        "items": [
            {
                "title": item.title,
                "url": item.url,
                "is_paywall": item.is_paywall,
                "content_len": len(item.content),
                "content": item.content,
            }
            for item in result.items
        ],
    }
    print(json.dumps(payload, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    _cli_main()
