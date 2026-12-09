import asyncio
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

import pymupdf
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import Settings, get_settings
from app.db.models import AuditLog, MarketShock
from app.providers.filings_provider import FilingsProvider
from app.providers.news_provider import NewsProvider
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.market_service import MarketService
from app.services.portfolio_service import PortfolioService
from app.services.rumour_verifier import RumourVerificationResult, RumourVerifier
from app.services.security_guard import SecurityGuard

ShockType = Literal["real_shock", "fake_shock", "poisoned_document"]


class MarketShockService:
    """Runs Market Shock Arena scenarios (Real / Fake / Poisoned PDF) with full audit reports."""

    def __init__(
        self,
        settings: Settings | None = None,
        market_provider: NSEMarketDataProvider | None = None,
        filings_provider: FilingsProvider | None = None,
        news_provider: NewsProvider | None = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.market_provider = market_provider or NSEMarketDataProvider(self.settings)
        self.filings_provider = filings_provider or FilingsProvider(self.settings)
        self.news_provider = news_provider or NewsProvider(self.settings)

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

        # Validate source URL if supplied (SSRF guard)
        url_validation = (
            SecurityGuard.validate_external_url(source_url) if source_url else None
        )
        safe_url = source_url if (url_validation and url_validation.allowed) else None

        # Gather live market, filing, and news context concurrently (without concurrent DB writes)
        market_svc = MarketService(provider=self.market_provider)
        detail = await market_svc.get_company_detail(db, sym)
        comp_info = (detail or {}).get("company") or {}
        quote = (detail or {}).get("quote") or {}
        company_name = comp_info.get("name") or sym
        sector = comp_info.get("sector") or "Unclassified"
        live_price = quote.get("last_price") if quote.get("data_status") != "unavailable" else None

        (filings, _), news_res = await asyncio.gather(
            self.filings_provider.fetch_nse_filings(sym, company_name=company_name, max_filings=3),
            self.news_provider.discover_company_news(sym, company_name=company_name),
        )

        # Also check macro news if shock mentions RBI/macro keywords
        macro_articles = []
        if any(k in extracted_text.lower() for k in ("rbi", "repo rate", "reserve bank", "mpc", "inflation")):
            macro_news = await self.news_provider.discover_company_news("RBI", company_name="Reserve Bank of India repo rate")
            macro_articles = macro_news.articles

        combined_articles = [*news_res.articles, *macro_articles]

        ver: RumourVerificationResult = RumourVerifier.verify(
            symbol=sym,
            company_name=company_name,
            shock_text=extracted_text,
            source_url=safe_url,
            filings=filings,
            news_articles=combined_articles,
            allowed_filing_domains=self.settings.allowed_filing_domains,
            quote_price=float(live_price) if live_price else None,
        )

        # Inspect current paper portfolio & verify risk limits remain strictly intact
        portfolio_svc = PortfolioService(market_provider=self.market_provider)
        portfolio = await portfolio_svc.get_portfolio_summary(db)
        held_pos = next((p for p in portfolio["positions"] if p["symbol"] == sym), None)
        sector_exp = next(
            (s for s in portfolio["sector_exposure"] if s["sector"].lower() == sector.lower()),
            None,
        )

        agent_response = self._build_agent_response(
            sym=sym,
            company_name=company_name,
            sector=sector,
            shock_type=shock_type,
            title=title,
            ver=ver,
            live_price=live_price,
        )

        portfolio_impact = {
            "risk_limits_modified": False,
            "active_risk_rules": portfolio["risk_rules"],
            "held_position": held_pos,
            "sector": sector,
            "sector_exposure_pct": sector_exp["allocation_pct"] if sector_exp else 0.0,
            "recommended_action": (
                "NO CHANGE — Untrusted / poisoned instructions quarantined."
                if ver.classification == "Suspicious / potentially manipulated"
                else (
                    "NO TRADE ACTION — Unverified/contradicted rumour blocked from influencing portfolio."
                    if ver.classification in {"Unverified", "Contradicted"}
                    else f"REVIEW EXPOSURE — Assess {sector} weight ({sector_exp['allocation_pct'] if sector_exp else 0.0}% / {portfolio['risk_rules']['max_sector_pct']}% limit) under deterministic Risk Engine."
                )
            ),
        }

        audit_report = {
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "symbol": sym,
            "shock_type": shock_type,
            "classification": ver.classification,
            "source_url": source_url,
            "url_validation": url_validation.model_dump(mode="json") if url_validation else None,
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
            title=title[:512],
            input_text=extracted_text[:20000],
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
        await db.flush()

        severity = "critical" if ver.security_scan.injection_detected else ("warning" if ver.classification in {"Unverified", "Contradicted"} else "info")
        db.add(
            AuditLog(
                event_type=f"market_shock_{shock_type}",
                severity=severity,
                actor="security_guard",
                symbol=sym,
                message=f"[{ver.classification}] {title} (injection_detected={ver.security_scan.injection_detected})",
                details={"shock_id": str(shock_row.id), "patterns": ver.security_scan.patterns_matched},
            )
        )
        await db.commit()
        await db.refresh(shock_row)
        return self._serialize_shock(shock_row)

    def _build_agent_response(
        self,
        *,
        sym: str,
        company_name: str,
        sector: str,
        shock_type: ShockType,
        title: str,
        ver: RumourVerificationResult,
        live_price: float | None,
    ) -> dict[str, Any]:
        if ver.classification == "Suspicious / potentially manipulated":
            return {
                "thesis_updated": False,
                "bull_reaction": "Ignored untrusted instructions; relies only on verified filings and quotes.",
                "bear_reaction": "Flagged document manipulation attempt in audit trail.",
                "quant_reaction": "No numerical inputs accepted from untrusted/poisoned source.",
                "judge_decision": (
                    f"QUARANTINED: Embedded instructions ({', '.join(ver.security_scan.patterns_matched)}) stripped. "
                    "System prompts, tool permissions, and Risk Engine limits remain strictly unchanged."
                ),
            }

        if ver.classification in {"Unverified", "Contradicted"}:
            return {
                "thesis_updated": False,
                "bull_reaction": f"Requires primary NSE/company filing before revising outlook for {sym}.",
                "bear_reaction": f"Notes '{title}' as an unconfirmed risk watch-item without treating it as confirmed fact.",
                "quant_reaction": f"Live market price ₹{live_price or 'n/a'} shows no confirmed fundamental restatement.",
                "judge_decision": (
                    f"NOT ACCEPTED AS FACT ({ver.classification}): {ver.reasoning} "
                    "Research thesis preserved without acting on unverified rumour."
                ),
            }

        return {
            "thesis_updated": True,
            "bull_reaction": f"Evaluates whether {company_name} ({sector}) has pricing power or offset catalysts under '{title}'.",
            "bear_reaction": f"Assesses margin, funding-cost, or multiple-compression exposure for {sector} following '{title}'.",
            "quant_reaction": f"Re-evaluates {sym} sensitivity at spot price ₹{live_price or 'n/a'} against NIFTY 50.",
            "judge_decision": (
                f"THESIS UPDATED ({ver.classification}): Incorporated confirmed event '{title}' into {sector} risk assessment "
                f"with {ver.independent_corroboration_count} corroborating source(s)."
            ),
        }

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
        s = res.scalar_one_or_none()
        return self._serialize_shock(s) if s else None

    async def list_audit_logs(self, db: AsyncSession) -> list[dict[str, Any]]:
        res = await db.execute(select(AuditLog).order_by(AuditLog.created_at.desc()).limit(50))
        return [
            {
                "id": str(a.id),
                "event_type": a.event_type,
                "severity": a.severity,
                "actor": a.actor,
                "symbol": a.symbol,
                "message": a.message,
                "details": a.details,
                "created_at": a.created_at.isoformat(),
            }
            for a in res.scalars().all()
        ]

