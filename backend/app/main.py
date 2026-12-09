import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from collections import defaultdict, deque
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text

from app.agents.llm_adapter import ProviderIndependentLLMAdapter
from app.api.v1 import (
    companies_router,
    evidence_router,
    forecasts_router,
    market_router,
    portfolio_router,
    research_router,
    shocks_router,
)
from app.config import get_settings
from app.db.init_db import init_db
from app.db.session import engine

logger = logging.getLogger(__name__)
settings = get_settings()

# Sliding-window per-IP rate limiting (PRD security hardening)
_RATE_BUCKETS: dict[str, deque[float]] = defaultdict(deque)
RATE_LIMIT_WINDOW_SEC = 60.0
RATE_LIMIT_READ_PER_MIN = 180
RATE_LIMIT_WRITE_PER_MIN = 45
MAX_RATE_BUCKETS = 10000


def reset_rate_limiter() -> None:
    """Clear in-memory rate limit buckets (used by isolated security tests)."""
    _RATE_BUCKETS.clear()


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Initialize database tables on startup and dispose the pool on shutdown."""
    await init_db()
    yield
    await engine.dispose()


app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Accept", "Authorization"],
)


@app.middleware("http")
async def security_and_rate_limit_middleware(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    """Enforce per-IP sliding-window rate limits and attach security response headers."""
    path = request.url.path
    if path.startswith("/api/"):
        client_ip = request.client.host if request.client else "unknown"
        is_write = request.method.upper() in {"POST", "PUT", "PATCH", "DELETE"}
        bucket_key = f"{client_ip}:{'w' if is_write else 'r'}"
        limit = RATE_LIMIT_WRITE_PER_MIN if is_write else RATE_LIMIT_READ_PER_MIN
        now = time.monotonic()
        if bucket_key not in _RATE_BUCKETS and len(_RATE_BUCKETS) >= MAX_RATE_BUCKETS:
            stale_keys = [k for k, q in _RATE_BUCKETS.items() if not q or now - q[-1] > RATE_LIMIT_WINDOW_SEC]
            for k in stale_keys:
                _RATE_BUCKETS.pop(k, None)
            while len(_RATE_BUCKETS) >= MAX_RATE_BUCKETS:
                _RATE_BUCKETS.pop(next(iter(_RATE_BUCKETS)))
        dq = _RATE_BUCKETS[bucket_key]
        while dq and now - dq[0] > RATE_LIMIT_WINDOW_SEC:
            dq.popleft()
        if len(dq) >= limit:
            return JSONResponse(
                status_code=429,
                content={"detail": "Rate limit exceeded. Please wait before sending more requests."},
                headers={"Retry-After": str(int(RATE_LIMIT_WINDOW_SEC))},
            )
        dq.append(now)

    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    if path.startswith("/api/"):
        response.headers.setdefault("Cache-Control", "no-store")
    return response


@app.exception_handler(Exception)
async def sanitized_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    """Log unhandled errors internally and return a non-leaking 500 JSON payload."""
    logger.exception("Unhandled error on %s %s: %s", request.method, request.url.path, type(exc).__name__)
    return JSONResponse(status_code=500, content={"detail": "Internal server error."})


app.include_router(companies_router, prefix=settings.api_prefix)
app.include_router(market_router, prefix=settings.api_prefix)
app.include_router(research_router, prefix=settings.api_prefix)
app.include_router(evidence_router, prefix=settings.api_prefix)
app.include_router(forecasts_router, prefix=settings.api_prefix)
app.include_router(portfolio_router, prefix=settings.api_prefix)
app.include_router(shocks_router, prefix=settings.api_prefix)


@app.get("/health")
async def health_check() -> dict:
    """Verify database connectivity and report active market and LLM providers."""
    db_ok = False
    try:
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False

    return {
        "status": "ok" if db_ok else "degraded",
        "phase": "live",
        "database": "connected" if db_ok else "error",
        "provider": "NSE_MCP",
        "llm_providers": ProviderIndependentLLMAdapter(settings).provider_chain(),
    }
