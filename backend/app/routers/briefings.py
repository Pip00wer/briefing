"""SWR cache, history, SSE refresh, and public slug routes for briefings."""

import asyncio
import json
import re
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import httpx
from fastapi import APIRouter, Body, HTTPException, Query, Response, status
from fastapi.responses import StreamingResponse
from pydantic import TypeAdapter
from sqlalchemy import delete, func, or_
from sqlalchemy.engine import Engine
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, SQLModel, select

from app.database import EngineDep, SessionDep
from app.models import Briefing, Source, Theme, Topic, TopicSource
from app.routers.topics import (
    MAX_SLUG_COMMIT_RETRIES,
    generate_unique_slug,
    get_topic_refresh_lock,
    get_topic_sources,
    next_topic_position,
    to_topic_detail_read,
    topic_refresh_locks,
)
from app.schemas import (
    BriefingCard,
    BriefingHistoryResponse,
    BriefingOutput,
    BriefingRead,
    PublicSourceRead,
    PublicTopicBriefingRead,
    TopicCloneRequest,
    TopicDetailRead,
)
from app.services import ai_models, fetcher, summarizer
from app.utils import normalize_article_url

router = APIRouter(tags=["briefings"])

_CARDS_ADAPTER = TypeAdapter(list[BriefingCard])
_URLS_ADAPTER = TypeAdapter(list[str])
DEFAULT_KNOWN_URLS_EDITIONS = 10
MAX_BRIEFINGS_PER_TOPIC = 30
CROSS_TOPIC_QUERY_LIMIT = 30
_topic_refresh_locks = topic_refresh_locks
_get_topic_refresh_lock = get_topic_refresh_lock


@dataclass(frozen=True)
class _SourceSnapshot:
    """Detached copy of a Source row so no DB session stays open during I/O."""

    id: int
    url: str
    type: str
    etag: str | None
    last_modified: str | None


def _format_sse(event: str, data: dict[str, Any]) -> str:
    """Format a single Server-Sent Event frame."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


def _serialize_briefing(row: Briefing) -> BriefingRead:
    cards = _CARDS_ADAPTER.validate_json(row.cards_json)
    return BriefingRead(
        id=row.id,  # type: ignore[arg-type]
        topic_id=row.topic_id,
        overview=row.overview,
        reading_time_min=row.reading_time_min,
        cards=cards,
        created_at=row.created_at,
    )


def serialize_briefing(row: Briefing) -> BriefingRead:
    """Public alias used by sibling routers (themes) to serialize a briefing row."""
    return _serialize_briefing(row)


def _get_recent_briefings(
    session: Session,
    topic_id: int,
    *,
    limit: int | None = None,
) -> list[Briefing]:
    resolved_limit = DEFAULT_KNOWN_URLS_EDITIONS if limit is None else limit
    stmt = (
        select(Briefing)
        .where(Briefing.topic_id == topic_id)
        .order_by(Briefing.created_at.desc(), Briefing.id.desc())
        .limit(resolved_limit)
    )
    return list(session.exec(stmt).all())


def _get_latest_briefing(session: Session, topic_id: int) -> Briefing | None:
    rows = _get_recent_briefings(session, topic_id, limit=1)
    return rows[0] if rows else None


def get_latest_briefing(session: Session, topic_id: int) -> Briefing | None:
    """Public alias used by sibling routers (themes) to read the current edition."""
    return _get_latest_briefing(session, topic_id)


def get_latest_briefings_map(
    session: Session,
    topic_ids: Sequence[int],
) -> dict[int, Briefing]:
    """Return the latest Briefing row per topic_id in a single SQL query."""
    if not topic_ids:
        return {}
    ranked = (
        select(
            Briefing.id.label("briefing_id"),  # type: ignore[union-attr]
            func.row_number()
            .over(
                partition_by=Briefing.topic_id,
                order_by=(Briefing.created_at.desc(), Briefing.id.desc()),  # type: ignore[union-attr]
            )
            .label("rn"),
        )
        .where(Briefing.topic_id.in_(topic_ids))  # type: ignore[attr-defined]
        .subquery()
    )
    rows = session.exec(
        select(Briefing)
        .join(ranked, Briefing.id == ranked.c.briefing_id)
        .where(ranked.c.rn == 1)
    ).all()
    return {row.topic_id: row for row in rows}


def _extract_known_urls(briefings: Sequence[Briefing]) -> set[str]:
    """Collect normalized URLs cited or already evaluated across the last N editions."""
    known: set[str] = set()
    for row in briefings:
        try:
            cards = _CARDS_ADAPTER.validate_json(row.cards_json)
        except Exception:
            cards = []
        for card in cards:
            for src in card.sources:
                normalized = normalize_article_url(src.url)
                if normalized:
                    known.add(normalized)

        if row.seen_urls_json:
            try:
                seen_urls = _URLS_ADAPTER.validate_json(row.seen_urls_json)
            except Exception:
                seen_urls = []
            for url in seen_urls:
                normalized = normalize_article_url(url)
                if normalized:
                    known.add(normalized)
    return known


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _extract_previous_headlines(
    briefings: Sequence[Briefing],
    *,
    max_editions: int = summarizer.PREVIOUS_EDITIONS_MEMORY_COUNT,
    limit: int = summarizer.MAX_PREVIOUS_HEADLINES,
) -> list[summarizer.PreviousHeadline]:
    """Extract deduplicated card headlines from the latest ``max_editions`` briefings."""
    headlines: list[summarizer.PreviousHeadline] = []
    seen_titles: set[str] = set()
    for row in briefings[:max_editions]:
        try:
            cards = _CARDS_ADAPTER.validate_json(row.cards_json)
        except Exception:
            cards = []
        for card in cards:
            cleaned = " ".join(card.title.split()).strip()
            key = cleaned.lower()
            if not cleaned or key in seen_titles:
                continue
            seen_titles.add(key)
            headlines.append(
                summarizer.PreviousHeadline(title=cleaned, published_at=row.created_at)
            )
            if len(headlines) >= limit:
                return headlines
    return headlines


def _get_cross_topic_headlines(
    session: Session,
    *,
    exclude_topic_id: int,
    window: timedelta = summarizer.CROSS_TOPIC_DEDUP_WINDOW,
    limit: int = summarizer.MAX_CROSS_TOPIC_HEADLINES,
    now: datetime | None = None,
) -> list[summarizer.CrossTopicHeadline]:
    """Load recent card headlines from all *other* topics within ``window``."""
    reference_now = _ensure_utc(now) if now is not None else datetime.now(UTC)
    cutoff = reference_now - window
    rows = session.exec(
        select(Briefing, Topic.name)
        .join(Topic, Topic.id == Briefing.topic_id)
        .where(Briefing.topic_id != exclude_topic_id)
        .order_by(Briefing.created_at.desc(), Briefing.id.desc())
        .limit(CROSS_TOPIC_QUERY_LIMIT)
    ).all()

    headlines: list[summarizer.CrossTopicHeadline] = []
    seen: set[tuple[str, str]] = set()
    for briefing, other_topic_name in rows:
        if _ensure_utc(briefing.created_at) < cutoff:
            continue
        try:
            cards = _CARDS_ADAPTER.validate_json(briefing.cards_json)
        except Exception:
            cards = []
        clean_topic = " ".join(other_topic_name.split()).strip()
        for card in cards:
            clean_title = " ".join(card.title.split()).strip()
            if not clean_topic or not clean_title:
                continue
            dedup_key = (clean_topic.lower(), clean_title.lower())
            if dedup_key in seen:
                continue
            seen.add(dedup_key)
            headlines.append(
                summarizer.CrossTopicHeadline(
                    topic_name=clean_topic,
                    title=clean_title,
                    published_at=briefing.created_at,
                )
            )
            if len(headlines) >= limit:
                return headlines
    return headlines


def _apply_source_updates(
    session: Session,
    topic_id: int,
    results: list[tuple[_SourceSnapshot, fetcher.FetchResult]],
    *,
    include_ok: bool,
) -> None:
    """Persist per-topic HTTP cache headers on TopicSource and health on Source."""
    for snap, result in results:
        if result.status == "ok" and not include_ok:
            continue
        source = session.get(Source, snap.id)
        if source is None:
            continue
        if result.status == "error":
            error_message = (result.error or "Échec de la collecte de la source.").strip()
            source.last_error = error_message
            source.last_error_at = result.fetched_at
            session.add(source)
            continue

        link = session.get(TopicSource, (topic_id, snap.id))
        if result.status == "ok":
            if result.feed_title and not source.title:
                source.title = result.feed_title[:255]
            if link is not None:
                link.etag = result.etag
                link.last_modified = result.last_modified
                link.last_fetched_at = result.fetched_at
                session.add(link)
        elif result.status == "not_modified":
            if link is not None:
                if result.etag is not None:
                    link.etag = result.etag
                if result.last_modified is not None:
                    link.last_modified = result.last_modified
                link.last_fetched_at = result.fetched_at
                session.add(link)
        source.last_error = None
        source.last_error_at = None
        session.add(source)


def _persist_source_cache(
    db_engine: Engine,
    topic_id: int,
    results: list[tuple[_SourceSnapshot, fetcher.FetchResult]],
    *,
    include_ok: bool,
) -> None:
    """Open a short write session to update source cache metadata."""
    with Session(db_engine) as session:
        _apply_source_updates(session, topic_id, results, include_ok=include_ok)
        session.commit()


def _prune_old_briefings(
    session: Session,
    topic_id: int,
    *,
    keep: int = MAX_BRIEFINGS_PER_TOPIC,
) -> int:
    """Delete briefings beyond the newest ``keep`` editions for ``topic_id``."""
    if keep < 1:
        return 0
    stale_ids = [
        bid
        for bid in session.exec(
            select(Briefing.id)
            .where(Briefing.topic_id == topic_id)
            .order_by(Briefing.created_at.desc(), Briefing.id.desc())
            .offset(keep)
        ).all()
        if bid is not None
    ]
    if not stale_ids:
        return 0
    session.exec(
        delete(Briefing).where(Briefing.id.in_(stale_ids))  # type: ignore[attr-defined]
    )
    return len(stale_ids)


def _persist_briefing_and_sources(
    db_engine: Engine,
    topic_id: int,
    output: BriefingOutput,
    results: list[tuple[_SourceSnapshot, fetcher.FetchResult]],
    *,
    seen_urls: Sequence[str] = (),
) -> BriefingRead | None:
    """Open a short write session to save a new Briefing and update source cache headers.

    Enforces per-topic retention (``MAX_BRIEFINGS_PER_TOPIC``). Returns ``None`` if the
    target topic was deleted while synthesis was in flight.
    """
    cards_json = json.dumps(
        [card.model_dump(mode="json") for card in output.cards],
        ensure_ascii=False,
    )
    normalized_seen = list(
        dict.fromkeys(norm for raw in seen_urls if (norm := normalize_article_url(raw)))
    )
    seen_urls_json = json.dumps(normalized_seen, ensure_ascii=False)
    with Session(db_engine) as session:
        _apply_source_updates(session, topic_id, results, include_ok=True)
        if session.get(Topic, topic_id) is None:
            session.commit()
            return None
        row = Briefing(
            topic_id=topic_id,
            overview=output.overview,
            cards_json=cards_json,
            seen_urls_json=seen_urls_json,
            reading_time_min=output.reading_time_min,
        )
        session.add(row)
        session.flush()
        _prune_old_briefings(session, topic_id)
        session.commit()
        session.refresh(row)
        return _serialize_briefing(row)


@router.get(
    "/topics/{topic_id}/briefing",
    response_model=BriefingRead,
    responses={status.HTTP_204_NO_CONTENT: {"description": "No briefing cached yet"}},
)
def get_current_briefing(
    topic_id: int,
    session: SessionDep,
) -> BriefingRead | Response:
    """Stale-While-Revalidate read: return the latest cached briefing immediately."""
    if session.get(Topic, topic_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")

    latest = _get_latest_briefing(session, topic_id)
    if latest is None:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    return _serialize_briefing(latest)


@router.post("/topics/{topic_id}/briefing/refresh")
async def refresh_topic_briefing(
    topic_id: int,
    db_engine: EngineDep,
) -> StreamingResponse:
    """Fetch sources, synthesize with Gemini if new items exist, and stream SSE events.

    Strictly closes every SQLite session before network (fetcher) and LLM (summarizer) I/O.
    """
    with Session(db_engine) as session:
        topic = session.get(Topic, topic_id)
        if topic is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")
        topic_name = topic.name
        topic_max_cards = topic.max_cards
        topic_editorial_focus = topic.editorial_focus
        topic_language = topic.language

        source_rows = session.exec(
            select(Source, TopicSource)
            .join(TopicSource, TopicSource.source_id == Source.id)
            .where(TopicSource.topic_id == topic_id)
            .order_by(Source.id)
        ).all()
        sources = [
            _SourceSnapshot(
                id=src.id,  # type: ignore[arg-type]
                url=src.url,
                type=src.type,
                etag=link.etag,
                last_modified=link.last_modified,
            )
            for src, link in source_rows
        ]
        recent_rows = _get_recent_briefings(session, topic_id)
        latest_row = recent_rows[0] if recent_rows else None
        latest_briefing = _serialize_briefing(latest_row) if latest_row is not None else None
        known_urls = _extract_known_urls(recent_rows)
        previous_headlines = _extract_previous_headlines(recent_rows)
        cross_topic_headlines = _get_cross_topic_headlines(session, exclude_topic_id=topic_id)
        model_selection = ai_models.get_effective_model_selection(session)

    latest_payload = latest_briefing.model_dump(mode="json") if latest_briefing else None
    refresh_lock = _get_topic_refresh_lock(topic_id)
    if refresh_lock.locked():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Une actualisation est déjà en cours pour ce sujet.",
        )

    async def event_stream() -> AsyncIterator[str]:
        if refresh_lock.locked():
            yield _format_sse(
                "error",
                {
                    "code": "refresh_in_progress",
                    "message": "Une actualisation est déjà en cours pour ce sujet.",
                },
            )
            return

        async with refresh_lock:
            yield _format_sse(
                "status",
                {
                    "stage": "collecting",
                    "message": "Collecte des sources en cours…",
                    "total_sources": len(sources),
                },
            )

            if not sources:
                yield _format_sse(
                    "status",
                    {
                        "stage": "skipped",
                        "message": "Aucune source attachée à ce sujet.",
                    },
                )
                yield _format_sse(
                    "done",
                    {"skipped": True, "reason": "no_sources", "briefing": latest_payload},
                )
                return

            # Fetch all sources concurrently outside any DB session, streaming each completion.
            results: list[tuple[_SourceSnapshot, fetcher.FetchResult]] = []
            semaphore = asyncio.Semaphore(max(1, fetcher.DEFAULT_CONCURRENCY))

            async with httpx.AsyncClient(
                timeout=httpx.Timeout(fetcher.DEFAULT_TIMEOUT_SECONDS),
                follow_redirects=False,
                headers={"User-Agent": fetcher.USER_AGENT},
            ) as http_client:

                async def _run_one(
                    snap: _SourceSnapshot,
                ) -> tuple[_SourceSnapshot, fetcher.FetchResult]:
                    target = fetcher.SourceTarget(
                        url=snap.url,
                        etag=snap.etag,
                        last_modified=snap.last_modified,
                    )
                    async with semaphore:
                        try:
                            res = await fetcher.fetch_source(
                                target,
                                client=http_client,
                                skip_urls=known_urls,
                            )
                        except Exception:
                            res = fetcher.FetchResult(
                                source_url=snap.url,
                                source_type=snap.type,  # type: ignore[arg-type]
                                status="error",
                                error="Échec inattendu lors de la collecte de la source.",
                            )
                        return snap, res

                tasks = [asyncio.create_task(_run_one(snap)) for snap in sources]
                for completed in asyncio.as_completed(tasks):
                    snap, res = await completed
                    results.append((snap, res))
                    yield _format_sse(
                        "source_done",
                        {
                            "source_id": snap.id,
                            "url": snap.url,
                            "status": res.status,
                            "items_count": len(res.items),
                            "error": res.error,
                        },
                    )

            # Strict incremental guard: never call Gemini if all sources are 304 or no new items.
            ordered_results = [res for _, res in sorted(results, key=lambda pair: pair[0].id)]
            fresh_items = summarizer.collect_new_items(
                ordered_results,
                known_urls=known_urls,
                max_age=fetcher.DEFAULT_MAX_ITEM_AGE,
            )
            if not fresh_items:
                all_not_modified = all(res.status == "not_modified" for _, res in results)
                all_errors = all(res.status == "error" for _, res in results)
                if all_not_modified:
                    reason = "not_modified"
                    message = (
                        "Toutes les sources sont inchangées (304) — "
                        "édition en cache conservée."
                    )
                elif all_errors:
                    reason = "fetch_error"
                    message = "Aucune source n'a pu être collectée — édition en cache conservée."
                else:
                    reason = "no_new_items"
                    message = "Aucun nouvel élément détecté — édition en cache conservée."

                _persist_source_cache(db_engine, topic_id, results, include_ok=not all_errors)

                yield _format_sse("status", {"stage": "skipped", "message": message})
                yield _format_sse(
                    "done",
                    {"skipped": True, "reason": reason, "briefing": latest_payload},
                )
                return

            yield _format_sse(
                "status",
                {
                    "stage": "summarizing",
                    "message": "Synthèse IA en cours…",
                    "items_count": len(fresh_items),
                },
            )

            attempts: list[summarizer.GeminiAttemptLog] = []
            try:
                output = await summarizer.summarize_items(
                    topic_name,
                    fresh_items,
                    model=model_selection.primary_model,
                    fallback_model=model_selection.fallback_model,
                    max_cards=topic_max_cards,
                    language=topic_language,  # type: ignore[arg-type]
                    editorial_focus=topic_editorial_focus,
                    previous_headlines=previous_headlines,
                    cross_topic_headlines=cross_topic_headlines,
                    on_attempt=attempts.append,
                )
            except summarizer.SummarizerError as exc:
                ai_models.record_usage_attempts(db_engine, "summarize", attempts)
                _persist_source_cache(db_engine, topic_id, results, include_ok=False)
                yield _format_sse("error", {"code": exc.code, "message": str(exc)})
                return
            except Exception:
                ai_models.record_usage_attempts(db_engine, "summarize", attempts)
                _persist_source_cache(db_engine, topic_id, results, include_ok=False)
                yield _format_sse(
                    "error",
                    {
                        "code": "internal_error",
                        "message": "Erreur inattendue lors de la synthèse du briefing.",
                    },
                )
                return

            ai_models.record_usage_attempts(db_engine, "summarize", attempts)

            if output is None:
                _persist_source_cache(db_engine, topic_id, results, include_ok=True)
                yield _format_sse(
                    "status",
                    {
                        "stage": "skipped",
                        "message": "Aucun nouvel élément détecté — édition en cache conservée.",
                    },
                )
                yield _format_sse(
                    "done",
                    {"skipped": True, "reason": "no_new_items", "briefing": latest_payload},
                )
                return

            saved = _persist_briefing_and_sources(
                db_engine,
                topic_id,
                output,
                results,
                seen_urls=[item.url for item in fresh_items],
            )
            if saved is None:
                yield _format_sse(
                    "error",
                    {
                        "code": "topic_deleted",
                        "message": "Ce sujet a été supprimé pendant l'actualisation.",
                    },
                )
                return
            total_cards = len(saved.cards)
            for idx, card in enumerate(saved.cards):
                yield _format_sse(
                    "card",
                    {
                        "index": idx,
                        "total": total_cards,
                        "card": card.model_dump(mode="json"),
                    },
                )

            yield _format_sse(
                "done",
                {"skipped": False, "briefing": saved.model_dump(mode="json")},
            )

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/topics/{topic_id}/briefings", response_model=BriefingHistoryResponse)
def list_briefing_history(
    topic_id: int,
    session: SessionDep,
    limit: int = Query(default=10, ge=1, le=50),
    offset: int = Query(default=0, ge=0),
) -> BriefingHistoryResponse:
    """Return paginated briefing editions for a topic, newest first."""
    if session.get(Topic, topic_id) is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")

    total = int(
        session.exec(select(func.count(Briefing.id)).where(Briefing.topic_id == topic_id)).one()
    )
    rows = session.exec(
        select(Briefing)
        .where(Briefing.topic_id == topic_id)
        .order_by(Briefing.created_at.desc(), Briefing.id.desc())
        .offset(offset)
        .limit(limit)
    ).all()
    return BriefingHistoryResponse(
        total=total,
        limit=limit,
        offset=offset,
        items=[_serialize_briefing(row) for row in rows],
    )


_COPY_SUFFIX_RE = re.compile(r"\s*\(copie(?:\s+\d+)?\)$", re.IGNORECASE)
_TOPIC_NAME_MAX_LENGTH = 120


def _name_exists(session: Session, model: type[SQLModel], name: str) -> bool:
    name_col: Any = model.name  # type: ignore[attr-defined]
    id_col: Any = model.id  # type: ignore[attr-defined]
    stmt = select(id_col).where(func.lower(name_col) == name.lower())
    return session.exec(stmt).first() is not None


def generate_unique_copy_name(
    session: Session,
    model: type[SQLModel],
    desired_name: str,
    *,
    fallback: str = "Sujet",
) -> str:
    """Return a unique name for ``model``, appending ' (copie)' or ' (copie N)' on collision."""
    cleaned = desired_name.strip()[:_TOPIC_NAME_MAX_LENGTH] or fallback
    if not _name_exists(session, model, cleaned):
        return cleaned

    base = _COPY_SUFFIX_RE.sub("", cleaned).strip() or cleaned
    suffix = " (copie)"
    index = 2
    while True:
        max_base_len = _TOPIC_NAME_MAX_LENGTH - len(suffix)
        truncated_base = base[:max_base_len].rstrip() or fallback
        candidate = f"{truncated_base}{suffix}"
        if not _name_exists(session, model, candidate):
            return candidate
        suffix = f" (copie {index})"
        index += 1


def _generate_unique_topic_name(session: Session, desired_name: str) -> str:
    """Return a unique topic name, appending ' (copie)' or ' (copie N)' on collision."""
    return generate_unique_copy_name(session, Topic, desired_name, fallback="Sujet")


def _get_public_topic_or_404(session: Session, slug: str) -> Topic:
    """Return a public topic, rejecting subtopics whose parent theme is private."""
    topic = session.exec(
        select(Topic)
        .outerjoin(Theme, Topic.theme_id == Theme.id)
        .where(
            Topic.slug == slug,
            Topic.is_public.is_(True),  # type: ignore[union-attr]
            or_(Topic.theme_id.is_(None), Theme.is_public.is_(True)),  # type: ignore[union-attr]
        )
    ).first()
    if topic is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Public topic not found")
    return topic


def _get_public_topic_sources(session: Session, topic_id: int) -> list[Source]:
    return list(
        session.exec(
            select(Source)
            .join(TopicSource, TopicSource.source_id == Source.id)
            .where(
                TopicSource.topic_id == topic_id,
                TopicSource.is_private.is_(False),  # type: ignore[union-attr]
            )
            .order_by(Source.id)
        ).all()
    )


def get_public_topic_sources(session: Session, topic_id: int) -> list[Source]:
    """Public alias used by sibling routers (themes) to list non-private sources."""
    return _get_public_topic_sources(session, topic_id)


def get_public_topics_sources_map(
    session: Session,
    topic_ids: Sequence[int],
) -> dict[int, list[Source]]:
    """Batch-load non-private sources for multiple topics in a single SQL query."""
    if not topic_ids:
        return {}
    rows = session.exec(
        select(TopicSource.topic_id, Source)
        .join(Source, TopicSource.source_id == Source.id)
        .where(
            TopicSource.topic_id.in_(topic_ids),  # type: ignore[attr-defined]
            TopicSource.is_private.is_(False),  # type: ignore[union-attr]
        )
        .order_by(Source.id)
    ).all()
    grouped: dict[int, list[Source]] = {tid: [] for tid in topic_ids}
    for tid, src in rows:
        grouped.setdefault(tid, []).append(src)
    return grouped


def to_public_source_read(src: Source) -> PublicSourceRead:
    return PublicSourceRead(
        id=src.id,  # type: ignore[arg-type]
        url=src.url,
        type=src.type,  # type: ignore[arg-type]
        title=src.title,
    )


@router.get("/public/{slug}", response_model=PublicTopicBriefingRead)
def get_public_topic_briefing(
    slug: str,
    session: SessionDep,
) -> PublicTopicBriefingRead:
    """Read-only public playlist endpoint (strictly zero fetch / zero LLM cost)."""
    topic = _get_public_topic_or_404(session, slug)
    source_rows = _get_public_topic_sources(session, topic.id)  # type: ignore[arg-type]
    latest = _get_latest_briefing(session, topic.id)  # type: ignore[arg-type]

    return PublicTopicBriefingRead(
        name=topic.name,
        slug=topic.slug,
        sources=[to_public_source_read(src) for src in source_rows],
        briefing=_serialize_briefing(latest) if latest is not None else None,
    )


@router.post(
    "/public/{slug}/clone",
    response_model=TopicDetailRead,
    status_code=status.HTTP_201_CREATED,
)
def clone_public_topic(
    slug: str,
    session: SessionDep,
    payload: Annotated[TopicCloneRequest | None, Body()] = None,
) -> TopicDetailRead:
    """Clone a public topic and its non-private sources into the user's workspace.

    Zero-cost operation: never calls fetcher or summarizer, never clones briefings
    or private (is_private=True) sources.
    """
    source_topic = _get_public_topic_or_404(session, slug)
    public_sources = _get_public_topic_sources(session, source_topic.id)  # type: ignore[arg-type]

    desired_name = (
        payload.name
        if payload is not None and payload.name is not None
        else source_topic.name
    )

    for attempt in range(MAX_SLUG_COMMIT_RETRIES):
        cloned_name = _generate_unique_topic_name(session, desired_name)
        cloned_slug = generate_unique_slug(session, cloned_name)

        cloned_topic = Topic(
            name=cloned_name,
            slug=cloned_slug,
            is_public=False,
            theme_id=None,
            position=next_topic_position(session, None),
            max_cards=source_topic.max_cards,
            language=source_topic.language,
        )
        session.add(cloned_topic)
        try:
            session.flush()
            for src in public_sources:
                session.add(
                    TopicSource(
                        topic_id=cloned_topic.id,  # type: ignore[arg-type]
                        source_id=src.id,  # type: ignore[arg-type]
                        is_private=False,
                    )
                )
            session.commit()
            session.refresh(cloned_topic)
            return to_topic_detail_read(
                cloned_topic,
                sources=get_topic_sources(session, cloned_topic.id),  # type: ignore[arg-type]
            )
        except IntegrityError:
            session.rollback()
            if attempt + 1 >= MAX_SLUG_COMMIT_RETRIES:
                raise
    raise RuntimeError("Unreachable")
