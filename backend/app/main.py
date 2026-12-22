"""FastAPI entrypoint for the personal briefing backend."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.config import get_settings
from app.database import SessionDep, init_db
from app.routers import briefings, models, themes, topics

settings = get_settings()


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """Initialize SQLite schema (WAL mode) on startup."""
    init_db()
    yield


app = FastAPI(
    title=settings.app_name,
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(topics.router, prefix="/api")
app.include_router(themes.router, prefix="/api")
app.include_router(briefings.router, prefix="/api")
app.include_router(models.router, prefix="/api")


@app.get("/health", tags=["health"])
def healthcheck(session: SessionDep) -> dict[str, object]:
    """Return service health and active SQLite journal settings."""
    journal_mode = session.exec(text("PRAGMA journal_mode;")).scalar()  # type: ignore[call-overload]
    foreign_keys = session.exec(text("PRAGMA foreign_keys;")).scalar()  # type: ignore[call-overload]
    busy_timeout = session.exec(text("PRAGMA busy_timeout;")).scalar()  # type: ignore[call-overload]
    return {
        "status": "ok",
        "env": settings.app_env,
        "sqlite": {
            "journal_mode": str(journal_mode).lower() if journal_mode is not None else None,
            "foreign_keys": int(foreign_keys) if foreign_keys is not None else None,
            "busy_timeout_ms": int(busy_timeout) if busy_timeout is not None else None,
        },
    }
