import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.services.portfolio_service import PortfolioService

router = APIRouter(prefix="/portfolio", tags=["portfolio"])


class ProposeAllocationRequest(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=32)
    side: Literal["BUY", "SELL"] = "BUY"
    allocation_pct: float | None = Field(default=None, gt=0.0, le=100.0)
    quantity: int | None = Field(default=None, gt=0)
    run_id: uuid.UUID | None = None


def get_portfolio_service() -> PortfolioService:
    return PortfolioService()


@router.get("")
async def get_portfolio(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    return await service.get_portfolio_summary(db)


@router.get("/positions")
async def get_portfolio_positions(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> list[dict]:
    summary = await service.get_portfolio_summary(db)
    return summary["positions"]


@router.get("/performance")
async def get_portfolio_performance(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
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


@router.post("/reset")
async def reset_portfolio(
    db: AsyncSession = Depends(get_db),
    service: PortfolioService = Depends(get_portfolio_service),
) -> dict:
    return await service.reset_portfolio(db)

