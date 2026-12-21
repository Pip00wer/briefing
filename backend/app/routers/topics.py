"""CRUD router for topics and attached shared sources."""

from fastapi import APIRouter, HTTPException, Response, status
from sqlalchemy import func
from sqlmodel import Session, select

from app.database import EngineDep, SessionDep
from app.models import Source, Topic, TopicSource
from app.schemas import (
    SourceAttach,
    SourceDiscoverRequest,
    SourceDiscoverResponse,
    SourceKeywordAttach,
    SourceRead,
    SourceUpdate,
    TopicCreate,
    TopicDetailRead,
    TopicRead,
    TopicUpdate,
)
from app.services import ai_models, discoverer, summarizer
from app.utils import build_google_news_rss_url, normalize_source_url, slugify

router = APIRouter(prefix="/topics", tags=["topics"])


def generate_unique_slug(session: Session, name: str, exclude_topic_id: int | None = None) -> str:
    """Return a unique ASCII slug derived from name."""
    base = slugify(name)[:128].strip("-") or "topic"
    candidate = base
    suffix = 2
    while True:
        stmt = select(Topic.id).where(Topic.slug == candidate)
        if exclude_topic_id is not None:
            stmt = stmt.where(Topic.id != exclude_topic_id)
        if session.exec(stmt).first() is None:
            return candidate
        candidate = f"{base}-{suffix}"
        suffix += 1


def _get_topic_or_404(session: Session, topic_id: int) -> Topic:
    topic = session.get(Topic, topic_id)
    if topic is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Topic not found")
    return topic


def to_source_read(source: Source, *, is_private: bool) -> SourceRead:
    return SourceRead(
        id=source.id,  # type: ignore[arg-type]
        url=source.url,
        type=source.type,  # type: ignore[arg-type]
        title=source.title,
        is_private=is_private,
        etag=source.etag,
        last_modified=source.last_modified,
        last_fetched_at=source.last_fetched_at,
        last_error=source.last_error,
        last_error_at=source.last_error_at,
    )


def _get_topic_sources(session: Session, topic_id: int) -> list[SourceRead]:
    stmt = (
        select(Source, TopicSource.is_private)
        .join(TopicSource, TopicSource.source_id == Source.id)
        .where(TopicSource.topic_id == topic_id)
        .order_by(Source.id)
    )
    rows = session.exec(stmt).all()
    return [to_source_read(source, is_private=is_private) for source, is_private in rows]


@router.get("", response_model=list[TopicRead])
def list_topics(session: SessionDep) -> list[TopicRead]:
    """List all topics with their attached source count (no unread counters)."""
    stmt = (
        select(Topic, func.count(TopicSource.source_id))
        .outerjoin(TopicSource, TopicSource.topic_id == Topic.id)
        .group_by(Topic.id)
        .order_by(Topic.created_at.desc(), Topic.id.desc())
    )
    rows = session.exec(stmt).all()
    return [
        TopicRead(
            id=topic.id,  # type: ignore[arg-type]
            name=topic.name,
            slug=topic.slug,
            is_public=topic.is_public,
            source_count=int(count),
            created_at=topic.created_at,
        )
        for topic, count in rows
    ]


@router.post("", response_model=TopicRead, status_code=status.HTTP_201_CREATED)
def create_topic(payload: TopicCreate, session: SessionDep) -> TopicRead:
    """Create a new topic with an automatically generated unique slug."""
    topic = Topic(
        name=payload.name,
        slug=generate_unique_slug(session, payload.name),
        is_public=payload.is_public,
    )
    session.add(topic)
    session.commit()
    session.refresh(topic)
    return TopicRead(
        id=topic.id,  # type: ignore[arg-type]
        name=topic.name,
        slug=topic.slug,
        is_public=topic.is_public,
        source_count=0,
        created_at=topic.created_at,
    )


@router.get("/{topic_id}", response_model=TopicDetailRead)
def get_topic(topic_id: int, session: SessionDep) -> TopicDetailRead:
    """Fetch a single topic with its attached sources."""
    topic = _get_topic_or_404(session, topic_id)
    sources = _get_topic_sources(session, topic_id)
    return TopicDetailRead(
        id=topic.id,  # type: ignore[arg-type]
        name=topic.name,
        slug=topic.slug,
        is_public=topic.is_public,
        source_count=len(sources),
        created_at=topic.created_at,
        sources=sources,
    )


@router.patch("/{topic_id}", response_model=TopicRead)
def update_topic(
    topic_id: int,
    payload: TopicUpdate,
    session: SessionDep,
) -> TopicRead:
    """Rename a topic or toggle its public read-only sharing flag."""
    topic = _get_topic_or_404(session, topic_id)
    if payload.name is not None:
        topic.name = payload.name
        topic.slug = generate_unique_slug(session, payload.name, exclude_topic_id=topic_id)
    if payload.is_public is not None:
        topic.is_public = payload.is_public

    session.add(topic)
    session.commit()
    session.refresh(topic)

    source_count = session.exec(
        select(func.count(TopicSource.source_id)).where(TopicSource.topic_id == topic_id)
    ).one()
    return TopicRead(
        id=topic.id,  # type: ignore[arg-type]
        name=topic.name,
        slug=topic.slug,
        is_public=topic.is_public,
        source_count=int(source_count),
        created_at=topic.created_at,
    )


@router.delete("/{topic_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_topic(topic_id: int, session: SessionDep) -> Response:
    """Delete a topic and cascade its links and briefings (shared sources remain)."""
    topic = _get_topic_or_404(session, topic_id)
    session.delete(topic)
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

    return to_source_read(source, is_private=link.is_private)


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

    return to_source_read(source, is_private=link.is_private)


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
        attached_urls = list(
            session.exec(
                select(Source.url)
                .join(TopicSource, TopicSource.source_id == Source.id)
                .where(TopicSource.topic_id == topic_id)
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
            existing_urls=attached_urls,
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
    """Detach a source from a topic without deleting the shared source cache row."""
    _get_topic_or_404(session, topic_id)
    link = session.get(TopicSource, (topic_id, source_id))
    if link is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Source link not found")
    session.delete(link)
    session.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
