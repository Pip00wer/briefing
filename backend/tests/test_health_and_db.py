"""Tests for /health endpoint and SQLite WAL schema initialization."""

from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import inspect, text
from sqlalchemy.engine import Engine

from app.database import create_db_engine, get_sqlite_pragmas, init_db


def test_healthcheck_reports_wal_and_pragmas(client: TestClient) -> None:
    response = client.get("/health")
    assert response.status_code == 200
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["sqlite"] == {
        "journal_mode": "wal",
        "foreign_keys": 1,
        "busy_timeout_ms": 5000,
    }


def test_database_initializes_expected_tables(test_engine: Engine) -> None:
    pragmas = get_sqlite_pragmas(test_engine)
    assert pragmas["journal_mode"] == "wal"
    assert pragmas["foreign_keys"] == 1
    assert pragmas["busy_timeout_ms"] == 5000

    tables = set(inspect(test_engine).get_table_names())
    assert tables == {
        "themes",
        "topics",
        "sources",
        "topic_sources",
        "briefings",
        "ai_settings",
        "ai_model_limits",
        "ai_usage_logs",
    }


def test_init_db_migrates_existing_briefings_without_seen_urls_column(tmp_path: Path) -> None:
    db_file = tmp_path / "legacy.db"
    legacy_engine = create_db_engine(f"sqlite:///{db_file}", busy_timeout_ms=5000)
    try:
        with legacy_engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE topics (
                        id INTEGER PRIMARY KEY,
                        name VARCHAR(120) NOT NULL,
                        slug VARCHAR(140) NOT NULL UNIQUE,
                        is_public BOOLEAN NOT NULL DEFAULT 0,
                        created_at DATETIME NOT NULL
                    );
                    """
                )
            )
            conn.execute(
                text(
                    """
                    CREATE TABLE briefings (
                        id INTEGER PRIMARY KEY,
                        topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
                        overview TEXT NOT NULL,
                        cards_json TEXT NOT NULL,
                        reading_time_min INTEGER NOT NULL DEFAULT 2,
                        created_at DATETIME NOT NULL
                    );
                    """
                )
            )

        init_db(legacy_engine)
        init_db(legacy_engine)  # Idempotent on repeated startup

        cols = {col["name"] for col in inspect(legacy_engine).get_columns("briefings")}
        assert "seen_urls_json" in cols
    finally:
        legacy_engine.dispose()


def test_init_db_migrates_existing_sources_without_health_columns(tmp_path: Path) -> None:
    db_file = tmp_path / "legacy_sources.db"
    legacy_engine = create_db_engine(f"sqlite:///{db_file}", busy_timeout_ms=5000)
    try:
        with legacy_engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE sources (
                        id INTEGER PRIMARY KEY,
                        url VARCHAR(2048) NOT NULL UNIQUE,
                        type VARCHAR(32) NOT NULL,
                        title VARCHAR(255),
                        etag VARCHAR(512),
                        last_modified VARCHAR(255),
                        last_fetched_at DATETIME
                    );
                    """
                )
            )

        init_db(legacy_engine)
        init_db(legacy_engine)  # Idempotent on repeated startup

        cols = {col["name"] for col in inspect(legacy_engine).get_columns("sources")}
        assert "last_error" in cols
        assert "last_error_at" in cols
    finally:
        legacy_engine.dispose()


def test_init_db_migrates_legacy_topics_with_theme_columns(tmp_path: Path) -> None:
    db_file = tmp_path / "legacy_topics.db"
    legacy_engine = create_db_engine(f"sqlite:///{db_file}", busy_timeout_ms=5000)
    try:
        with legacy_engine.begin() as conn:
            conn.execute(
                text(
                    """
                    CREATE TABLE topics (
                        id INTEGER PRIMARY KEY,
                        name VARCHAR(120) NOT NULL,
                        slug VARCHAR(140) NOT NULL UNIQUE,
                        is_public BOOLEAN NOT NULL DEFAULT 0,
                        created_at DATETIME NOT NULL
                    );
                    """
                )
            )
            conn.execute(
                text(
                    "INSERT INTO topics (id, name, slug, is_public, created_at) "
                    "VALUES (1, 'Ancien sujet', 'ancien-sujet', 0, '2026-01-01 00:00:00');"
                )
            )

        init_db(legacy_engine)
        init_db(legacy_engine)  # Idempotent on repeated startup

        inspector = inspect(legacy_engine)
        assert "themes" in inspector.get_table_names()
        cols = {col["name"] for col in inspector.get_columns("topics")}
        assert {"theme_id", "position", "max_cards"} <= cols
        index_names = {idx["name"] for idx in inspector.get_indexes("topics")}
        assert "ix_topics_theme_id" in index_names

        with legacy_engine.connect() as conn:
            row = conn.execute(
                text("SELECT theme_id, position, max_cards FROM topics WHERE id = 1;")
            ).one()
        assert tuple(row) == (None, 0, 5)
    finally:
        legacy_engine.dispose()
