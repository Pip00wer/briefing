"""Small pure utilities for slug generation and source URL normalization."""

import re
import unicodedata
from typing import Literal
from urllib.parse import urlparse, urlunparse

SourceType = Literal["rss", "github_release"]

_GITHUB_HOSTS = {"github.com", "www.github.com"}
_GITHUB_REPO_RE = re.compile(
    r"^/(?P<owner>[A-Za-z0-9_.-]+)/(?P<repo>[A-Za-z0-9_.-]+?)(?:\.git)?(?:/releases(?:/.*)?)?/?$"
)


def slugify(value: str) -> str:
    """Convert arbitrary text into a lowercase ASCII URL slug."""
    normalized = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode("ascii")
    cleaned = re.sub(r"[^a-z0-9]+", "-", normalized.lower()).strip("-")
    return cleaned or "topic"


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
