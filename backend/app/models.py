"""SQLModel ORM models for the core briefing tables (themes, topics, sources, briefings)."""

from datetime import UTC, datetime
from enum import StrEnum

from sqlalchemy import Column, ForeignKey, Index, Integer, Text
from sqlmodel import Field, SQLModel


def utcnow() -> datetime:
    """Return the current UTC timestamp."""
    return datetime.now(UTC)


class SourceType(StrEnum):
    """Supported public source types."""

    RSS = "rss"
    GITHUB_RELEASE = "github_release"


DEFAULT_TOPIC_MAX_CARDS = 5
DEFAULT_SUBTOPIC_MAX_CARDS = 3
DEFAULT_TOPIC_LANGUAGE = "fr"


class Theme(SQLModel, table=True):
    """Editorial theme grouping several subtopics into a composed edition (no own LLM call)."""

    __tablename__ = "themes"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=120, nullable=False)
    slug: str = Field(max_length=140, unique=True, index=True, nullable=False)
    is_public: bool = Field(default=False, nullable=False)
    position: int = Field(default=0, nullable=False)
    created_at: datetime = Field(default_factory=utcnow, nullable=False)


class Topic(SQLModel, table=True):
    """A user-curated briefing topic, standalone or attached to a theme as a subtopic."""

    __tablename__ = "topics"

    id: int | None = Field(default=None, primary_key=True)
    name: str = Field(max_length=120, nullable=False)
    slug: str = Field(max_length=140, unique=True, index=True, nullable=False)
    is_public: bool = Field(default=False, nullable=False)
    created_at: datetime = Field(default_factory=utcnow, nullable=False)
    theme_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            ForeignKey("themes.id", ondelete="SET NULL"),
            nullable=True,
            index=True,
        ),
    )
    position: int = Field(default=0, nullable=False)
    max_cards: int = Field(default=DEFAULT_TOPIC_MAX_CARDS, ge=1, le=5, nullable=False)
    editorial_focus: str | None = Field(default=None, max_length=300)
    language: str = Field(default=DEFAULT_TOPIC_LANGUAGE, max_length=8, nullable=False)


class Source(SQLModel, table=True):
    """Shared public RSS/Atom or GitHub release feed identity and health metadata."""

    __tablename__ = "sources"

    id: int | None = Field(default=None, primary_key=True)
    url: str = Field(max_length=2048, unique=True, index=True, nullable=False)
    type: str = Field(default=SourceType.RSS.value, max_length=32, nullable=False)
    title: str | None = Field(default=None, max_length=255)
    last_error: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    last_error_at: datetime | None = Field(default=None)


class TopicSource(SQLModel, table=True):
    """Association table linking topics to shared sources with per-topic HTTP cache state."""

    __tablename__ = "topic_sources"

    topic_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("topics.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        )
    )
    source_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("sources.id", ondelete="CASCADE"),
            primary_key=True,
            nullable=False,
        )
    )
    is_private: bool = Field(default=False, nullable=False)
    etag: str | None = Field(default=None, max_length=512)
    last_modified: str | None = Field(default=None, max_length=255)
    last_fetched_at: datetime | None = Field(default=None)


class Briefing(SQLModel, table=True):
    """Generated briefing edition stored for SWR display and history."""

    __tablename__ = "briefings"
    __table_args__ = (Index("ix_briefings_topic_created_at", "topic_id", "created_at"),)

    id: int | None = Field(default=None, primary_key=True)
    topic_id: int = Field(
        sa_column=Column(
            Integer,
            ForeignKey("topics.id", ondelete="CASCADE"),
            nullable=False,
        )
    )
    overview: str = Field(sa_column=Column(Text, nullable=False))
    cards_json: str = Field(sa_column=Column(Text, nullable=False))
    seen_urls_json: str | None = Field(default=None, sa_column=Column(Text, nullable=True))
    reading_time_min: int = Field(default=2, ge=1, le=3, nullable=False)
    created_at: datetime = Field(default_factory=utcnow, nullable=False)


class AISettings(SQLModel, table=True):
    """Singleton global AI model selection persisted across restarts."""

    __tablename__ = "ai_settings"

    id: int = Field(default=1, primary_key=True)
    primary_model: str | None = Field(default=None, max_length=120)
    fallback_model: str | None = Field(default=None, max_length=120)
    updated_at: datetime = Field(default_factory=utcnow, nullable=False)


class AIModelLimit(SQLModel, table=True):
    """User-configured optional RPM/TPM/RPD ceilings per Gemini model."""

    __tablename__ = "ai_model_limits"

    model_name: str = Field(primary_key=True, max_length=120)
    rpm_limit: int | None = Field(default=None)
    tpm_limit: int | None = Field(default=None)
    rpd_limit: int | None = Field(default=None)
    updated_at: datetime = Field(default_factory=utcnow, nullable=False)


class AIUsageLog(SQLModel, table=True):
    """Per-attempt Gemini API usage and error telemetry."""

    __tablename__ = "ai_usage_logs"
    __table_args__ = (
        Index("ix_ai_usage_logs_created_at", "created_at"),
        Index("ix_ai_usage_logs_model_created_at", "model_name", "created_at"),
    )

    id: int | None = Field(default=None, primary_key=True)
    created_at: datetime = Field(default_factory=utcnow, nullable=False)
    model_name: str = Field(max_length=120, nullable=False)
    operation: str = Field(max_length=32, nullable=False)
    status: str = Field(max_length=32, nullable=False)
    prompt_tokens: int = Field(default=0, nullable=False)
    candidates_tokens: int = Field(default=0, nullable=False)
    thoughts_tokens: int = Field(default=0, nullable=False)
    total_tokens: int = Field(default=0, nullable=False)
    error_code: str | None = Field(default=None, max_length=64)
