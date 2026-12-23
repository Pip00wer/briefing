"""Pydantic v2 API schemas and structured Gemini BriefingOutput contract."""

import re
from datetime import datetime
from functools import lru_cache
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, create_model, field_validator

from app.utils import KeywordLang, normalize_source_url

SourceTypeLiteral = Literal["rss", "github_release"]
TopicLanguage = Literal["fr", "en"]

MAX_BRIEFING_CARDS = 5
MAX_EDITORIAL_FOCUS_LENGTH = 300


# ---------------------------------------------------------------------------
# Structured briefing output (used both by API reads and Prompt 3 summarizer)
# ---------------------------------------------------------------------------


class SourceRef(BaseModel):
    """Reference to an underlying feed item merged into a briefing card."""

    title: str = Field(min_length=1, max_length=300)
    url: str = Field(min_length=1, max_length=2048)
    is_paywalled: bool = False
    type: SourceTypeLiteral = "rss"


class BriefingCard(BaseModel):
    """Single synthesized story card (2-3 crisp bullets + expandable detail)."""

    title: str = Field(min_length=1, max_length=200)
    bullets: list[str] = Field(min_length=2, max_length=3)
    deep_dive: str = Field(min_length=1, max_length=2000)
    sources: list[SourceRef] = Field(min_length=1)
    has_paywall: bool = False


class BriefingOutput(BaseModel):
    """Strict structured JSON schema enforced on Gemini responses."""

    overview: str = Field(min_length=1, max_length=600)
    reading_time_min: int = Field(ge=1, le=3)
    cards: list[BriefingCard] = Field(min_length=1, max_length=MAX_BRIEFING_CARDS)


@lru_cache(maxsize=MAX_BRIEFING_CARDS)
def build_briefing_output_model(max_cards: int) -> type[BriefingOutput]:
    """Return a BriefingOutput variant whose ``cards`` list is capped at ``max_cards``.

    ``max_cards >= 5`` returns the canonical ``BriefingOutput``. Smaller caps return a
    cached subclass so it can be passed to Gemini as ``response_schema`` and still be
    accepted anywhere a ``BriefingOutput`` is expected.
    """
    if max_cards < 1:
        raise ValueError("max_cards must be >= 1")
    if max_cards >= MAX_BRIEFING_CARDS:
        return BriefingOutput
    return create_model(
        f"BriefingOutputMax{max_cards}",
        __base__=BriefingOutput,
        cards=(list[BriefingCard], Field(min_length=1, max_length=max_cards)),
    )


class BriefingRead(BaseModel):
    """Persisted briefing edition returned by API cache endpoints."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    topic_id: int
    overview: str
    reading_time_min: int = Field(ge=1, le=3)
    cards: list[BriefingCard]
    created_at: datetime


class BriefingHistoryResponse(BaseModel):
    """Paginated list of past and current briefings for a topic."""

    total: int
    limit: int
    offset: int
    items: list[BriefingRead]


# ---------------------------------------------------------------------------
# Topics & sources CRUD schemas
# ---------------------------------------------------------------------------


class SourceAttach(BaseModel):
    """Payload to attach a public RSS/Atom or GitHub repository URL to a topic."""

    url: str = Field(min_length=1, max_length=2048)
    title: str | None = Field(default=None, max_length=255)
    is_private: bool = False

    @field_validator("url")
    @classmethod
    def validate_http_url(cls, value: str) -> str:
        # Validate early; router also calls normalize_source_url to get source type.
        normalized, _ = normalize_source_url(value)
        return normalized

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class SourceKeywordAttach(BaseModel):
    """Payload to attach a Google News RSS feed from a keyword query."""

    query: str = Field(min_length=1, max_length=200)
    lang: KeywordLang = "fr"
    label: str | None = Field(default=None, max_length=255)
    is_private: bool = False

    @field_validator("query")
    @classmethod
    def strip_query(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Keyword query cannot be blank")
        return cleaned

    @field_validator("label")
    @classmethod
    def strip_label(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class SourceUpdate(BaseModel):
    """Payload to update an attached source's title and/or topic privacy flag."""

    title: str | None = Field(default=None, max_length=255)
    is_private: bool | None = None

    @field_validator("title")
    @classmethod
    def strip_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class SourceDiscoverRequest(BaseModel):
    """Payload to discover public RSS/Atom/GitHub sources for a topic."""

    query: str | None = Field(default=None, max_length=200)
    lang: KeywordLang = "fr"
    max_results: int = Field(default=6, ge=1, le=10)

    @field_validator("query")
    @classmethod
    def strip_query(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


class DiscoveredSource(BaseModel):
    """A validated, SSRF-safe public source suggestion ready to attach."""

    url: str
    title: str
    type: SourceTypeLiteral
    description: str | None = None


class SourceDiscoverResponse(BaseModel):
    """Response returned by assisted source discovery."""

    query: str
    grounding_used: bool
    notice: str | None = None
    suggestions: list[DiscoveredSource] = Field(default_factory=list)


class SourceRead(BaseModel):
    """Source representation attached to a topic."""

    id: int
    url: str
    type: SourceTypeLiteral
    title: str | None = None
    is_private: bool = False
    etag: str | None = None
    last_modified: str | None = None
    last_fetched_at: datetime | None = None
    last_error: str | None = None
    last_error_at: datetime | None = None
    shared_with_topics: list[str] = Field(default_factory=list)


class PublicSourceRead(BaseModel):
    """Public source metadata exposed on read-only shared topic pages."""

    id: int
    url: str
    type: SourceTypeLiteral
    title: str | None = None


def _strip_required_name(value: str, label: str = "Topic") -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{label} name cannot be blank")
    return cleaned


def _strip_optional_name(value: str | None, label: str = "Topic") -> str | None:
    if value is None:
        return None
    return _strip_required_name(value, label)


def _normalize_editorial_focus(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = " ".join(value.split())
    return cleaned or None


class TopicCreate(BaseModel):
    """Payload to create a new topic (standalone, or as a subtopic of a theme)."""

    name: str = Field(min_length=1, max_length=120)
    is_public: bool = False
    theme_id: int | None = None
    max_cards: int | None = Field(default=None, ge=1, le=MAX_BRIEFING_CARDS)
    editorial_focus: str | None = Field(default=None, max_length=MAX_EDITORIAL_FOCUS_LENGTH)
    language: TopicLanguage = "fr"

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return _strip_required_name(value)

    @field_validator("editorial_focus")
    @classmethod
    def clean_editorial_focus(cls, value: str | None) -> str | None:
        return _normalize_editorial_focus(value)


class TopicCloneRequest(BaseModel):
    """Optional payload when cloning a public topic into the user's workspace."""

    name: str | None = Field(default=None, min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return _strip_optional_name(value)


class TopicUpdate(BaseModel):
    """Payload to update an existing topic.

    ``theme_id`` and ``editorial_focus`` are only applied when explicitly present in
    the payload, so ``{"theme_id": null}`` detaches the topic from its theme and
    ``{"editorial_focus": null}`` (or blank) clears the editorial focus.
    """

    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_public: bool | None = None
    theme_id: int | None = None
    max_cards: int | None = Field(default=None, ge=1, le=MAX_BRIEFING_CARDS)
    editorial_focus: str | None = Field(default=None, max_length=MAX_EDITORIAL_FOCUS_LENGTH)
    language: TopicLanguage | None = None

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return _strip_optional_name(value)

    @field_validator("editorial_focus")
    @classmethod
    def clean_editorial_focus(cls, value: str | None) -> str | None:
        return _normalize_editorial_focus(value)


class TopicRead(BaseModel):
    """Summary representation of a topic (no unread counters)."""

    id: int
    name: str
    slug: str
    is_public: bool
    source_count: int = 0
    created_at: datetime
    theme_id: int | None = None
    position: int = 0
    max_cards: int = MAX_BRIEFING_CARDS
    editorial_focus: str | None = None
    language: TopicLanguage = "fr"


class TopicDetailRead(TopicRead):
    """Topic detail including attached sources."""

    sources: list[SourceRead] = Field(default_factory=list)


class PublicTopicBriefingRead(BaseModel):
    """Read-only shared topic playlist view (zero API cost)."""

    name: str
    slug: str
    sources: list[PublicSourceRead] = Field(default_factory=list)
    briefing: BriefingRead | None = None


class TopicsReorderPayload(BaseModel):
    """Full ordered list of topic ids for one group (a theme, or standalone topics)."""

    theme_id: int | None = None
    topic_ids: list[int] = Field(min_length=1)


class TopicMovePayload(BaseModel):
    """Move a single topic into a target group (theme or standalone) at a 0-based index."""

    theme_id: int | None = None
    position: int = Field(default=0, ge=0)


# ---------------------------------------------------------------------------
# Themes (2-level hierarchy: Theme -> subtopics -> sources)
# ---------------------------------------------------------------------------


class ThemeCreate(BaseModel):
    """Payload to create a new theme."""

    name: str = Field(min_length=1, max_length=120)
    is_public: bool = False

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return _strip_required_name(value, "Theme")


class ThemeFromTopicsPayload(BaseModel):
    """Payload to create a new theme grouping two existing standalone topics."""

    name: str = Field(min_length=1, max_length=120)
    is_public: bool = False
    target_topic_id: int
    moved_topic_id: int

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        return _strip_required_name(value, "Theme")


class ThemeUpdate(BaseModel):
    """Payload to rename a theme and/or toggle its public read-only flag.

    When ``apply_visibility_to_subtopics`` is true, the theme's resulting
    ``is_public`` value is copied onto every subtopic it contains.
    """

    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_public: bool | None = None
    apply_visibility_to_subtopics: bool = False

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return _strip_optional_name(value, "Theme")


class ThemeCloneRequest(BaseModel):
    """Optional payload when cloning a public theme into the user's workspace."""

    name: str | None = Field(default=None, min_length=1, max_length=120)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str | None) -> str | None:
        return _strip_optional_name(value, "Theme")


class ThemeRead(BaseModel):
    """Theme summary with its ordered subtopics (used by the navigation sidebar)."""

    id: int
    name: str
    slug: str
    is_public: bool
    position: int = 0
    created_at: datetime
    topic_count: int = 0
    topics: list[TopicRead] = Field(default_factory=list)


class ThemeSectionRead(BaseModel):
    """One subtopic section of a composed theme edition."""

    topic: TopicDetailRead
    briefing: BriefingRead | None = None


class ThemeDetailRead(BaseModel):
    """Composed theme edition: latest cached briefing of each subtopic, in order."""

    id: int
    name: str
    slug: str
    is_public: bool
    position: int = 0
    created_at: datetime
    sections: list[ThemeSectionRead] = Field(default_factory=list)
    total_reading_time_min: int = 0


class ThemesReorderPayload(BaseModel):
    """Full ordered list of theme ids."""

    theme_ids: list[int] = Field(min_length=1)


class PublicThemeSectionRead(BaseModel):
    """Public subtopic section of a shared theme (public sources only)."""

    name: str
    slug: str
    max_cards: int = MAX_BRIEFING_CARDS
    sources: list[PublicSourceRead] = Field(default_factory=list)
    briefing: BriefingRead | None = None


class PublicThemeBriefingRead(BaseModel):
    """Read-only shared theme view (zero API cost)."""

    name: str
    slug: str
    sections: list[PublicThemeSectionRead] = Field(default_factory=list)
    total_reading_time_min: int = 0


MODEL_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$")


def validate_model_id_value(value: str | None) -> str | None:
    """Normalize and validate an optional Gemini model identifier."""
    if value is None:
        return None
    cleaned = value.strip().removeprefix("models/")
    if not cleaned:
        return None
    if not MODEL_ID_PATTERN.match(cleaned):
        raise ValueError("Invalid Gemini model identifier format")
    return cleaned


class AIModelSelectionPayload(BaseModel):
    """Payload to set or reset the global primary and fallback Gemini models."""

    primary_model: str | None = Field(default=None, max_length=120)
    fallback_model: str | None = Field(default=None, max_length=120)

    @field_validator("primary_model", "fallback_model")
    @classmethod
    def check_model_id(cls, value: str | None) -> str | None:
        return validate_model_id_value(value)


class AIModelLimitsPayload(BaseModel):
    """Payload to configure optional manual RPM/TPM/RPD limits for a model."""

    rpm_limit: int | None = Field(default=None, ge=1, le=10_000_000)
    tpm_limit: int | None = Field(default=None, ge=1, le=1_000_000_000)
    rpd_limit: int | None = Field(default=None, ge=1, le=100_000_000)


class AIModelUsageRead(BaseModel):
    """Aggregated local consumption and recent error counts for a model."""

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


class AIModelInfoRead(BaseModel):
    """Gemini model metadata enriched with user limits and real-time local usage."""

    id: str
    display_name: str
    description: str | None = None
    version: str | None = None
    input_token_limit: int | None = None
    output_token_limit: int | None = None
    thinking_supported: bool = False
    from_api: bool = True
    rpm_limit: int | None = None
    tpm_limit: int | None = None
    rpd_limit: int | None = None
    usage: AIModelUsageRead = Field(default_factory=AIModelUsageRead)


class AIModelsOverviewRead(BaseModel):
    """Global AI model selection, available API models, and usage overview."""

    primary_model: str
    fallback_model: str | None = None
    configured_primary_model: str | None = None
    configured_fallback_model: str | None = None
    env_primary_model: str
    env_fallback_model: str | None = None
    list_source: Literal["api", "cache", "fallback"]
    notice: str | None = None
    fetched_at: datetime | None = None
    models: list[AIModelInfoRead] = Field(default_factory=list)
