"""Synchronous SQLite engine configured with WAL mode and short sessions."""

from collections.abc import Generator
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends
from sqlalchemy import event, text
from sqlalchemy.engine import Engine
from sqlmodel import Session, SQLModel, create_engine

from app.config import get_settings


def _ensure_sqlite_parent_dir(database_url: str) -> None:
    """Create parent directory for file-based SQLite URLs if missing."""
    prefix = "sqlite:///"
    if not database_url.startswith(prefix):
        return
    raw_path = database_url[len(prefix) :].split("?", 1)[0]
    if not raw_path or raw_path == ":memory:":
        return
    Path(raw_path).parent.mkdir(parents=True, exist_ok=True)


def create_db_engine(database_url: str, busy_timeout_ms: int = 5000) -> Engine:
    """Create a SQLAlchemy/SQLModel engine with SQLite WAL PRAGMAs enabled."""
    _ensure_sqlite_parent_dir(database_url)
    is_sqlite = database_url.startswith("sqlite")
    connect_args: dict[str, Any] = {"check_same_thread": False} if is_sqlite else {}
    engine = create_engine(database_url, echo=False, connect_args=connect_args)

    if is_sqlite:

        @event.listens_for(engine, "connect")
        def _set_sqlite_pragmas(dbapi_connection: Any, _connection_record: Any) -> None:
            cursor = dbapi_connection.cursor()
            try:
                cursor.execute("PRAGMA journal_mode = WAL;")
                cursor.execute("PRAGMA synchronous = NORMAL;")
                cursor.execute(f"PRAGMA busy_timeout = {int(busy_timeout_ms)};")
                cursor.execute("PRAGMA foreign_keys = ON;")
            finally:
                cursor.close()

    return engine


_settings = get_settings()
engine: Engine = create_db_engine(
    _settings.database_url,
    busy_timeout_ms=_settings.sqlite_busy_timeout_ms,
)


def _ensure_sqlite_columns(
    target_engine: Engine,
    table_name: str,
    columns_ddl: dict[str, str],
) -> set[str]:
    """Idempotently add missing columns on pre-existing SQLite databases.

    Returns the set of column names that were newly added.
    """
    if target_engine.dialect.name != "sqlite":
        return set()
    added: set[str] = set()
    with target_engine.begin() as connection:
        existing = {
            row[1]
            for row in connection.execute(text(f"PRAGMA table_info({table_name});")).fetchall()
        }
        for column_name, column_type in columns_ddl.items():
            if column_name not in existing:
                connection.execute(
                    text(f"ALTER TABLE {table_name} ADD COLUMN {column_name} {column_type};")
                )
                added.add(column_name)
    return added


def _backfill_topic_source_cache(target_engine: Engine) -> None:
    """One-shot selective backfill of legacy Source cache columns onto TopicSource.

    Copies ``etag``, ``last_modified``, and ``last_fetched_at`` only for topics that
    already have at least one persisted briefing so newly cloned or never-refreshed
    topics start with a clean NULL cache state.
    """
    if target_engine.dialect.name != "sqlite":
        return
    with target_engine.begin() as connection:
        source_cols = {
            row[1]
            for row in connection.execute(text("PRAGMA table_info(sources);")).fetchall()
        }
        if not {"etag", "last_modified", "last_fetched_at"} <= source_cols:
            return
        connection.execute(
            text(
                """
                UPDATE topic_sources
                SET
                    etag = (SELECT s.etag FROM sources s WHERE s.id = topic_sources.source_id),
                    last_modified = (
                        SELECT s.last_modified FROM sources s WHERE s.id = topic_sources.source_id
                    ),
                    last_fetched_at = (
                        SELECT s.last_fetched_at FROM sources s WHERE s.id = topic_sources.source_id
                    )
                WHERE EXISTS (
                    SELECT 1 FROM briefings b WHERE b.topic_id = topic_sources.topic_id
                );
                """
            )
        )


def _ensure_sqlite_index(
    target_engine: Engine,
    index_name: str,
    table_name: str,
    column_name: str,
) -> None:
    """Idempotently create a single-column index on pre-existing SQLite databases."""
    if target_engine.dialect.name != "sqlite":
        return
    with target_engine.begin() as connection:
        connection.execute(
            text(f"CREATE INDEX IF NOT EXISTS {index_name} ON {table_name} ({column_name});")
        )


def init_db(target_engine: Engine | None = None) -> None:
    """Create all database tables if they do not exist yet."""
    # Ensure ORM models are registered on SQLModel.metadata before create_all.
    import app.models  # noqa: F401

    resolved_engine = target_engine or engine
    SQLModel.metadata.create_all(resolved_engine)
    _ensure_sqlite_columns(resolved_engine, "briefings", {"seen_urls_json": "TEXT"})
    _ensure_sqlite_columns(
        resolved_engine,
        "sources",
        {"last_error": "TEXT", "last_error_at": "DATETIME"},
    )
    _ensure_sqlite_columns(
        resolved_engine,
        "topics",
        {
            "theme_id": "INTEGER REFERENCES themes(id) ON DELETE SET NULL",
            "position": "INTEGER NOT NULL DEFAULT 0",
            "max_cards": "INTEGER NOT NULL DEFAULT 5",
            "editorial_focus": "VARCHAR(300)",
            "language": "VARCHAR(8) NOT NULL DEFAULT 'fr'",
        },
    )
    _ensure_sqlite_index(resolved_engine, "ix_topics_theme_id", "topics", "theme_id")
    added_topic_source_cols = _ensure_sqlite_columns(
        resolved_engine,
        "topic_sources",
        {
            "etag": "VARCHAR(512)",
            "last_modified": "VARCHAR(255)",
            "last_fetched_at": "DATETIME",
        },
    )
    if added_topic_source_cols:
        _backfill_topic_source_cache(resolved_engine)


def get_engine() -> Engine:
    """Return the configured SQLAlchemy/SQLModel engine."""
    return engine


EngineDep = Annotated[Engine, Depends(get_engine)]


def get_session(db_engine: EngineDep) -> Generator[Session, None, None]:
    """Yield a short-lived synchronous database session."""
    with Session(db_engine) as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]


def get_sqlite_pragmas(target_engine: Engine | None = None) -> dict[str, Any]:
    """Inspect active SQLite journal_mode and foreign_keys settings."""
    with (target_engine or engine).connect() as connection:
        journal_mode = connection.execute(text("PRAGMA journal_mode;")).scalar()
        foreign_keys = connection.execute(text("PRAGMA foreign_keys;")).scalar()
        busy_timeout = connection.execute(text("PRAGMA busy_timeout;")).scalar()
    return {
        "journal_mode": str(journal_mode).lower() if journal_mode is not None else None,
        "foreign_keys": int(foreign_keys) if foreign_keys is not None else None,
        "busy_timeout_ms": int(busy_timeout) if busy_timeout is not None else None,
    }
