import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.services.forecast_service import ForecastService

router = APIRouter(prefix="/forecasts", tags=["forecasts"])


class CommitForecastRequest(BaseModel):
    """Request payload to commit a calibrated walk-forward forecast."""

    symbol: str = Field(..., min_length=1, max_length=32)
    run_id: uuid.UUID | None = None
    supporting_evidence: list[str] = Field(default_factory=list)


def get_forecast_service() -> ForecastService:
    """Provide a `ForecastService` instance for dependency injection."""
    return ForecastService()


@router.post("/commit")
async def commit_forecast(
    payload: CommitForecastRequest,
    db: AsyncSession = Depends(get_db),
    service: ForecastService = Depends(get_forecast_service),
) -> dict:
    """Compute and persist an immutable outperformance probability forecast."""
    return await service.commit_forecast(
        db,
        symbol=payload.symbol,
        run_id=payload.run_id,
        supporting_evidence=payload.supporting_evidence,
    )


@router.get("")
async def list_forecasts(
    symbol: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    service: ForecastService = Depends(get_forecast_service),
) -> list[dict]:
    """List persisted probabilistic forecasts optionally filtered by symbol."""
    return await service.list_forecasts(db, symbol=symbol)


@router.get("/performance")
async def get_forecast_performance(
    db: AsyncSession = Depends(get_db),
    service: ForecastService = Depends(get_forecast_service),
) -> dict:
    """Return aggregate Brier score, hit rate, and matured forecast evaluation stats."""
    return await service.get_performance(db)


@router.post("/evaluate")
async def evaluate_forecasts(
    db: AsyncSession = Depends(get_db),
    service: ForecastService = Depends(get_forecast_service),
) -> dict:
    """Evaluate matured pending forecasts against realized NIFTY 50 returns."""
    return await service.evaluate_matured_forecasts(db)


@router.get("/{forecast_id}")
async def get_forecast_by_id(
    forecast_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    service: ForecastService = Depends(get_forecast_service),
) -> dict:
    """Retrieve a single persisted forecast record by UUID."""
    res = await service.get_forecast(db, forecast_id)
    if res is None:
        raise HTTPException(status_code=404, detail=f"Forecast '{forecast_id}' not found.")
    return res

