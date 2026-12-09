# SignalDesk — Phase-by-Phase Build Tracker

> **Completed Phase:** All Phases 1–6 (`completed`)  
> **Active / Current Phase:** Phase 6 — PWA and Final Polish (`completed`)  
> **Reference Spec:** [`prd.md`](./prd.md)

This file is the canonical phase state for SignalDesk. Every build step updates this tracker so the exact current phase, completed work, and next milestone are always preserved.

---

## Five Non-Negotiable Architectural Rules (PRD Section 24)
1. **No fixed market dataset in production** — all company, quote, news, and filing data come from configured external providers (NSE MCP, GDELT DOC, official filings).
2. **LLMs must not invent financial numbers** — all metrics come from retrieved records or deterministic calculations.
3. **An AI confidence score is not a forecast probability** — forecasts require measurable outcomes, out-of-sample validation, and calibration.
4. **The AI must never control portfolio risk limits** — the risk engine is deterministic and independent.
5. **Every research result must be reproducible** — preserve source documents, timestamps, evidence IDs, versions, and inputs.

---

## Phase Roadmap & Status

### Phase 1 — Data Foundation (`in_progress`)
**Deliverable:** A working application with externally sourced Indian market information.
- [ ] Monorepo layout (`backend/` FastAPI + `frontend/` React 19 + Vite + TypeScript + Tailwind CSS)
- [ ] PostgreSQL `signaldesk` database + Phase 1 schema (`companies`, `market_observations`, `historical_prices`, `audit_logs`)
- [ ] Abstract `MarketDataProvider` interface + `NSEMarketDataProvider` (MCP JSON-RPC over HTTP to `cmmkt/mcp` and `bhavcopy/cm/mcp`)
- [ ] Dynamic company search (`GET /api/v1/companies/search`, `GET /api/v1/companies/{symbol}`)
- [ ] Live/delayed quotes, indices, market breadth/movers (`GET /api/v1/market/quote/{symbol}`, `GET /api/v1/market/indices`, `GET /api/v1/market/overview`)
- [ ] Historical OHLCV prices (`GET /api/v1/market/history/{symbol}`) + Recharts price/volume chart
- [ ] Data freshness, `delay_seconds`, `data_status` (`available` | `delayed` | `stale` | `unavailable`), and explicit failure handling
- [ ] Phase 1 unit & integration tests + frontend build verification

### Phase 2 — Research and Evidence Engine (`completed`)
**Deliverable:** A source-backed company research engine.
- [x] Document ingestion (`sources`, `documents`, `evidence_chunks`, `research_runs`, `research_claims`, PyMuPDF extraction + SHA-256 hashing)
- [x] Multi-feed news discovery (GDELT DOC 2.0 + Google News RSS + Yahoo Finance RSS) with deduplication & financial sentiment scoring
- [x] Official NSE RSS filings ingestion (with SSRF domain allowlist) & structured `yfinance` quarterly financial statements
- [x] Price & technical research via NSE MCP (`moving_average`, `get_volatility`, `get_stock_vs_index`, `get_volume_analysis`)
- [x] Evidence chunk storage + hashed vector cosine search + deterministic `ClaimValidator` (`VERIFIED`, `UNVERIFIED`, `CONTRADICTED`)
- [x] Phase 2 API endpoints + AI Research Report & Evidence Explorer UI + validation test suite

### Phase 3 — Multi-Agent Research (`completed`)
**Deliverable:** An auditable multi-agent research workflow with committed probabilistic forecasts.
- [x] LangGraph state machine (`ResearchState` in `backend/app/agents/workflow.py`) + SSE streaming updates (`/api/v1/research/runs/{run_id}/stream`)
- [x] Bull, Bear, and Quant agents (parallel fan-out execution, Pydantic JSON validation, provider-independent LLM adapter + deterministic evidence-grounded fallback)
- [x] Judge / Chief Research Officer agent + disagreement preservation & unresolved uncertainties
- [x] Claim validation gate (`apply_claim_validation_gate`) + AI Research Desk UI (`AgentDebatePanel.tsx`)
- [x] Calibrated probabilistic forecast commitment (`forecast_engine.py`, `forecast_service.py`, immutable `forecasts` table, chronological walk-forward Logistic Regression + Platt calibration, `/api/v1/forecasts/*`, and `ForecastCentrePanel.tsx`)

### Phase 4 — Forecast and Risk Engine (`completed`)
**Deliverable:** Testable forecasts and risk-managed virtual portfolios.
- [x] Statistical/ML outperformance forecasting (20 trading sessions / 4 weeks vs NIFTY 50) + walk-forward calibration
- [x] Immutable `forecasts` table + Brier score / hit-rate tracking + Forecast Centre UI
- [x] Deterministic Risk Engine (`backend/app/services/risk_engine.py`: 10% max single-stock, 25% max sector, 10% min cash, 90% max exposure, 10% drawdown guard)
- [x] Paper Portfolio (`portfolios`, `portfolio_positions`, `paper_transactions`, `portfolio_service.py`, `/api/v1/portfolio/*`) + Paper Portfolio UI (`PaperPortfolioPanel.tsx`)

### Phase 5 — Security and Market Shock (`completed`)
**Deliverable:** A working challenge demonstration.
- [x] Prompt injection defences & untrusted document isolation + domain allowlisting / SSRF guards (`backend/app/services/security_guard.py`, integrated into `filings_provider.py`)
- [x] Rumour & fake-news corroboration checks (`backend/app/services/rumour_verifier.py`: 5-point verification & PRD FR-06 labels)
- [x] Market Shock Arena (Real shock, Fake shock, Poisoned document & PyMuPDF PDF upload via `shock_service.py` + `/api/v1/shocks/*`)
- [x] Auditable shock reports & `market_shocks` / `audit_logs` UI (`MarketShockArenaPanel.tsx`)

### Phase 6 — PWA and Final Polish (`completed`)
**Deliverable:** A deployable hackathon-ready PWA.
- [x] Beginner-friendly two-layer explanations (`backend/app/services/beginner_explainer.py`: Research layer + Beginner layer + financial glossary + educational disclosures)
- [x] Vite PWA plugin (`vite-plugin-pwa`), `manifest.webmanifest`, `192x192`/`512x512` icons, Workbox service worker (caches static assets & visited research reports, `NetworkOnly` for live quotes)
- [x] Offline indicator, auto-refresh on reconnect, Settings & Guardrails view (`SettingsPanel.tsx`), and mobile-first responsive polish
- [x] Complete unit, adversarial, and end-to-end verification (`32 passed` in pytest + live Hackathon Acceptance flow + Vite PWA production build)


## edit :

use this for phase 4:

# Build EquityPulse — Independent Multi-Agent Debate Engine

You are a senior Python backend architect and AI agent engineer.

clone :https://github.com/AI4Finance-Foundation/FinRobot.git

 AI4Finance-Foundation/FinRobot (Apache-2.0) as an architectural reference. I want to build a completely independent, standalone Python package named `equity_pulse/`, implementing **only its multi-agent research debate capability**.

## 1. Objective

Build a functional multi-agent research system in which three specialised AI agents independently analyse the same company research brief, present different perspectives, and submit their findings to a fourth AI agent (Consensus Judge), which synthesises their arguments into one final research thesis.

The system must use asynchronous execution, structured outputs and independently designed agent instructions.

## 2. Core Features

### A. Three Independent Research Agents

**Agent 1 — Bull / Growth Analyst**
- Identify positive business developments.
- Evaluate revenue and profitability trends provided in the research brief.
- Identify growth opportunities.
- Present arguments supporting a positive outlook.
- Identify assumptions behind its thesis.

**Agent 2 — Bear / Risk Analyst**
- Identify financial and business risks.
- Examine negative developments.
- Challenge unsupported positive assumptions.
- Identify downside scenarios.
- Present arguments supporting a negative outlook.

**Agent 3 — Macro / Quantitative Analyst**
- Examine market and sector context supplied in the research brief.
- Analyse provided financial and numerical indicators.
- Identify broader economic factors.
- Highlight uncertainties and conflicting evidence.
- Provide an independent analytical perspective.

All three agents must:
- Receive the same research input.
- Run independently and concurrently using `asyncio.gather()`.
- Return structured Pydantic outputs.
- Explain their reasoning.
- Identify assumptions and uncertainties.
- Never invent financial data absent from the supplied research brief.

### B. Consensus Judge Agent

After all three agents finish, invoke a separate Judge Agent.

Its responsibilities:
- Evaluate all three arguments.
- Identify areas of agreement.
- Identify disagreements.
- Challenge weak reasoning.
- Assess the strength of the arguments.
- Produce a balanced final research thesis.
- Explain why one perspective is more convincing, or why evidence is insufficient.

The Judge must not automatically favour the Bull or Bear agent.

## 3. Technical Stack

- Python 3.11+
- Pydantic v2
- PydanticAI for structured AI agents
- asyncio for concurrent execution
- FastAPI for backend API
- pytest for testing
- python-dotenv for environment configuration

Use one configurable LLM provider initially. API keys must be read from environment variables.

## 4. Project Structure

Create a clean, minimal structure:

```text
equity_pulse/
│
├── agents/
│   ├── bull_analyst.py
│   ├── bear_analyst.py
│   ├── macro_analyst.py
│   └── consensus_judge.py
│
├── models/
│   ├── inputs.py
│   └── outputs.py
│
├── debate/
│   └── orchestrator.py
│
├── api/
│   └── routes.py
│
├── tests/
│   ├── test_agents.py
│   ├── test_orchestrator.py
│   └── test_api.py
│
├── config.py
├── cli.py
├── main.py
├── pyproject.toml
├── .env.example
├── README.md
├── LICENSE
└── NOTICE
```

## 5. Input and Output

The system must accept:

- Company name.
- Stock ticker.
- A user-supplied research brief containing company information and relevant financial observations.

Do not integrate market-data APIs or build a document ingestion engine. Research information will be supplied to the debate engine.

### Expected output

```json
{
  "company": "Example Ltd",
  "ticker": "EXAMPLE",
  "agent_analyses": {
    "bull": {
      "thesis": "Positive business outlook",
      "arguments": [],
      "risks": [],
      "assumptions": []
    },
    "bear": {
      "thesis": "Potential downside risks",
      "arguments": [],
      "risks": [],
      "assumptions": []
    },
    "macro": {
      "thesis": "Neutral market assessment",
      "arguments": [],
      "risks": [],
      "assumptions": []
    }
  },
  "judge_decision": {
    "direction": "BULLISH | BEARISH | NEUTRAL",
    "final_thesis": "Balanced research conclusion",
    "strongest_arguments": [],
    "key_disagreements": [],
    "unresolved_uncertainties": [],
    "reasoning": "Explanation of the final judgement"
  }
}
```

All outputs must be validated against Pydantic schemas.

The example is an output contract, not a predetermined result.

## 6. API and CLI

Implement:

**FastAPI endpoint**

`POST /api/v1/debate`

Accept a company research brief and return the complete debate result.

**CLI**

```bash
python cli.py --ticker RELIANCE --input research.json
```

The CLI must display each agent's analysis followed by the Judge's conclusion.

## 7. Execution Workflow

```text
Research Brief
      |
      v
Input Validation
      |
      +----------------+
      |       |        |
      v       v        v
     Bull    Bear    Macro
      |       |        |
      +-------+--------+
              |
         asyncio.gather()
              |
              v
       Consensus Judge
              |
              v
       Pydantic Validation
              |
              v
        Final Debate JSON
```

## 8. Testing Requirements

Implement:
- Independent agent output validation.
- Concurrent execution tests.
- Judge synthesis tests.
- Invalid input tests.
- Agent failure handling.
- API endpoint tests.
- Offline unit tests using mocked LLM responses.
- At least one optional live-model integration test.

The system must not require API credentials to run its automated test suite.

## 9. Originality and Licensing

- Independently design and write all source files.
- Do not copy FinRobot source code, prompts, schemas or implementation structures.
- Use FinRobot only as a high-level conceptual reference.
- Do not optimise code to evade plagiarism or similarity detectors.
- Include honest attribution in NOTICE and README.
- Preserve applicable upstream licensing and notices if any upstream code is actually incorporated.
- Do not use FinRobot as the product name.

## 10. Explicit Scope Restrictions

Do NOT implement:

- SEC, NSE or BSE ingestion.
- yfinance, Finnhub or FMP integration.
- News or sentiment retrieval.
- Financial forecasting or probability prediction.
- Stock price targets.
- Citation verification or document-level provenance.
- DCF, DDM, LBO or M&A analysis.
- Portfolio management or paper trading.
- PDF research report generation.
- React, Tauri or desktop UI.
- Market Shock Arena.

These are outside the current scope.

## 11. Definition of Done

The implementation is complete only when:

1. Three distinct agents successfully analyse the same input.
2. All three execute concurrently.
3. Each produces a valid structured response.
4. The Judge receives all three outputs.
5. The Judge produces a balanced final thesis.
6. Both FastAPI and CLI execution work.
7. Automated tests pass without external API credentials.
8. A real LLM integration can be demonstrated using configured credentials.

Deliver the complete runnable source code, installation instructions, environment configuration, test commands and example input/output.

**Priority: Working functionality, clean architecture, reliable asynchronous execution and original implementation. Do not add features outside this scope.**
Put this in Phase 4 — Multi-Agent AI Research of your SignalDesk development roadmap.

However, I recommend splitting its implementation into two parts:
Phase	What to implement
Phase 4 — Multi-Agent Research	Bull, Bear and Macro agents, concurrent execution using asyncio.gather(), Pydantic schemas and orchestration.
Phase 5 — Judge & Validation	Consensus Judge, argument comparison, disagreement detection and final thesis validation.
