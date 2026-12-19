"""Tests for /health endpoint and SQLite WAL schema initialization."""

from fastapi.testclient import TestClient
from sqlalchemy import inspect
from sqlalchemy.engine import Engine

from app.database import get_sqlite_pragmas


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


def test_database_initializes_exactly_four_tables(test_engine: Engine) -> None:
    pragmas = get_sqlite_pragmas(test_engine)
    assert pragmas["journal_mode"] == "wal"
    assert pragmas["foreign_keys"] == 1
    assert pragmas["busy_timeout_ms"] == 5000

    tables = set(inspect(test_engine).get_table_names())
    assert tables == {"topics", "sources", "topic_sources", "briefings"}
