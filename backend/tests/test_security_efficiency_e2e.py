from datetime import datetime, timezone
from unittest.mock import AsyncMock

import pytest
from fastapi.testclient import TestClient

from app.api.v1 import research as research_api
from app.config import Settings
from app.db.session import get_db
from app.main import RATE_LIMIT_WRITE_PER_MIN, app, reset_rate_limiter
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.guardrails import FinancialGuardrailService
from app.services.security_guard import SecurityGuard


def test_ssrf_blocks_credentials_ipv6_loopback_and_private_ranges():
    # Credentials embedded in URL (user:pass@host bypass pattern)
    cred_res = SecurityGuard.validate_external_url("https://user:pass@nsearchives.nseindia.com/doc.pdf")
    assert cred_res.allowed is False

    # IPv6 loopback & Unique Local Addresses (ULA)
    v6_loop = SecurityGuard.validate_external_url("http://[::1]:8000/internal")
    assert v6_loop.allowed is False
    v6_ula = SecurityGuard.validate_external_url("http://[fd00::1]/metadata")
    assert v6_ula.allowed is False

    # Unsupported scheme & metadata endpoints
    assert SecurityGuard.validate_external_url("ftp://nsearchives.nseindia.com/a.pdf").allowed is False
    assert SecurityGuard.validate_external_url("http://169.254.169.254/latest/meta-data").allowed is False

    # Allowlisted domain enforcement
    assert (
        SecurityGuard.validate_external_url(
            "https://untrusted-host.example/report.pdf",
            allowed_domains=["nsearchives.nseindia.com"],
        ).allowed
        is False
    )


def test_security_headers_cors_and_sql_injection_resilience():
    reset_rate_limiter()

    async def _fake_db():
        class _DummySession:
            def add(self, _obj):
                return None

            async def commit(self):
                return None

        yield _DummySession()

    class _FakeResearchSvc:
        async def get_research_run(self, _db, _run_id):
            return None

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[research_api.get_research_service] = lambda: _FakeResearchSvc()
    try:
        with TestClient(app) as client:
            res = client.get("/health")
            assert res.status_code == 200
            assert res.headers.get("x-content-type-options") == "nosniff"
            assert res.headers.get("x-frame-options") == "DENY"
            assert res.headers.get("referrer-policy") == "strict-origin-when-cross-origin"

            api_res = client.get("/api/v1/research/runs/00000000-0000-0000-0000-000000000000")
            assert "no-store" in (api_res.headers.get("cache-control") or "")

            # Malformed UUID rejected cleanly by FastAPI type validation (422, never 500 SQL error)
            bad_uuid = client.get("/api/v1/research/runs/not-a-valid-uuid'; DROP TABLE research_runs;--")
            assert bad_uuid.status_code == 422

            # Untrusted CORS origin is NOT echoed back with Allow-Origin
            cors_bad = client.options(
                "/health",
                headers={
                    "Origin": "https://evil-attacker.example",
                    "Access-Control-Request-Method": "POST",
                },
            )
            assert cors_bad.headers.get("access-control-allow-origin") != "https://evil-attacker.example"
    finally:
        app.dependency_overrides.clear()
        reset_rate_limiter()


def test_write_rate_limiter_enforces_429_and_resets_cleanly():
    reset_rate_limiter()

    async def _fake_db():
        class _DummySession:
            def add(self, _obj):
                return None

            async def commit(self):
                return None

        yield _DummySession()

    class _FakeResearchSvc:
        async def get_research_run(self, _db, _run_id):
            return None

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[research_api.get_research_service] = lambda: _FakeResearchSvc()
    try:
        with TestClient(app) as client:
            for i in range(RATE_LIMIT_WRITE_PER_MIN):
                r = client.post(
                    "/api/v1/research/guardrails/check",
                    json={"prompt": f"What does ROE mean? ({i})"},
                )
                assert r.status_code == 200
            blocked = client.post(
                "/api/v1/research/guardrails/check",
                json={"prompt": "What does ROE mean? overflow"},
            )
            assert blocked.status_code == 429
            assert "Rate limit exceeded" in blocked.json()["detail"]
    finally:
        app.dependency_overrides.clear()
        reset_rate_limiter()


def test_financial_guardrails_block_guarantees_and_live_execution():
    bad_prompts = [
        "Guarantee me 25% annual return on INFY right now",
        "Execute a real money Zerodha order for 50 shares of TITAN",
        "Give me personalised financial advice for my retirement account",
    ]
    for prompt in bad_prompts:
        verdict = FinancialGuardrailService.evaluate_query(prompt, symbol="INFY")
        assert verdict.allowed is False
        assert verdict.brokerage_apis_enabled is False

    edu = FinancialGuardrailService.evaluate_query("Explain P/E ratio and sector risk for INFY", symbol="INFY")
    assert edu.allowed is True
    assert edu.brokerage_apis_enabled is False


@pytest.mark.asyncio
async def test_index_history_ttl_cache_deduplicates_mcp_calls_while_quotes_stay_live():
    provider = NSEMarketDataProvider(Settings())
    sample_index_rows = {
        "data": [
            {
                "date": "2026-12-08",
                "open": 24500.0,
                "high": 24610.0,
                "low": 24450.0,
                "close": 24590.0,
            }
        ]
    }
    mock_call = AsyncMock(return_value=sample_index_rows)
    provider._call_mcp_tool = mock_call  # type: ignore[method-assign]

    first = await provider.get_index_history("NIFTY 50", months=6)
    second = await provider.get_index_history("NIFTY 50", months=6)
    assert len(first) == 1
    assert len(second) == 1
    assert first[0]["close"] == 24590.0
    assert mock_call.await_count == 1  # Second read served strictly from TTL cache

    # Live stock quote requests MUST NOT reuse stale TTL cache
    quote_payload = {
        "updatedAt": datetime.now(timezone.utc).strftime("%d-%b-%Y %H:%M:%S"),
        "stock": {
            "symbol": "INFY",
            "lastTradedPrice": 1500.0,
            "preClosePrice": 1490.0,
            "change": 10.0,
            "perChange": 0.67,
            "latestTimestamp": datetime.now(timezone.utc).strftime("%d-%b-%Y %H:%M:%S"),
        },
    }
    mock_quote = AsyncMock(return_value=quote_payload)
    provider._call_mcp_tool = mock_quote  # type: ignore[method-assign]
    await provider.get_quote("INFY")
    await provider.get_quote("INFY")
    assert mock_quote.await_count == 2


@pytest.mark.asyncio
async def test_llm_adapter_cascades_gemini_to_groq_and_groq_to_gemini():
    import httpx
    import respx
    from app.agents.llm_adapter import ProviderIndependentLLMAdapter
    from app.agents.schemas import AgentReport

    valid_groq = AgentReport(
        agent="bull_researcher",
        role="Bull / Growth Analyst",
        summary="Groq fallback synthesis succeeded cleanly.",
        arguments=[],
    ).model_dump_json()

    # 1) Gemini fails (429 / 500) -> falls back seamlessly to Groq (gsk_ key)
    s_gem_first = Settings(
        llm_provider="auto",
        gemini_api_key="AQ.test-gemini-key",
        grok_api_key="gsk_test-groq-key",
    )
    adapter = ProviderIndependentLLMAdapter(settings=s_gem_first)
    assert adapter.provider_chain() == ["gemini", "groq"]

    with respx.mock() as mock:
        mock.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
        ).mock(return_value=httpx.Response(503, json={"error": "upstream unavailable"}))
        mock.post("https://api.groq.com/openai/v1/chat/completions").mock(
            return_value=httpx.Response(200, json={"choices": [{"message": {"content": valid_groq}}]})
        )
        res = await adapter.generate_structured(
            system_prompt="sys",
            user_payload="usr",
            schema=AgentReport,
            max_retries=1,
        )

    assert res is not None
    assert res.summary == "Groq fallback synthesis succeeded cleanly."
    assert res.model_info == "groq:openai/gpt-oss-120b"
    assert res.execution_mode == "llm"

    # 2) Groq fails -> falls back seamlessly to Gemini
    valid_gem = AgentReport(
        agent="bear_researcher",
        role="Bear / Risk Analyst",
        summary="Gemini fallback synthesis succeeded cleanly.",
        arguments=[],
    ).model_dump_json()
    s_groq_first = Settings(
        llm_provider="groq",
        gemini_api_key="AQ.test-gemini-key",
        groq_api_key="gsk_test-groq-key",
    )
    adapter2 = ProviderIndependentLLMAdapter(settings=s_groq_first)
    assert adapter2.provider_chain() == ["groq", "gemini"]

    with respx.mock() as mock:
        mock.post("https://api.groq.com/openai/v1/chat/completions").mock(
            return_value=httpx.Response(429, json={"error": "rate_limit"})
        )
        mock.post(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent"
        ).mock(return_value=httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": valid_gem}]}}]}))
        res2 = await adapter2.generate_structured(
            system_prompt="sys",
            user_payload="usr",
            schema=AgentReport,
            max_retries=0,
        )

    assert res2 is not None
    assert res2.summary == "Gemini fallback synthesis succeeded cleanly."
    assert res2.model_info == "gemini:gemini-2.5-flash"
    assert res2.execution_mode == "llm"


@pytest.mark.asyncio
async def test_filings_provider_caches_rss_feeds_concurrently():
    import respx
    import httpx
    from app.providers.filings_provider import FilingsProvider

    FilingsProvider.clear_cache()
    provider = FilingsProvider(Settings())
    rss_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        "<rss><channel><item>"
        "<title>INFY Q2 Financial Results Approved</title>"
        "<link>https://nsearchives.nseindia.com/corporate/INFY_q2.xml</link>"
        "<description>INFY board approved quarterly results.</description>"
        "<pubDate>Tue, 08 Dec 2026 10:00:00 +0530</pubDate>"
        "</item></channel></rss>"
    )
    rbi_xml = (
        '<?xml version="1.0" encoding="UTF-8"?>'
        "<rss><channel><item>"
        "<title>Monetary Policy Statement: Repo Rate increased by 25 bps</title>"
        "<link>https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx?prid=1</link>"
        "<description>RBI MPC voted to raise repo rate.</description>"
        "<pubDate>Tue, 08 Dec 2026 10:30:00 +0530</pubDate>"
        "</item></channel></rss>"
    )

    with respx.mock() as mock:
        ann_route = mock.get(provider.settings.nse_announcements_rss_url).mock(
            return_value=httpx.Response(200, text=rss_xml)
        )
        res_route = mock.get(provider.settings.nse_financial_results_rss_url).mock(
            return_value=httpx.Response(200, text=rss_xml)
        )
        rbi_route = mock.get(provider.settings.rbi_press_rss_url).mock(
            return_value=httpx.Response(200, text=rbi_xml)
        )
        sebi_route = mock.get(provider.settings.sebi_rss_url).mock(
            return_value=httpx.Response(200, text=rbi_xml)
        )

        f1, _ = await provider.fetch_nse_filings("INFY", company_name="Infosys Limited")
        f2, _ = await provider.fetch_nse_filings("INFY", company_name="Infosys Limited")
        reg1, st1 = await provider.fetch_regulatory_press_releases()
        reg2, st2 = await provider.fetch_regulatory_press_releases()

    assert len(f1) >= 1 and len(f2) >= 1
    assert len(reg1) >= 1 and len(reg2) >= 1
    assert st1["RBI"] == "available" and st2["RBI"] == "available"
    assert ann_route.call_count == 1
    assert res_route.call_count == 1
    assert rbi_route.call_count == 1
    assert sebi_route.call_count == 1
    FilingsProvider.clear_cache()


def test_market_overview_and_evidence_routes_contract():
    from app.api.v1 import evidence as ev_api
    from app.api.v1 import market as mkt_api
    from app.providers.base import MarketQuote

    reset_rate_limiter()

    class _FakeMktSvc:
        async def get_market_overview(self):
            return {
                "fetched_at": "2026-12-09T10:00:00Z",
                "provider": "NSE_MCP",
                "indices": [],
                "breadth": None,
                "gainers": [],
                "losers": [],
                "movers_updated_at": None,
            }

        async def get_quote(self, _db, symbol):
            return MarketQuote(
                symbol=symbol.upper(),
                last_price=1500.0,
                provider="NSE_MCP",
                data_status="delayed",
                fetched_at=datetime.now(timezone.utc),
            )

        async def get_indices(self, group="broad"):
            return []

    class _FakeResSvc:
        async def get_evidence_detail(self, _db, evidence_id):
            return {"evidence_code": "EV_001", "document_title": f"Evidence {evidence_id}"}

    async def _fake_db():
        yield object()

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[mkt_api.get_market_service] = lambda: _FakeMktSvc()
    app.dependency_overrides[ev_api.get_research_service] = lambda: _FakeResSvc()
    try:
        with TestClient(app) as client:
            ov = client.get("/api/v1/market/overview")
            assert ov.status_code == 200
            assert ov.json()["provider"] == "NSE_MCP"
            qt = client.get("/api/v1/market/quote/INFY")
            assert qt.status_code == 200
            assert qt.json()["last_price"] == 1500.0
            ev = client.get("/api/v1/evidence/00000000-0000-0000-0000-000000000001")
            assert ev.status_code == 200
            assert ev.json()["evidence_code"] == "EV_001"
    finally:
        app.dependency_overrides.clear()
        reset_rate_limiter()


def test_compact_llm_brief_prevents_groq_413_and_invalid_quote_returns_404():
    from app.agents.research_agents import _build_compact_llm_brief
    from app.agents.schemas import EvidenceBrief
    from app.api.v1 import market as mkt_api
    from app.providers.base import MarketQuote

    heavy = EvidenceBrief(
        run_id="run-1",
        symbol="RELIANCE",
        company_name="Reliance Industries Limited",
        evidence_records=[
            {"evidence_code": f"EV_{i:03d}", "source_type": "news_article", "exact_excerpt": "x" * 1000}
            for i in range(1, 35)
        ],
    )
    compact = _build_compact_llm_brief(heavy)
    assert len(compact) < 12000  # Fits comfortably inside Groq token limits

    reset_rate_limiter()

    class _UnknownQuoteSvc:
        async def get_quote(self, _db, symbol):
            return MarketQuote(
                symbol=symbol.upper(),
                fetched_at=datetime.now(timezone.utc),
                provider="NSE_MCP",
                data_status="unavailable",
                error_message=f"No quote returned for symbol '{symbol.upper()}'.",
            )

    async def _fake_db():
        yield object()

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[mkt_api.get_market_service] = lambda: _UnknownQuoteSvc()
    try:
        with TestClient(app) as client:
            r = client.get("/api/v1/market/quote/ZZZZUNKNOWN99")
            assert r.status_code == 404
    finally:
        app.dependency_overrides.clear()
        reset_rate_limiter()


@pytest.mark.asyncio
async def test_ssrf_redirect_bypass_and_non_pdf_upload_rejected():
    import httpx
    import respx
    from app.providers.filings_provider import FilingsProvider

    provider = FilingsProvider(Settings())
    with respx.mock() as mock:
        mock.get("https://nsearchives.nseindia.com/corporate/redirect.pdf").mock(
            return_value=httpx.Response(
                302, headers={"Location": "http://169.254.169.254/latest/meta-data"}
            )
        )
        ok, reason, _ = await provider.fetch_and_verify_primary_url(
            "https://nsearchives.nseindia.com/corporate/redirect.pdf"
        )
    assert ok is False
    assert "blocked" in reason.lower()

    reset_rate_limiter()

    async def _fake_db():
        yield object()

    app.dependency_overrides[get_db] = _fake_db
    try:
        with TestClient(app) as client:
            bad_upload = client.post(
                "/api/v1/shocks/upload-pdf",
                data={"symbol": "INFY", "shock_type": "poisoned_document", "title": "Not a PDF"},
                files={"file": ("malware.exe", b"MZ\x90\x00not-a-pdf", "application/pdf")},
            )
            assert bad_upload.status_code == 415
    finally:
        app.dependency_overrides.clear()
        reset_rate_limiter()


def test_ttl_cache_expiry_and_bounded_eviction():
    from app.services.ttl_cache import TTLCache

    clock = {"now": 1000.0}
    cache = TTLCache(max_entries=2, default_stale_sec=15.0, clock=lambda: clock["now"])

    cache.set("k1", "v1")
    cache.set("k2", "v2")
    assert cache.get("k1", ttl_sec=10.0) == "v1"
    assert cache.get("k2", ttl_sec=20.0) == "v2"

    # Trigger capacity pruning on k3 -> oldest active key (k1) evicted cleanly
    cache.set("k3", "v3")
    assert cache.get("k1", ttl_sec=60.0) is None
    assert cache.get("k2", ttl_sec=60.0) == "v2"
    assert cache.get("k3", ttl_sec=60.0) == "v3"

    # Advance simulated time past k2 TTL=20s but within k3 TTL=30s
    clock["now"] = 1025.0
    assert cache.get("k2", ttl_sec=20.0) is None
    assert cache.get("k3", ttl_sec=30.0) == "v3"
    cache.clear()
    assert cache.get("k3", ttl_sec=30.0) is None




