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
        assert {"theme_id", "position", "max_cards", "editorial_focus", "language"} <= cols
        index_names = {idx["name"] for idx in inspector.get_indexes("topics")}
        assert "ix_topics_theme_id" in index_names

        with legacy_engine.connect() as conn:
            row = conn.execute(
                text(
                    "SELECT theme_id, position, max_cards, editorial_focus, language "
                    "FROM topics WHERE id = 1;"
                )
            ).one()
        assert tuple(row) == (None, 0, 5, None, "fr")
    finally:
        legacy_engine.dispose()


def test_init_db_migrates_topic_source_cache_columns_selectively_and_idempotently(
    tmp_path: Path,
) -> None:
    db_file = tmp_path / "legacy_topic_source_cache.db"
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
            conn.execute(
                text(
                    """
                    CREATE TABLE topic_sources (
                        topic_id INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
                        source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
                        is_private BOOLEAN NOT NULL DEFAULT 0,
                        PRIMARY KEY (topic_id, source_id)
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
            conn.execute(
                text(
                    "INSERT INTO topics (id, name, slug, is_public, created_at) VALUES "
                    "(1, 'Topic A', 'topic-a', 0, '2026-01-01 00:00:00'), "
                    "(2, 'Topic B', 'topic-b', 0, '2026-01-01 00:00:00');"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO sources "
                    "(id, url, type, title, etag, last_modified, last_fetched_at) "
                    "VALUES (1, 'https://example.com/feed.xml', 'rss', 'Feed', '\"v1\"', "
                    "'Mon, 01 Jan 2026 08:00:00 GMT', '2026-01-01 08:00:00');"
                )
            )
            conn.execute(
                text(
                    "INSERT INTO topic_sources (topic_id, source_id, is_private) VALUES "
                    "(1, 1, 0), (2, 1, 0);"
                )
            )
            # Only Topic 1 already has a briefing; Topic 2 is brand-new / cloned.
            conn.execute(
                text(
                    "INSERT INTO briefings "
                    "(id, topic_id, overview, cards_json, reading_time_min, created_at) "
                    "VALUES (1, 1, 'Édition A', '[]', 1, '2026-01-01 08:05:00');"
                )
            )

        init_db(legacy_engine)

        cols = {col["name"] for col in inspect(legacy_engine).get_columns("topic_sources")}
        assert {"etag", "last_modified", "last_fetched_at"} <= cols

        with legacy_engine.connect() as conn:
            row_a = conn.execute(
                text(
                    "SELECT etag, last_modified, last_fetched_at "
                    "FROM topic_sources WHERE topic_id = 1 AND source_id = 1;"
                )
            ).one()
            row_b = conn.execute(
                text(
                    "SELECT etag, last_modified, last_fetched_at "
                    "FROM topic_sources WHERE topic_id = 2 AND source_id = 1;"
                )
            ).one()

        assert tuple(row_a) == ('"v1"', "Mon, 01 Jan 2026 08:00:00 GMT", "2026-01-01 08:00:00")
        assert tuple(row_b) == (None, None, None)

        # Explicitly update Topic 1's etag and re-run init_db: must NOT overwrite on repeated boot
        with legacy_engine.begin() as conn:
            conn.execute(
                text(
                    "UPDATE topic_sources SET etag = '\"v2\"' "
                    "WHERE topic_id = 1 AND source_id = 1;"
                )
            )
        init_db(legacy_engine)

        with legacy_engine.connect() as conn:
            etag_after = conn.execute(
                text("SELECT etag FROM topic_sources WHERE topic_id = 1 AND source_id = 1;")
            ).scalar()
        assert etag_after == '"v2"'
    finally:
        legacy_engine.dispose()


def test_csrf_origin_guard_blocks_cross_site_and_foreign_origin_mutations(
    client: TestClient,
) -> None:
    # 1. Cross-site Fetch Metadata on mutating POST (e.g. HTML form from another tab) -> 403
    blocked_refresh = client.post(
        "/api/topics/1/briefing/refresh",
        headers={
            "Sec-Fetch-Site": "cross-site",
            "Origin": "https://evil.example",
        },
    )
    assert blocked_refresh.status_code == 403

    # 2. Foreign Origin even without Sec-Fetch-Site header -> 403
    blocked_origin = client.post(
        "/api/topics",
        json={"name": "Malicious"},
        headers={"Origin": "https://evil.example"},
    )
    assert blocked_origin.status_code == 403

    # 3. Different local port (same-site but untrusted port) -> 403
    blocked_local_port = client.post(
        "/api/topics",
        json={"name": "Other Local App"},
        headers={
            "Sec-Fetch-Site": "same-site",
            "Origin": "http://localhost:3000",
        },
    )
    assert blocked_local_port.status_code == 403

    # 4. Sandboxed iframe Origin: null -> 403
    blocked_null = client.post(
        "/api/topics",
        json={"name": "Sandboxed"},
        headers={"Origin": "null"},
    )
    assert blocked_null.status_code == 403

    # 5. Same-origin browser request (including behind HTTPS reverse proxy) -> allowed
    same_origin = client.post(
        "/api/topics",
        json={"name": "Sujet légitime"},
        headers={
            "Host": "briefing.my-tailnet.ts.net",
            "X-Forwarded-Proto": "https",
            "Sec-Fetch-Site": "same-origin",
            "Origin": "https://briefing.my-tailnet.ts.net",
        },
    )
    assert same_origin.status_code == 201

    # 6. Configured local dev CORS origin (Vite) -> allowed
    vite_origin = client.post(
        "/api/topics",
        json={"name": "Sujet Vite"},
        headers={
            "Sec-Fetch-Site": "same-site",
            "Origin": "http://localhost:5173",
        },
    )
    assert vite_origin.status_code == 201

    # 7. Safe GET requests remain allowed even when navigated cross-site (e.g. shared link)
    assert client.get("/health", headers={"Sec-Fetch-Site": "cross-site"}).status_code == 200
