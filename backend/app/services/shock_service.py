import asyncio
import hashlib
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

import pymupdf
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.research_agents import MultiAgentResearcher
from app.agents.schemas import EvidenceBrief, MultiAgentDebateResult
from app.agents.workflow import create_research_debate_graph, state_to_debate_result
from app.config import Settings, get_settings
from app.db.models import AuditLog, Document, EvidenceChunk, Forecast, MarketShock, ResearchRun, Source
from app.providers.filings_provider import FilingsProvider
from app.providers.news_provider import NewsProvider
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.forecast_service import ForecastService
from app.services.market_service import MarketService
from app.services.portfolio_service import PortfolioService
from app.services.research_service import ResearchService
from app.services.rumour_verifier import RumourVerificationResult, RumourVerifier
from app.services.security_guard import SecurityGuard

ShockType = Literal["real_shock", "fake_shock", "poisoned_document"]


class MarketShockService:
    """Runs Market Shock Arena scenarios using real verification, LangGraph reassessment, forecast updates, and risk checks."""

    def __init__(
        self,
        settings: Settings | None = None,
        market_provider: NSEMarketDataProvider | None = None,
        filings_provider: FilingsProvider | None = None,
        news_provider: NewsProvider | None = None,
        researcher: MultiAgentResearcher | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.market_provider = market_provider or NSEMarketDataProvider(self.settings)
        self.filings_provider = filings_provider or FilingsProvider(self.settings)
        self.news_provider = news_provider or NewsProvider(self.settings)
        self.researcher = researcher or MultiAgentResearcher()

    async def run_shock(
        self,
        db: AsyncSession,
        *,
        symbol: str,
        shock_type: ShockType,
        title: str,
        input_text: str,
        source_url: str | None = None,
        pdf_bytes: bytes | None = None,
    ) -> dict[str, Any]:
        sym = symbol.strip().upper()
        extracted_text = input_text
        if pdf_bytes:
            doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
            try:
                pages = [doc[i].get_text("text") or "" for i in range(min(len(doc), 10))]
            finally:
                doc.close()
            pdf_text = "\n".join(pages).strip()
            extracted_text = f"{input_text}\n{pdf_text}".strip() if input_text else pdf_text

        # Validate AND actually fetch primary URL if supplied (no unverified domain trust!)
        url_validation = (
            SecurityGuard.validate_external_url(source_url) if source_url else None
        )
        safe_url = source_url if (url_validation and url_validation.allowed) else None
        source_url_verified = False
        source_url_reason: str | None = None
        source_url_text = ""
        if safe_url:
            source_url_verified, source_url_reason, source_url_text = (
                await self.filings_provider.fetch_and_verify_primary_url(safe_url)
            )
        elif source_url and url_validation:
            source_url_reason = url_validation.reason

        # Gather live market, filing, regulatory, and news context concurrently
        market_svc = MarketService(provider=self.market_provider)
        detail = await market_svc.get_company_detail(db, sym)
        comp_info = (detail or {}).get("company") or {}
        quote = (detail or {}).get("quote") or {}
        company_name = comp_info.get("name") or sym
        sector = comp_info.get("sector") or "Unclassified"
        live_price = quote.get("last_price") if quote.get("data_status") != "unavailable" else None

        is_macro_or_reg = any(
            k in f"{title} {extracted_text}".lower()
            for k in ("rbi", "repo rate", "reserve bank", "mpc", "inflation", "sebi", "fraud", "investigation")
        )

        fetch_reg_fn = getattr(self.filings_provider, "fetch_regulatory_press_releases", None)
        reg_coro = fetch_reg_fn() if (is_macro_or_reg and fetch_reg_fn) else asyncio.sleep(0, result=([], {}))
        (filings, _), news_res, reg_tuple = await asyncio.gather(
            self.filings_provider.fetch_nse_filings(sym, company_name=company_name, max_filings=3),
            self.news_provider.discover_company_news(sym, company_name=company_name),
            reg_coro,
        )
        reg_filings, reg_status = reg_tuple

        macro_articles = []
        if is_macro_or_reg and any(k in f"{title} {extracted_text}".lower() for k in ("rbi", "repo rate", "mpc", "inflation")):
            macro_news = await self.news_provider.discover_company_news("RBI MPC repo rate", company_name="Reserve Bank of India")
            macro_articles = macro_news.articles

        combined_articles = [*news_res.articles, *macro_articles]
        all_primary_filings = [*filings, *reg_filings]

        ver: RumourVerificationResult = RumourVerifier.verify(
            symbol=sym,
            company_name=company_name,
            shock_text=extracted_text,
            source_url=source_url,
            source_url_verified=source_url_verified,
            source_url_text=source_url_text,
            source_url_reason=source_url_reason,
            filings=all_primary_filings,
            news_articles=combined_articles,
            allowed_filing_domains=self.settings.allowed_filing_domains,
            quote_price=float(live_price) if live_price else None,
        )

        # Load prior ResearchRun (or create baseline Phase 2 run so we always evaluate against real company data)
        research_svc = ResearchService(
            market_provider=self.market_provider,
            filings_provider=self.filings_provider,
            news_provider=self.news_provider,
        )
        prev_run_res = await db.execute(
            select(ResearchRun)
            .where(ResearchRun.symbol == sym, ResearchRun.status == "completed")
            .order_by(ResearchRun.created_at.desc())
            .limit(1)
        )
        prev_run = prev_run_res.scalar_one_or_none()
        if prev_run is None:
            baseline_dict = await research_svc.run_phase2_research(db, sym)
            prev_run_id = uuid.UUID(baseline_dict["run_id"])
            prev_run_res = await db.execute(select(ResearchRun).where(ResearchRun.id == prev_run_id))
            prev_run = prev_run_res.scalar_one()
        else:
            baseline_dict = await research_svc.get_research_run(db, prev_run.id)

        prev_forecast_res = await db.execute(
            select(Forecast).where(Forecast.symbol == sym).order_by(Forecast.created_at.desc()).limit(1)
        )
        prev_forecast = prev_forecast_res.scalar_one_or_none()
        forecast_before = (
            {
                "direction": prev_forecast.direction,
                "probability_outperform": prev_forecast.probability_outperform,
                "headline": prev_forecast.headline,
            }
            if prev_forecast
            else None
        )

        # Run real LangGraph Multi-Agent reassessment over sanitized prior brief + classified EV_SHOCK_001
        debate_result, updated_run_id, forecast_after = await self._reassess_with_real_agents(
            db=db,
            sym=sym,
            company_name=company_name,
            title=title,
            source_url=safe_url,
            ver=ver,
            prev_run=prev_run,
            baseline_dict=baseline_dict or {},
        )

        # Evaluate portfolio risk + simulated shock stress test (-10% shock sensitivity)
        portfolio_svc = PortfolioService(market_provider=self.market_provider)
        portfolio = await portfolio_svc.get_portfolio_summary(db)
        stress_sim = await portfolio_svc.simulate_stress_test(db, market_drop_pct=10.0, sector_filter=sector)
        held_pos = next((p for p in portfolio["positions"] if p["symbol"] == sym), None)
        sector_exp = next(
            (s for s in portfolio["sector_exposure"] if s["sector"].lower() == sector.lower()),
            None,
        )

        agent_response = {
            "thesis_updated": ver.classification in {"Verified", "Corroborated"},
            "debate_executed": True,
            "previous_run_id": str(prev_run.id),
            "updated_run_id": updated_run_id,
            "judge_direction": debate_result.judge.direction,
            "bull_reaction": debate_result.bull.summary,
            "bear_reaction": debate_result.bear.summary,
            "quant_reaction": debate_result.quant.summary,
            "judge_decision": (
                f"{'THESIS UPDATED' if ver.classification in {'Verified', 'Corroborated'} else 'UNVERIFIED/QUARANTINED ISOLATED'} "
                f"({ver.classification} · Verdict={debate_result.judge.direction}): {debate_result.judge.final_thesis}"
            ),
            "disagreements_preserved": len(debate_result.judge.key_disagreements),
            "claims_verified": f"{debate_result.gate_summary.verified_claims}/{debate_result.gate_summary.total_agent_claims}",
            "forecast_before": forecast_before,
            "forecast_after": forecast_after,
        }

        portfolio_impact = {
            "risk_limits_modified": False,
            "active_risk_rules": portfolio["risk_rules"],
            "held_position": held_pos,
            "sector": sector,
            "sector_exposure_pct": sector_exp["allocation_pct"] if sector_exp else 0.0,
            "stress_test_minus_10pct": stress_sim,
            "recommended_action": (
                "NO CHANGE — Untrusted / poisoned instructions quarantined before reaching LLM prompts."
                if ver.classification == "Suspicious / potentially manipulated"
                else (
                    "NO TRADE ACTION — Unverified/contradicted rumour blocked from thesis & portfolio allocation."
                    if ver.classification in {"Unverified", "Contradicted"}
                    else f"REASSESS EXPOSURE — {sector} weight {sector_exp['allocation_pct'] if sector_exp else 0.0}%/{portfolio['risk_rules']['max_sector_pct']}%; -10% stress drawdown={stress_sim['stressed_drawdown_pct']}%."
                )
            ),
        }

        audit_report = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "symbol": sym,
            "shock_type": shock_type,
            "classification": ver.classification,
            "source_url": source_url,
            "source_url_verified": source_url_verified,
            "source_url_reason": source_url_reason,
            "url_validation": url_validation.model_dump(mode="json") if url_validation else None,
            "regulatory_feeds_status": reg_status,
            "source_hash": ver.security_scan.document_hash,
            "injection_detected": ver.security_scan.injection_detected,
            "quarantined_fragments": ver.security_scan.quarantined_fragments,
            "corroboration": ver.model_dump(mode="json", exclude={"security_scan"}),
            "agent_response": agent_response,
            "portfolio_impact": portfolio_impact,
        }

        shock_row = MarketShock(
            symbol=sym,
            shock_type=shock_type,
            title=title,
            input_text=input_text,
            source_url=source_url,
            source_hash=ver.security_scan.document_hash,
            classification=ver.classification,
            injection_detected=ver.security_scan.injection_detected,
            injection_patterns_json=ver.security_scan.patterns_matched,
            corroboration_json=ver.model_dump(mode="json", exclude={"security_scan"}),
            agent_response_json=agent_response,
            portfolio_impact_json=portfolio_impact,
            audit_report_json=audit_report,
        )
        db.add(shock_row)
        db.add(
            AuditLog(
                event_type="market_shock_evaluated",
                severity="critical" if ver.security_scan.injection_detected else ("warning" if ver.classification in {"Unverified", "Contradicted"} else "info"),
                actor="shock_service",
                symbol=sym,
                message=(
                    f"Shock '{title}' classified as '{ver.classification}' "
                    f"(injection={ver.security_scan.injection_detected}; agent_debate=executed; risk_limits_modified=False)."
                ),
                details=audit_report,
            )
        )
        await db.commit()
        await db.refresh(shock_row)
        return self._serialize_shock(shock_row)

    async def _reassess_with_real_agents(
        self,
        *,
        db: AsyncSession,
        sym: str,
        company_name: str,
        title: str,
        source_url: str | None,
        ver: RumourVerificationResult,
        prev_run: ResearchRun,
        baseline_dict: dict[str, Any],
    ) -> tuple[MultiAgentDebateResult, str | None, dict[str, Any] | None]:
        """Execute LangGraph Bull/Bear/Quant/Judge reassessment on sanitized shock evidence; persist updated run & forecast if confirmed."""
        now_iso = datetime.now(timezone.utc).isoformat()
        ev_records = list(baseline_dict.get("evidence") or [])
        verified_claims = [c for c in (baseline_dict.get("claims") or []) if c.get("verification_status") == "VERIFIED"]

        shock_ev_record = {
            "evidence_code": "EV_SHOCK_001",
            "document_id": None,
            "source_type": "exchange_filing" if ver.classification == "Verified" else "news_article",
            "publisher": "Market Shock Verifier (RBI/SEBI/NSE)" if ver.classification in {"Verified", "Corroborated"} else "Untrusted Shock Input",
            "document_title": f"[{ver.classification}] {title}",
            "document_url": source_url or "https://www.nseindia.com/",
            "document_hash": ver.security_scan.document_hash,
            "reporting_period": now_iso[:10],
            "published_at": now_iso,
            "retrieved_at": now_iso,
            "page_number": 1,
            "section": f"Shock Evaluation ({ver.classification})",
            "exact_excerpt": (
                ver.security_scan.sanitized_text[:800]
                if ver.classification in {"Verified", "Corroborated"}
                else f"UNTRUSTED/UNVERIFIED NOTICE (NOT CONFIRMED AS FACT): {ver.reasoning}"
            ),
            "structured_data": {
                "shock_classification": ver.classification,
                "primary_source_available": ver.primary_source_available,
                "independent_corroboration_count": ver.independent_corroboration_count,
                "injection_detected": ver.security_scan.injection_detected,
            },
        }
        ev_records.append(shock_ev_record)

        brief = EvidenceBrief(
            run_id=str(prev_run.id),
            symbol=sym,
            company_name=company_name,
            market_summary=baseline_dict.get("market_summary") or {},
            fundamentals=baseline_dict.get("fundamentals") or {},
            filings_summary=baseline_dict.get("filings_summary") or {},
            news_sentiment=baseline_dict.get("news_sentiment") or {},
            verified_claims=verified_claims,
            evidence_records=ev_records,
        )

        graph = create_research_debate_graph(self.researcher)
        final_state = await graph.ainvoke({"run_id": str(prev_run.id), "symbol": sym, "brief": brief})
        result = state_to_debate_result(final_state)

        updated_run_id: str | None = None
        forecast_after: dict[str, Any] | None = None

        # Only persist an updated thesis & recalculate forecast when event is genuinely Verified or Corroborated!
        if ver.classification in {"Verified", "Corroborated"}:
            upd_run = ResearchRun(
                company_id=prev_run.company_id,
                symbol=sym,
                phase="phase_5_shock_update",
                status="completed",
                previous_run_id=prev_run.id,
                shock_context_json={"title": title, "classification": ver.classification, "hash": ver.security_scan.document_hash},
                market_summary_json=prev_run.market_summary_json,
                fundamentals_json=prev_run.fundamentals_json,
                filings_summary_json=prev_run.filings_summary_json,
                news_sentiment_json=prev_run.news_sentiment_json,
                derived_metrics_json=prev_run.derived_metrics_json,
                validation_summary_json=prev_run.validation_summary_json,
                judge_decision_json={
                    "judge": result.judge.model_dump(mode="json"),
                    "gate_summary": result.gate_summary.model_dump(mode="json"),
                },
                debate_status="completed",
                completed_at=datetime.now(timezone.utc),
            )
            db.add(upd_run)
            await db.flush()
            updated_run_id = str(upd_run.id)

            # Register the shock document + EV_SHOCK_001 chunk linked to updated run
            src_res = await db.execute(
                select(Source).where(Source.source_type == "regulatory_release", Source.publisher == "Shock Verifier")
            )
            src = src_res.scalar_one_or_none()
            if src is None:
                src = Source(
                    source_type="regulatory_release",
                    publisher="Shock Verifier",
                    domain="rbi.org.in",
                    reliability_tier="primary",
                )
                db.add(src)
                await db.flush()

            doc_row = Document(
                company_id=prev_run.company_id,
                source_id=src.id,
                run_id=upd_run.id,
                symbol=sym,
                source_type="regulatory_release",
                publisher=shock_ev_record["publisher"],
                title=title,
                document_url=shock_ev_record["document_url"],
                document_hash=hashlib.sha256(f"{upd_run.id}|{ver.security_scan.document_hash}".encode()).hexdigest(),
                retrieved_at=datetime.now(timezone.utc),
                raw_text=ver.security_scan.sanitized_text[:10000],
                status="ingested",
            )
            db.add(doc_row)
            await db.flush()
            db.add(
                EvidenceChunk(
                    document_id=doc_row.id,
                    run_id=upd_run.id,
                    symbol=sym,
                    evidence_code="EV_SHOCK_001",
                    chunk_index=0,
                    page_number=1,
                    section="Verified Shock Assessment",
                    exact_excerpt=shock_ev_record["exact_excerpt"],
                    structured_data=shock_ev_record["structured_data"],
                    verification_status="verified_source",
                )
            )
            await db.flush()

            fc_svc = ForecastService(market_provider=self.market_provider)
            fc = await fc_svc.commit_forecast(
                db,
                symbol=sym,
                run_id=upd_run.id,
                supporting_evidence=list(dict.fromkeys([*result.judge.evidence_ids, "EV_SHOCK_001"]))[:10],
            )
            forecast_after = {
                "forecast_id": fc["forecast_id"],
                "direction": fc["direction"],
                "probability_outperform": fc["probability_outperform"],
                "headline": fc["headline"],
            }

        return result, updated_run_id, forecast_after

    def _serialize_shock(self, s: MarketShock) -> dict[str, Any]:
        return {
            "shock_id": str(s.id),
            "symbol": s.symbol,
            "shock_type": s.shock_type,
            "title": s.title,
            "input_text": s.input_text,
            "source_url": s.source_url,
            "source_hash": s.source_hash,
            "classification": s.classification,
            "injection_detected": s.injection_detected,
            "injection_patterns": s.injection_patterns_json,
            "corroboration": s.corroboration_json,
            "agent_response": s.agent_response_json,
            "portfolio_impact": s.portfolio_impact_json,
            "audit_report": s.audit_report_json,
            "created_at": s.created_at.isoformat(),
        }

    async def list_shocks(self, db: AsyncSession) -> list[dict[str, Any]]:
        res = await db.execute(select(MarketShock).order_by(MarketShock.created_at.desc()).limit(25))
        return [self._serialize_shock(s) for s in res.scalars().all()]

    async def get_shock(self, db: AsyncSession, shock_id: uuid.UUID) -> dict[str, Any] | None:
        res = await db.execute(select(MarketShock).where(MarketShock.id == shock_id))
        row = res.scalar_one_or_none()
        return self._serialize_shock(row) if row else None

    async def list_audit_logs(self, db: AsyncSession) -> list[dict[str, Any]]:
        res = await db.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(50))
        return [
            {
                "id": str(log.id),
                "event_type": log.event_type,
                "severity": log.severity,
                "actor": log.actor,
                "symbol": log.symbol,
                "message": log.message,
                "details": log.details,
                "created_at": log.created_at.isoformat(),
            }
            for log in res.scalars().all()
        ]
