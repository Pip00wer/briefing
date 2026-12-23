"""Assisted public source discovery via Gemini with Google Search Grounding."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Callable, Iterable
from typing import Any
from urllib.parse import urlparse

import httpx
from google.genai import types
from pydantic import BaseModel, Field, ValidationError

from app.config import get_settings
from app.schemas import DiscoveredSource
from app.services import fetcher, summarizer
from app.services.fetcher import DnsResolver
from app.utils import KeywordLang, SourceType, normalize_source_url

_MAX_CANDIDATES_FROM_LLM = 12
PROBE_TIMEOUT_SECONDS = 5.0
PROBE_CONCURRENCY = 5
_GROUNDING_REDIRECT_HOSTS = frozenset({"vertexaisearch.cloud.google.com"})
_NON_PUBLIC_HOST_SUFFIXES = (".local", ".internal", ".localhost", ".lan", ".home")

_DISCOVERY_SYSTEM_INSTRUCTION = """\
Tu es un assistant spécialisé dans la curation de sources de veille publiques \
(flux RSS, flux Atom, newsletters publiant un flux RSS, blogs techniques/presse, \
et dépôts GitHub pour suivre les releases).

Ta mission : proposer des sources publiques réelles, actives et pertinentes pour \
le sujet ou les mots-clés demandés.

Règles strictes :
1. Propose uniquement des URLs publiques en https:// ou http:// pointant vers :
   - un flux RSS ou Atom officiel (ex. `/feed`, `/rss`, `/feed.xml`, `/atom.xml`, \
Substack `/feed`), ou
   - un dépôt GitHub pertinent (`https://github.com/<owner>/<repo>`).
2. N'invente jamais d'URL : ne cite que des sources réelles et vérifiées par la recherche.
3. Évite les flux payants fermés sans RSS public, les réseaux sociaux et les URLs \
de redirection internes.
4. Rédige le titre et la courte description (1 phrase) en français clair, sauf si le \
titre officiel du média est un nom propre.
5. Réponds uniquement par un objet JSON valide respectant exactement la structure :
{
  "suggestions": [
    {
      "title": "Nom de la source",
      "url": "https://exemple.com/feed.xml",
      "description": "Courte description en une phrase."
    }
  ]
}
"""


class _CandidateSuggestion(BaseModel):
    title: str | None = Field(default=None, max_length=255)
    url: str = Field(min_length=1, max_length=2048)
    description: str | None = Field(default=None, max_length=300)


class _DiscoveryModelOutput(BaseModel):
    suggestions: list[_CandidateSuggestion] = Field(default_factory=list)


class _GroundingUnavailableError(Exception):
    """Internal signal that Google Search Grounding is unavailable for this request."""


def _is_grounding_unavailable_error(exc: Exception) -> bool:
    """Return True when Gemini rejects Google Search Grounding rather than auth/network."""
    if summarizer._is_auth_error(exc):
        return False
    status_code = getattr(exc, "code", None)
    msg = str(exc).lower()
    if status_code in {400, 403, 404, 422, 501} and any(
        token in msg
        for token in (
            "google_search",
            "grounding",
            "search tool",
            "tool use",
            "tools",
            "unsupported",
            "not supported",
            "not enabled",
            "permission",
        )
    ):
        return True
    return any(
        token in msg
        for token in (
            "google_search",
            "grounding is not supported",
            "search grounding",
            "tool use with",
        )
    )


def _extract_json_payload(raw_text: str) -> str:
    """Strip markdown code fences or surrounding prose to isolate a JSON object."""
    text = raw_text.strip()
    fence_match = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, re.DOTALL | re.IGNORECASE)
    if fence_match:
        return fence_match.group(1).strip()

    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        return text[start : end + 1].strip()
    return text


def _has_grounding_metadata(response: Any) -> bool:
    candidates = getattr(response, "candidates", None)
    if not isinstance(candidates, list) or not candidates:
        return False
    metadata = getattr(candidates[0], "grounding_metadata", None)
    if metadata is None:
        return False
    queries = getattr(metadata, "web_search_queries", None) or []
    chunks = getattr(metadata, "grounding_chunks", None) or []
    return bool(queries or chunks)


def _build_discovery_prompt(
    *,
    query: str,
    topic_name: str,
    lang: KeywordLang,
    max_results: int,
    existing_urls: set[str],
) -> str:
    lang_label = "français (ou anglais si référence majeure)" if lang == "fr" else "anglais"
    excluded = sorted(existing_urls)[:20]
    excluded_block = (
        "\nURLs déjà attachées au sujet à ne pas reproposer :\n"
        f"{json.dumps(excluded, ensure_ascii=False)}"
        if excluded
        else ""
    )
    return (
        f"Sujet actif : {topic_name}\n"
        f"Mots-clés de recherche : {query}\n"
        f"Langue privilégiée des sources : {lang_label}\n"
        "Nombre maximal de suggestions souhaitées : "
        f"{min(max_results + 2, _MAX_CANDIDATES_FROM_LLM)}"
        f"{excluded_block}\n\n"
        "Retourne uniquement l'objet JSON demandé."
    )


def _is_obviously_disallowed_host(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if not host:
        return True
    if host == "localhost" or host in _GROUNDING_REDIRECT_HOSTS:
        return True
    return any(host.endswith(suffix) for suffix in _NON_PUBLIC_HOST_SUFFIXES)


async def _probe_candidate(
    candidate: _CandidateSuggestion,
    *,
    normalized_url: str,
    source_type: SourceType,
    http_client: httpx.AsyncClient,
    semaphore: asyncio.Semaphore,
    resolver: DnsResolver,
) -> DiscoveredSource | None:
    """SSRF-validate and live-probe a candidate feed URL without scraping articles."""
    async with semaphore:
        probe = await fetcher.fetch_source(
            normalized_url,
            client=http_client,
            timeout=PROBE_TIMEOUT_SECONDS,
            max_items=1,
            max_age=None,
            fetch_articles=False,
            resolver=resolver,
        )

    if probe.status != "ok" or not probe.items:
        return None

    hostname = (urlparse(normalized_url).hostname or "").removeprefix("www.")
    raw_title = (candidate.title or "").strip()
    feed_title = (probe.feed_title or "").strip()
    title = (raw_title or feed_title or hostname or normalized_url)[:255]
    description = candidate.description.strip()[:300] if candidate.description else None
    return DiscoveredSource(
        url=normalized_url,
        title=title,
        type=source_type,
        description=description or None,
    )


async def _filter_and_validate_candidates(
    candidates: Iterable[_CandidateSuggestion],
    *,
    existing_urls: set[str],
    max_results: int,
    resolver: DnsResolver,
    http_client: httpx.AsyncClient | None = None,
) -> list[DiscoveredSource]:
    """Normalize, deduplicate, SSRF-check, and live-probe candidate feed URLs concurrently."""
    unique_candidates: list[tuple[_CandidateSuggestion, str, SourceType]] = []
    seen_urls: set[str] = set(existing_urls)

    for candidate in candidates:
        raw_url = candidate.url.strip()
        if not raw_url:
            continue
        try:
            normalized_url, source_type = normalize_source_url(raw_url)
        except ValueError:
            continue
        if _is_obviously_disallowed_host(normalized_url):
            continue
        if normalized_url in seen_urls:
            continue
        seen_urls.add(normalized_url)
        unique_candidates.append((candidate, normalized_url, source_type))

    if not unique_candidates:
        return []

    semaphore = asyncio.Semaphore(max(1, PROBE_CONCURRENCY))
    owns_client = http_client is None
    active_http_client = http_client or httpx.AsyncClient(
        timeout=httpx.Timeout(PROBE_TIMEOUT_SECONDS),
        follow_redirects=False,
        headers={"User-Agent": fetcher.USER_AGENT},
    )

    try:
        checked = await asyncio.gather(
            *(
                _probe_candidate(
                    candidate,
                    normalized_url=normalized_url,
                    source_type=source_type,
                    http_client=active_http_client,
                    semaphore=semaphore,
                    resolver=resolver,
                )
                for candidate, normalized_url, source_type in unique_candidates
            )
        )
    finally:
        if owns_client:
            await active_http_client.aclose()

    validated: list[DiscoveredSource] = []
    for item in checked:
        if item is None:
            continue
        validated.append(item)
        if len(validated) >= max_results:
            break

    return validated


def _normalize_existing_urls(raw_urls: Iterable[str]) -> set[str]:
    normalized: set[str] = set()
    for raw in raw_urls:
        try:
            norm, _ = normalize_source_url(raw)
        except ValueError:
            continue
        normalized.add(norm)
    return normalized


async def _call_gemini(
    active_client: Any,
    *,
    model: str,
    prompt: str,
    config: types.GenerateContentConfig,
    api_key: str | None,
    fallback_model: str | None,
    thinking_budget: int | None,
    allow_grounding_fallback: bool,
    on_attempt: Callable[[summarizer.GeminiAttemptLog], None] | None = None,
) -> Any:
    """Invoke Gemini generate_content and map errors cleanly without leaking secrets."""

    def _check_grounding_error(exc: Exception) -> None:
        if allow_grounding_fallback and _is_grounding_unavailable_error(exc):
            raise _GroundingUnavailableError() from None

    return await summarizer.generate_content_safe(
        active_client,
        model=model,
        contents=prompt,
        config=config,
        api_key=api_key,
        fallback_model=fallback_model,
        thinking_budget=thinking_budget,
        on_before_map_error=_check_grounding_error,
        on_attempt=on_attempt,
    )


async def discover_sources(
    *,
    query: str,
    topic_name: str,
    lang: KeywordLang = "fr",
    max_results: int = 6,
    existing_urls: Iterable[str] = (),
    api_key: str | None = None,
    model: str | None = None,
    fallback_model: Any = summarizer.UNSET,
    client: Any | None = None,
    http_client: httpx.AsyncClient | None = None,
    resolver: DnsResolver = fetcher._default_dns_resolve,
    on_attempt: Callable[[summarizer.GeminiAttemptLog], None] | None = None,
) -> tuple[list[DiscoveredSource], bool, str | None]:
    """Discover public RSS/Atom/GitHub sources using Gemini + Google Search Grounding.

    Returns ``(suggestions, grounding_used, notice)``.
    Falls back cleanly to non-grounded generation when Google Search Grounding is
    unsupported or unavailable for the configured model/API key.
    """
    cleaned_query = query.strip()
    if not cleaned_query:
        raise ValueError("Discovery query cannot be blank")

    settings = get_settings()
    resolved_model = (model or settings.gemini_model).strip()
    resolved_fallback = (
        settings.gemini_fallback_model if fallback_model is summarizer.UNSET else fallback_model
    )
    if client is None:
        resolved_key: str | None = summarizer._resolve_api_key(api_key)
        active_client = summarizer._get_client(resolved_key)
    else:
        raw_key = settings.gemini_api_key if api_key is None else api_key
        resolved_key = raw_key.strip() if raw_key else None
        active_client = client

    thinking_config = summarizer.build_thinking_config(
        resolved_model, settings.gemini_thinking_budget
    )

    normalized_existing = _normalize_existing_urls(existing_urls)
    prompt = _build_discovery_prompt(
        query=cleaned_query,
        topic_name=topic_name,
        lang=lang,
        max_results=max_results,
        existing_urls=normalized_existing,
    )

    grounded_config = types.GenerateContentConfig(
        system_instruction=_DISCOVERY_SYSTEM_INSTRUCTION,
        tools=[types.Tool(google_search=types.GoogleSearch())],
        temperature=0.2,
        thinking_config=thinking_config,
    )

    grounding_used = True
    notice: str | None = None
    needs_ungrounded_retry = False

    try:
        response = await _call_gemini(
            active_client,
            model=resolved_model,
            prompt=prompt,
            config=grounded_config,
            api_key=resolved_key,
            fallback_model=resolved_fallback,
            thinking_budget=settings.gemini_thinking_budget,
            allow_grounding_fallback=True,
            on_attempt=on_attempt,
        )
        candidates_attr = getattr(response, "candidates", None)
        if (
            isinstance(candidates_attr, list)
            and candidates_attr
            and not _has_grounding_metadata(response)
        ):
            grounding_used = False
            notice = (
                "La recherche web en direct (Grounding) n'a pas été utilisée ; "
                "vérifiez les flux proposés avant de les attacher."
            )
    except _GroundingUnavailableError:
        grounding_used = False
        needs_ungrounded_retry = True
        notice = (
            "La recherche web en direct (Grounding) est indisponible ; "
            "suggestions générées sans recherche web. Vérifiez les flux avant utilisation."
        )
    except summarizer.SummarizerAPIError as exc:
        if exc.code != "rate_limited":
            raise
        grounding_used = False
        needs_ungrounded_retry = True
        notice = (
            "La recherche web en direct (Grounding) a atteint son quota ; "
            "suggestions générées sans recherche web. Vérifiez les flux avant utilisation."
        )

    if needs_ungrounded_retry:
        fallback_config = types.GenerateContentConfig(
            system_instruction=_DISCOVERY_SYSTEM_INSTRUCTION,
            response_mime_type="application/json",
            response_schema=_DiscoveryModelOutput,
            temperature=0.2,
            thinking_config=thinking_config,
        )
        response = await _call_gemini(
            active_client,
            model=resolved_model,
            prompt=prompt,
            config=fallback_config,
            api_key=resolved_key,
            fallback_model=resolved_fallback,
            thinking_budget=settings.gemini_thinking_budget,
            allow_grounding_fallback=False,
            on_attempt=on_attempt,
        )

    try:
        raw_text = summarizer._extract_response_text(response)
        json_payload = _extract_json_payload(raw_text)
        parsed = _DiscoveryModelOutput.model_validate_json(json_payload)
    except (ValidationError, ValueError) as exc:
        safe_detail = summarizer._sanitize_error_message(str(exc), resolved_key)
        raise summarizer.SummarizerOutputError(
            "Les suggestions retournées par Gemini ne respectent pas le format attendu."
            + (f" ({safe_detail[:200]})" if safe_detail else "")
        ) from None

    suggestions = await _filter_and_validate_candidates(
        parsed.suggestions,
        existing_urls=normalized_existing,
        max_results=max_results,
        resolver=resolver,
        http_client=http_client,
    )
    if parsed.suggestions and not suggestions and notice is None:
        notice = (
            "Aucun des flux proposés n'a répondu comme flux RSS/Atom actif ; "
            "essayez d'autres mots-clés ou l'onglet Mot-clé."
        )
    return suggestions, grounding_used, notice
