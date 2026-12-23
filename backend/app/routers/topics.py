"""CRUD router for topics (standalone or subtopics of a theme) and attached shared sources."""

import asyncio
from collections.abc import Sequence
from collections.abc import Set as AbstractSet
from typing import Any

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import delete, func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, SQLModel, select

from app.database import EngineDep, SessionDep
from app.models import (
    DEFAULT_SUBTOPIC_MAX_CARDS,
    DEFAULT_TOPIC_MAX_CARDS,
    Source,
    Theme,
    Topic,
    TopicSource,
)
from app.schemas import (
    SourceAttach,
    SourceDiscoverRequest,
    SourceDiscoverResponse,
    SourceKeywordAttach,
    SourceRead,
    SourceUpdate,
    TopicCreate,
    TopicDetailRead,
    TopicMovePayload,
    TopicRead,
    TopicsReorderPayload,
    TopicUpdate,
)
from app.services import ai_models, discoverer, summarizer
from app.utils import build_google_news_rss_url, normalize_source_url, slugify

router = APIRouter(prefix="/topics", tags=["topics"])

RESERVED_TOPIC_SLUGS: frozenset[str] = frozenset({"theme", "themes"})
MAX_SLUG_COMMIT_RETRIES = 3
_ANY_THEME: Any = object()
topic_refresh_locks: dict[int, asyncio.Lock] = {}


def get_topic_refresh_lock(topic_id: int) -> asyncio.Lock:
    """Return the per-topic asyncio lock guarding concurrent SSE refreshes and deletions."""
    lock = topic_refresh_locks.get(topic_id)
    if lock is None:
        lock = asyncio.Lock()
        topic_refresh_locks[topic_id] = lock
    return lock


def is_topic_refresh_locked(topic_id: int) -> bool:
    """Return True when an SSE refresh is currently holding the lock for ``topic_id``."""
    lock = topic_refresh_locks.get(topic_id)
    return lock is not None and lock.locked()


def generate_unique_model_slug(
    session: Session,
    model: type[SQLModel],
    name: str,
    *,
    exclude_id: int | None = None,
    fallback: str = "topic",
    reserved: AbstractSet[str] = frozenset(),
) -> str:
    """Return a unique ASCII slug derived from name within ``model``'s slug column."""
    base = slugify(name, fallback=fallback)[:128].strip("-") or fallback
    slug_col: Any = model.slug  # type: ignore[attr-defined]
    id_col: Any = model.id  # type: ignore[attr-defined]
    candidate = base
    suffix = 2
    while True:
        if candidate not in reserved:
            stmt = select(id_col).where(slug_col == candidate)
            if exclude_id is not None:
                stmt = stmt.where(id_col != exclude_id)
            if session.exec(stmt).first() is None:
                return candidate
        candidate = f"{base}-{suffix}"
        suffix += 1


def generate_unique_slug(session: Session, name: str, exclude_topic_id: int | None = None) -> str:
    """Return a unique ASCII topic slug derived from name."""
    return generate_unique_model_slug(
        session,
        Topic,
        name,
        exclude_id=exclude_topic_id,
        reserved=RESERVED_TOPIC_SLUGS,
    )


def _get_topic_or_404(session: Session, topic_id: int) -> Topic:
    topic = session.get(Topic, topic_id)
    if topic is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")
    return topic


def get_theme_or_404(session: Session, theme_id: int) -> Theme:
    theme = session.get(Theme, theme_id)
    if theme is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Theme not found")
    return theme


def topic_group_filter(theme_id: int | None) -> Any:
    """SQL filter selecting the ordering group of a topic (a theme, or standalone topics)."""
    if theme_id is None:
        return Topic.theme_id.is_(None)  # type: ignore[union-attr]
    return Topic.theme_id == theme_id


def next_topic_position(session: Session, theme_id: int | None) -> int:
    """Return the position placing a topic at the end of its group."""
    current_max = session.exec(
        select(func.max(Topic.position)).where(topic_group_filter(theme_id))
    ).one()
    return 0 if current_max is None else int(current_max) + 1


def topic_ordering() -> tuple[Any, ...]:
    """Stable display ordering for topics inside a group."""
    return (Topic.position.asc(), Topic.created_at.asc(), Topic.id.asc())  # type: ignore[union-attr]


def count_topic_sources(session: Session, topic_id: int) -> int:
    return int(
        session.exec(
            select(func.count(TopicSource.source_id)).where(TopicSource.topic_id == topic_id)
        ).one()
    )


def to_topic_read(topic: Topic, *, source_count: int) -> TopicRead:
    return TopicRead(
        id=topic.id,  # type: ignore[arg-type]
        name=topic.name,
        slug=topic.slug,
        is_public=topic.is_public,
        source_count=source_count,
        created_at=topic.created_at,
        theme_id=topic.theme_id,
        position=topic.position,
        max_cards=topic.max_cards,
        editorial_focus=topic.editorial_focus,
        language=topic.language,  # type: ignore[arg-type]
    )


def to_topic_detail_read(topic: Topic, *, sources: list[SourceRead]) -> TopicDetailRead:
    return TopicDetailRead(
        **to_topic_read(topic, source_count=len(sources)).model_dump(),
        sources=sources,
    )


def get_shared_topic_names_map(
    session: Session,
    source_ids: Sequence[int],
) -> dict[int, list[tuple[int, str]]]:
    """Return ``{source_id: [(topic_id, topic_name), ...]}`` in a single SQL query."""
    unique_ids = list(dict.fromkeys(source_ids))
    if not unique_ids:
        return {}
    rows = session.exec(
        select(TopicSource.source_id, Topic.id, Topic.name)
        .join(Topic, Topic.id == TopicSource.topic_id)
        .where(TopicSource.source_id.in_(unique_ids))  # type: ignore[attr-defined]
        .order_by(func.lower(Topic.name), Topic.id)
    ).all()
    grouped: dict[int, list[tuple[int, str]]] = {}
    for sid, tid, name in rows:
        if tid is not None:
            grouped.setdefault(sid, []).append((tid, name))
    return grouped


def _other_topic_names(
    shared_map: dict[int, list[tuple[int, str]]],
    source_id: int,
    current_topic_id: int,
) -> list[str]:
    return [name for tid, name in shared_map.get(source_id, []) if tid != current_topic_id]


def to_source_read(
    source: Source,
    *,
    link: TopicSource | None = None,
    is_private: bool = False,
    shared_with_topics: Sequence[str] = (),
) -> SourceRead:
    return SourceRead(
        id=source.id,  # type: ignore[arg-type]
        url=source.url,
        type=source.type,  # type: ignore[arg-type]
        title=source.title,
        is_private=link.is_private if link is not None else is_private,
        etag=link.etag if link is not None else None,
        last_modified=link.last_modified if link is not None else None,
        last_fetched_at=link.last_fetched_at if link is not None else None,
        last_error=source.last_error,
        last_error_at=source.last_error_at,
        shared_with_topics=list(shared_with_topics),
    )


def _get_topic_sources(session: Session, topic_id: int) -> list[SourceRead]:
    stmt = (
        select(Source, TopicSource)
        .join(TopicSource, TopicSource.source_id == Source.id)
        .where(TopicSource.topic_id == topic_id)
        .order_by(Source.id)
    )
    rows = session.exec(stmt).all()
    source_ids = [source.id for source, _ in rows if source.id is not None]
    shared_map = get_shared_topic_names_map(session, source_ids)
    return [
        to_source_read(
            source,
            link=link,
            shared_with_topics=_other_topic_names(shared_map, source.id, topic_id),  # type: ignore[arg-type]
        )
        for source, link in rows
    ]


def get_topic_sources(session: Session, topic_id: int) -> list[SourceRead]:
    """Public alias used by sibling routers (themes) to load a topic's sources."""
    return _get_topic_sources(session, topic_id)


def get_topics_sources_map(
    session: Session,
    topic_ids: Sequence[int],
) -> dict[int, list[SourceRead]]:
    """Batch-load attached sources for multiple topics in a single SQL query."""
    if not topic_ids:
        return {}
    stmt = (
        select(TopicSource.topic_id, Source, TopicSource)
        .join(Source, TopicSource.source_id == Source.id)
        .where(TopicSource.topic_id.in_(topic_ids))  # type: ignore[attr-defined]
        .order_by(Source.id)
    )
    rows = session.exec(stmt).all()
    source_ids = [source.id for _, source, _ in rows if source.id is not None]
    shared_map = get_shared_topic_names_map(session, source_ids)
    grouped: dict[int, list[SourceRead]] = {tid: [] for tid in topic_ids}
    for tid, source, link in rows:
        grouped.setdefault(tid, []).append(
            to_source_read(
                source,
                link=link,
                shared_with_topics=_other_topic_names(shared_map, source.id, tid),  # type: ignore[arg-type]
            )
        )
    return grouped


def list_topics_with_counts(
    session: Session,
    *,
    theme_id: Any = _ANY_THEME,
) -> list[tuple[Topic, int]]:
    """Return topics with their attached source count, in display order."""
    stmt = (
        select(Topic, func.count(TopicSource.source_id))
        .outerjoin(TopicSource, TopicSource.topic_id == Topic.id)
        .group_by(Topic.id)
        .order_by(*topic_ordering())
    )
    if theme_id is not _ANY_THEME:
        stmt = stmt.where(topic_group_filter(theme_id))
    return [(topic, int(count)) for topic, count in session.exec(stmt).all()]


@router.get("", response_model=list[TopicRead])
def list_topics(session: SessionDep) -> list[TopicRead]:
    """List all topics with their attached source count (no unread counters)."""
    return [
        to_topic_read(topic, source_count=count)
        for topic, count in list_topics_with_counts(session)
    ]


@router.post("", response_model=TopicRead, status_code=status.HTTP_201_CREATED)
def create_topic(payload: TopicCreate, session: SessionDep) -> TopicRead:
    """Create a topic (standalone or inside a theme) with a unique slug.

    Subtopics default to a concise 3-card cap, standalone topics to 5 cards.
    """
    if payload.theme_id is not None:
        get_theme_or_404(session, payload.theme_id)
    if payload.max_cards is not None:
        max_cards = payload.max_cards
    elif payload.theme_id is not None:
        max_cards = DEFAULT_SUBTOPIC_MAX_CARDS
    else:
        max_cards = DEFAULT_TOPIC_MAX_CARDS

    for attempt in range(MAX_SLUG_COMMIT_RETRIES):
        topic = Topic(
            name=payload.name,
            slug=generate_unique_slug(session, payload.name),
            is_public=payload.is_public,
            theme_id=payload.theme_id,
            position=next_topic_position(session, payload.theme_id),
            max_cards=max_cards,
            editorial_focus=payload.editorial_focus,
            language=payload.language,
        )
        session.add(topic)
        try:
            session.commit()
            session.refresh(topic)
            return to_topic_read(topic, source_count=0)
        except IntegrityError:
            session.rollback()
            if attempt + 1 >= MAX_SLUG_COMMIT_RETRIES:
                raise
    raise RuntimeError("Unreachable")


@router.put("/reorder", response_model=list[TopicRead])
def reorder_topics(payload: TopicsReorderPayload, session: SessionDep) -> list[TopicRead]:
    """Persist a new order for every topic of one group (a theme, or standalone topics).

    ``topic_ids`` must be an exact permutation of the group's current topic ids.
    """
    if payload.theme_id is not None:
        get_theme_or_404(session, payload.theme_id)
    group = list(
        session.exec(
            select(Topic).where(topic_group_filter(payload.theme_id)).order_by(*topic_ordering())
        ).all()
    )
    by_id = {topic.id: topic for topic in group}
    if len(payload.topic_ids) != len(set(payload.topic_ids)) or set(payload.topic_ids) != set(
        by_id
    ):
        raise HTTPException(
            status_code=422,
            detail="topic_ids must list every topic of the group exactly once",
        )

    for index, topic_id in enumerate(payload.topic_ids):
        topic = by_id[topic_id]
        topic.position = index
        session.add(topic)
    session.commit()

    counts = dict(
        session.exec(
            select(TopicSource.topic_id, func.count(TopicSource.source_id))
            .where(TopicSource.topic_id.in_(payload.topic_ids))  # type: ignore[attr-defined]
            .group_by(TopicSource.topic_id)
        ).all()
    )
    return [
        to_topic_read(by_id[topic_id], source_count=int(counts.get(topic_id, 0)))
        for topic_id in payload.topic_ids
    ]


@router.get("/{topic_id}", response_model=TopicDetailRead)
def get_topic(topic_id: int, session: SessionDep) -> TopicDetailRead:
    """Fetch a single topic with its attached sources."""
    topic = _get_topic_or_404(session, topic_id)
    return to_topic_detail_read(topic, sources=_get_topic_sources(session, topic_id))


@router.patch("/{topic_id}", response_model=TopicRead)
def update_topic(
    topic_id: int,
    payload: TopicUpdate,
    session: SessionDep,
) -> TopicRead:
    """Rename a topic, toggle sharing, change its card cap, or move it between themes."""
    topic = _get_topic_or_404(session, topic_id)
    if payload.name is not None:
        topic.name = payload.name
        topic.slug = generate_unique_slug(session, payload.name, exclude_topic_id=topic_id)
    if payload.is_public is not None:
        topic.is_public = payload.is_public
    if payload.max_cards is not None:
        topic.max_cards = payload.max_cards
    if "editorial_focus" in payload.model_fields_set:
        topic.editorial_focus = payload.editorial_focus
    if payload.language is not None:
        topic.language = payload.language
    if "theme_id" in payload.model_fields_set and payload.theme_id != topic.theme_id:
        if payload.theme_id is not None:
            get_theme_or_404(session, payload.theme_id)
        new_position = next_topic_position(session, payload.theme_id)
        topic.theme_id = payload.theme_id
        topic.position = new_position

    session.add(topic)
    session.commit()
    session.refresh(topic)
    return to_topic_read(topic, source_count=count_topic_sources(session, topic_id))


@router.put("/{topic_id}/move", response_model=TopicRead)
def move_topic(
    topic_id: int,
    payload: TopicMovePayload,
    session: SessionDep,
) -> TopicRead:
    """Atomically move a topic to ``payload.theme_id`` at ``payload.position`` and renumber."""
    topic = _get_topic_or_404(session, topic_id)
    if payload.theme_id is not None:
        get_theme_or_404(session, payload.theme_id)

    source_theme_id = topic.theme_id
    target_theme_id = payload.theme_id

    if source_theme_id == target_theme_id:
        siblings = [
            item
            for item in session.exec(
                select(Topic)
                .where(topic_group_filter(source_theme_id))
                .order_by(*topic_ordering())
            ).all()
            if item.id != topic_id
        ]
        insert_at = min(payload.position, len(siblings))
        siblings.insert(insert_at, topic)
        for index, item in enumerate(siblings):
            item.position = index
            session.add(item)
    else:
        source_siblings = [
            item
            for item in session.exec(
                select(Topic)
                .where(topic_group_filter(source_theme_id))
                .order_by(*topic_ordering())
            ).all()
            if item.id != topic_id
        ]
        for index, item in enumerate(source_siblings):
            item.position = index
            session.add(item)

        target_siblings = list(
            session.exec(
                select(Topic)
                .where(topic_group_filter(target_theme_id))
                .order_by(*topic_ordering())
            ).all()
        )
        insert_at = min(payload.position, len(target_siblings))
        topic.theme_id = target_theme_id
        target_siblings.insert(insert_at, topic)
        for index, item in enumerate(target_siblings):
            item.position = index
            session.add(item)

    session.commit()
    session.refresh(topic)
    return to_topic_read(topic, source_count=count_topic_sources(session, topic_id))


def purge_orphan_sources(
    session: Session,
    source_ids: Sequence[int] | None = None,
) -> int:
    """Delete ``Source`` rows no longer referenced by any ``TopicSource`` link."""
    linked_exists = select(TopicSource.source_id).where(
        TopicSource.source_id == Source.id
    ).exists()
    stmt = delete(Source).where(~linked_exists)
    if source_ids is not None:
        candidate_ids = list(dict.fromkeys(source_ids))
        if not candidate_ids:
            return 0
        stmt = stmt.where(Source.id.in_(candidate_ids))  # type: ignore[attr-defined]
    result = session.exec(stmt)
    return int(result.rowcount or 0)


@router.delete("/{topic_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_topic(topic_id: int, session: SessionDep) -> Response:
    """Delete a topic, cascade its links/briefings, and purge newly orphan sources."""
    topic = _get_topic_or_404(session, topic_id)
    if is_topic_refresh_locked(topic_id):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Une actualisation est déjà en cours pour ce sujet.",
        )
    attached_source_ids = list(
        session.exec(
            select(TopicSource.source_id).where(TopicSource.topic_id == topic_id)
        ).all()
    )
    session.delete(topic)
    session.flush()
    purge_orphan_sources(session, attached_source_ids)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


def _attach_source_url(
    session: Session,
    topic_id: int,
    raw_url: str,
    title: str | None,
    is_private: bool,
) -> SourceRead:
    """Validate, normalize, persist/reuse a shared Source, and link it to a topic."""
    _get_topic_or_404(session, topic_id)
    normalized_url, source_type = normalize_source_url(raw_url)

    source = session.exec(select(Source).where(Source.url == normalized_url)).first()
    if source is None:
        source = Source(
            url=normalized_url,
            type=source_type,
            title=title,
        )
        session.add(source)
        session.commit()
        session.refresh(source)
    elif title and not source.title:
        source.title = title
        session.add(source)
        session.commit()
        session.refresh(source)

    existing_link = session.get(TopicSource, (topic_id, source.id))
    if existing_link is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Source is already attached to this topic",
        )

    link = TopicSource(
        topic_id=topic_id,
        source_id=source.id,  # type: ignore[arg-type]
        is_private=is_private,
    )
    session.add(link)
    session.commit()
    session.refresh(link)

    shared_map = get_shared_topic_names_map(session, [source.id])  # type: ignore[list-item]
    return to_source_read(
        source,
        link=link,
        shared_with_topics=_other_topic_names(shared_map, source.id, topic_id),  # type: ignore[arg-type]
    )


@router.post(
    "/{topic_id}/sources",
    response_model=SourceRead,
    status_code=status.HTTP_201_CREATED,
)
def attach_source(
    topic_id: int,
    payload: SourceAttach,
    session: SessionDep,
) -> SourceRead:
    """Attach an RSS/Atom or GitHub repo URL to a topic, reusing shared source rows."""
    return _attach_source_url(
        session=session,
        topic_id=topic_id,
        raw_url=payload.url,
        title=payload.title,
        is_private=payload.is_private,
    )


@router.post(
    "/{topic_id}/sources/keyword",
    response_model=SourceRead,
    status_code=status.HTTP_201_CREATED,
)
def attach_keyword_source(
    topic_id: int,
    payload: SourceKeywordAttach,
    session: SessionDep,
) -> SourceRead:
    """Create and attach a Google News RSS feed from a free-text keyword query."""
    rss_url = build_google_news_rss_url(payload.query, lang=payload.lang)
    effective_label = payload.label or payload.query
    return _attach_source_url(
        session=session,
        topic_id=topic_id,
        raw_url=rss_url,
        title=effective_label,
        is_private=payload.is_private,
    )


@router.patch(
    "/{topic_id}/sources/{source_id}",
    response_model=SourceRead,
)
def update_source(
    topic_id: int,
    source_id: int,
    payload: SourceUpdate,
    session: SessionDep,
) -> SourceRead:
    """Update an attached source's title and/or privacy flag without detaching it."""
    _get_topic_or_404(session, topic_id)
    link = session.get(TopicSource, (topic_id, source_id))
    if link is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source link not found")
    source = session.get(Source, source_id)
    if source is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source not found")

    if "title" in payload.model_fields_set:
        source.title = payload.title
    if payload.is_private is not None:
        link.is_private = payload.is_private

    session.add(source)
    session.add(link)
    session.commit()
    session.refresh(source)
    session.refresh(link)

    shared_map = get_shared_topic_names_map(session, [source.id])  # type: ignore[list-item]
    return to_source_read(
        source,
        link=link,
        shared_with_topics=_other_topic_names(shared_map, source.id, topic_id),  # type: ignore[arg-type]
    )


@router.post(
    "/{topic_id}/sources/discover",
    response_model=SourceDiscoverResponse,
)
async def discover_topic_sources(
    topic_id: int,
    payload: SourceDiscoverRequest,
    db_engine: EngineDep,
) -> SourceDiscoverResponse:
    """Suggest public RSS/Atom/GitHub sources for a topic via Gemini + Grounding.

    Closes the SQLite session before performing external Gemini/DNS network calls.
    """
    with Session(db_engine) as session:
        topic = _get_topic_or_404(session, topic_id)
        topic_name = topic.name
        workspace_urls = list(
            session.exec(
                select(Source.url)
                .join(TopicSource, TopicSource.source_id == Source.id)
                .distinct()
            ).all()
        )
        model_selection = ai_models.get_effective_model_selection(session)

    effective_query = payload.query or topic_name
    attempts: list[summarizer.GeminiAttemptLog] = []

    try:
        suggestions, grounding_used, notice = await discoverer.discover_sources(
            query=effective_query,
            topic_name=topic_name,
            lang=payload.lang,
            max_results=payload.max_results,
            existing_urls=workspace_urls,
            model=model_selection.primary_model,
            fallback_model=model_selection.fallback_model,
            on_attempt=attempts.append,
        )
    except summarizer.SummarizerConfigError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from None
    except summarizer.SummarizerError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from None
    finally:
        if attempts:
            ai_models.record_usage_attempts(db_engine, "discover", attempts)

    return SourceDiscoverResponse(
        query=effective_query,
        grounding_used=grounding_used,
        notice=notice,
        suggestions=suggestions,
    )


@router.delete(
    "/{topic_id}/sources/{source_id}",
    status_code=status.HTTP_204_NO_CONTENT,
)
def detach_source(
    topic_id: int,
    source_id: int,
    session: SessionDep,
) -> Response:
    """Detach a source from a topic and purge the ``Source`` row if no longer linked."""
    _get_topic_or_404(session, topic_id)
    link = session.get(TopicSource, (topic_id, source_id))
    if link is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source link not found")
    session.delete(link)
    session.flush()
    purge_orphan_sources(session, [source_id])
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
