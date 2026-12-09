import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.session import get_db
from app.db.models import AuditLog
from app.services.debate_service import DebateService
from app.services.guardrails import FinancialGuardrailService
from app.services.research_service import ResearchService

router = APIRouter(prefix="/research", tags=["research"])


class CreateResearchRunRequest(BaseModel):
    symbol: str = Field(..., min_length=1, max_length=32, description="NSE stock symbol (e.g. INFY, RELIANCE)")


def get_research_service() -> ResearchService:
    return ResearchService()


def get_debate_service() -> DebateService:
    return DebateService()


class GuardrailCheckRequest(BaseModel):
    prompt: str = Field(..., min_length=2, max_length=2000)
    symbol: str | None = Field(default=None, max_length=32)


@router.post("/guardrails/check")
async def check_financial_guardrail(
    payload: GuardrailCheckRequest,
    db: AsyncSession = Depends(get_db),
) -> dict:
    res = FinancialGuardrailService.evaluate_query(payload.prompt, symbol=payload.symbol)
    if not res.allowed:
        db.add(
            AuditLog(
                event_type="financial_guardrail_blocked",
                severity="warning",
                actor="guardrail_service",
                symbol=payload.symbol.strip().upper() if payload.symbol else None,
                message=res.refusal_reason or "Blocked non-educational prompt.",
                details={"category": res.category, "prompt_preview": payload.prompt[:180]},
            )
        )
        await db.commit()
    return res.model_dump(mode="json")


@router.post("/runs")
async def create_research_run(
    payload: CreateResearchRunRequest,
    db: AsyncSession = Depends(get_db),
    service: ResearchService = Depends(get_research_service),
) -> dict:
    sym = payload.symbol.strip().upper()
    if not sym:
        raise HTTPException(status_code=422, detail="Symbol cannot be blank.")
    return await service.run_phase2_research(db, sym)


@router.get("/runs")
async def list_research_runs(
    symbol: str | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    service: ResearchService = Depends(get_research_service),
) -> list[dict]:
    return await service.list_research_runs(db, symbol=symbol)


@router.get("/runs/{run_id}")
async def get_research_run(
    run_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    service: ResearchService = Depends(get_research_service),
) -> dict:
    run = await service.get_research_run(db, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Research run '{run_id}' not found.")
    return run


@router.get("/runs/{run_id}/claims")
async def get_research_claims(
    run_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    service: ResearchService = Depends(get_research_service),
) -> list[dict]:
    run = await service.get_research_run(db, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail=f"Research run '{run_id}' not found.")
    return run["claims"]


@router.get("/runs/{run_id}/evidence")
async def search_run_evidence(
    run_id: uuid.UUID,
    q: str = Query(default="", max_length=200),
    db: AsyncSession = Depends(get_db),
    service: ResearchService = Depends(get_research_service),
) -> list[dict]:
    if not q.strip():
        run = await service.get_research_run(db, run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"Research run '{run_id}' not found.")
        return run["evidence"]
    return await service.search_run_evidence(db, run_id, q.strip())


@router.post("/runs/{run_id}/debate")
async def run_multi_agent_debate(
    run_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    debate_service: DebateService = Depends(get_debate_service),
) -> dict:
    result = await debate_service.run_debate(db, run_id)
    if result is None:
        raise HTTPException(status_code=404, detail=f"Research run '{run_id}' not found.")
    return result.model_dump(mode="json")


@router.get("/runs/{run_id}/agents")
async def get_multi_agent_debate(
    run_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    debate_service: DebateService = Depends(get_debate_service),
) -> dict:
    result = await debate_service.get_debate(db, run_id)
    if result is None:
        raise HTTPException(
            status_code=404,
            detail=f"Multi-agent debate not yet available for run '{run_id}'.",
        )
    return result.model_dump(mode="json")


@router.get("/runs/{run_id}/stream")
async def stream_multi_agent_debate(
    run_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    debate_service: DebateService = Depends(get_debate_service),
) -> StreamingResponse:
    return StreamingResponse(
        debate_service.stream_debate(db, run_id),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
        },
    )

