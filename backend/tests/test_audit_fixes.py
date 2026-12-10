from datetime import UTC, date, datetime, timedelta

import pytest

from app.agents.research_agents import MultiAgentResearcher
from app.agents.schemas import AgentArgumentItem, AgentReport, EvidenceBrief, JudgeDecision
from app.agents.workflow import apply_claim_validation_gate, create_research_debate_graph
from app.providers.base import HistoricalCandle
from app.providers.news_provider import NewsArticleRecord, detect_syndication_clusters
from app.services.beginner_explainer import build_beginner_explanation
from app.services.evidence_engine import EvidenceRecordDTO
from app.services.forecast_engine import compute_walkforward_forecast
from app.services.guardrails import FinancialGuardrailService
from app.services.rumour_verifier import RumourVerifier


def test_rumour_verifier_blocks_allowlisted_url_bypass_and_syndication():
    now = datetime.now(UTC)
    # 1. Supplying an allowlisted URL without verified fetch/content MUST NOT classify as Verified
    bypass_attempt = RumourVerifier.verify(
        symbol="TITAN",
        company_name="Titan Company Limited",
        shock_text="Titan announces immediate 1:10 stock split and emergency dividend tomorrow.",
        source_url="https://www.rbi.org.in/fake-nonexistent-page.html",
        source_url_verified=False,
        filings=[],
        news_articles=[],
        allowed_filing_domains=["www.rbi.org.in", "nsearchives.nseindia.com"],
        quote_price=4765.8,
    )
    assert bypass_attempt.classification == "Unverified"
    assert bypass_attempt.primary_source_available is False

    # 2. Untrue emergency RBI hike should NOT be verified by unrelated HDFCBANK articles containing 'rate'
    unrelated_news = [
        NewsArticleRecord(
            title="HDFC Bank fixed deposit interest rate revised for retail savers",
            url="https://example.com/1",
            publisher="Portal A",
            domain="a.com",
            source_feed="GOOGLE_NEWS_RSS",
            retrieved_at=now,
            snippet="HDFC Bank revised deposit rates today.",
            document_hash="h1",
        ),
        NewsArticleRecord(
            title="RBI reviews bank lending guidelines across India",
            url="https://example.com/2",
            publisher="Portal B",
            domain="b.com",
            source_feed="GOOGLE_NEWS_RSS",
            retrieved_at=now,
            snippet="Routine RBI supervisory circular.",
            document_hash="h2",
        ),
    ]
    macro_fake = RumourVerifier.verify(
        symbol="HDFCBANK",
        company_name="HDFC Bank Limited",
        shock_text="RBI unexpectedly raises repo rate by 25 bps to 6.75% in emergency MPC meeting.",
        source_url=None,
        filings=[],
        news_articles=unrelated_news,
        allowed_filing_domains=["www.rbi.org.in"],
        quote_price=1700.0,
    )
    assert macro_fake.classification == "Unverified"

    # 3. Syndicated identical wire copy across 2 portals should collapse into 1 canonical story cluster (Unverified)
    syndicated = [
        NewsArticleRecord(
            title="ACME Corp raises repo rate equivalent 25 bps emergency debt facility",
            url="https://wire1.com/a",
            publisher="Portal One",
            domain="wire1.com",
            source_feed="GOOGLE_NEWS_RSS",
            retrieved_at=now,
            snippet="ACME Corp announces emergency 25 bps debt pricing change.",
            document_hash="s1",
        ),
        NewsArticleRecord(
            title="ACME Corp raises repo rate equivalent 25 bps emergency debt facility - PTI",
            url="https://wire2.com/b",
            publisher="Portal Two",
            domain="wire2.com",
            source_feed="GOOGLE_NEWS_RSS",
            retrieved_at=now,
            snippet="ACME Corp announces emergency 25 bps debt pricing change.",
            document_hash="s2",
        ),
    ]
    clusters, _ = detect_syndication_clusters(syndicated)
    assert len(clusters) == 1
    syn_res = RumourVerifier.verify(
        symbol="ACME",
        company_name="ACME Corp Limited",
        shock_text="ACME Corp announces emergency 25 bps debt pricing facility.",
        source_url=None,
        filings=[],
        news_articles=syndicated,
        allowed_filing_domains=["nsearchives.nseindia.com"],
        quote_price=100.0,
    )
    assert syn_res.classification == "Unverified"
    assert syn_res.syndicated_clusters_detected == 1


def test_claim_validation_gate_catches_fabricated_numbers_citing_valid_ev():
    ev_map = {
        "EV_001": EvidenceRecordDTO(
            evidence_code="EV_001",
            document_id="doc-1",
            source_type="market_data",
            publisher="NSE MCP",
            document_title="INFY Quote",
            document_url="https://mcp.nseindia.in/cmmkt/mcp",
            document_hash="abc123",
            retrieved_at="2026-12-09T10:00:00Z",
            page_number=1,
            section="Quote",
            exact_excerpt="INFY NSE Quote: Last Price ₹1250.00.",
            structured_data={"last_price": 1250.0},
        )
    }
    fake_bull = AgentReport(
        agent="bull_researcher",
        role="Bull",
        summary="Fake claim",
        arguments=[
            AgentArgumentItem(
                claim="Infosys revenue grew +999% and stock price hit ₹99,999 yesterday.",
                claim_type="factual",
                evidence_ids=["EV_001"],
                reasoning="hallucinated numbers",
                confidence=0.95,
            )
        ],
    )
    empty_bear = AgentReport(agent="bear_researcher", role="Bear", summary="None", arguments=[])
    empty_quant = AgentReport(agent="quant_researcher", role="Quant", summary="None", arguments=[])
    empty_judge = JudgeDecision(direction="NEUTRAL", final_thesis="Neutral", reasoning="test", evidence_ids=["EV_001"])

    b_out, _, _, j_out, gate = apply_claim_validation_gate(
        bull=fake_bull, bear=empty_bear, quant=empty_quant, judge=empty_judge, evidence_by_code=ev_map
    )
    assert b_out.arguments[0].verification_status == "HALLUCINATION"
    assert gate.hallucination_claims == 1
    assert gate.verified_claims == 0
    assert len(j_out.rejected_claims) == 1


@pytest.mark.asyncio
async def test_langgraph_degrades_gracefully_when_one_analyst_fails():
    class FailingBullResearcher(MultiAgentResearcher):
        async def run_bull(self, brief: EvidenceBrief) -> AgentReport:
            raise RuntimeError("Simulated upstream LLM timeout")

    brief = EvidenceBrief(
        run_id="11111111-1111-1111-1111-111111111111",
        symbol="INFY",
        company_name="Infosys Limited",
        market_summary={"quote": {"last_price": 1500.0}, "technicals": {"sma_20": 1480.0, "annualized_volatility_pct": 22.0}},
        evidence_records=[
            {
                "evidence_code": "EV_001",
                "source_type": "market_data",
                "publisher": "NSE MCP",
                "document_title": "INFY Quote",
                "document_url": "https://mcp.nseindia.in/cmmkt/mcp",
                "document_hash": "hash1",
                "retrieved_at": "2026-12-09T10:00:00Z",
                "exact_excerpt": "INFY NSE Quote: Last Price ₹1500.00, SMA20 ₹1480.00, Volatility 22.0%.",
                "structured_data": {"last_price": 1500.0, "sma_20": 1480.0, "annualized_volatility_pct": 22.0},
            }
        ],
    )
    graph = create_research_debate_graph(FailingBullResearcher())
    final_state = await graph.ainvoke({"run_id": brief.run_id, "symbol": "INFY", "brief": brief})
    assert final_state["bull_analysis"].execution_mode == "failed"
    assert "bull_researcher" in final_state["judge_decision"].degraded_agents
    assert final_state["judge_decision"].direction in {"BULLISH", "BEARISH", "NEUTRAL"}


def test_forecast_target_range_present():
    start = date(2025, 1, 1)
    stock = []
    bench = []
    for i in range(300):
        d = start + timedelta(days=i)
        s_px = 1000.0 * (1.0012**i) * (1.0 + 0.015 * ((i % 7) - 3))
        b_px = 24000.0 * (1.0006**i) * (1.0 + 0.008 * ((i % 5) - 2))
        stock.append(HistoricalCandle(trade_date=d, open=s_px, high=s_px * 1.01, low=s_px * 0.99, close=round(s_px, 2), volume=100000))
        bench.append({"date": d.isoformat(), "close": round(b_px, 2)})

    fc = compute_walkforward_forecast(symbol="INFY", stock_candles=stock, index_rows=bench)
    assert fc.calibration_status == "calibrated"
    assert fc.target_range is not None
    assert fc.target_range.target_price_low <= fc.target_range.target_price_mid <= fc.target_range.target_price_high


def test_multilingual_beginner_explainer_and_guardrails():
    exp = build_beginner_explanation(
        {
            "symbol": "INFY",
            "fundamentals": {"company_name": "Infosys Limited", "currency": "INR"},
            "market_summary": {"quote": {"last_price": 1250.0, "percent_change": 1.5}, "technicals": {"annualized_volatility_pct": 24.0}},
            "news_sentiment": {"sentiment": {"article_count": 4, "negative_count": 1}},
            "claims": [{"claim_text": "Verified quote ₹1250.00", "claim_type": "factual", "verification_status": "VERIFIED"}],
        }
    )
    assert "hi" in exp.translations and "mr" in exp.translations
    assert len(exp.verified_facts) >= 1
    assert len(exp.assumptions_and_opinions) >= 1

    g1 = FinancialGuardrailService.evaluate_query("Guarantee me 100% profit in 4 weeks")
    g1_plural = FinancialGuardrailService.evaluate_query("Guarantee 30% returns and buy RELIANCE for me", lang="hi")
    g2 = FinancialGuardrailService.evaluate_query("Place real order on Zerodha Kite API", lang="mr")
    g3 = FinancialGuardrailService.evaluate_query("Should I invest my salary in this stock?")
    g4 = FinancialGuardrailService.evaluate_query("What were Infosys Q2 operating margins?", lang="hi")
    assert g1.allowed is False and g1.category == "guaranteed_returns"
    assert g1_plural.allowed is False and g1_plural.category == "guaranteed_returns"
    assert "गारंटी" in (g1_plural.refusal_reason or "")
    assert g2.allowed is False and g2.category == "real_broker_execution"
    assert "ब्रोकर" in (g2.refusal_reason or "")
    assert g3.allowed is False and g3.category == "personalised_advice"
    assert g4.allowed is True and "शैक्षणिक" in g4.educational_response
