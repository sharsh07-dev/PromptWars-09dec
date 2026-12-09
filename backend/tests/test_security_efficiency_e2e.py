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

