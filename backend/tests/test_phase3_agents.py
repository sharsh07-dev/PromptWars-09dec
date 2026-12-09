import asyncio
import json
import time
import uuid

import httpx
import pytest
import respx
from fastapi.testclient import TestClient

from app.agents.llm_adapter import ProviderIndependentLLMAdapter
from app.agents.research_agents import MultiAgentResearcher
from app.agents.schemas import (
    AgentArgumentItem,
    AgentReport,
    DebateGateSummary,
    DisagreementPoint,
    EvidenceBrief,
    JudgeDecision,
    MultiAgentDebateResult,
)
from app.agents.workflow import (
    apply_claim_validation_gate,
    build_evidence_dto_map,
    create_research_debate_graph,
    state_to_debate_result,
)
from app.api.v1 import research as research_api
from app.config import Settings
from app.db.session import get_db
from app.main import app


def _sample_brief() -> EvidenceBrief:
    return EvidenceBrief(
        run_id=str(uuid.uuid4()),
        symbol="INFY",
        company_name="Infosys Limited",
        market_summary={
            "quote": {"last_price": 1252.8, "previous_close": 1229.0, "percent_change": 1.94},
            "technicals": {
                "sma_20": 1156.65,
                "sma_50": 1119.97,
                "annualized_volatility_pct": 32.92,
                "stock_return_3m_pct": 21.04,
                "benchmark_return_3m_pct": 10.81,
                "relative_strength_3m_pct": 10.24,
            },
        },
        fundamentals={"trailing_pe": 16.58, "quarterly_rows": [{"period_end": "2026-09-30", "revenue": 5145000000}]},
        filings_summary={"filings_count": 0, "corporate_actions_count": 11},
        news_sentiment={
            "sentiment": {
                "article_count": 2,
                "overall_score": 0.05,
                "overall_label": "neutral",
                "positive_count": 1,
                "neutral_count": 0,
                "negative_count": 1,
                "conflict_detected": True,
                "articles": [
                    {
                        "title": "Infosys wins large AI deal",
                        "score": 0.45,
                        "label": "positive",
                        "matched_drivers": ["win (+0.35)"],
                        "evidence_id": "EV_003",
                    },
                    {
                        "title": "Margin slowdown concern in Europe",
                        "score": -0.35,
                        "label": "negative",
                        "matched_drivers": ["slowdown (-0.40)"],
                        "evidence_id": "EV_004",
                    },
                ],
            },
            "multi_source_sentiment": {"combined_score": 0.12, "combined_label": "positive"},
        },
        verified_claims=[
            {
                "claim_text": "Operating profit margin for 2026-09-30 was 20.97%.",
                "computed_value": 20.97,
                "evidence_ids": ["EV_002"],
            },
            {
                "claim_text": "YoY revenue change from 2025-09-30 to 2026-09-30 was +1.36%.",
                "computed_value": 1.36,
                "evidence_ids": ["EV_002"],
            },
        ],
        evidence_records=[
            {
                "evidence_code": "EV_001",
                "source_type": "market_data",
                "publisher": "NSE MCP",
                "document_title": "INFY Market Quote",
                "document_url": "https://mcp.nseindia.in/cmmkt/mcp",
                "document_hash": "a" * 64,
                "retrieved_at": "2026-12-09T14:00:00Z",
                "exact_excerpt": "INFY NSE Quote 1252.8",
                "structured_data": {"last_price": 1252.8},
            },
            {
                "evidence_code": "EV_002",
                "source_type": "financial_statement",
                "publisher": "Yahoo Finance",
                "document_title": "INFY Financials",
                "document_url": "https://finance.yahoo.com/quote/INFY.NS/financials",
                "document_hash": "b" * 64,
                "retrieved_at": "2026-12-09T14:00:00Z",
                "exact_excerpt": "Revenue 5145000000",
                "structured_data": {"revenue": 5145000000},
            },
            {
                "evidence_code": "EV_003",
                "source_type": "news_article",
                "publisher": "Mint",
                "document_title": "Infosys wins large AI deal",
                "document_url": "https://example.com/1",
                "document_hash": "c" * 64,
                "retrieved_at": "2026-12-09T14:00:00Z",
                "exact_excerpt": "Infosys wins large AI deal",
                "structured_data": {"sentiment_score": 0.45},
            },
            {
                "evidence_code": "EV_004",
                "source_type": "news_article",
                "publisher": "ET",
                "document_title": "Margin slowdown concern in Europe",
                "document_url": "https://example.com/2",
                "document_hash": "d" * 64,
                "retrieved_at": "2026-12-09T14:00:00Z",
                "exact_excerpt": "Margin slowdown concern in Europe",
                "structured_data": {"sentiment_score": -0.35},
            },
        ],
    )


@pytest.mark.asyncio
async def test_langgraph_workflow_runs_agents_in_parallel_and_preserves_disagreements():
    brief = _sample_brief()

    class TimedResearcher(MultiAgentResearcher):
        async def run_bull(self, b: EvidenceBrief) -> AgentReport:
            await asyncio.sleep(0.12)
            return await super().run_bull(b)

        async def run_bear(self, b: EvidenceBrief) -> AgentReport:
            await asyncio.sleep(0.12)
            return await super().run_bear(b)

        async def run_quant(self, b: EvidenceBrief) -> AgentReport:
            await asyncio.sleep(0.12)
            return await super().run_quant(b)

    graph = create_research_debate_graph(
        TimedResearcher(llm=ProviderIndependentLLMAdapter(Settings(llm_provider="deterministic")))
    )
    t0 = time.perf_counter()
    final_state = await graph.ainvoke({"run_id": brief.run_id, "symbol": brief.symbol, "brief": brief})
    elapsed = time.perf_counter() - t0

    # Parallel fan-out means 3x 0.12s sleeps finish well under 0.30s
    assert elapsed < 0.30
    res = state_to_debate_result(final_state)
    assert res.bull.agent == "bull_researcher"
    assert res.bear.agent == "bear_researcher"
    assert res.quant.agent == "quant_researcher"
    assert res.judge.direction in {"BULLISH", "BEARISH", "NEUTRAL"}
    assert len(res.judge.key_disagreements) >= 1
    assert res.gate_summary.verified_claims == res.gate_summary.total_agent_claims
    assert res.gate_summary.unverified_claims == 0


def test_claim_validation_gate_rejects_unverified_agent_claims():
    brief = _sample_brief()
    ev_map = build_evidence_dto_map(brief.evidence_records)

    bull = AgentReport(
        agent="bull_researcher",
        role="Bull",
        summary="Test",
        arguments=[
            AgentArgumentItem(
                claim="Supported claim",
                evidence_ids=["EV_001"],
                reasoning="Real evidence",
                confidence=0.8,
            ),
            AgentArgumentItem(
                claim="Hallucinated claim citing missing EV_999",
                evidence_ids=["EV_999"],
                reasoning="Made up",
                confidence=0.9,
            ),
        ],
    )
    bear = AgentReport(agent="bear_researcher", role="Bear", summary="Test", arguments=[])
    quant = AgentReport(agent="quant_researcher", role="Quant", summary="Test", arguments=[])
    judge = JudgeDecision(
        direction="NEUTRAL",
        final_thesis="Balanced",
        key_disagreements=[DisagreementPoint(topic="Outlook", bull_view="Up", bear_view="Down")],
        reasoning="Test",
        evidence_ids=["EV_001", "EV_999"],
    )

    out_bull, _, _, out_judge, gate = apply_claim_validation_gate(
        bull=bull, bear=bear, quant=quant, judge=judge, evidence_by_code=ev_map
    )
    assert gate.verified_claims == 1
    assert gate.hallucination_claims == 1
    assert out_bull.arguments[0].citations[0]["passage"] == "INFY NSE Quote 1252.8"
    assert out_bull.arguments[1].verification_status == "HALLUCINATION"
    assert out_bull.arguments[1].is_hallucination is True
    assert len(out_judge.rejected_claims) == 1
    assert "HALLUCINATION" in out_judge.rejected_claims[0]
    assert "EV_999" not in out_judge.evidence_ids


@pytest.mark.asyncio
async def test_llm_adapter_retries_on_malformed_json():
    settings = Settings(llm_provider="openai", openai_api_key="test-key")
    adapter = ProviderIndependentLLMAdapter(settings=settings)

    valid_report = AgentReport(
        agent="bull_researcher",
        role="Bull",
        summary="Valid after retry",
        arguments=[],
    ).model_dump_json()

    calls = 0

    def _handler(_request):
        nonlocal calls
        calls += 1
        content = "{broken json" if calls == 1 else valid_report
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    with respx.mock() as mock:
        mock.post("https://api.openai.com/v1/chat/completions").mock(side_effect=_handler)
        parsed = await adapter.generate_structured(
            system_prompt="sys",
            user_payload="usr",
            schema=AgentReport,
            max_retries=2,
        )

    assert calls == 2
    assert parsed is not None
    assert parsed.summary == "Valid after retry"


def test_phase3_debate_api_and_sse_endpoints():
    run_id = str(uuid.uuid4())
    brief = _sample_brief()
    fake_result = MultiAgentDebateResult(
        run_id=run_id,
        symbol="INFY",
        bull=AgentReport(agent="bull_researcher", role="Bull", summary="Bullish"),
        bear=AgentReport(agent="bear_researcher", role="Bear", summary="Bearish"),
        quant=AgentReport(agent="quant_researcher", role="Quant", summary="Quant"),
        judge=JudgeDecision(direction="NEUTRAL", final_thesis="Balanced", reasoning="Both sides valid"),
        gate_summary=DebateGateSummary(
            total_agent_claims=0,
            verified_claims=0,
            unverified_claims=0,
            contradicted_claims=0,
            disagreements_preserved=0,
        ),
    )

    class FakeDebateService:
        async def run_debate(self, _db, _rid):
            return fake_result

        async def get_debate(self, _db, _rid):
            return fake_result

        async def stream_debate(self, _db, _rid):
            yield f"event: node\ndata: {json.dumps({'node': 'bull_node'})}\n\n"
            yield f"event: completed\ndata: {fake_result.model_dump_json()}\n\n"

    async def _fake_db():
        yield object()

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[research_api.get_debate_service] = lambda: FakeDebateService()
    with TestClient(app) as client:
        post_res = client.post(f"/api/v1/research/runs/{run_id}/debate")
        assert post_res.status_code == 200
        assert post_res.json()["judge"]["direction"] == "NEUTRAL"

        get_res = client.get(f"/api/v1/research/runs/{run_id}/agents")
        assert get_res.status_code == 200
        assert get_res.json()["bull"]["agent"] == "bull_researcher"

        sse_res = client.get(f"/api/v1/research/runs/{run_id}/stream")
        assert sse_res.status_code == 200
        assert "event: node" in sse_res.text
        assert "event: completed" in sse_res.text
    app.dependency_overrides.clear()

