"""Application configuration loaded from environment variables / .env."""

from functools import lru_cache
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Typed runtime settings for the briefing backend."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "Briefing Personnel API"
    app_env: Literal["development", "production", "test"] = "development"
    database_url: str = "sqlite:///./data/briefing.db"
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"

    # Prepared for Prompt 3 (services/summarizer.py)
    gemini_api_key: str | None = None
    gemini_model: str = "gemini-2.5-flash"
    gemini_fallback_model: str | None = None
    gemini_thinking_budget: int | None = 0

    # SQLite tuning
    sqlite_busy_timeout_ms: int = 5000

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("DATABASE_URL cannot be empty")
        return stripped

    @field_validator("gemini_fallback_model", mode="before")
    @classmethod
    def strip_gemini_fallback_model(cls, value: object) -> str | None:
        if value is None:
            return None
        cleaned = str(value).strip()
        return cleaned or None

    @field_validator("gemini_thinking_budget", mode="before")
    @classmethod
    def validate_gemini_thinking_budget(cls, value: object) -> int | None:
        if value is None or (isinstance(value, str) and not value.strip()):
            return None
        if isinstance(value, bool):
            raise ValueError("GEMINI_THINKING_BUDGET must be an integer >= -1")
        parsed = int(value)  # type: ignore[arg-type]
        if parsed < -1:
            raise ValueError(
                "GEMINI_THINKING_BUDGET must be >= -1 (0 disables thinking, -1 is automatic)"
            )
        return parsed

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    """Return a cached Settings instance."""
    return Settings()
