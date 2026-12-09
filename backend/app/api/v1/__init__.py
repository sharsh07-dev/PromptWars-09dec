from app.api.v1.companies import router as companies_router
from app.api.v1.evidence import router as evidence_router
from app.api.v1.forecasts import router as forecasts_router
from app.api.v1.market import router as market_router
from app.api.v1.portfolio import router as portfolio_router
from app.api.v1.research import router as research_router
from app.api.v1.shocks import router as shocks_router

__all__ = [
    "companies_router",
    "evidence_router",
    "forecasts_router",
    "market_router",
    "portfolio_router",
    "research_router",
    "shocks_router",
]
