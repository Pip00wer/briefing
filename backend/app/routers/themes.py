"""Themes router: 2-level hierarchy (Theme -> subtopics -> sources) and public theme pages.

A theme never triggers its own LLM call: its edition is composed of the latest cached
briefing of each subtopic, in the user-defined order.
"""

from collections.abc import Sequence
from typing import Annotated

from fastapi import APIRouter, Body, HTTPException, Query, Response, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.database import SessionDep
from app.models import Theme, Topic, TopicSource
from app.routers.briefings import (
    generate_unique_copy_name,
    get_latest_briefings_map,
    get_public_topics_sources_map,
    serialize_briefing,
    to_public_source_read,
)
from app.routers.topics import (
    MAX_SLUG_COMMIT_RETRIES,
    generate_unique_model_slug,
    generate_unique_slug,
    get_theme_or_404,
    get_topics_sources_map,
    is_topic_refresh_locked,
    list_topics_with_counts,
    next_topic_position,
    purge_orphan_sources,
    to_topic_detail_read,
    to_topic_read,
    topic_group_filter,
    topic_ordering,
)
from app.schemas import (
    BriefingRead,
    PublicThemeBriefingRead,
    PublicThemeSectionRead,
    ThemeCloneRequest,
    ThemeCreate,
    ThemeDetailRead,
    ThemeFromTopicsPayload,
    ThemeRead,
    ThemeSectionRead,
    ThemesReorderPayload,
    ThemeUpdate,
    TopicRead,
)

router = APIRouter(tags=["themes"])


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def _theme_ordering() -> tuple[object, ...]:
    return (Theme.position.asc(), Theme.created_at.asc(), Theme.id.asc())  # type: ignore[union-attr]


def _next_theme_position(session: Session) -> int:
    current_max = session.exec(select(func.max(Theme.position))).one()
    return 0 if current_max is None else int(current_max) + 1


def _generate_unique_theme_slug(
    session: Session, name: str, exclude_theme_id: int | None = None
) -> str:
    return generate_unique_model_slug(
        session, Theme, name, exclude_id=exclude_theme_id, fallback="theme"
    )


def _theme_topics(session: Session, theme_id: int) -> list[Topic]:
    return list(
        session.exec(
            select(Topic).where(Topic.theme_id == theme_id).order_by(*topic_ordering())
        ).all()
    )


def _to_theme_read(theme: Theme, topics: list[TopicRead]) -> ThemeRead:
    return ThemeRead(
        id=theme.id,  # type: ignore[arg-type]
        name=theme.name,
        slug=theme.slug,
        is_public=theme.is_public,
        position=theme.position,
        created_at=theme.created_at,
        topic_count=len(topics),
        topics=topics,
    )


def _build_theme_read(session: Session, theme: Theme) -> ThemeRead:
    topics = [
        to_topic_read(topic, source_count=count)
        for topic, count in list_topics_with_counts(session, theme_id=theme.id)
    ]
    return _to_theme_read(theme, topics)


def _compose_briefings_for_topics(
    session: Session,
    topics: Sequence[Topic],
) -> tuple[dict[int, BriefingRead | None], int]:
    """Batch-load and serialize the latest briefing per topic and sum reading_time_min."""
    topic_ids = [topic.id for topic in topics if topic.id is not None]
    latest_by_topic = get_latest_briefings_map(session, topic_ids)
    briefings_by_topic: dict[int, BriefingRead | None] = {}
    total_reading_time = 0
    for tid in topic_ids:
        row = latest_by_topic.get(tid)
        briefing = serialize_briefing(row) if row is not None else None
        if briefing is not None:
            total_reading_time += briefing.reading_time_min
        briefings_by_topic[tid] = briefing
    return briefings_by_topic, total_reading_time


def _get_public_theme_or_404(session: Session, slug: str) -> Theme:
    theme = session.exec(
        select(Theme).where(Theme.slug == slug, Theme.is_public.is_(True))  # type: ignore[union-attr]
    ).first()
    if theme is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Public theme not found")
    return theme


def _public_theme_topics(session: Session, theme_id: int) -> list[Topic]:
    return list(
        session.exec(
            select(Topic)
            .where(
                Topic.theme_id == theme_id,
                Topic.is_public.is_(True),  # type: ignore[union-attr]
            )
            .order_by(*topic_ordering())
        ).all()
    )


# ---------------------------------------------------------------------------
# Private workspace routes
# ---------------------------------------------------------------------------


@router.get("/themes", response_model=list[ThemeRead])
def list_themes(session: SessionDep) -> list[ThemeRead]:
    """List themes in display order with their ordered subtopics (no unread counters)."""
    themes = list(session.exec(select(Theme).order_by(*_theme_ordering())).all())
    topics_by_theme: dict[int, list[TopicRead]] = {}
    for topic, count in list_topics_with_counts(session):
        if topic.theme_id is None:
            continue
        topics_by_theme.setdefault(topic.theme_id, []).append(
            to_topic_read(topic, source_count=count)
        )
    return [_to_theme_read(theme, topics_by_theme.get(theme.id, [])) for theme in themes]  # type: ignore[arg-type]


@router.post("/themes", response_model=ThemeRead, status_code=status.HTTP_201_CREATED)
def create_theme(payload: ThemeCreate, session: SessionDep) -> ThemeRead:
    """Create an empty theme appended at the end of the navigation."""
    for attempt in range(MAX_SLUG_COMMIT_RETRIES):
        theme = Theme(
            name=payload.name,
            slug=_generate_unique_theme_slug(session, payload.name),
            is_public=payload.is_public,
            position=_next_theme_position(session),
        )
        session.add(theme)
        try:
            session.commit()
            session.refresh(theme)
            return _to_theme_read(theme, [])
        except IntegrityError:
            session.rollback()
            if attempt + 1 >= MAX_SLUG_COMMIT_RETRIES:
                raise
    raise RuntimeError("Unreachable")


@router.post("/themes/from-topics", response_model=ThemeRead, status_code=status.HTTP_201_CREATED)
def create_theme_from_topics(
    payload: ThemeFromTopicsPayload,
    session: SessionDep,
) -> ThemeRead:
    """Create a new theme grouping two existing standalone topics in a single transaction."""
    if payload.target_topic_id == payload.moved_topic_id:
        raise HTTPException(
            status_code=422,
            detail="target_topic_id and moved_topic_id must be distinct",
        )

    for attempt in range(MAX_SLUG_COMMIT_RETRIES):
        target_topic = session.get(Topic, payload.target_topic_id)
        moved_topic = session.get(Topic, payload.moved_topic_id)
        if target_topic is None or moved_topic is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")
        if target_topic.theme_id is not None or moved_topic.theme_id is not None:
            raise HTTPException(
                status_code=422,
                detail="Both topics must be standalone to form a new theme",
            )

        theme = Theme(
            name=payload.name,
            slug=_generate_unique_theme_slug(session, payload.name),
            is_public=payload.is_public,
            position=_next_theme_position(session),
        )
        session.add(theme)
        try:
            session.flush()
            target_topic.theme_id = theme.id
            target_topic.position = 0
            moved_topic.theme_id = theme.id
            moved_topic.position = 1
            session.add(target_topic)
            session.add(moved_topic)

            remaining_standalone = [
                item
                for item in session.exec(
                    select(Topic)
                    .where(topic_group_filter(None))
                    .order_by(*topic_ordering())
                ).all()
                if item.id not in (target_topic.id, moved_topic.id)
            ]
            for index, item in enumerate(remaining_standalone):
                item.position = index
                session.add(item)

            session.commit()
            session.refresh(theme)
            return _build_theme_read(session, theme)
        except IntegrityError:
            session.rollback()
            if attempt + 1 >= MAX_SLUG_COMMIT_RETRIES:
                raise
    raise RuntimeError("Unreachable")


@router.put("/themes/reorder", response_model=list[ThemeRead])
def reorder_themes(payload: ThemesReorderPayload, session: SessionDep) -> list[ThemeRead]:
    """Persist a new theme order; ``theme_ids`` must be an exact permutation of all themes."""
    themes = list(session.exec(select(Theme)).all())
    by_id = {theme.id: theme for theme in themes}
    if len(payload.theme_ids) != len(set(payload.theme_ids)) or set(payload.theme_ids) != set(
        by_id
    ):
        raise HTTPException(
            status_code=422,
            detail="theme_ids must list every theme exactly once",
        )
    for index, theme_id in enumerate(payload.theme_ids):
        theme = by_id[theme_id]
        theme.position = index
        session.add(theme)
    session.commit()
    return list_themes(session)


@router.get("/themes/{theme_id}", response_model=ThemeDetailRead)
def get_theme(theme_id: int, session: SessionDep) -> ThemeDetailRead:
    """Composed SWR read: each subtopic with its sources and latest cached briefing."""
    theme = get_theme_or_404(session, theme_id)
    topics = _theme_topics(session, theme_id)
    topic_ids = [topic.id for topic in topics if topic.id is not None]
    sources_by_topic = get_topics_sources_map(session, topic_ids)
    briefings_by_topic, total_reading_time = _compose_briefings_for_topics(session, topics)
    sections = [
        ThemeSectionRead(
            topic=to_topic_detail_read(
                topic,
                sources=sources_by_topic.get(topic.id, []),  # type: ignore[arg-type]
            ),
            briefing=briefings_by_topic.get(topic.id),  # type: ignore[arg-type]
        )
        for topic in topics
    ]
    return ThemeDetailRead(
        id=theme.id,  # type: ignore[arg-type]
        name=theme.name,
        slug=theme.slug,
        is_public=theme.is_public,
        position=theme.position,
        created_at=theme.created_at,
        sections=sections,
        total_reading_time_min=total_reading_time,
    )


@router.patch("/themes/{theme_id}", response_model=ThemeRead)
def update_theme(theme_id: int, payload: ThemeUpdate, session: SessionDep) -> ThemeRead:
    """Rename a theme, toggle its sharing flag, and optionally cascade visibility."""
    theme = get_theme_or_404(session, theme_id)
    if payload.name is not None:
        theme.name = payload.name
        theme.slug = _generate_unique_theme_slug(session, payload.name, exclude_theme_id=theme_id)
    if payload.is_public is not None:
        theme.is_public = payload.is_public
    session.add(theme)

    if payload.apply_visibility_to_subtopics:
        for topic in _theme_topics(session, theme_id):
            topic.is_public = theme.is_public
            session.add(topic)

    session.commit()
    session.refresh(theme)
    return _build_theme_read(session, theme)


@router.delete("/themes/{theme_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_theme(
    theme_id: int,
    session: SessionDep,
    delete_subtopics: bool = Query(default=False),
) -> Response:
    """Delete a theme.

    By default its subtopics are detached (moved to standalone topics, keeping sources
    and history). With ``delete_subtopics=true`` they are deleted too, cascading their
    source links and briefings while preserving shared ``sources`` rows.
    """
    theme = get_theme_or_404(session, theme_id)
    subtopics = _theme_topics(session, theme_id)
    if delete_subtopics:
        if any(is_topic_refresh_locked(topic.id) for topic in subtopics if topic.id is not None):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Une actualisation est déjà en cours pour un sous-thème de ce thème.",
            )
        subtopic_ids = [topic.id for topic in subtopics if topic.id is not None]
        attached_source_ids = (
            list(
                session.exec(
                    select(TopicSource.source_id).where(
                        TopicSource.topic_id.in_(subtopic_ids)  # type: ignore[attr-defined]
                    )
                ).all()
            )
            if subtopic_ids
            else []
        )
        for topic in subtopics:
            session.delete(topic)
        session.delete(theme)
        session.flush()
        purge_orphan_sources(session, attached_source_ids)
    else:
        next_position = next_topic_position(session, None)
        for offset, topic in enumerate(subtopics):
            topic.theme_id = None
            topic.position = next_position + offset
            session.add(topic)
        session.delete(theme)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


# ---------------------------------------------------------------------------
# Public read-only routes (strictly zero fetch / zero LLM cost)
# ---------------------------------------------------------------------------


@router.get("/public/themes/{slug}", response_model=PublicThemeBriefingRead)
def get_public_theme_briefing(slug: str, session: SessionDep) -> PublicThemeBriefingRead:
    """Read-only shared theme: public subtopics only, with their non-private sources."""
    theme = _get_public_theme_or_404(session, slug)
    topics = _public_theme_topics(session, theme.id)  # type: ignore[arg-type]
    topic_ids = [topic.id for topic in topics if topic.id is not None]
    public_sources_by_topic = get_public_topics_sources_map(session, topic_ids)
    briefings_by_topic, total_reading_time = _compose_briefings_for_topics(session, topics)
    sections = [
        PublicThemeSectionRead(
            name=topic.name,
            slug=topic.slug,
            max_cards=topic.max_cards,
            sources=[
                to_public_source_read(src)
                for src in public_sources_by_topic.get(topic.id, [])  # type: ignore[arg-type]
            ],
            briefing=briefings_by_topic.get(topic.id),  # type: ignore[arg-type]
        )
        for topic in topics
    ]
    return PublicThemeBriefingRead(
        name=theme.name,
        slug=theme.slug,
        sections=sections,
        total_reading_time_min=total_reading_time,
    )


@router.post(
    "/public/themes/{slug}/clone",
    response_model=ThemeRead,
    status_code=status.HTTP_201_CREATED,
)
def clone_public_theme(
    slug: str,
    session: SessionDep,
    payload: Annotated[ThemeCloneRequest | None, Body()] = None,
) -> ThemeRead:
    """Clone a public theme, its public subtopics and their non-private sources.

    Zero-cost operation: never calls fetcher or summarizer, never clones briefings,
    private subtopics, or private (is_private=True) sources.
    """
    source_theme = _get_public_theme_or_404(session, slug)
    public_topics = _public_theme_topics(session, source_theme.id)  # type: ignore[arg-type]
    public_topic_ids = [topic.id for topic in public_topics if topic.id is not None]
    public_sources_by_topic = get_public_topics_sources_map(session, public_topic_ids)

    desired_name = (
        payload.name if payload is not None and payload.name is not None else source_theme.name
    )

    for attempt in range(MAX_SLUG_COMMIT_RETRIES):
        cloned_name = generate_unique_copy_name(session, Theme, desired_name, fallback="Thème")
        cloned_theme = Theme(
            name=cloned_name,
            slug=_generate_unique_theme_slug(session, cloned_name),
            is_public=False,
            position=_next_theme_position(session),
        )
        session.add(cloned_theme)
        try:
            session.flush()
            for index, topic in enumerate(public_topics):
                cloned_topic = Topic(
                    name=topic.name,
                    slug=generate_unique_slug(session, topic.name),
                    is_public=False,
                    theme_id=cloned_theme.id,
                    position=index,
                    max_cards=topic.max_cards,
                    language=topic.language,
                )
                session.add(cloned_topic)
                session.flush()
                for src in public_sources_by_topic.get(topic.id, []):  # type: ignore[arg-type]
                    session.add(
                        TopicSource(
                            topic_id=cloned_topic.id,  # type: ignore[arg-type]
                            source_id=src.id,  # type: ignore[arg-type]
                            is_private=False,
                        )
                    )
            session.commit()
            session.refresh(cloned_theme)
            return _build_theme_read(session, cloned_theme)
        except IntegrityError:
            session.rollback()
            if attempt + 1 >= MAX_SLUG_COMMIT_RETRIES:
                raise
    raise RuntimeError("Unreachable")
