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

    # SQLite tuning
    sqlite_busy_timeout_ms: int = 5000

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("DATABASE_URL cannot be empty")
        return stripped

    @property
    def cors_origins_list(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    """Return a cached Settings instance."""
    return Settings()
