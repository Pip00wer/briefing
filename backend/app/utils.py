"""Small pure utilities for slug generation and source URL normalization."""

import re
import unicodedata
from typing import Literal
from urllib.parse import quote_plus, urlparse, urlunparse

SourceType = Literal["rss", "github_release"]
KeywordLang = Literal["fr", "en"]

_GOOGLE_NEWS_LOCALE_PARAMS: dict[str, str] = {
    "fr": "hl=fr&gl=FR&ceid=FR:fr",
    "en": "hl=en-US&gl=US&ceid=US:en",
}

_GITHUB_HOSTS = {"github.com", "www.github.com"}
_GITHUB_REPO_RE = re.compile(
    r"^/(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+?)(?:\.git)?(?:/releases(?:/.*)?)?/?$"
)


def slugify(value: str) -> str:
    """Convert arbitrary text into a lowercase ASCII URL slug."""
    normalized = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^a-z0-9]+", "-", normalized.lower()).strip("-")
    return cleaned or "topic"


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
