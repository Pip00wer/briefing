"""Small pure utilities for slug generation and source URL normalization."""

import re
import unicodedata
from typing import Literal
from urllib.parse import parse_qsl, quote_plus, urlencode, urlparse, urlunparse

SourceType = Literal["rss", "github_release"]
KeywordLang = Literal["fr", "en"]

_GOOGLE_NEWS_LOCALE_PARAMS: dict[str, str] = {
    "fr": "hl=fr&gl=FR&ceid=FR:fr",
    "en": "hl=en-US&gl=US&ceid=US:en",
}

_TRACKING_QUERY_PREFIXES = ("utm_",)
_TRACKING_QUERY_PARAMS = frozenset(
    {
        "fbclid",
        "gclid",
        "dclid",
        "gbraid",
        "wbraid",
        "msclkid",
        "yclid",
        "twclid",
        "ttclid",
        "mc_cid",
        "mc_eid",
        "igshid",
        "igsh",
        "mkt_tok",
        "_hsenc",
        "_hsmi",
        "hsctatracking",
        "vero_id",
        "oly_enc_id",
        "oly_anon_id",
        "guccounter",
        "guce_referrer",
        "guce_referrer_sig",
        "ref_src",
        "ref_url",
        "xtor",
        "at_medium",
        "at_campaign",
        "at_creation",
        "at_variant",
        "at_format",
        "at_term",
        "ns_mchannel",
        "ns_source",
        "ns_campaign",
        "ns_linkname",
        "ns_fee",
    }
)


def _is_tracking_query_param(name: str) -> bool:
    lowered = name.strip().lower()
    return lowered.startswith(_TRACKING_QUERY_PREFIXES) or lowered in _TRACKING_QUERY_PARAMS


def normalize_article_url(raw_url: str, *, canonical: bool = True) -> str:
    """Canonicalize an article URL by stripping fragments and tracking parameters.

    When ``canonical`` is True (default), also strips a leading ``www.`` on multi-label
    hosts and any non-root trailing slash for stable deduplication and reconciliation.
    Pass ``canonical=False`` when preserving the publisher's exact host/path for HTTP
    fetching or clickable links.
    """
    candidate = raw_url.strip()
    if not candidate:
        return ""

    parsed = urlparse(candidate)
    scheme = parsed.scheme.lower()
    if scheme not in {"http", "https"} or not parsed.netloc:
        return candidate

    hostname = (parsed.hostname or "").lower()
    if not hostname:
        return candidate
    if canonical and hostname.startswith("www.") and hostname.count(".") >= 2:
        hostname = hostname[4:]
    host_part = f"[{hostname}]" if ":" in hostname else hostname

    port = parsed.port
    if port is not None and not (
        (scheme == "http" and port == 80) or (scheme == "https" and port == 443)
    ):
        netloc = f"{host_part}:{port}"
    else:
        netloc = host_part

    path = parsed.path
    if canonical and path and path != "/":
        path = path.rstrip("/") or "/"

    filtered_query = [
        (key, value)
        for key, value in parse_qsl(parsed.query, keep_blank_values=True)
        if not _is_tracking_query_param(key)
    ]
    query = urlencode(filtered_query, doseq=True)

    return urlunparse((scheme, netloc, path, parsed.params, query, ""))

_GITHUB_HOSTS = {"github.com", "www.github.com"}
_GITHUB_REPO_RE = re.compile(
    r"^/(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+?)(?:\.git)?(?:/releases(?:/.*)?)?/?$"
)


def slugify(value: str, fallback: str = "topic") -> str:
    """Convert arbitrary text into a lowercase ASCII URL slug."""
    normalized = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^a-z0-9]+", "-", normalized.lower()).strip("-")
    return cleaned or fallback


def build_google_news_rss_url(query: str, lang: str = "fr") -> str:
    """Build a Google News RSS search URL for a free-text keyword query."""
    cleaned_query = query.strip()
    if not cleaned_query:
        raise ValueError("Keyword query cannot be blank")

    normalized_lang = lang.strip().lower()
    locale_params = _GOOGLE_NEWS_LOCALE_PARAMS.get(normalized_lang)
    if locale_params is None:
        raise ValueError("Unsupported language; expected 'fr' or 'en'")

    encoded_query = quote_plus(cleaned_query)
    return f"https://news.google.com/rss/search?q={encoded_query}&{locale_params}"


def normalize_source_url(raw_url: str) -> tuple[str, SourceType]:
    """Validate an HTTP(S) URL and auto-convert GitHub repo URLs to releases.atom.

    Examples:
        https://github.com/fastapi/fastapi -> (
            "https://github.com/fastapi/fastapi/releases.atom", "github_release"
        )
        https://example.com/feed.xml -> (
            "https://example.com/feed.xml", "rss"
        )
    """
    candidate = raw_url.strip()
    parsed = urlparse(candidate)

    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("Source URL must use http or https and include a valid host")

    host = parsed.netloc.lower()
    if host in _GITHUB_HOSTS:
        path = parsed.path.rstrip("/")
        if path.lower().endswith("/releases.atom"):
            parts = path.strip("/").split("/")
            if len(parts) == 3:
                owner, repo, _ = parts
                return (f"https://github.com/{owner}/{repo}/releases.atom", "github_release")

        match = _GITHUB_REPO_RE.match(parsed.path)
        if match:
            owner = match.group("owner")
            repo = match.group("repo")
            # Avoid converting non-repo top-level GitHub sections such as /topics/python
            reserved_owners = {
                "explore",
                "features",
                "login",
                "marketplace",
                "notifications",
                "orgs",
                "pricing",
                "search",
                "settings",
                "signup",
                "sponsors",
                "topics",
                "trending",
            }
            if owner.lower() not in reserved_owners:
                return (f"https://github.com/{owner}/{repo}/releases.atom", "github_release")

    normalized = urlunparse(
        (parsed.scheme.lower(), host, parsed.path, parsed.params, parsed.query, "")
    )
    return (normalized, "rss")
