"""Gemini structured briefing summarizer using the official google-genai SDK."""

from __future__ import annotations

import asyncio
import json
import re
from collections.abc import Callable, Sequence
from collections.abc import Set as AbstractSet
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from google import genai
from google.genai import errors as genai_errors
from google.genai import types
from pydantic import ValidationError

from app.config import get_settings
from app.schemas import (
    MAX_BRIEFING_CARDS,
    MAX_EDITORIAL_FOCUS_LENGTH,
    BriefingCard,
    BriefingOutput,
    LLMBriefingOutput,
    SourceRef,
    TopicLanguage,
    build_briefing_output_model,
    build_llm_briefing_output_model,
)
from app.services.fetcher import MAX_ITEM_CHARS, FetchedItem, FetchResult, truncate_text
from app.utils import normalize_article_url

MAX_OUTPUT_RETRIES = 1
MAX_PROMPT_ITEMS = 25
PREVIOUS_EDITIONS_MEMORY_COUNT = 2
MAX_PREVIOUS_HEADLINES = 10
CROSS_TOPIC_DEDUP_WINDOW = timedelta(hours=48)
MAX_CROSS_TOPIC_HEADLINES = 20
TRANSIENT_RETRY_DELAYS: tuple[float, ...] = (1.0, 2.0)
RATE_LIMIT_RETRY_DELAYS: tuple[float, ...] = (2.0, 5.0)
MAX_RATE_LIMIT_RETRY_DELAY_SECONDS = 15.0
UNSET: Any = object()


@dataclass(frozen=True)
class PreviousHeadline:
    """Card title from a recent edition of the same topic."""

    title: str
    published_at: datetime | None = None


@dataclass(frozen=True)
class CrossTopicHeadline:
    """Card title recently published in another topic of the workspace."""

    topic_name: str
    title: str
    published_at: datetime | None = None


@dataclass(frozen=True)
class GeminiAttemptLog:
    """Telemetry captured for a single Gemini generate_content attempt."""

    model_name: str
    status: Literal["ok", "rate_limited", "unavailable", "error"]
    prompt_tokens: int = 0
    candidates_tokens: int = 0
    thoughts_tokens: int = 0
    total_tokens: int = 0
    error_code: str | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))


def _coerce_non_negative_int(value: Any) -> int:
    if isinstance(value, bool) or value is None:
        return 0
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return 0
    return max(0, parsed)


def _extract_usage_counts(response: Any) -> tuple[int, int, int, int]:
    """Extract (prompt, candidates, thoughts, total) token counts from usage_metadata."""
    metadata = getattr(response, "usage_metadata", None)
    if metadata is None:
        return 0, 0, 0, 0
    prompt_tokens = _coerce_non_negative_int(getattr(metadata, "prompt_token_count", None))
    candidates_tokens = _coerce_non_negative_int(
        getattr(metadata, "candidates_token_count", None)
    )
    thoughts_tokens = _coerce_non_negative_int(getattr(metadata, "thoughts_token_count", None))
    total_tokens = _coerce_non_negative_int(getattr(metadata, "total_token_count", None))
    if total_tokens == 0:
        total_tokens = prompt_tokens + candidates_tokens + thoughts_tokens
    return prompt_tokens, candidates_tokens, thoughts_tokens, total_tokens


def _classify_attempt_error(
    exc: Exception,
) -> tuple[Literal["rate_limited", "unavailable", "error"], str]:
    """Map an upstream exception to a telemetry status and short error code."""
    raw_code = getattr(exc, "code", None)
    if _is_auth_error(exc):
        return "error", "auth_error"
    if _is_rate_limit_error(exc):
        return "rate_limited", "429"
    upper_msg = str(exc).upper()
    if (
        raw_code == 503
        or "503" in upper_msg
        or "UNAVAILABLE" in upper_msg
        or "HIGH DEMAND" in upper_msg
    ):
        return "unavailable", "503"
    if isinstance(raw_code, int):
        return "error", str(raw_code)
    return "error", "api_error"

_API_KEY_PATTERN = re.compile(r"AIza[0-9A-Za-z_\-]{10,}")
_KEY_PARAM_PATTERN = re.compile(r"(key=)[^&\s\"']+", re.IGNORECASE)
_RETRY_DELAY_PATTERN = re.compile(
    r"(?:retry\s+in|retryDelay['\"]?\s*[:=]\s*['\"]?)\s*(\d+(?:\.\d+)?)\s*s",
    re.IGNORECASE,
)
_GEMINI_3_PLUS_RE = re.compile(r"^gemini-(?:[3-9]|\d{2,})(?:[.\-]|$)")
_GEMINI_NO_THINKING_RE = re.compile(r"^gemini-(?:1\.|2\.0)(?:[.\-]|$)")

_SYSTEM_INSTRUCTION_TEMPLATE_FR = """\
Tu es rédacteur en chef d'un journal personnel éphémère lisible en 3 minutes.
Ta mission est de synthétiser des extraits de sources publiques en français clair, \
concis et factuel, même si les sources originales sont en anglais.

Règles éditoriales strictes :
1. Fusion multi-sources : regroupe tous les extraits traitant du même fait dans une \
seule carte au lieu de lister un article par carte (1 à {max_cards} cartes maximum).{focus_rule}
2. Structure de chaque carte :
   - `title` : titre factuel et concis (style presse).
   - `bullets` : 2 à 3 puces courtes et informatives pour une lecture rapide.
   - `deep_dive` : développement concis affiché uniquement au clic sur « + ».
   - `sources` : liste des sources effectivement utilisées, chacune identifiée par son \
`source_id` (l'entier `id` exact de l'extrait dans la liste `Sources`) et son `title` \
(nom court du média ou titre de l'article). Ne cite jamais un `source_id` absent de la liste.
3. Fidélité factuelle absolue : ne jamais inventer de source, de chiffre ni de fait \
absent des extraits fournis. Chaque carte doit référencer au moins un `source_id` fourni.
4. Changelogs GitHub (`type: "github_release"`) : traduis les notes techniques en \
résumés humains centrés sur l'impact concret (nouveautés, correctifs majeurs, \
breaking changes).
5. Respect des paywalls (`is_paywalled: true`, badge 🔒) : traite le titre et le \
chapô RSS comme un simple signal à croiser avec les sources ouvertes du même sujet. \
Ne jamais inventer ni extrapoler le contenu derrière le paywall.
6. Estimation : renseigne `overview` (1 à 2 phrases) et `reading_time_min` (1 à 3).{editorial_rule}
"""

_SYSTEM_INSTRUCTION_TEMPLATE_EN = """\
You are the editor-in-chief of an ephemeral personal briefing designed to be read in 3 minutes.
Your mission is to synthesize excerpts from public sources into clear, concise, factual English, \
even when the original sources are in another language.

Strict editorial rules:
1. Multi-source fusion: merge all excerpts covering the same story into a single card \
instead of listing one article per card (1 to {max_cards} cards maximum).{focus_rule}
2. Structure of each card:
   - `title`: crisp, factual newspaper-style headline.
   - `bullets`: 2 to 3 short, informative bullet points for rapid scanning.
   - `deep_dive`: concise deeper context shown only when clicking "+".
   - `sources`: list of sources actually used, each identified by its exact `source_id` \
(the integer `id` of the excerpt in the `Sources` list) and `title` (short outlet name or \
article title). Never cite a `source_id` outside the provided list.
3. Strict factual fidelity: never invent a source, figure, or fact absent from the provided \
excerpts. Every card must reference at least one provided `source_id`.
4. GitHub releases (`type: "github_release"`): translate technical changelogs into human \
summaries focused on concrete user impact (new features, major fixes, breaking changes).
5. Respect paywalls (`is_paywalled: true`, 🔒 badge): treat the RSS title and snippet strictly \
as a signal to cross-check with open sources on the same topic. Never invent or extrapolate \
content behind a paywall.
6. Estimates: populate `overview` (1 to 2 sentences) and `reading_time_min` (1 to 3).\
{editorial_rule}
"""

_CONCISE_FOCUS_RULE_FR = (
    "\n   Mode concis : ne retiens que les {max_cards} faits les plus importants "
    "et ignore les sujets secondaires."
)

_CONCISE_FOCUS_RULE_EN = (
    "\n   Concise mode: keep only the {max_cards} most important stories "
    "and drop secondary items."
)


def resolve_max_cards(max_cards: int | None) -> int:
    """Clamp a configured card cap into the supported ``1..MAX_BRIEFING_CARDS`` range."""
    if max_cards is None:
        return MAX_BRIEFING_CARDS
    return max(1, min(MAX_BRIEFING_CARDS, int(max_cards)))


def _normalize_language(language: str | None) -> TopicLanguage:
    if language is not None and language.strip().lower() == "en":
        return "en"
    return "fr"


def _clean_editorial_focus(editorial_focus: str | None) -> str | None:
    if editorial_focus is None:
        return None
    cleaned = " ".join(editorial_focus.split())[:MAX_EDITORIAL_FOCUS_LENGTH].strip()
    return cleaned or None


def build_system_instruction(
    max_cards: int = MAX_BRIEFING_CARDS,
    *,
    language: TopicLanguage = "fr",
    editorial_focus: str | None = None,
) -> str:
    """Render the editorial system prompt for a card cap, language, and optional focus."""
    resolved = resolve_max_cards(max_cards)
    resolved_lang = _normalize_language(language)
    cleaned_focus = _clean_editorial_focus(editorial_focus)

    if resolved_lang == "en":
        focus_rule = (
            _CONCISE_FOCUS_RULE_EN.format(max_cards=resolved)
            if resolved < MAX_BRIEFING_CARDS
            else ""
        )
        editorial_rule = (
            f"\n7. Topic-specific editorial focus (prioritize this to filter and frame stories): "
            f"{cleaned_focus}"
            if cleaned_focus
            else ""
        )
        return _SYSTEM_INSTRUCTION_TEMPLATE_EN.format(
            max_cards=resolved,
            focus_rule=focus_rule,
            editorial_rule=editorial_rule,
        )

    focus_rule = (
        _CONCISE_FOCUS_RULE_FR.format(max_cards=resolved)
        if resolved < MAX_BRIEFING_CARDS
        else ""
    )
    editorial_rule = (
        f"\n7. Consigne éditoriale spécifique à ce sujet (prioritaire pour filtrer et cadrer "
        f"l'angle) : {cleaned_focus}"
        if cleaned_focus
        else ""
    )
    return _SYSTEM_INSTRUCTION_TEMPLATE_FR.format(
        max_cards=resolved,
        focus_rule=focus_rule,
        editorial_rule=editorial_rule,
    )


SYSTEM_INSTRUCTION = build_system_instruction(MAX_BRIEFING_CARDS)


# ---------------------------------------------------------------------------
# Domain exceptions (never expose API keys or tracebacks)
# ---------------------------------------------------------------------------


class SummarizerError(Exception):
    """Base domain error raised by the summarizer service."""

    code: str = "summarizer_error"

    def __init__(self, message: str, *, code: str | None = None) -> None:
        super().__init__(message)
        if code is not None:
            self.code = code


class SummarizerConfigError(SummarizerError):
    """Raised when GEMINI_API_KEY is missing or empty."""

    code = "missing_api_key"


class SummarizerAuthError(SummarizerError):
    """Raised when Gemini rejects the configured API key."""

    code = "invalid_api_key"


class SummarizerOutputError(SummarizerError):
    """Raised when Gemini output cannot be validated against BriefingOutput."""

    code = "invalid_output"


class SummarizerAPIError(SummarizerError):
    """Raised for upstream Gemini API failures."""

    code = "api_error"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _sanitize_error_message(raw_message: str, api_key: str | None) -> str:
    """Strip any API key fragments or query secrets from error messages."""
    cleaned = raw_message
    if api_key:
        cleaned = cleaned.replace(api_key, "[REDACTED]")
    cleaned = _API_KEY_PATTERN.sub("[REDACTED]", cleaned)
    cleaned = _KEY_PARAM_PATTERN.sub(r"\1[REDACTED]", cleaned)
    return cleaned.strip()


def _is_auth_error(exc: Exception) -> bool:
    """Detect invalid/unauthorized Gemini API key errors without leaking details."""
    status_code = getattr(exc, "code", None)
    if status_code in {401, 403}:
        return True
    msg = str(exc).upper()
    return any(
        token in msg
        for token in (
            "API_KEY_INVALID",
            "INVALID API KEY",
            "API KEY NOT VALID",
            "API KEY EXPIRED",
            "PERMISSION_DENIED",
            "UNAUTHENTICATED",
        )
    )


def _is_invalid_argument_error(exc: Exception) -> bool:
    """Detect Gemini 400 INVALID_ARGUMENT errors."""
    if getattr(exc, "code", None) == 400:
        return True
    if str(getattr(exc, "status", "")).upper() == "INVALID_ARGUMENT":
        return True
    return "INVALID_ARGUMENT" in str(exc).upper()


def _is_transient_error(exc: Exception) -> bool:
    """Detect temporary Gemini capacity or upstream errors safe to retry."""
    if _is_auth_error(exc):
        return False
    if getattr(exc, "code", None) in {500, 502, 503, 504}:
        return True
    if str(getattr(exc, "status", "")).upper() in {"UNAVAILABLE", "INTERNAL", "DEADLINE_EXCEEDED"}:
        return True
    msg = str(exc).upper()
    return any(
        token in msg
        for token in (
            "503 UNAVAILABLE",
            "500 INTERNAL",
            "502 BAD GATEWAY",
            "504 DEADLINE_EXCEEDED",
            "HIGH DEMAND",
            "UNAVAILABLE",
        )
    )


def _is_rate_limit_error(exc: Exception) -> bool:
    """Detect Gemini 429 RESOURCE_EXHAUSTED quota or rate-limit errors."""
    if _is_auth_error(exc):
        return False
    if getattr(exc, "code", None) == 429:
        return True
    if str(getattr(exc, "status", "")).upper() == "RESOURCE_EXHAUSTED":
        return True
    msg = str(exc).upper()
    return "429" in msg or "RESOURCE_EXHAUSTED" in msg


def _is_hard_zero_quota_error(exc: Exception) -> bool:
    """Return True when a 429 indicates an explicit zero quota rather than burst throttling."""
    msg = str(exc).upper()
    return "LIMIT: 0" in msg or "LIMIT:0" in msg


def _extract_retry_delay_seconds(exc: Exception) -> float | None:
    """Extract an optional server-suggested retry delay in seconds from an error message."""
    match = _RETRY_DELAY_PATTERN.search(str(exc))
    if match is None:
        return None
    try:
        delay = float(match.group(1))
    except ValueError:
        return None
    if delay <= 0:
        return None
    return min(MAX_RATE_LIMIT_RETRY_DELAY_SECONDS, max(0.5, delay))


def _should_try_fallback_model(exc: Exception) -> bool:
    """Return True when failing over to a backup model may recover the request."""
    if _is_auth_error(exc):
        return False
    if _is_transient_error(exc) or _is_rate_limit_error(exc):
        return True
    if getattr(exc, "code", None) in {404}:
        return True
    if str(getattr(exc, "status", "")).upper() in {"NOT_FOUND"}:
        return True
    return "404 NOT_FOUND" in str(exc).upper()


def build_thinking_config(
    model: str,
    thinking_budget: int | None,
) -> types.ThinkingConfig | None:
    """Build a model-compatible ThinkingConfig from a configured token budget.

    Gemini 3+ models reject ``thinking_budget=0`` with 400 INVALID_ARGUMENT;
    map ``0`` to ``ThinkingLevel.MINIMAL`` for those models while preserving
    ``thinking_budget`` for Gemini 2.5 and explicit non-zero budgets.
    """
    if thinking_budget is None:
        return None
    normalized = model.strip().lower().removeprefix("models/")
    if _GEMINI_NO_THINKING_RE.match(normalized):
        return None
    if thinking_budget == 0 and _GEMINI_3_PLUS_RE.match(normalized):
        return types.ThinkingConfig(thinking_level=types.ThinkingLevel.MINIMAL)
    return types.ThinkingConfig(thinking_budget=thinking_budget)


def _raise_mapped_gemini_error(exc: Exception, api_key: str | None) -> None:
    """Translate a Gemini SDK or transport exception into a domain error."""
    if _is_auth_error(exc):
        raise SummarizerAuthError("Clé GEMINI_API_KEY invalide ou non autorisée.") from None
    if _is_rate_limit_error(exc):
        raise SummarizerAPIError(
            "Quota ou débit Gemini dépassé (429 RESOURCE_EXHAUSTED). "
            "Patientez quelques instants ou vérifiez vos quotas sur Google AI Studio.",
            code="rate_limited",
        ) from None
    safe_detail = _sanitize_error_message(str(exc), api_key)
    if getattr(exc, "code", None) == 503 or "UNAVAILABLE" in safe_detail.upper():
        raise SummarizerAPIError(
            "Gemini est temporairement surchargé (503 UNAVAILABLE). "
            "Réessaie dans quelques instants."
        ) from None
    if isinstance(exc, genai_errors.APIError):
        raise SummarizerAPIError(
            f"Erreur lors de l'appel à Gemini ({safe_detail or 'erreur inconnue'})."
        ) from None
    raise SummarizerAPIError(
        f"Impossible de joindre Gemini ({safe_detail or 'erreur réseau'})."
    ) from None


async def generate_content_safe(
    active_client: Any,
    *,
    model: str,
    contents: str,
    config: types.GenerateContentConfig,
    api_key: str | None,
    fallback_model: str | None = None,
    thinking_budget: int | None = None,
    on_before_map_error: Callable[[Exception], None] | None = None,
    on_attempt: Callable[[GeminiAttemptLog], None] | None = None,
) -> Any:
    """Invoke Gemini generate_content with retries, 400 fallback, and optional backup model."""
    candidate_models = [model]
    cleaned_fallback = (fallback_model or "").strip()
    if cleaned_fallback and cleaned_fallback != model:
        candidate_models.append(cleaned_fallback)

    def _emit_attempt(attempt: GeminiAttemptLog) -> None:
        if on_attempt is not None:
            on_attempt(attempt)

    for model_idx, candidate_model in enumerate(candidate_models):
        candidate_config = (
            config
            if model_idx == 0
            else config.model_copy(
                update={"thinking_config": build_thinking_config(candidate_model, thinking_budget)}
            )
        )
        transient_attempt = 0
        rate_limit_attempt = 0
        used_thinking_fallback = False

        while True:
            try:
                response = await active_client.aio.models.generate_content(
                    model=candidate_model,
                    contents=contents,
                    config=candidate_config,
                )
                prompt_tok, cand_tok, thought_tok, total_tok = _extract_usage_counts(response)
                _emit_attempt(
                    GeminiAttemptLog(
                        model_name=candidate_model,
                        status="ok",
                        prompt_tokens=prompt_tok,
                        candidates_tokens=cand_tok,
                        thoughts_tokens=thought_tok,
                        total_tokens=total_tok,
                    )
                )
                return response
            except Exception as exc:
                attempt_status, attempt_code = _classify_attempt_error(exc)
                _emit_attempt(
                    GeminiAttemptLog(
                        model_name=candidate_model,
                        status=attempt_status,
                        error_code=attempt_code,
                    )
                )
                if _is_auth_error(exc):
                    raise SummarizerAuthError(
                        "Clé GEMINI_API_KEY invalide ou non autorisée."
                    ) from None
                if on_before_map_error is not None:
                    on_before_map_error(exc)
                if (
                    candidate_config.thinking_config is not None
                    and not used_thinking_fallback
                    and _is_invalid_argument_error(exc)
                ):
                    used_thinking_fallback = True
                    candidate_config = candidate_config.model_copy(
                        update={"thinking_config": None}
                    )
                    continue
                if _is_transient_error(exc) and transient_attempt < len(TRANSIENT_RETRY_DELAYS):
                    delay = TRANSIENT_RETRY_DELAYS[transient_attempt]
                    transient_attempt += 1
                    if delay > 0:
                        await asyncio.sleep(delay)
                    continue
                if _is_rate_limit_error(exc):
                    if model_idx + 1 < len(candidate_models):
                        break
                    if not _is_hard_zero_quota_error(exc) and rate_limit_attempt < len(
                        RATE_LIMIT_RETRY_DELAYS
                    ):
                        base_delay = RATE_LIMIT_RETRY_DELAYS[rate_limit_attempt]
                        rate_limit_attempt += 1
                        if base_delay > 0:
                            suggested = _extract_retry_delay_seconds(exc)
                            delay = (
                                min(MAX_RATE_LIMIT_RETRY_DELAY_SECONDS, max(base_delay, suggested))
                                if suggested is not None
                                else base_delay
                            )
                            await asyncio.sleep(delay)
                        continue
                if model_idx + 1 < len(candidate_models) and _should_try_fallback_model(exc):
                    break
                _raise_mapped_gemini_error(exc, api_key)


def _resolve_api_key(api_key: str | None) -> str:
    settings = get_settings()
    raw = settings.gemini_api_key if api_key is None else api_key
    cleaned = (raw or "").strip()
    if not cleaned:
        raise SummarizerConfigError(
            "La clé GEMINI_API_KEY n'est pas configurée sur le serveur."
        )
    return cleaned


_client_cache: dict[tuple[str, int], genai.Client] = {}


def _get_client(api_key: str) -> genai.Client:
    """Reuse a google-genai client instance per API key and constructor identity."""
    cache_key = (api_key, id(genai.Client))
    cached = _client_cache.get(cache_key)
    if cached is not None:
        return cached
    client = genai.Client(api_key=api_key)
    _client_cache[cache_key] = client
    return client


def clear_client_cache() -> None:
    """Clear cached google-genai clients (useful in tests)."""
    _client_cache.clear()


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _sort_items_by_freshness(items: Sequence[FetchedItem]) -> list[FetchedItem]:
    """Return items ordered from newest to oldest, keeping undated items last."""
    dated = [item for item in items if item.published_at is not None]
    undated = [item for item in items if item.published_at is None]
    dated.sort(key=lambda item: _ensure_utc(item.published_at), reverse=True)  # type: ignore[arg-type]
    return dated + undated


def collect_new_items(
    fetch_results: Sequence[FetchResult],
    *,
    known_urls: AbstractSet[str] = frozenset(),
    max_age: timedelta | None = None,
    now: datetime | None = None,
    max_items: int | None = MAX_PROMPT_ITEMS,
) -> list[FetchedItem]:
    """Return fresh, deduplicated items sampled round-robin per source and capped.

    Each source's eligible items are sorted newest-first before round-robin selection
    so high-volume feeds (e.g. Google News) cannot crowd out quieter sources such as
    weekly newsletters. Selected items are returned sorted by global freshness.
    """
    if max_items is not None and max_items <= 0:
        return []

    normalized_known = {norm for raw in known_urls if (norm := normalize_article_url(raw))}
    cutoff: datetime | None = None
    if max_age is not None:
        reference_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
        cutoff = reference_now - max_age

    # Group eligible items per source and sort each source bucket newest-first.
    per_source_buckets: dict[str, list[FetchedItem]] = {}
    for idx, result in enumerate(fetch_results):
        if result.status != "ok":
            continue
        source_key = result.source_url.strip() or f"__source_{idx}"
        bucket = per_source_buckets.setdefault(source_key, [])
        for item in result.items:
            url = normalize_article_url(item.url)
            if not url or url in normalized_known:
                continue
            if cutoff is not None and item.published_at is not None:
                if _ensure_utc(item.published_at) < cutoff:
                    continue
            bucket.append(item)

    source_queues: list[list[FetchedItem]] = [
        _sort_items_by_freshness(bucket) for bucket in per_source_buckets.values() if bucket
    ]
    if not source_queues:
        return []

    seen: set[str] = set()
    selected: list[FetchedItem] = []
    cursors = [0] * len(source_queues)

    while len(selected) < max_items if max_items is not None else True:
        progressed = False
        for queue_idx, queue in enumerate(source_queues):
            cursor = cursors[queue_idx]
            while cursor < len(queue):
                candidate = queue[cursor]
                cursor += 1
                url = normalize_article_url(candidate.url)
                if not url or url in seen:
                    continue
                seen.add(url)
                selected.append(candidate)
                progressed = True
                break
            cursors[queue_idx] = cursor
            if max_items is not None and len(selected) >= max_items:
                break
        if not progressed:
            break

    return _sort_items_by_freshness(selected)


def _format_previous_headlines_block(
    previous_headlines: Sequence[PreviousHeadline],
    *,
    language: TopicLanguage,
) -> str:
    lines: list[str] = []
    for entry in previous_headlines:
        title = " ".join(entry.title.split()).strip()
        if not title:
            continue
        if entry.published_at is not None:
            date_label = _ensure_utc(entry.published_at).strftime("%Y-%m-%d")
            lines.append(f"- [{date_label}] {title}")
        else:
            lines.append(f"- {title}")
        if len(lines) >= MAX_PREVIOUS_HEADLINES:
            break
    if not lines:
        return ""
    if language == "en":
        header = (
            "Stories recently covered in this topic — do not repeat them unless there is "
            "a significant new factual development:"
        )
    else:
        header = (
            "Sujets déjà couverts récemment dans cette rubrique — ne les reprends que s'il "
            "y a un développement factuel nouveau :"
        )
    return f"{header}\n" + "\n".join(lines) + "\n\n"


def _format_cross_topic_headlines_block(
    cross_topic_headlines: Sequence[CrossTopicHeadline],
    *,
    language: TopicLanguage,
) -> str:
    lines: list[str] = []
    for entry in cross_topic_headlines:
        title = " ".join(entry.title.split()).strip()
        other_topic = " ".join(entry.topic_name.split()).strip()
        if not title or not other_topic:
            continue
        lines.append(f"- [{other_topic}] {title}")
        if len(lines) >= MAX_CROSS_TOPIC_HEADLINES:
            break
    if not lines:
        return ""
    if language == "en":
        header = (
            "Stories already covered over the last 48 hours in other topics — avoid creating "
            "a redundant card on the same event (prioritize other stories from the provided "
            "excerpts), unless this topic is more specialized and brings a distinct angle, "
            "or there is no other relevant news:"
        )
    else:
        header = (
            "Sujets déjà couverts ces dernières 48 h dans d'autres rubriques — évite de créer "
            "une carte redondante sur le même événement (privilégie d'autres sujets parmi les "
            "extraits fournis), sauf si cette rubrique est plus spécialisée sur le sujet et "
            "apporte un angle distinct, ou s'il n'y a aucune autre actualité pertinente :"
        )
    return f"{header}\n" + "\n".join(lines) + "\n\n"


def build_user_prompt(
    topic_name: str,
    items: Sequence[FetchedItem],
    *,
    previous_headlines: Sequence[PreviousHeadline] = (),
    cross_topic_headlines: Sequence[CrossTopicHeadline] = (),
    language: TopicLanguage = "fr",
) -> str:
    """Build the structured JSON user prompt with defensive truncation and editorial memory."""
    resolved_lang = _normalize_language(language)
    payload = [
        {
            "id": idx,
            "title": item.title,
            "url": item.url.strip(),
            "type": item.source_type,
            "is_paywalled": bool(item.is_paywall),
            "published_at": item.published_at.isoformat() if item.published_at else None,
            "content": truncate_text(item.content, MAX_ITEM_CHARS),
        }
        for idx, item in enumerate(items, start=1)
    ]
    previous_block = _format_previous_headlines_block(
        previous_headlines, language=resolved_lang
    )
    cross_topic_block = _format_cross_topic_headlines_block(
        cross_topic_headlines, language=resolved_lang
    )
    if resolved_lang == "en":
        intro = (
            f"Briefing topic: {topic_name}\n"
            f"Number of excerpts provided: {len(payload)}\n"
            "Produce a structured briefing in English strictly matching the requested schema. "
            f"Reference only integer source_id values between 1 and {len(payload)}.\n\n"
        )
    else:
        intro = (
            f"Sujet de veille : {topic_name}\n"
            f"Nombre d'extraits fournis : {len(payload)}\n"
            "Produis un briefing structuré respectant strictement le schéma demandé. "
            f"Référence uniquement des entiers source_id compris entre 1 et {len(payload)}.\n\n"
        )
    return (
        f"{intro}"
        f"{previous_block}"
        f"{cross_topic_block}"
        f"Sources :\n{json.dumps(payload, ensure_ascii=False, indent=2)}"
    )


def _reconcile_llm_output(
    output: LLMBriefingOutput,
    items: Sequence[FetchedItem],
    *,
    allow_partial_drop: bool = False,
) -> tuple[BriefingOutput, int]:
    """Hydrate LLM source_id picks into verified BriefingOutput with exact URLs and flags."""
    by_id: dict[int, FetchedItem] = {
        idx: item for idx, item in enumerate(items, start=1) if item.url.strip()
    }
    reconciled_cards: list[BriefingCard] = []
    dropped_cards = 0

    for card in output.cards:
        reconciled_sources: list[SourceRef] = []
        seen_urls: set[str] = set()

        for pick in card.sources:
            matched = by_id.get(pick.source_id)
            if matched is None:
                continue
            matched_key = normalize_article_url(matched.url) or matched.url.strip()
            if matched_key in seen_urls:
                continue
            seen_urls.add(matched_key)
            matched_url = (
                normalize_article_url(matched.url, canonical=False) or matched.url.strip()
            )
            reconciled_sources.append(
                SourceRef(
                    title=(pick.title.strip() or matched.title.strip() or matched_url)[:300],
                    url=matched_url,
                    is_paywalled=bool(matched.is_paywall),
                    type=matched.source_type,
                )
            )

        if not reconciled_sources:
            if allow_partial_drop:
                dropped_cards += 1
                continue
            raise ValueError(
                "Une carte retournée ne référence aucune source valide parmi les extraits fournis."
            )

        reconciled_cards.append(
            BriefingCard(
                title=card.title.strip(),
                bullets=[bullet.strip() for bullet in card.bullets],
                deep_dive=card.deep_dive.strip(),
                sources=reconciled_sources,
                has_paywall=any(src.is_paywalled for src in reconciled_sources),
            )
        )

    if not reconciled_cards:
        raise ValueError(
            "Aucune carte retournée ne référence une source valide parmi les extraits fournis."
        )

    return (
        BriefingOutput(
            overview=output.overview.strip(),
            reading_time_min=output.reading_time_min,
            cards=reconciled_cards,
        ),
        dropped_cards,
    )


def _extract_response_text(response: Any) -> str:
    text = getattr(response, "text", None)
    if not isinstance(text, str) or not text.strip():
        raise ValueError("Réponse vide reçue du modèle.")
    cleaned = text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if len(lines) >= 2 and lines[-1].strip() == "```":
            cleaned = "\n".join(lines[1:-1]).strip()
    return cleaned


# ---------------------------------------------------------------------------
# Public async API
# ---------------------------------------------------------------------------


async def summarize_items(
    topic_name: str,
    items: Sequence[FetchedItem],
    *,
    api_key: str | None = None,
    model: str | None = None,
    fallback_model: Any = UNSET,
    client: Any | None = None,
    max_retries: int = MAX_OUTPUT_RETRIES,
    max_items: int | None = MAX_PROMPT_ITEMS,
    max_cards: int = MAX_BRIEFING_CARDS,
    language: TopicLanguage = "fr",
    editorial_focus: str | None = None,
    previous_headlines: Sequence[PreviousHeadline] = (),
    cross_topic_headlines: Sequence[CrossTopicHeadline] = (),
    on_attempt: Callable[[GeminiAttemptLog], None] | None = None,
) -> BriefingOutput | None:
    """Synthesize FetchedItem entries into a validated BriefingOutput.

    ``max_cards`` caps the number of cards both in the prompt and in the enforced
    ``response_schema`` (concise subtopics typically use 3, standalone topics 5).

    Returns ``None`` immediately (without checking the API key or calling Gemini)
    when ``items`` is empty so incremental refreshes incur zero unnecessary cost.
    """
    if max_items is not None:
        if max_items <= 0:
            return None
        effective_items = list(items[:max_items])
    else:
        effective_items = list(items)

    if not effective_items:
        return None

    settings = get_settings()
    resolved_model = (model or settings.gemini_model).strip()
    resolved_fallback = (
        settings.gemini_fallback_model if fallback_model is UNSET else fallback_model
    )
    if client is None:
        resolved_key: str | None = _resolve_api_key(api_key)
        active_client = _get_client(resolved_key)
    else:
        raw_key = settings.gemini_api_key if api_key is None else api_key
        resolved_key = raw_key.strip() if raw_key else None
        active_client = client

    thinking_config = build_thinking_config(resolved_model, settings.gemini_thinking_budget)
    resolved_max_cards = resolve_max_cards(max_cards)
    resolved_lang = _normalize_language(language)
    llm_output_model = build_llm_briefing_output_model(resolved_max_cards)
    output_model = build_briefing_output_model(resolved_max_cards)
    config = types.GenerateContentConfig(
        system_instruction=build_system_instruction(
            resolved_max_cards,
            language=resolved_lang,
            editorial_focus=editorial_focus,
        ),
        response_mime_type="application/json",
        response_schema=llm_output_model,
        temperature=0.2,
        thinking_config=thinking_config,
    )
    prompt = build_user_prompt(
        topic_name,
        effective_items,
        previous_headlines=previous_headlines,
        cross_topic_headlines=cross_topic_headlines,
        language=resolved_lang,
    )

    attempts = max(1, 1 + max(0, max_retries))
    last_validation_error: str | None = None
    best_partial_output: BriefingOutput | None = None

    for attempt in range(attempts):
        attempt_prompt = prompt
        if attempt > 0 and last_validation_error:
            if resolved_lang == "en":
                attempt_prompt = (
                    f"{prompt}\n\n"
                    f"Required fix: the previous output failed validation "
                    f"({last_validation_error[:200]}). "
                    f"Every card must reference only integer source_id values between 1 and "
                    f"{len(effective_items)}."
                )
            else:
                attempt_prompt = (
                    f"{prompt}\n\n"
                    f"Correction obligatoire : la tentative précédente était invalide "
                    f"({last_validation_error[:200]}). "
                    f"Chaque carte doit référencer uniquement des entiers source_id compris "
                    f"entre 1 et {len(effective_items)}."
                )

        response = await generate_content_safe(
            active_client,
            model=resolved_model,
            contents=attempt_prompt,
            config=config,
            api_key=resolved_key,
            fallback_model=resolved_fallback,
            thinking_budget=settings.gemini_thinking_budget,
            on_attempt=on_attempt,
        )

        try:
            raw_json = _extract_response_text(response)
            parsed = llm_output_model.model_validate_json(raw_json)
            reconciled, dropped_cards = _reconcile_llm_output(
                parsed,
                effective_items,
                allow_partial_drop=True,
            )
            output_model.model_validate(reconciled.model_dump())
            if dropped_cards == 0:
                return reconciled
            if best_partial_output is None or len(reconciled.cards) > len(
                best_partial_output.cards
            ):
                best_partial_output = reconciled
            if attempt + 1 < attempts:
                last_validation_error = (
                    "Une carte retournée ne référence aucune source valide parmi les "
                    "extraits fournis."
                )
                continue
            return best_partial_output
        except (ValidationError, ValueError) as exc:
            last_validation_error = _sanitize_error_message(str(exc), resolved_key)
            if attempt + 1 < attempts:
                continue

    if best_partial_output is not None:
        return best_partial_output

    raise SummarizerOutputError(
        "La synthèse retournée par Gemini ne respecte pas le format attendu."
        + (f" ({last_validation_error[:200]})" if last_validation_error else "")
    )
