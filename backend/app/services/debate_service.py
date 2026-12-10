import json
import uuid
from collections.abc import AsyncGenerator
from typing import Any, cast

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.research_agents import AnalystRole, MultiAgentResearcher
from app.agents.schemas import (
    AgentReport,
    DebateGateSummary,
    EvidenceBrief,
    JudgeDecision,
    MultiAgentDebateResult,
)
from app.agents.workflow import ResearchState, create_research_debate_graph, state_to_debate_result
from app.db.models import AgentArgument, AuditLog, Company, Forecast, ResearchRun
from app.services.forecast_service import ForecastService
from app.services.research_service import ResearchService


def _coerce_analyst_role(agent_name: str) -> AnalystRole:
    """Validate and narrow persisted agent names to an explicit `AnalystRole` literal."""
    if agent_name == "bull_researcher":
        return "bull_researcher"
    if agent_name == "bear_researcher":
        return "bear_researcher"
    if agent_name == "quant_researcher":
        return "quant_researcher"
    raise ValueError(f"Unsupported analyst role '{agent_name}'")


class DebateService:
    """Orchestrates Phase 3 LangGraph multi-agent debate and persists outputs to PostgreSQL."""

    def __init__(self, researcher: MultiAgentResearcher | None = None) -> None:
        self.researcher = researcher or MultiAgentResearcher()
        self.research_service = ResearchService()
        self.forecast_service = ForecastService()

    async def _load_brief(self, db: AsyncSession, run_id: uuid.UUID) -> tuple[ResearchRun, EvidenceBrief] | None:
        res = await db.execute(select(ResearchRun).where(ResearchRun.id == run_id))
        run = res.scalar_one_or_none()
        if run is None:
            return None

        run_dict = await self.research_service.get_research_run(db, run_id)
        if run_dict is None:
            return None

        comp_name = (run_dict.get("fundamentals") or {}).get("company_name")
        if not comp_name and run.company_id:
            comp_res = await db.execute(select(Company).where(Company.id == run.company_id))
            comp = comp_res.scalar_one_or_none()
            comp_name = comp.name if comp else None

        brief = EvidenceBrief(
            run_id=str(run.id),
            symbol=run.symbol,
            company_name=comp_name or run.symbol,
            market_summary=run_dict.get("market_summary") or {},
            fundamentals=run_dict.get("fundamentals") or {},
            filings_summary=run_dict.get("filings_summary") or {},
            news_sentiment=run_dict.get("news_sentiment") or {},
            verified_claims=[c for c in (run_dict.get("claims") or []) if c.get("verification_status") == "VERIFIED"],
            evidence_records=run_dict.get("evidence") or [],
        )
        return run, brief

    async def _persist_debate(
        self, db: AsyncSession, run: ResearchRun, result: MultiAgentDebateResult
    ) -> None:
        # Clear any prior agent arguments for idempotent re-runs on the same research run
        await db.execute(delete(AgentArgument).where(AgentArgument.run_id == run.id))

        for rep in (result.bull, result.bear, result.quant):
            db.add(
                AgentArgument(
                    run_id=run.id,
                    symbol=run.symbol,
                    agent_name=rep.agent,
                    role=rep.role,
                    summary=rep.summary,
                    arguments_json=[a.model_dump(mode="json") for a in rep.arguments],
                    risks_acknowledged=rep.risks_acknowledged,
                    unresolved_questions=rep.unresolved_questions,
                    assumptions=rep.assumptions,
                    model_info=rep.model_info,
                    execution_ms=rep.execution_ms,
                )
            )

        db.add(
            AgentArgument(
                run_id=run.id,
                symbol=run.symbol,
                agent_name=result.judge.agent,
                role="Chief Research Officer / Consensus Judge",
                summary=result.judge.final_thesis,
                arguments_json=[
                    {"claim": s, "evidence_ids": result.judge.evidence_ids}
                    for s in result.judge.strongest_arguments
                ],
                risks_acknowledged=result.judge.rejected_claims,
                unresolved_questions=result.judge.unresolved_uncertainties,
                assumptions=result.judge.areas_of_agreement,
                model_info=result.judge.model_info,
                execution_ms=result.judge.execution_ms,
            )
        )

        run.judge_decision_json = {
            "judge": result.judge.model_dump(mode="json"),
            "gate_summary": result.gate_summary.model_dump(mode="json"),
        }
        run.debate_status = "completed"
        run.phase = "phase_3"

        db.add(
            AuditLog(
                event_type="phase3_multi_agent_debate_completed",
                severity="info",
                actor="debate_service",
                symbol=run.symbol,
                message=(
                    f"Phase 3 debate completed for {run.symbol}: Judge verdict {result.judge.direction}; "
                    f"{result.gate_summary.verified_claims}/{result.gate_summary.total_agent_claims} agent claims verified."
                ),
                details=result.gate_summary.model_dump(mode="json"),
            )
        )
        await db.commit()

    async def run_debate(self, db: AsyncSession, run_id: uuid.UUID) -> MultiAgentDebateResult | None:
        """Run Bull, Bear, Quant, and Judge agents in LangGraph and persist the consensus debate."""
        loaded = await self._load_brief(db, run_id)
        if loaded is None:
            return None
        run, brief = loaded

        graph = create_research_debate_graph(self.researcher)
        final_state = await graph.ainvoke(
            {
                "run_id": str(run.id),
                "symbol": run.symbol,
                "brief": brief,
            }
        )
        result = state_to_debate_result(final_state)
        await self._persist_debate(db, run, result)
        result.forecast = await self._ensure_forecast_committed(db, run, result)
        return result

    async def _ensure_forecast_committed(
        self, db: AsyncSession, run: ResearchRun, result: MultiAgentDebateResult
    ) -> dict[str, Any]:
        existing = await db.execute(
            select(Forecast).where(Forecast.run_id == run.id).order_by(Forecast.created_at.desc()).limit(1)
        )
        row = existing.scalar_one_or_none()
        if row is not None:
            return self.forecast_service._serialize_forecast(row)
        return await self.forecast_service.commit_forecast(
            db,
            symbol=run.symbol,
            run_id=run.id,
            supporting_evidence=result.judge.evidence_ids,
        )

    async def stream_debate(self, db: AsyncSession, run_id: uuid.UUID) -> AsyncGenerator[str, None]:
        """Stream LangGraph node progress and final debate payload over SSE."""
        loaded = await self._load_brief(db, run_id)
        if loaded is None:
            yield f"event: error\ndata: {json.dumps({'detail': 'Research run not found'})}\n\n"
            return
        run, brief = loaded

        yield f"event: status\ndata: {json.dumps({'stage': 'started', 'symbol': run.symbol, 'run_id': str(run.id)})}\n\n"

        graph = create_research_debate_graph(self.researcher)
        accumulated: ResearchState = {
            "run_id": str(run.id),
            "symbol": run.symbol,
            "brief": brief,
        }

        async for chunk in graph.astream(
            {"run_id": str(run.id), "symbol": run.symbol, "brief": brief},
            stream_mode="updates",
        ):
            for node_name, delta in chunk.items():
                accumulated.update(cast(ResearchState, delta))
                payload: dict[str, Any] = {"node": node_name, "symbol": run.symbol}
                if node_name in {"bull_node", "bear_node", "quant_node"}:
                    key = {
                        "bull_node": "bull_analysis",
                        "bear_node": "bear_analysis",
                        "quant_node": "quant_analysis",
                    }[node_name]
                    rep: AgentReport = delta[key]
                    payload["agent"] = rep.agent
                    payload["summary"] = rep.summary
                    payload["execution_ms"] = rep.execution_ms
                elif node_name == "judge_node":
                    judge: JudgeDecision = delta["judge_decision"]
                    payload["direction"] = judge.direction
                    payload["disagreements"] = len(judge.key_disagreements)
                elif node_name == "claim_validation_gate":
                    gate: DebateGateSummary = delta["gate_summary"]
                    payload["gate_summary"] = gate.model_dump(mode="json")

                yield f"event: node\ndata: {json.dumps(payload)}\n\n"

        result = state_to_debate_result(accumulated)
        await self._persist_debate(db, run, result)
        result.forecast = await self._ensure_forecast_committed(db, run, result)
        yield f"event: node\ndata: {json.dumps({'node': 'forecast_commit', 'symbol': run.symbol, 'headline': result.forecast.get('headline')})}\n\n"
        yield f"event: completed\ndata: {result.model_dump_json()}\n\n"

    async def get_debate(self, db: AsyncSession, run_id: uuid.UUID) -> MultiAgentDebateResult | None:
        """Reconstruct a persisted multi-agent debate report from PostgreSQL."""
        res = await db.execute(select(ResearchRun).where(ResearchRun.id == run_id))
        run = res.scalar_one_or_none()
        if run is None or not run.judge_decision_json:
            return None

        args_res = await db.execute(select(AgentArgument).where(AgentArgument.run_id == run_id))
        by_name = {a.agent_name: a for a in args_res.scalars().all()}
        if not {"bull_researcher", "bear_researcher", "quant_researcher"}.issubset(by_name.keys()):
            return None

        def _to_report(row: AgentArgument) -> AgentReport:
            return AgentReport(
                agent=_coerce_analyst_role(row.agent_name),
                role=row.role,
                summary=row.summary,
                arguments=row.arguments_json,
                risks_acknowledged=row.risks_acknowledged,
                unresolved_questions=row.unresolved_questions,
                assumptions=row.assumptions,
                model_info=row.model_info,
                execution_ms=row.execution_ms or 0,
            )

        f_res = await db.execute(
            select(Forecast).where(Forecast.run_id == run_id).order_by(Forecast.created_at.desc()).limit(1)
        )
        f_row = f_res.scalar_one_or_none()

        jd = run.judge_decision_json
        return MultiAgentDebateResult(
            run_id=str(run.id),
            symbol=run.symbol,
            debate_status=run.debate_status or "completed",
            bull=_to_report(by_name["bull_researcher"]),
            bear=_to_report(by_name["bear_researcher"]),
            quant=_to_report(by_name["quant_researcher"]),
            judge=JudgeDecision.model_validate(jd["judge"]),
            gate_summary=DebateGateSummary.model_validate(jd["gate_summary"]),
            forecast=self.forecast_service._serialize_forecast(f_row) if f_row else None,
        )
