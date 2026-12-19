"""Shared pytest fixtures using an isolated file-based SQLite DB in WAL mode."""

from collections.abc import Generator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.engine import Engine
from sqlmodel import Session

from app.database import create_db_engine, get_session, init_db
from app.main import app


@pytest.fixture
def test_engine(tmp_path: Path) -> Generator[Engine, None, None]:
    """Create a temporary file-based SQLite engine (WAL requires a real file)."""
    db_file = tmp_path / "test_briefing.db"
    engine = create_db_engine(f"sqlite:///{db_file}", busy_timeout_ms=5000)
    init_db(engine)
    try:
        yield engine
    finally:
        engine.dispose()


@pytest.fixture
def db_session(test_engine: Engine) -> Generator[Session, None, None]:
    """Provide a SQLModel session bound to the temporary test database."""
    with Session(test_engine) as session:
        yield session


@pytest.fixture
def client(test_engine: Engine) -> Generator[TestClient, None, None]:
    """Provide a FastAPI TestClient wired to the isolated temporary database."""

    def _override_get_session() -> Generator[Session, None, None]:
        with Session(test_engine) as session:
            yield session

    app.dependency_overrides[get_session] = _override_get_session
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.clear()
