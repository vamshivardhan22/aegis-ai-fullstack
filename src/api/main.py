"""FastAPI application entry point."""

from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from src.api.routers import admin, agents, approval, auth, chat, datasets, lineage, models, observability, pipelines
from src.api.routers.health import router as health_router
from src.config import get_settings
from src.core.exceptions import ValidationError
from src.core.logging import configure_logging
from src.core.rate_limit import RateLimitMiddleware
from src.database.base import Base
from src.database.session import async_engine

settings = get_settings()
logger = configure_logging(settings.AEGIS_DEBUG)
ROOT_DIR = Path(__file__).resolve().parents[2]
FRONTEND_DIST = ROOT_DIR / "aegis-frontend" / "dist"
FRONTEND_INDEX = FRONTEND_DIST / "index.html"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Manage application startup and shutdown."""

    logger.info("aegis_startup", env=settings.AEGIS_ENV)
    if settings.is_sqlite:
        async with async_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
    try:
        yield
    finally:
        logger.info("aegis_shutdown")
        await async_engine.dispose()


app = FastAPI(title="Aegis AI", version="2.0.0-m5", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=settings.AEGIS_CORS_ORIGIN_REGEX,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_middleware(RateLimitMiddleware, requests_per_minute=240)

API_ROUTERS = [
    (auth.router, "/auth", ["auth"]),
    (agents.router, "/agents", ["agents"]),
    (approval.router, "/approvals", ["approvals"]),
    (chat.router, "/chat", ["chat"]),
    (admin.router, "/admin", ["admin"]),
    (lineage.router, "/lineage", ["lineage"]),
    (datasets.router, "/datasets", ["datasets"]),
    (pipelines.router, "/pipelines", ["pipelines"]),
    (models.router, "/models", ["models"]),
    (observability.router, "/observability", ["observability"]),
]

app.include_router(health_router)
app.include_router(health_router, prefix="/api")
for router_obj, prefix, tags in API_ROUTERS:
    app.include_router(router_obj, prefix=prefix, tags=tags)
    app.include_router(router_obj, prefix=f"/api{prefix}", tags=tags)

if (FRONTEND_DIST / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="frontend-assets")


@app.middleware("http")
async def serve_spa_for_browser_routes(request: Request, call_next):
    """Serve the built React SPA for browser HTML navigations while keeping API routes untouched."""

    if request.method == "GET" and FRONTEND_INDEX.is_file():
        path = request.url.path
        accept = request.headers.get("accept", "")
        is_api_or_docs = path.startswith(("/api/", "/docs", "/redoc", "/openapi.json", "/assets/", "/health"))
        if not is_api_or_docs and "text/html" in accept:
            return FileResponse(FRONTEND_INDEX)
    return await call_next(request)


@app.exception_handler(ValidationError)
async def validation_error_handler(request, exc: ValidationError) -> JSONResponse:
    """Return consistent JSON for validation and authorization failures."""

    del request
    status_code = int(exc.details.get("status_code", exc.status_code))
    code = "UNAUTHORIZED" if status_code == 401 else "FORBIDDEN" if status_code == 403 else exc.code
    return JSONResponse(status_code=status_code, content={"detail": exc.message, "code": code})


@app.exception_handler(HTTPException)
async def http_exception_handler(request, exc: HTTPException) -> JSONResponse:
    """Normalize auth HTTP errors while preserving other error details."""

    del request
    if exc.status_code in {401, 403}:
        code = "UNAUTHORIZED" if exc.status_code == 401 else "FORBIDDEN"
        detail = exc.detail
        if isinstance(detail, dict):
            message = str(detail.get("detail", detail.get("message", code)))
            code = str(detail.get("code", code))
        else:
            message = str(detail)
        return JSONResponse(status_code=exc.status_code, content={"detail": message, "code": code})
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.get("/")
async def root() -> dict[str, str]:
    """Return basic application metadata."""

    return {"name": "Aegis AI", "version": "2.0.0-m5", "milestone": "M5: Production Hardening"}
