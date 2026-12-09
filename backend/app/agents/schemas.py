from typing import Any, Literal

from pydantic import BaseModel, Field

AgentName = Literal["bull_researcher", "bear_researcher", "quant_researcher"]
VerificationState = Literal["VERIFIED", "UNVERIFIED", "CONTRADICTED", "HALLUCINATION"]


class AgentArgumentItem(BaseModel):
    """Single source-cited analytical argument emitted by a research agent."""

    claim: str
    claim_type: Literal["factual", "derived", "analytical"] = "analytical"
    evidence_ids: list[str] = Field(default_factory=list)
    citations: list[dict[str, Any]] = Field(default_factory=list)
    reasoning: str
    confidence: float = Field(ge=0.0, le=1.0)
    verification_status: VerificationState = "HALLUCINATION"
    is_hallucination: bool = False
    validation_notes: str | None = None


class AgentReport(BaseModel):
    """Structured output produced independently by Bull, Bear, or Quant research agents."""

    agent: AgentName
    role: str
    summary: str
    arguments: list[AgentArgumentItem] = Field(default_factory=list)
    risks_acknowledged: list[str] = Field(default_factory=list)
    unresolved_questions: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    model_info: str = "deterministic_evidence_v1"
    execution_mode: Literal["llm", "deterministic_no_credentials", "fallback_after_llm_error", "failed"] = (
        "deterministic_no_credentials"
    )
    error_detail: str | None = None
    execution_ms: int = 0


class DisagreementPoint(BaseModel):
    """Explicit point of contention between analyst roles preserved by the Judge."""

    topic: str
    bull_view: str
    bear_view: str
    quant_view: str | None = None
    status: Literal["unresolved", "resolved_with_evidence"] = "unresolved"
    evidence_ids: list[str] = Field(default_factory=list)


class JudgeDecision(BaseModel):
    """Balanced consensus thesis synthesized from Bull, Bear, and Quant agent outputs."""

    agent: Literal["judge_agent"] = "judge_agent"
    direction: Literal["BULLISH", "BEARISH", "NEUTRAL"]
    final_thesis: str
    areas_of_agreement: list[str] = Field(default_factory=list)
    key_disagreements: list[DisagreementPoint] = Field(default_factory=list)
    strongest_arguments: list[str] = Field(default_factory=list)
    weak_argument_challenges: list[str] = Field(default_factory=list)
    rejected_claims: list[str] = Field(default_factory=list)
    unresolved_uncertainties: list[str] = Field(default_factory=list)
    reasoning: str
    evidence_ids: list[str] = Field(default_factory=list)
    model_info: str = "deterministic_evidence_v1"
    execution_mode: Literal["llm", "deterministic_no_credentials", "fallback_after_llm_error"] = (
        "deterministic_no_credentials"
    )
    degraded_agents: list[str] = Field(default_factory=list)
    execution_ms: int = 0


class DebateGateSummary(BaseModel):
    """Verification gate tally across all agent arguments after claim checking."""

    total_agent_claims: int
    verified_claims: int
    unverified_claims: int
    contradicted_claims: int
    hallucination_claims: int = 0
    disagreements_preserved: int


class MultiAgentDebateResult(BaseModel):
    """Complete multi-agent research debate output including validated arguments and Judge verdict."""

    run_id: str
    symbol: str
    debate_status: str = "completed"
    bull: AgentReport
    bear: AgentReport
    quant: AgentReport
    judge: JudgeDecision
    gate_summary: DebateGateSummary
    forecast: dict[str, Any] | None = None


class EvidenceBrief(BaseModel):
    """Versioned evidence package passed identically to Bull, Bear, and Quant agents (PRD Section 13.2)."""

    run_id: str
    symbol: str
    company_name: str
    market_summary: dict[str, Any] = Field(default_factory=dict)
    fundamentals: dict[str, Any] = Field(default_factory=dict)
    filings_summary: dict[str, Any] = Field(default_factory=dict)
    news_sentiment: dict[str, Any] = Field(default_factory=dict)
    verified_claims: list[dict[str, Any]] = Field(default_factory=list)
    evidence_records: list[dict[str, Any]] = Field(default_factory=list)
