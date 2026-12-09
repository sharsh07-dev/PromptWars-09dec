import uuid

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.services.research_service import ResearchService

router = APIRouter(prefix="/evidence", tags=["evidence"])


def get_research_service() -> ResearchService:
    """Provide a `ResearchService` instance for evidence inspection."""
    return ResearchService()


@router.get("/{evidence_id}")
async def get_evidence_record(
    evidence_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    service: ResearchService = Depends(get_research_service),
) -> dict:
    """Retrieve full SHA-256 provenance and exact passage excerpt for an evidence UUID."""
    ev = await service.get_evidence_detail(db, evidence_id)
    if ev is None:
        raise HTTPException(status_code=404, detail=f"Evidence '{evidence_id}' not found.")
    return ev

