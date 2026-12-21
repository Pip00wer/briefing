"""Dynamic Gemini model discovery, persistent selection, manual limits, and usage metrics."""

from __future__ import annotations

import hashlib
import time
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from sqlalchemy import delete
from sqlalchemy.engine import Engine
from sqlmodel import Session, select

from app.config import get_settings
from app.models import AIModelLimit, AISettings, AIUsageLog
from app.schemas import (
    MODEL_ID_PATTERN,
    AIModelInfoRead,
    AIModelsOverviewRead,
    AIModelUsageRead,
)
from app.services import summarizer

_PACIFIC_TZ = ZoneInfo("America/Los_Angeles")
_MODEL_LIST_CACHE_TTL_SECONDS = 300.0
_USAGE_RETENTION_DAYS = 30

_EXCLUDED_MODEL_TOKENS = (
    "-image",
    "-tts",
    "-audio",
    "native-audio",
    "-live",
    "-robotics",
    "computer-use",
    "deep-research",
    "embedding",
    "aqa",
)


@dataclass(frozen=True)
class DiscoveredModelMeta:
    """Normalized metadata for a text-generation Gemini model returned by the API."""

    id: str
    display_name: str
    description: str | None = None
    version: str | None = None
    input_token_limit: int | None = None
    output_token_limit: int | None = None
    thinking_supported: bool = False


# Cache keyed by sha256(api_key) -> (monotonic_ts, fetched_at_utc, models)
_model_list_cache: dict[str, tuple[float, datetime, list[DiscoveredModelMeta]]] = {}


def clear_model_list_cache() -> None:
    """Clear the in-memory cache of models returned by Gemini (useful in tests)."""
    _model_list_cache.clear()


def _cache_key_for_api_key(api_key: str) -> str:
    return hashlib.sha256(api_key.encode("utf-8")).hexdigest()


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def compute_pacific_day_start_utc(now: datetime | None = None) -> datetime:
    """Return the UTC timestamp corresponding to the latest midnight in US Pacific time."""
    reference_utc = _ensure_utc(now) if now is not None else datetime.now(UTC)
    pacific_now = reference_utc.astimezone(_PACIFIC_TZ)
    pacific_midnight = pacific_now.replace(hour=0, minute=0, second=0, microsecond=0)
    return pacific_midnight.astimezone(UTC)


def normalize_model_id(raw_name: str | None) -> str | None:
    """Strip the 'models/' prefix and validate a Gemini model ID."""
    if not raw_name:
        return None
    cleaned = raw_name.strip().removeprefix("models/")
    if not cleaned or not MODEL_ID_PATTERN.match(cleaned):
        return None
    return cleaned


def is_eligible_gemini_model(
    model_id: str,
    supported_actions: Sequence[str] | None,
) -> bool:
    """Return True for text Gemini models supporting generateContent."""
    normalized = normalize_model_id(model_id)
    if normalized is None:
        return False
    lowered = normalized.lower()
    if not lowered.startswith("gemini-"):
        return False
    if any(token in lowered for token in _EXCLUDED_MODEL_TOKENS):
        return False
    actions = [str(action).lower() for action in (supported_actions or ())]
    return "generatecontent" in actions


def _extract_model_meta(raw_model: Any) -> DiscoveredModelMeta | None:
    raw_name = getattr(raw_model, "name", None)
    model_id = normalize_model_id(raw_name)
    if model_id is None:
        return None
    supported_actions = getattr(raw_model, "supported_actions", None)
    if not is_eligible_gemini_model(model_id, supported_actions):
        return None

    display_raw = getattr(raw_model, "display_name", None)
    display_name = (
        display_raw.strip()
        if isinstance(display_raw, str) and display_raw.strip()
        else model_id
    )
    desc_raw = getattr(raw_model, "description", None)
    description = desc_raw.strip() if isinstance(desc_raw, str) and desc_raw.strip() else None
    ver_raw = getattr(raw_model, "version", None)
    version = ver_raw.strip() if isinstance(ver_raw, str) and ver_raw.strip() else None

    input_limit = getattr(raw_model, "input_token_limit", None)
    output_limit = getattr(raw_model, "output_token_limit", None)
    thinking_supported = bool(getattr(raw_model, "thinking", False))

    return DiscoveredModelMeta(
        id=model_id,
        display_name=display_name,
        description=description,
        version=version,
        input_token_limit=input_limit if isinstance(input_limit, int) else None,
        output_token_limit=output_limit if isinstance(output_limit, int) else None,
        thinking_supported=thinking_supported,
    )


async def _collect_pager_items(pager: Any) -> list[Any]:
    items: list[Any] = []
    if hasattr(pager, "__aiter__"):
        async for item in pager:
            items.append(item)
    elif isinstance(pager, Iterable):
        for item in pager:
            items.append(item)
    return items


async def fetch_available_models(
    *,
    api_key: str | None = None,
    client: Any | None = None,
    force_refresh: bool = False,
    cache_ttl_seconds: float = _MODEL_LIST_CACHE_TTL_SECONDS,
) -> tuple[
    list[DiscoveredModelMeta],
    Literal["api", "cache", "fallback"],
    str | None,
    datetime | None,
]:
    """Fetch eligible text Gemini models accessible via the configured API key."""
    settings = get_settings()
    if client is None:
        try:
            resolved_key = summarizer._resolve_api_key(api_key)
        except summarizer.SummarizerConfigError as exc:
            return [], "fallback", str(exc), None
        active_client = summarizer._get_client(resolved_key)
    else:
        raw_key = settings.gemini_api_key if api_key is None else api_key
        resolved_key = (raw_key or "").strip() or "injected-test-client"
        active_client = client

    cache_key = _cache_key_for_api_key(resolved_key)
    now_monotonic = time.monotonic()
    cached = _model_list_cache.get(cache_key)
    if (
        not force_refresh
        and cached is not None
        and (now_monotonic - cached[0]) < cache_ttl_seconds
    ):
        return list(cached[2]), "cache", None, cached[1]

    try:
        pager = await active_client.aio.models.list(config={"page_size": 100})
        raw_models = await _collect_pager_items(pager)
    except Exception as exc:
        if summarizer._is_auth_error(exc):
            raise summarizer.SummarizerAuthError(
                "Clé GEMINI_API_KEY invalide ou non autorisée."
            ) from None
        if cached is not None:
            return (
                list(cached[2]),
                "cache",
                "Impossible d’actualiser la liste depuis Gemini ; cache récent conservé.",
                cached[1],
            )
        safe_detail = summarizer._sanitize_error_message(str(exc), resolved_key)
        return (
            [],
            "fallback",
            (
                "Impossible de récupérer la liste des modèles depuis Gemini ; "
                "seuls les modèles configurés sont affichés."
                + (f" ({safe_detail[:120]})" if safe_detail else "")
            ),
            None,
        )

    seen: set[str] = set()
    discovered: list[DiscoveredModelMeta] = []
    for raw_model in raw_models:
        meta = _extract_model_meta(raw_model)
        if meta is None or meta.id in seen:
            continue
        seen.add(meta.id)
        discovered.append(meta)

    discovered.sort(key=lambda item: item.id)
    fetched_at = datetime.now(UTC)
    _model_list_cache[cache_key] = (now_monotonic, fetched_at, discovered)
    return list(discovered), "api", None, fetched_at


@dataclass(frozen=True)
class EffectiveModelSelection:
    """Resolved primary/fallback model configuration (DB override or .env default)."""

    primary_model: str
    fallback_model: str | None
    configured_primary_model: str | None
    configured_fallback_model: str | None
    env_primary_model: str
    env_fallback_model: str | None
    using_env_defaults: bool


def get_effective_model_selection(session: Session) -> EffectiveModelSelection:
    """Read global model selection from ai_settings, falling back to .env defaults."""
    settings = get_settings()
    env_primary = settings.gemini_model.strip()
    env_fallback = settings.gemini_fallback_model

    row = session.get(AISettings, 1)
    if row is None:
        return EffectiveModelSelection(
            primary_model=env_primary,
            fallback_model=env_fallback,
            configured_primary_model=None,
            configured_fallback_model=None,
            env_primary_model=env_primary,
            env_fallback_model=env_fallback,
            using_env_defaults=True,
        )

    effective_primary = row.primary_model or env_primary
    return EffectiveModelSelection(
        primary_model=effective_primary,
        fallback_model=row.fallback_model,
        configured_primary_model=row.primary_model,
        configured_fallback_model=row.fallback_model,
        env_primary_model=env_primary,
        env_fallback_model=env_fallback,
        using_env_defaults=False,
    )


def record_usage_attempts(
    db_engine: Engine,
    operation: Literal["summarize", "discover"],
    attempts: Sequence[summarizer.GeminiAttemptLog],
) -> None:
    """Persist Gemini attempt telemetry in a short SQLite session and prune stale logs."""
    if not attempts:
        return

    cutoff = datetime.now(UTC) - timedelta(days=_USAGE_RETENTION_DAYS)
    with Session(db_engine) as session:
        for attempt in attempts:
            model_name = normalize_model_id(attempt.model_name) or attempt.model_name[:120]
            session.add(
                AIUsageLog(
                    created_at=_ensure_utc(attempt.created_at),
                    model_name=model_name,
                    operation=operation,
                    status=attempt.status,
                    prompt_tokens=max(0, attempt.prompt_tokens),
                    candidates_tokens=max(0, attempt.candidates_tokens),
                    thoughts_tokens=max(0, attempt.thoughts_tokens),
                    total_tokens=max(0, attempt.total_tokens),
                    error_code=attempt.error_code[:64] if attempt.error_code else None,
                )
            )
        session.exec(delete(AIUsageLog).where(AIUsageLog.created_at < cutoff))  # type: ignore[arg-type]
        session.commit()


def get_models_usage_map(
    session: Session,
    now: datetime | None = None,
) -> dict[str, AIModelUsageRead]:
    """Compute RPM (60s), TPM (60s), RPD (Pacific day), and 24h status counts per model."""
    reference_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    minute_cutoff = reference_now - timedelta(seconds=60)
    day_24h_cutoff = reference_now - timedelta(hours=24)
    pacific_day_start = compute_pacific_day_start_utc(reference_now)
    query_since = min(day_24h_cutoff, pacific_day_start, minute_cutoff)

    rows = session.exec(
        select(AIUsageLog)
        .where(AIUsageLog.created_at >= query_since)
        .order_by(AIUsageLog.created_at.asc(), AIUsageLog.id.asc())
    ).all()

    @dataclass
    class _Acc:
        rpm_used: int = 0
        tpm_used: int = 0
        rpd_used: int = 0
        total_requests_24h: int = 0
        total_tokens_24h: int = 0
        ok_24h: int = 0
        unavailable_24h: int = 0
        rate_limited_24h: int = 0
        error_24h: int = 0
        last_error_at: datetime | None = None
        last_error_status: str | None = None

    buckets: dict[str, _Acc] = {}

    for row in rows:
        created_at = _ensure_utc(row.created_at)
        acc = buckets.setdefault(row.model_name, _Acc())

        if created_at >= minute_cutoff:
            acc.rpm_used += 1
            acc.tpm_used += row.total_tokens

        if created_at >= pacific_day_start:
            acc.rpd_used += 1

        if created_at >= day_24h_cutoff:
            acc.total_requests_24h += 1
            acc.total_tokens_24h += row.total_tokens
            if row.status == "ok":
                acc.ok_24h += 1
            else:
                if row.status == "unavailable":
                    acc.unavailable_24h += 1
                elif row.status == "rate_limited":
                    acc.rate_limited_24h += 1
                else:
                    acc.error_24h += 1
                if acc.last_error_at is None or created_at >= acc.last_error_at:
                    acc.last_error_at = created_at
                    acc.last_error_status = row.status

    return {
        model_name: AIModelUsageRead(
            rpm_used=acc.rpm_used,
            tpm_used=acc.tpm_used,
            rpd_used=acc.rpd_used,
            total_requests_24h=acc.total_requests_24h,
            total_tokens_24h=acc.total_tokens_24h,
            ok_24h=acc.ok_24h,
            unavailable_24h=acc.unavailable_24h,
            rate_limited_24h=acc.rate_limited_24h,
            error_24h=acc.error_24h,
            last_error_at=acc.last_error_at,
            last_error_status=acc.last_error_status,
        )
        for model_name, acc in buckets.items()
    }


def build_models_overview(
    session: Session,
    *,
    discovered: Sequence[DiscoveredModelMeta],
    list_source: Literal["api", "cache", "fallback"],
    notice: str | None,
    fetched_at: datetime | None,
    now: datetime | None = None,
) -> AIModelsOverviewRead:
    """Combine API model metadata, SQLite selection, manual limits, and usage counters."""
    selection = get_effective_model_selection(session)
    limits_rows = session.exec(select(AIModelLimit)).all()
    limits_by_model = {row.model_name: row for row in limits_rows}
    usage_by_model = get_models_usage_map(session, now=now)

    meta_by_id: dict[str, DiscoveredModelMeta] = {item.id: item for item in discovered}

    # Include active, env, limited, or recently used models even if API listing failed.
    extra_ids: list[str] = []
    for candidate in (
        selection.primary_model,
        selection.fallback_model,
        selection.env_primary_model,
        selection.env_fallback_model,
        *limits_by_model.keys(),
        *usage_by_model.keys(),
    ):
        if candidate and candidate not in meta_by_id and candidate not in extra_ids:
            extra_ids.append(candidate)

    ordered_ids = [item.id for item in discovered] + sorted(extra_ids)

    models_out: list[AIModelInfoRead] = []
    for model_id in ordered_ids:
        meta = meta_by_id.get(model_id)
        limit_row = limits_by_model.get(model_id)
        usage = usage_by_model.get(model_id, AIModelUsageRead())
        models_out.append(
            AIModelInfoRead(
                id=model_id,
                display_name=meta.display_name if meta else model_id,
                description=meta.description if meta else None,
                version=meta.version if meta else None,
                input_token_limit=meta.input_token_limit if meta else None,
                output_token_limit=meta.output_token_limit if meta else None,
                thinking_supported=meta.thinking_supported if meta else False,
                from_api=meta is not None,
                rpm_limit=limit_row.rpm_limit if limit_row else None,
                tpm_limit=limit_row.tpm_limit if limit_row else None,
                rpd_limit=limit_row.rpd_limit if limit_row else None,
                usage=usage,
            )
        )

    return AIModelsOverviewRead(
        primary_model=selection.primary_model,
        fallback_model=selection.fallback_model,
        configured_primary_model=selection.configured_primary_model,
        configured_fallback_model=selection.configured_fallback_model,
        env_primary_model=selection.env_primary_model,
        env_fallback_model=selection.env_fallback_model,
        list_source=list_source,
        notice=notice,
        fetched_at=fetched_at,
        models=models_out,
    )
