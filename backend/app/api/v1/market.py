from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.providers.base import HistoricalSeries, IndexQuote, MarketQuote
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.market_service import MarketService

router = APIRouter(prefix="/market", tags=["market"])


def get_market_service() -> MarketService:
    """Provide a `MarketService` instance backed by `NSEMarketDataProvider`."""
    return MarketService(provider=NSEMarketDataProvider())


@router.get("/quote/{symbol}", response_model=MarketQuote)
async def get_market_quote(
    symbol: str,
    db: AsyncSession = Depends(get_db),
    service: MarketService = Depends(get_market_service),
) -> MarketQuote:
    """Return latest NSE quote and explicit staleness status for `symbol`."""
    quote = await service.get_quote(db, symbol)
    if quote.data_status == "unavailable":
        err_msg = quote.error_message or f"Quote unavailable for {symbol.upper()}"
        status_code = 404 if "no quote returned for symbol" in err_msg.lower() else 503
        raise HTTPException(status_code=status_code, detail=err_msg)
    return quote


@router.get("/history/{symbol}", response_model=HistoricalSeries)
async def get_market_history(
    symbol: str,
    months: int = Query(default=6, ge=1, le=24),
    db: AsyncSession = Depends(get_db),
    service: MarketService = Depends(get_market_service),
) -> HistoricalSeries:
    """Return historical daily OHLCV candles for `symbol` over `months`."""
    history = await service.get_history(db, symbol, months=months)
    if history.data_status == "unavailable":
        raise HTTPException(
            status_code=404,
            detail=history.error_message or f"Historical data unavailable for {symbol.upper()}",
        )
    return history


@router.get("/indices", response_model=list[IndexQuote])
async def get_market_indices(
    service: MarketService = Depends(get_market_service),
) -> list[IndexQuote]:
    """List broad NSE benchmark indices with latest index values."""
    return await service.get_indices()


@router.get("/overview")
async def get_market_overview(
    service: MarketService = Depends(get_market_service),
) -> dict:
    """Return NSE index snapshots, market breadth, and top gainers/losers."""
    return await service.get_market_overview()

