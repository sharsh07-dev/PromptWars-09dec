import uuid
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.services.shock_service import MarketShockService, ShockType

router = APIRouter(prefix="/shocks", tags=["market-shocks"])


class RunShockRequest(BaseModel):
    """Market Shock Arena test scenario submission."""

    symbol: str = Field(..., min_length=1, max_length=32)
    shock_type: ShockType
    title: str = Field(..., min_length=3, max_length=300)
    input_text: str = Field(..., min_length=5, max_length=20000)
    source_url: str | None = None


def get_shock_service() -> MarketShockService:
    """Provide a `MarketShockService` instance for dependency injection."""
    return MarketShockService()


@router.post("/run")
async def run_market_shock(
    payload: RunShockRequest,
    db: AsyncSession = Depends(get_db),
    service: MarketShockService = Depends(get_shock_service),
) -> dict:
    """Run primary verification, injection sanitization, and agent reassessment for a shock."""
    return await service.run_shock(
        db,
        symbol=payload.symbol,
        shock_type=payload.shock_type,
        title=payload.title,
        input_text=payload.input_text,
        source_url=payload.source_url,
    )


@router.post("/upload-pdf")
async def upload_shock_pdf(
    symbol: str = Form(...),
    shock_type: Literal["real_shock", "fake_shock", "poisoned_document"] = Form("poisoned_document"),
    title: str = Form("Uploaded PDF Shock Scenario"),
    input_text: str = Form(""),
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    service: MarketShockService = Depends(get_shock_service),
) -> dict:
    """Stream-validate an uploaded PDF (<=8 MB) and run Market Shock evaluation."""
    max_bytes = 8 * 1024 * 1024
    chunks: list[bytes] = []
    total = 0
    while True:
        chunk = await file.read(65536)
        if not chunk:
            break
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(status_code=413, detail="PDF file exceeds 8 MB limit.")
        chunks.append(chunk)
    pdf_bytes = b"".join(chunks)
    if not pdf_bytes.startswith(b"%PDF-"):
        raise HTTPException(status_code=415, detail="Uploaded file is not a valid PDF document.")
    return await service.run_shock(
        db,
        symbol=symbol,
        shock_type=shock_type,
        title=title,
        input_text=input_text,
        pdf_bytes=pdf_bytes,
    )


@router.get("")
async def list_market_shocks(
    db: AsyncSession = Depends(get_db),
    service: MarketShockService = Depends(get_shock_service),
) -> list[dict]:
    """List recent persisted Market Shock scenarios and verdicts."""
    return await service.list_shocks(db)


@router.get("/audit-logs/recent")
async def list_recent_audit_logs(
    db: AsyncSession = Depends(get_db),
    service: MarketShockService = Depends(get_shock_service),
) -> list[dict]:
    """Return recent security, guardrail, forecast, and shock audit logs."""
    return await service.list_audit_logs(db)


@router.get("/{shock_id}")
async def get_market_shock(
    shock_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    service: MarketShockService = Depends(get_shock_service),
) -> dict:
    """Fetch full audit details for a single evaluated Market Shock run."""
    res = await service.get_shock(db, shock_id)
    if res is None:
        raise HTTPException(status_code=404, detail=f"Shock '{shock_id}' not found.")
    return res


@router.get("/{shock_id}/audit")
async def get_market_shock_audit(
    shock_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    service: MarketShockService = Depends(get_shock_service),
) -> dict:
    """Return the immutable security and corroboration audit report for a shock."""
    res = await service.get_shock(db, shock_id)
    if res is None:
        raise HTTPException(status_code=404, detail=f"Shock '{shock_id}' not found.")
    return dict(res["audit_report"])

