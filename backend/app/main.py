"""FastAPI entrypoint for the personal briefing backend."""

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.config import get_settings
from app.database import SessionDep, init_db
from app.routers import briefings, models, themes, topics

settings = get_settings()
_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def _normalize_origin(raw: str) -> str:
    return raw.strip().rstrip("/").lower()


def _is_same_origin(request: Request, origin: str) -> bool:
    host = (request.headers.get("host") or "").strip().lower()
    if not host:
        return False
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    scheme = forwarded_proto if forwarded_proto in {"http", "https"} else request.url.scheme.lower()
    return origin == f"{scheme}://{host}"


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


@app.middleware("http")
async def csrf_origin_guard(
    request: Request,
    call_next: Callable[[Request], Awaitable[Response]],
) -> Response:
    """Reject cross-site browser mutations using Fetch Metadata and Origin checks."""
    if request.method.upper() in _MUTATING_METHODS:
        sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sec_fetch_site == "cross-site":
            return JSONResponse(
                status_code=403,
                content={"detail": "Cross-site mutation blocked"},
            )

        raw_origin = request.headers.get("origin")
        if raw_origin is not None:
            origin = _normalize_origin(raw_origin)
            allowed_origins = {
                _normalize_origin(item) for item in get_settings().cors_origins_list
            }
            if not origin or origin == "null" or (
                origin not in allowed_origins and not _is_same_origin(request, origin)
            ):
                return JSONResponse(
                    status_code=403,
                    content={"detail": "Cross-origin mutation blocked"},
                )

    return await call_next(request)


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
