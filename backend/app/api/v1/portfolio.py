import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.services.portfolio_service import PortfolioService

router = APIRouter(prefix="/portfolio", tags=["portfolio"])


class ProposeAllocationRequest(BaseModel):
    """Virtual buy or sell allocation proposal validated against risk limits."""

    symbol: str = Field(..., min_length=1, max_length=32)
    side: Literal["BUY", "SELL"] = "BUY"
    allocation_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    quantity: int | None = Field(default=None, gt=0)
    run_id: uuid.UUID | None = None


class StressTestRequest(BaseModel):
    """Shock drop scenario parameters for portfolio stress testing."""

    market_drop_pct: float = Field(default=10.0, gt=0.0, le=60.0)
    sector_filter: str | None = Field(default=None, max_length=120)


def get_portfolio_service() -> PortfolioService:
    """Provide a `PortfolioService` instance for dependency injection."""
    return PortfolioService()


@router.get("")
async def get_portfolio(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    """Return cash balance, holdings, sector weights, drawdown, and active risk rules."""
    return await service.get_portfolio_summary(db)


@router.get("/positions")
async def get_portfolio_positions(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> list[dict]:
    """List current paper portfolio positions with mark-to-market valuations."""
    summary = await service.get_portfolio_summary(db)
    return list(summary["positions"])


@router.get("/performance")
async def get_portfolio_performance(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    """Return portfolio equity, PnL, drawdown, and NIFTY 50 benchmark comparison."""
    summary = await service.get_portfolio_summary(db)
    return {
        "initial_capital": summary["initial_capital"],
        "total_equity": summary["total_equity"],
        "cash_balance": summary["cash_balance"],
        "invested_value": summary["invested_value"],
        "total_pnl": summary["total_pnl"],
        "total_pnl_pct": summary["total_pnl_pct"],
        "drawdown_pct": summary["drawdown_pct"],
        "benchmark": summary["benchmark"],
        "benchmark_return_pct": summary["benchmark_return_pct"],
        "sector_exposure": summary["sector_exposure"],
    }


@router.post("/allocations")
async def propose_allocation(
    payload: ProposeAllocationRequest,
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    """Validate and execute a paper BUY/SELL trade subject to deterministic risk limits."""
    if payload.allocation_pct is None and payload.quantity is None:
        raise HTTPException(
            status_code=422,
            detail="Provide either allocation_pct or quantity for the virtual order.",
        )
    return await service.propose_allocation(
        db,
        symbol=payload.symbol,
        side=payload.side,
        allocation_pct=payload.allocation_pct,
        quantity=payload.quantity,
        run_id=payload.run_id,
    )


@router.post("/stress-test")
async def stress_test_portfolio(
    payload: StressTestRequest,
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    """Simulate a sudden broad or sector-specific drawdown on current holdings."""
    return await service.simulate_stress_test(
        db,
        market_drop_pct=payload.market_drop_pct,
        sector_filter=payload.sector_filter,
    )


@router.post("/reset")
async def reset_portfolio(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    """Reset the simulated paper portfolio back to starting virtual capital."""
    return await service.reset_portfolio(db)

