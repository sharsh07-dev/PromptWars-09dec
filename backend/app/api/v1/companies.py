from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.providers.base import CompanySearchResult
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.market_service import MarketService

router = APIRouter(prefix="/companies", tags=["companies"])


def get_market_service() -> MarketService:
    """Provide a `MarketService` instance for company lookup endpoints."""
    return MarketService(provider=NSEMarketDataProvider())


@router.get("/search", response_model=list[CompanySearchResult])
async def search_companies(
    q: str = Query(..., min_length=1, max_length=80, description="Company name or NSE symbol"),
    db: AsyncSession = Depends(get_db),
    service: MarketService = Depends(get_market_service),
) -> list[CompanySearchResult]:
    """Search NSE listed companies dynamically by symbol or company name."""
    return await service.search_companies(db, q)


@router.get("/{symbol}")
async def get_company(
    symbol: str,
    db: AsyncSession = Depends(get_db),
    service: MarketService = Depends(get_market_service),
) -> dict:
    """Return company profile, live quote, and corporate actions for `symbol`."""
    detail = await service.get_company_detail(db, symbol)
    if detail is None:
        raise HTTPException(
            status_code=404,
            detail=f"Company symbol '{symbol.upper()}' could not be resolved from NSE MCP.",
        )
    return detail

