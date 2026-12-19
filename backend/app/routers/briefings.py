"""Read-only SWR cache, history, and public slug routes for briefings."""

from fastapi import APIRouter, HTTPException, Query, Response, status
from pydantic import TypeAdapter
from sqlalchemy import func
from sqlmodel import Session, select

from app.database import SessionDep
from app.models import Briefing, Source, Topic, TopicSource
from app.schemas import (
    BriefingCard,
    BriefingHistoryResponse,
    BriefingRead,
    PublicSourceRead,
    PublicTopicBriefingRead,
)

router = APIRouter(tags=["briefings"])

_CARDS_ADAPTER = TypeAdapter(list[BriefingCard])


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


def _get_latest_briefing(session: Session, topic_id: int) -> Briefing | None:
    stmt = (
        select(Briefing)
        .where(Briefing.topic_id == topic_id)
        .order_by(Briefing.created_at.desc(), Briefing.id.desc())
        .limit(1)
    )
    return session.exec(stmt).first()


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


@router.get("/public/{slug}", response_model=PublicTopicBriefingRead)
def get_public_topic_briefing(
    slug: str,
    session: SessionDep,
) -> PublicTopicBriefingRead:
    """Read-only public playlist endpoint (strictly zero fetch / zero LLM cost)."""
    topic = session.exec(
        select(Topic).where(Topic.slug == slug, Topic.is_public.is_(True))  # type: ignore[union-attr]
    ).first()
    if topic is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Public topic not found")

    source_rows = session.exec(
        select(Source)
        .join(TopicSource, TopicSource.source_id == Source.id)
        .where(
            TopicSource.topic_id == topic.id,
            TopicSource.is_private.is_(False),  # type: ignore[union-attr]
        )
        .order_by(Source.id)
    ).all()
    latest = _get_latest_briefing(session, topic.id)  # type: ignore[arg-type]

    return PublicTopicBriefingRead(
        name=topic.name,
        slug=topic.slug,
        sources=[
            PublicSourceRead(
                id=src.id,  # type: ignore[arg-type]
                url=src.url,
                type=src.type,  # type: ignore[arg-type]
                title=src.title,
            )
            for src in source_rows
        ],
        briefing=_serialize_briefing(latest) if latest is not None else None,
    )
