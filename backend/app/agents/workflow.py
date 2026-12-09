from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph

from app.agents.research_agents import MultiAgentResearcher
from app.agents.schemas import (
    AgentReport,
    DebateGateSummary,
    EvidenceBrief,
    JudgeDecision,
    MultiAgentDebateResult,
)
from app.services.evidence_engine import ClaimCandidate, ClaimValidator, EvidenceRecordDTO


class ResearchState(TypedDict, total=False):
    run_id: str
    symbol: str
    brief: EvidenceBrief
    evidence_by_code: dict[str, EvidenceRecordDTO]
    bull_analysis: AgentReport
    bear_analysis: AgentReport
    quant_analysis: AgentReport
    judge_decision: JudgeDecision
    gate_summary: DebateGateSummary


def build_evidence_dto_map(evidence_records: list[dict[str, Any]]) -> dict[str, EvidenceRecordDTO]:
    mapping: dict[str, EvidenceRecordDTO] = {}
    for ev in evidence_records:
        code = ev.get("evidence_code")
        if not code:
            continue
        mapping[code] = EvidenceRecordDTO(
            evidence_code=code,
            document_id=ev.get("document_id"),
            source_type=ev.get("source_type", "unknown"),
            publisher=ev.get("publisher", "unknown"),
            document_title=ev.get("document_title", "unknown"),
            document_url=ev.get("document_url", ""),
            document_hash=ev.get("document_hash", ""),
            reporting_period=ev.get("reporting_period"),
            published_at=ev.get("published_at"),
            retrieved_at=ev.get("retrieved_at", ""),
            page_number=ev.get("page_number"),
            section=ev.get("section"),
            exact_excerpt=ev.get("exact_excerpt", ""),
            structured_data=ev.get("structured_data") or {},
        )
    return mapping


def apply_claim_validation_gate(
    *,
    bull: AgentReport,
    bear: AgentReport,
    quant: AgentReport,
    judge: JudgeDecision,
    evidence_by_code: dict[str, EvidenceRecordDTO],
) -> tuple[AgentReport, AgentReport, AgentReport, JudgeDecision, DebateGateSummary]:
    """Validate every agent argument against real EV_xxx evidence; reject unsupported claims."""
    total = verified = unverified = contradicted = hallucinations = 0
    rejected: list[str] = list(judge.rejected_claims)

    for report in (bull, bear, quant):
        for arg in report.arguments:
            total += 1
            candidate = ClaimCandidate(
                claim_text=arg.claim,
                claim_type="factual" if arg.claim_type in {"factual", "analytical"} else "factual",
                evidence_ids=arg.evidence_ids,
            )
            res = ClaimValidator.validate_claim(candidate, evidence_by_code)
            arg.verification_status = res.verification_status
            arg.is_hallucination = res.is_hallucination
            arg.citations = [ct.model_dump(mode="json") for ct in res.citations]
            arg.validation_notes = res.validation_notes
            if res.verification_status == "VERIFIED":
                verified += 1
            elif res.verification_status == "CONTRADICTED":
                contradicted += 1
                rejected.append(f"[{report.agent}] {arg.claim} ({res.validation_notes})")
            elif res.verification_status == "HALLUCINATION":
                hallucinations += 1
                rejected.append(f"[{report.agent}] HALLUCINATION: {arg.claim} ({res.validation_notes})")
            else:
                unverified += 1
                rejected.append(f"[{report.agent}] {arg.claim} ({res.validation_notes})")

    # Validate judge evidence_ids exist
    valid_judge_evs = [eid for eid in judge.evidence_ids if eid in evidence_by_code]
    judge.evidence_ids = valid_judge_evs
    judge.rejected_claims = list(dict.fromkeys(rejected))

    summary = DebateGateSummary(
        total_agent_claims=total,
        verified_claims=verified,
        unverified_claims=unverified,
        contradicted_claims=contradicted,
        hallucination_claims=hallucinations,
        disagreements_preserved=len(judge.key_disagreements),
    )
    return bull, bear, quant, judge, summary


def create_research_debate_graph(researcher: MultiAgentResearcher | None = None):
    """Build LangGraph state machine with parallel Bull/Bear/Quant execution + Judge + Validation Gate."""
    agent_runner = researcher or MultiAgentResearcher()

    async def prepare_brief(state: ResearchState) -> dict[str, Any]:
        brief = state["brief"]
        ev_map = build_evidence_dto_map(brief.evidence_records)
        return {"evidence_by_code": ev_map}

    async def bull_node(state: ResearchState) -> dict[str, Any]:
        rep = await agent_runner.run_bull(state["brief"])
        return {"bull_analysis": rep}

    async def bear_node(state: ResearchState) -> dict[str, Any]:
        rep = await agent_runner.run_bear(state["brief"])
        return {"bear_analysis": rep}

    async def quant_node(state: ResearchState) -> dict[str, Any]:
        rep = await agent_runner.run_quant(state["brief"])
        return {"quant_analysis": rep}

    async def judge_node(state: ResearchState) -> dict[str, Any]:
        decision = await agent_runner.run_judge(
            state["brief"],
            state["bull_analysis"],
            state["bear_analysis"],
            state["quant_analysis"],
        )
        return {"judge_decision": decision}

    async def claim_validation_gate(state: ResearchState) -> dict[str, Any]:
        bull, bear, quant, judge, gate_summary = apply_claim_validation_gate(
            bull=state["bull_analysis"],
            bear=state["bear_analysis"],
            quant=state["quant_analysis"],
            judge=state["judge_decision"],
            evidence_by_code=state["evidence_by_code"],
        )
        return {
            "bull_analysis": bull,
            "bear_analysis": bear,
            "quant_analysis": quant,
            "judge_decision": judge,
            "gate_summary": gate_summary,
        }

    builder = StateGraph(ResearchState)
    builder.add_node("prepare_brief", prepare_brief)
    builder.add_node("bull_node", bull_node)
    builder.add_node("bear_node", bear_node)
    builder.add_node("quant_node", quant_node)
    builder.add_node("judge_node", judge_node)
    builder.add_node("claim_validation_gate", claim_validation_gate)

    builder.add_edge(START, "prepare_brief")
    builder.add_edge("prepare_brief", "bull_node")
    builder.add_edge("prepare_brief", "bear_node")
    builder.add_edge("prepare_brief", "quant_node")
    builder.add_edge(["bull_node", "bear_node", "quant_node"], "judge_node")
    builder.add_edge("judge_node", "claim_validation_gate")
    builder.add_edge("claim_validation_gate", END)

    return builder.compile()


def state_to_debate_result(state: ResearchState) -> MultiAgentDebateResult:
    return MultiAgentDebateResult(
        run_id=state["run_id"],
        symbol=state["symbol"],
        debate_status="completed",
        bull=state["bull_analysis"],
        bear=state["bear_analysis"],
        quant=state["quant_analysis"],
        judge=state["judge_decision"],
        gate_summary=state["gate_summary"],
    )

