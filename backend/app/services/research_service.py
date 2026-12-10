import asyncio
import hashlib
import json
import uuid
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import (
    AuditLog,
    Company,
    Document,
    EvidenceChunk,
    ResearchClaim,
    ResearchRun,
    Source,
)
from app.providers.filings_provider import FilingsProvider, FundamentalsPackage
from app.providers.news_provider import NewsProvider
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.beginner_explainer import build_beginner_explanation
from app.services.evidence_engine import (
    ClaimCandidate,
    ClaimValidator,
    EvidenceRecordDTO,
    compute_text_embedding,
    cosine_similarity,
)
from app.services.market_service import MarketService
from app.services.price_research import PriceTechnicals, fetch_price_technicals
from app.services.security_guard import SecurityGuard
from app.services.sentiment import (
    MultiSourceSentimentSummary,
    SentimentSummary,
    analyze_filing_sentiment,
    analyze_news_sentiment,
    combine_multi_source_sentiment,
)


class ResearchService:
    """Phase 2 Research & Evidence Engine: researches filings, prices, news & sentiment with neat validation."""

    def __init__(
        self,
        market_provider: NSEMarketDataProvider | None = None,
        filings_provider: FilingsProvider | None = None,
        news_provider: NewsProvider | None = None,
    ) -> None:
        self.market_provider = market_provider or NSEMarketDataProvider()
        self.filings_provider = filings_provider or FilingsProvider()
        self.news_provider = news_provider or NewsProvider()

    async def _get_or_create_source(
        self,
        db: AsyncSession,
        *,
        source_type: str,
        publisher: str,
        domain: str,
        reliability_tier: str,
    ) -> Source:
        stmt = select(Source).where(
            Source.source_type == source_type,
            Source.publisher == publisher[:128],
            Source.domain == domain[:255],
        )
        res = await db.execute(stmt)
        src = res.scalar_one_or_none()
        if src is None:
            src = Source(
                source_type=source_type,
                publisher=publisher[:128],
                domain=domain[:255],
                reliability_tier=reliability_tier,
            )
            db.add(src)
            await db.flush()
        return src

    async def _get_or_create_company(
        self, db: AsyncSession, symbol: str, fundamentals: FundamentalsPackage | None = None
    ) -> Company:
        res = await db.execute(select(Company).where(Company.symbol == symbol))
        company = res.scalar_one_or_none()
        if company is None:
            company = Company(
                symbol=symbol,
                exchange="NSE",
                name=(fundamentals.company_name if fundamentals else None) or symbol,
                sector=fundamentals.sector if fundamentals else None,
                industry=fundamentals.industry if fundamentals else None,
                resolved_via="NSE_MCP",
            )
            db.add(company)
            await db.flush()
        elif fundamentals:
            if fundamentals.company_name and (not company.name or company.name == company.symbol):
                company.name = fundamentals.company_name
            if fundamentals.sector and not company.sector:
                company.sector = fundamentals.sector
            if fundamentals.industry and not company.industry:
                company.industry = fundamentals.industry
        return company

    async def _persist_evidence_doc(
        self,
        db: AsyncSession,
        *,
        company: Company,
        run: ResearchRun,
        sym: str,
        evidence_by_code: dict[str, EvidenceRecordDTO],
        next_ev_code: Any,
        source_type: str,
        publisher: str,
        reliability_tier: str,
        title: str,
        document_url: str,
        document_hash: str,
        reporting_period: str | None,
        published_at: datetime | None,
        retrieved_at: datetime,
        raw_text: str,
        metadata_json: dict[str, Any],
        chunks_spec: list[dict[str, Any]],
    ) -> list[EvidenceRecordDTO]:
        """Persist a Source, Document, and hashed EvidenceChunks, registering DTOs."""
        domain = urlparse(document_url).netloc.lower() or "nseindia.in"
        src = await self._get_or_create_source(
            db, source_type=source_type, publisher=publisher, domain=domain, reliability_tier=reliability_tier
        )
        doc = Document(
            company_id=company.id,
            source_id=src.id,
            run_id=run.id,
            symbol=sym,
            source_type=source_type,
            publisher=publisher[:128],
            title=title[:512],
            document_url=document_url,
            document_hash=document_hash,
            reporting_period=reporting_period,
            published_at=published_at,
            retrieved_at=retrieved_at,
            raw_text=raw_text[:20000],
            metadata_json=metadata_json,
            status="ingested",
        )
        db.add(doc)
        await db.flush()

        created: list[EvidenceRecordDTO] = []
        for idx, ch in enumerate(chunks_spec):
            code = next_ev_code()
            excerpt = str(ch["exact_excerpt"])
            sdata = ch.get("structured_data") or {}
            db.add(
                EvidenceChunk(
                    document_id=doc.id,
                    run_id=run.id,
                    symbol=sym,
                    evidence_code=code,
                    chunk_index=idx,
                    page_number=ch.get("page_number"),
                    section=ch.get("section"),
                    exact_excerpt=excerpt,
                    structured_data=sdata,
                    embedding_vector=compute_text_embedding(excerpt),
                    verification_status="verified_source",
                )
            )
            dto = EvidenceRecordDTO(
                evidence_code=code,
                document_id=str(doc.id),
                source_type=source_type,
                publisher=publisher,
                document_title=title,
                document_url=document_url,
                document_hash=document_hash,
                reporting_period=reporting_period,
                published_at=published_at.isoformat() if published_at else None,
                retrieved_at=retrieved_at.isoformat(),
                page_number=ch.get("page_number"),
                section=ch.get("section"),
                exact_excerpt=excerpt,
                structured_data=sdata,
            )
            evidence_by_code[code] = dto
            created.append(dto)
        return created

    async def _ingest_market_section(
        self,
        db: AsyncSession,
        *,
        company: Company,
        run: ResearchRun,
        sym: str,
        quote_data: dict[str, Any],
        technicals: PriceTechnicals,
        history_to_date: Any,
        evidence_by_code: dict[str, EvidenceRecordDTO],
        next_ev_code: Any,
    ) -> str | None:
        """Persist NSE live/delayed quote & technical indicators as primary market evidence."""
        if not quote_data or quote_data.get("last_price") is None:
            return None
        q_hash = hashlib.sha256(json.dumps(quote_data, sort_keys=True, default=str).encode()).hexdigest()
        q_excerpt = (
            f"{sym} NSE Quote: Last Price ₹{quote_data['last_price']}, "
            f"Prev Close ₹{quote_data.get('previous_close')}, "
            f"Change {quote_data.get('percent_change')}%, "
            f"52W High ₹{quote_data.get('week_52_high')}, 52W Low ₹{quote_data.get('week_52_low')}."
        )
        tech_dict = technicals.model_dump(exclude={"raw_sources"})
        q_chunks = [
            {
                "page_number": 1,
                "section": "NSE Live/Delayed Market Quote & Technicals",
                "exact_excerpt": q_excerpt,
                "structured_data": {
                    "last_price": quote_data["last_price"],
                    "previous_close": quote_data.get("previous_close"),
                    "percent_change": quote_data.get("percent_change"),
                    "sma_20": technicals.sma_20,
                    "sma_50": technicals.sma_50,
                    "annualized_volatility_pct": technicals.annualized_volatility_pct,
                    "stock_return_3m_pct": technicals.stock_return_3m_pct,
                    "benchmark_return_3m_pct": technicals.benchmark_return_3m_pct,
                },
            }
        ]
        created = await self._persist_evidence_doc(
            db,
            company=company,
            run=run,
            sym=sym,
            evidence_by_code=evidence_by_code,
            next_ev_code=next_ev_code,
            source_type="market_data",
            publisher="NSE MCP",
            reliability_tier="primary",
            title=f"{sym} Market Quote & Technical Snapshot",
            document_url="https://mcp.nseindia.in/cmmkt/mcp",
            document_hash=q_hash,
            reporting_period=str(history_to_date or ""),
            published_at=datetime.fromisoformat(quote_data["event_timestamp"]) if quote_data.get("event_timestamp") else None,
            retrieved_at=datetime.now(UTC),
            raw_text=json.dumps({"quote": quote_data, "technicals": tech_dict}, default=str),
            metadata_json={"provider": "NSE_MCP", "data_status": quote_data.get("data_status")},
            chunks_spec=q_chunks,
        )
        return created[0].evidence_code

    async def _ingest_fundamental_section(
        self,
        db: AsyncSession,
        *,
        company: Company,
        run: ResearchRun,
        sym: str,
        company_name: str,
        fundamentals: FundamentalsPackage,
        evidence_by_code: dict[str, EvidenceRecordDTO],
        next_ev_code: Any,
    ) -> tuple[dict[str, str], list[str]]:
        """Persist quarterly and annual financial statements into evidence records."""
        fund_ev_by_period: dict[str, str] = {}
        if fundamentals.quarterly_rows:
            q_chunks = [
                {
                    "page_number": 1,
                    "section": f"Quarterly Financials ({row.period_end})",
                    "exact_excerpt": (
                        f"Period {row.period_end} ({fundamentals.currency}): "
                        f"Revenue={row.revenue}, OperatingIncome={row.operating_income}, "
                        f"NetIncome={row.net_income}, DilutedEPS={row.diluted_eps}, "
                        f"TotalDebt={row.total_debt}, Equity={row.stockholders_equity}, "
                        f"OperatingCashFlow={row.operating_cash_flow}."
                    ),
                    "structured_data": row.model_dump(),
                }
                for row in fundamentals.quarterly_rows
            ]
            created_q = await self._persist_evidence_doc(
                db,
                company=company,
                run=run,
                sym=sym,
                evidence_by_code=evidence_by_code,
                next_ev_code=next_ev_code,
                source_type="financial_statement",
                publisher=fundamentals.publisher,
                reliability_tier="verified_secondary",
                title=f"{company_name} ({sym}) Quarterly Financial Statements",
                document_url=fundamentals.source_url,
                document_hash=fundamentals.document_hash,
                reporting_period=fundamentals.quarterly_rows[0].period_end,
                published_at=None,
                retrieved_at=fundamentals.retrieved_at,
                raw_text=fundamentals.model_dump_json(),
                metadata_json={"yf_ticker": fundamentals.yf_ticker, "currency": fundamentals.currency},
                chunks_spec=q_chunks,
            )
            for row, ev_dto in zip(fundamentals.quarterly_rows, created_q, strict=False):
                fund_ev_by_period[row.period_end] = ev_dto.evidence_code

        annual_ev_codes: list[str] = []
        if fundamentals.annual_rows:
            a_chunks = [
                {
                    "page_number": 1,
                    "section": f"Annual Filing Statement ({row.period_end})",
                    "exact_excerpt": (
                        f"Annual Period {row.period_end} ({fundamentals.currency}): "
                        f"Revenue={row.revenue}, OperatingIncome={row.operating_income}, "
                        f"NetIncome={row.net_income}, DilutedEPS={row.diluted_eps}."
                    ),
                    "structured_data": row.model_dump(),
                }
                for row in fundamentals.annual_rows
            ]
            created_a = await self._persist_evidence_doc(
                db,
                company=company,
                run=run,
                sym=sym,
                evidence_by_code=evidence_by_code,
                next_ev_code=next_ev_code,
                source_type="financial_statement",
                publisher=fundamentals.publisher,
                reliability_tier="verified_secondary",
                title=f"{company_name} ({sym}) Annual Financial Statements",
                document_url=fundamentals.source_url,
                document_hash=hashlib.sha256(f"annual|{fundamentals.document_hash}".encode()).hexdigest(),
                reporting_period=fundamentals.annual_rows[0].period_end,
                published_at=None,
                retrieved_at=fundamentals.retrieved_at,
                raw_text=json.dumps([r.model_dump() for r in fundamentals.annual_rows]),
                metadata_json={"statement_type": "annual", "currency": fundamentals.currency},
                chunks_spec=a_chunks,
            )
            annual_ev_codes = [ev.evidence_code for ev in created_a]
        return fund_ev_by_period, annual_ev_codes

    async def _ingest_filings_section(
        self,
        db: AsyncSession,
        *,
        company: Company,
        run: ResearchRun,
        sym: str,
        company_name: str,
        filings: list[Any],
        corp_actions: list[dict[str, Any]],
        evidence_by_code: dict[str, EvidenceRecordDTO],
        next_ev_code: Any,
    ) -> tuple[list[str], list[dict[str, str]]]:
        """Persist parsed exchange/SEC filings and NSE corporate actions."""
        filing_ev_codes: list[str] = []
        filing_sentiment_inputs: list[dict[str, str]] = []
        for fdoc in filings:
            chunks_spec = [
                {
                    "page_number": ch.page_number,
                    "section": ch.section,
                    "exact_excerpt": ch.excerpt,
                    "structured_data": {"page_number": ch.page_number, "extraction_status": fdoc.extraction_status},
                }
                for ch in fdoc.chunks[:6]
            ]
            if not chunks_spec:
                continue
            created = await self._persist_evidence_doc(
                db,
                company=company,
                run=run,
                sym=sym,
                evidence_by_code=evidence_by_code,
                next_ev_code=next_ev_code,
                source_type=fdoc.source_type,
                publisher=fdoc.publisher,
                reliability_tier="primary",
                title=fdoc.title,
                document_url=fdoc.document_url,
                document_hash=fdoc.document_hash,
                reporting_period=None,
                published_at=fdoc.published_at,
                retrieved_at=fdoc.retrieved_at,
                raw_text="\n\n".join(c.excerpt for c in fdoc.chunks[:6]),
                metadata_json={"page_count": fdoc.page_count, "extraction_status": fdoc.extraction_status},
                chunks_spec=chunks_spec,
            )
            for ev in created:
                filing_ev_codes.append(ev.evidence_code)
                filing_sentiment_inputs.append(
                    {"title": fdoc.title, "source_type": "exchange_filing", "text": ev.exact_excerpt, "evidence_id": ev.evidence_code}
                )

        if corp_actions:
            ca_chunks = [
                {
                    "page_number": 1,
                    "section": f"Corporate Action ({ca.get('action_type')})",
                    "exact_excerpt": f"Ex-Date {ca.get('ex_date')}: [{ca.get('action_type')}] {ca.get('purpose')}",
                    "structured_data": ca,
                }
                for ca in corp_actions[:8]
            ]
            ca_hash = hashlib.sha256(json.dumps(corp_actions[:8], sort_keys=True).encode()).hexdigest()
            created_ca = await self._persist_evidence_doc(
                db,
                company=company,
                run=run,
                sym=sym,
                evidence_by_code=evidence_by_code,
                next_ev_code=next_ev_code,
                source_type="exchange_filing",
                publisher="NSE Bhavcopy MCP (Corporate Actions)",
                reliability_tier="primary",
                title=f"{company_name} ({sym}) Official NSE Corporate Actions",
                document_url="https://mcp.nseindia.in/bhavcopy/cm/mcp",
                document_hash=ca_hash,
                reporting_period=corp_actions[0].get("ex_date"),
                published_at=None,
                retrieved_at=datetime.now(UTC),
                raw_text=json.dumps(corp_actions[:8]),
                metadata_json={"count": len(corp_actions)},
                chunks_spec=ca_chunks,
            )
            for ev in created_ca:
                filing_ev_codes.append(ev.evidence_code)
                filing_sentiment_inputs.append(
                    {"title": ev.section or "Corporate Action", "source_type": "corporate_action", "text": ev.exact_excerpt, "evidence_id": ev.evidence_code}
                )
        return filing_ev_codes, filing_sentiment_inputs

    async def _ingest_news_section(
        self,
        db: AsyncSession,
        *,
        company: Company,
        run: ResearchRun,
        sym: str,
        articles: list[Any],
        evidence_by_code: dict[str, EvidenceRecordDTO],
        next_ev_code: Any,
    ) -> tuple[list[Any], dict[str, str], list[str]]:
        """Sanitize, quarantine injections in, and persist news articles as evidence."""
        hash_to_ev_code: dict[str, str] = {}
        news_ev_codes: list[str] = []
        sanitized_articles = []
        for art in articles[:15]:
            title_scan = SecurityGuard.scan_and_sanitize(art.title)
            snippet_scan = SecurityGuard.scan_and_sanitize(art.snippet)
            if title_scan.injection_detected or snippet_scan.injection_detected:
                db.add(
                    AuditLog(
                        event_type="news_prompt_injection_quarantined",
                        severity="critical",
                        actor="security_guard",
                        symbol=sym,
                        message=f"Quarantined injection patterns in news item '{title_scan.sanitized_text[:80]}'.",
                        details={
                            "url": art.url,
                            "patterns": list(dict.fromkeys([*title_scan.patterns_matched, *snippet_scan.patterns_matched])),
                        },
                    )
                )
            safe_art = art.model_copy(update={"title": title_scan.sanitized_text, "snippet": snippet_scan.sanitized_text})
            sanitized_articles.append(safe_art)
            created_n = await self._persist_evidence_doc(
                db,
                company=company,
                run=run,
                sym=sym,
                evidence_by_code=evidence_by_code,
                next_ev_code=next_ev_code,
                source_type="news_article",
                publisher=safe_art.publisher,
                reliability_tier="discovery",
                title=safe_art.title,
                document_url=safe_art.url,
                document_hash=safe_art.document_hash,
                reporting_period=None,
                published_at=safe_art.published_at,
                retrieved_at=safe_art.retrieved_at,
                raw_text=f"{safe_art.title}\n{safe_art.snippet}",
                metadata_json={"source_feed": safe_art.source_feed, "domain": safe_art.domain},
                chunks_spec=[
                    {
                        "page_number": 1,
                        "section": safe_art.source_feed,
                        "exact_excerpt": f"{safe_art.title} — {safe_art.snippet}",
                        "structured_data": {"publisher": safe_art.publisher, "source_feed": safe_art.source_feed},
                    }
                ],
            )
            ev_code = created_n[0].evidence_code
            hash_to_ev_code[safe_art.document_hash] = ev_code
            news_ev_codes.append(ev_code)
        return sanitized_articles, hash_to_ev_code, news_ev_codes

    async def run_phase2_research(self, db: AsyncSession, symbol: str) -> dict[str, Any]:
        """Run end-to-end live data, filing, news, sentiment, and claim-validated research for an NSE symbol."""
        sym = symbol.strip().upper()
        market_svc = MarketService(provider=self.market_provider)
        detail, technicals, fundamentals = await asyncio.gather(
            market_svc.get_company_detail(db, sym),
            fetch_price_technicals(self.market_provider, sym),
            self.filings_provider.fetch_fundamentals(sym),
        )
        history = await market_svc.get_history(db, sym, months=6)
        company = await self._get_or_create_company(db, sym, fundamentals)
        company_name = (detail["company"].get("name") if detail else None) or fundamentals.company_name or company.name or sym

        news_result, (filings, filings_status), (sec_filings, sec_status) = await asyncio.gather(
            self.news_provider.discover_company_news(sym, company_name=company_name),
            self.filings_provider.fetch_nse_filings(sym, company_name=company_name, max_filings=3),
            self.filings_provider.fetch_sec_filings(sym, company_name=company_name, max_filings=2),
        )
        filings = [*filings, *sec_filings]
        if sec_filings:
            filings_status = f"{filings_status}; SEC_EDGAR:{sec_status}"

        run = ResearchRun(company_id=company.id, symbol=sym, phase="phase_2", status="running")
        db.add(run)
        await db.flush()

        evidence_by_code: dict[str, EvidenceRecordDTO] = {}
        ev_counter = 1

        def _next_ev_code() -> str:
            nonlocal ev_counter
            code = f"EV_{ev_counter:03d}"
            ev_counter += 1
            return code

        quote_data = detail["quote"] if detail else {}
        quote_ev_code = await self._ingest_market_section(
            db, company=company, run=run, sym=sym, quote_data=quote_data, technicals=technicals, history_to_date=history.to_date, evidence_by_code=evidence_by_code, next_ev_code=_next_ev_code
        )
        fund_ev_by_period, annual_ev_codes = await self._ingest_fundamental_section(
            db, company=company, run=run, sym=sym, company_name=company_name, fundamentals=fundamentals, evidence_by_code=evidence_by_code, next_ev_code=_next_ev_code
        )
        corp_actions = (detail or {}).get("corporate_actions") or []
        filing_ev_codes, filing_sentiment_inputs = await self._ingest_filings_section(
            db, company=company, run=run, sym=sym, company_name=company_name, filings=filings, corp_actions=corp_actions, evidence_by_code=evidence_by_code, next_ev_code=_next_ev_code
        )
        sanitized_articles, hash_to_ev_code, news_ev_codes = await self._ingest_news_section(
            db, company=company, run=run, sym=sym, articles=news_result.articles, evidence_by_code=evidence_by_code, next_ev_code=_next_ev_code
        )

        sentiment_summary: SentimentSummary = analyze_news_sentiment(sanitized_articles, hash_to_ev_code)
        filing_score, filing_sent_items = analyze_filing_sentiment(filing_sentiment_inputs)
        multi_sentiment: MultiSourceSentimentSummary = combine_multi_source_sentiment(sentiment_summary, filing_score, filing_sent_items)

        for art_item in sentiment_summary.articles:
            if art_item.evidence_id and art_item.evidence_id in evidence_by_code:
                evidence_by_code[art_item.evidence_id].structured_data["sentiment_score"] = art_item.score
                evidence_by_code[art_item.evidence_id].structured_data["sentiment_label"] = art_item.label
        for fil_item in filing_sent_items:
            if fil_item.evidence_id and fil_item.evidence_id in evidence_by_code:
                evidence_by_code[fil_item.evidence_id].structured_data["sentiment_score"] = fil_item.score
                evidence_by_code[fil_item.evidence_id].structured_data["sentiment_label"] = fil_item.label

        candidates = self._build_claim_candidates(
            sym=sym, company_name=company_name, quote_data=quote_data, quote_ev_code=quote_ev_code, technicals=technicals, fundamentals=fundamentals,
            fund_ev_by_period=fund_ev_by_period, annual_ev_codes=annual_ev_codes, filing_ev_codes=filing_ev_codes, corp_actions_count=len(corp_actions),
            pdf_filings_count=len(filings), sentiment_summary=sentiment_summary, multi_sentiment=multi_sentiment, news_ev_codes=news_ev_codes,
        )
        validated_claims, validation_summary = ClaimValidator.validate_all(candidates, evidence_by_code)
        for vc in validated_claims:
            db.add(ResearchClaim(run_id=run.id, symbol=sym, claim_text=vc.claim_text, claim_type=vc.claim_type, evidence_ids=vc.evidence_ids, formula=vc.formula, inputs_json=vc.inputs_json, computed_value=vc.computed_value, units=vc.units, reporting_period=vc.reporting_period, verification_status=vc.verification_status, validation_notes=vc.validation_notes))

        run.status = "completed"
        run.market_summary_json = {"quote": quote_data, "technicals": technicals.model_dump(mode="json", exclude={"raw_sources"}), "history_summary": history.summary, "history_days": history.trading_days}
        run.fundamentals_json = fundamentals.model_dump(mode="json")
        run.filings_summary_json = {
            "feed_status": filings_status, "filings_count": len(filings), "corporate_actions_count": len(corp_actions), "corporate_actions": corp_actions[:8],
            "filings": [{"title": f.title, "document_url": f.document_url, "document_hash": f.document_hash, "published_at": f.published_at.isoformat() if f.published_at else None, "retrieved_at": f.retrieved_at.isoformat(), "page_count": f.page_count, "extraction_status": f.extraction_status, "chunk_count": len(f.chunks)} for f in filings],
        }
        run.news_sentiment_json = {
            "feed_status": news_result.feed_status, "duplicates_removed": news_result.duplicates_removed, "canonical_source_count": news_result.canonical_source_count,
            "coordinated_burst_detected": news_result.coordinated_burst_detected, "syndication_clusters": news_result.syndication_clusters[:8],
            "sentiment": sentiment_summary.model_dump(mode="json"), "multi_source_sentiment": multi_sentiment.model_dump(mode="json"),
        }
        run.derived_metrics_json = [c.model_dump(mode="json") for c in validated_claims if c.claim_type == "derived"]
        run.validation_summary_json = validation_summary.model_dump(mode="json")
        run.completed_at = datetime.now(UTC)
        db.add(AuditLog(event_type="phase2_research_completed", severity="info", actor="research_service", symbol=sym, message=f"Phase 2 research completed for {sym}: {validation_summary.verified_count}/{validation_summary.total_claims} claims verified.", details={"run_id": str(run.id), "evidence_count": len(evidence_by_code)}))
        await db.commit()
        hydrated = await self.get_research_run(db, run.id)
        if hydrated is None:
            raise RuntimeError(f"Failed to reload committed ResearchRun '{run.id}'")
        return hydrated

    def _build_price_and_technical_claims(
        self,
        *,
        sym: str,
        company_name: str,
        quote_data: dict[str, Any],
        quote_ev_code: str | None,
        technicals: PriceTechnicals,
    ) -> list[ClaimCandidate]:
        """Build quote and moving-average claim candidates from live/historical price evidence."""
        claims: list[ClaimCandidate] = []
        if not (quote_ev_code and quote_data.get("last_price") is not None):
            return claims

        last_price = float(quote_data["last_price"])
        claims.append(
            ClaimCandidate(
                claim_text=f"{company_name} ({sym}) latest NSE price is ₹{last_price:,.2f} ({quote_data.get('percent_change')}% vs previous close).",
                claim_type="factual",
                evidence_ids=[quote_ev_code],
                units="INR",
                expected_assertions={"last_price": last_price},
            )
        )
        if technicals.sma_20 and technicals.sma_20 > 0:
            pct_vs_sma20 = round(((last_price - technicals.sma_20) / technicals.sma_20) * 100.0, 4)
            claims.append(
                ClaimCandidate(
                    claim_text=f"{sym} trades {pct_vs_sma20:+.2f}% relative to its 20-day simple moving average (₹{technicals.sma_20:,.2f}).",
                    claim_type="derived",
                    evidence_ids=[quote_ev_code],
                    formula="(last_price - sma_20) / sma_20 * 100",
                    formula_op="pct_change",
                    inputs_json={"current": last_price, "previous": technicals.sma_20},
                    computed_value=pct_vs_sma20,
                    units="%",
                )
            )
        return claims

    def _build_fundamental_claims(
        self,
        *,
        sym: str,
        fundamentals: FundamentalsPackage,
        fund_ev_by_period: dict[str, str],
    ) -> list[ClaimCandidate]:
        """Build factual and derived ratio claims from quarterly fundamental statements."""
        claims: list[ClaimCandidate] = []
        rows = fundamentals.quarterly_rows
        if not rows:
            return claims

        latest = rows[0]
        ev_latest = fund_ev_by_period.get(latest.period_end)
        if not ev_latest:
            return claims

        if latest.revenue is not None:
            claims.append(
                ClaimCandidate(
                    claim_text=f"For quarter ended {latest.period_end}, {sym} reported revenue of {latest.revenue:,.0f} {fundamentals.currency}.",
                    claim_type="factual",
                    evidence_ids=[ev_latest],
                    units=fundamentals.currency,
                    reporting_period=latest.period_end,
                    expected_assertions={"revenue": latest.revenue},
                )
            )
            if latest.operating_income is not None and latest.revenue > 0:
                op_margin = round((latest.operating_income / latest.revenue) * 100.0, 4)
                claims.append(
                    ClaimCandidate(
                        claim_text=f"Operating profit margin for {latest.period_end} was {op_margin:.2f}%.",
                        claim_type="derived",
                        evidence_ids=[ev_latest],
                        formula="(operating_income / revenue) * 100",
                        formula_op="ratio_pct",
                        inputs_json={"numerator": latest.operating_income, "denominator": latest.revenue},
                        computed_value=op_margin,
                        units="%",
                        reporting_period=latest.period_end,
                    )
                )
            if latest.net_income is not None and latest.revenue > 0:
                net_margin = round((latest.net_income / latest.revenue) * 100.0, 4)
                claims.append(
                    ClaimCandidate(
                        claim_text=f"Net profit margin for {latest.period_end} was {net_margin:.2f}%.",
                        claim_type="derived",
                        evidence_ids=[ev_latest],
                        formula="(net_income / revenue) * 100",
                        formula_op="ratio_pct",
                        inputs_json={"numerator": latest.net_income, "denominator": latest.revenue},
                        computed_value=net_margin,
                        units="%",
                        reporting_period=latest.period_end,
                    )
                )

        if latest.total_debt is not None and latest.stockholders_equity and latest.stockholders_equity > 0:
            d_to_e = round(latest.total_debt / latest.stockholders_equity, 4)
            claims.append(
                ClaimCandidate(
                    claim_text=f"Debt-to-Equity ratio as of {latest.period_end} stood at {d_to_e:.2f}x.",
                    claim_type="derived",
                    evidence_ids=[ev_latest],
                    formula="total_debt / stockholders_equity",
                    formula_op="ratio",
                    inputs_json={"numerator": latest.total_debt, "denominator": latest.stockholders_equity},
                    computed_value=d_to_e,
                    units="x",
                    reporting_period=latest.period_end,
                )
            )

        if latest.revenue is not None and len(rows) >= 2:
            comp = rows[4] if len(rows) >= 5 and rows[4].revenue else rows[1]
            comp_label = "YoY" if len(rows) >= 5 and comp is rows[4] else "QoQ"
            ev_comp = fund_ev_by_period.get(comp.period_end)
            if ev_comp and comp.revenue and comp.revenue > 0:
                rev_growth = round(((latest.revenue - comp.revenue) / abs(comp.revenue)) * 100.0, 4)
                claims.append(
                    ClaimCandidate(
                        claim_text=f"{comp_label} revenue change from {comp.period_end} to {latest.period_end} was {rev_growth:+.2f}%.",
                        claim_type="derived",
                        evidence_ids=[ev_latest, ev_comp],
                        formula="(current_revenue - prior_revenue) / prior_revenue * 100",
                        formula_op="pct_change",
                        inputs_json={"current": latest.revenue, "previous": comp.revenue},
                        computed_value=rev_growth,
                        units="%",
                        reporting_period=f"{comp.period_end} -> {latest.period_end}",
                    )
                )
        return claims

    def _build_disclosure_and_sentiment_claims(
        self,
        *,
        sym: str,
        annual_ev_codes: list[str],
        filing_ev_codes: list[str],
        corp_actions_count: int,
        pdf_filings_count: int,
        sentiment_summary: SentimentSummary,
        multi_sentiment: MultiSourceSentimentSummary,
        news_ev_codes: list[str],
    ) -> list[ClaimCandidate]:
        """Build exchange disclosure coverage and aggregated news/filing sentiment claims."""
        claims: list[ClaimCandidate] = []
        if filing_ev_codes or annual_ev_codes:
            claims.append(
                ClaimCandidate(
                    claim_text=(
                        f"Ingested {pdf_filings_count} NSE RSS filing PDF(s), {corp_actions_count} NSE corporate action(s), "
                        f"and {len(annual_ev_codes)} annual financial statement period(s) for {sym}."
                    ),
                    claim_type="factual",
                    evidence_ids=[*filing_ev_codes[:3], *annual_ev_codes[:2]],
                )
            )

        if sentiment_summary.article_count > 0 and news_ev_codes:
            scores = [a.score for a in sentiment_summary.articles]
            claims.append(
                ClaimCandidate(
                    claim_text=(
                        f"Across {sentiment_summary.article_count} deduplicated news articles, aggregate news sentiment is "
                        f"{sentiment_summary.overall_label} ({sentiment_summary.overall_score:+.3f}; "
                        f"{sentiment_summary.positive_count} positive, {sentiment_summary.neutral_count} neutral, "
                        f"{sentiment_summary.negative_count} negative)."
                    ),
                    claim_type="derived",
                    evidence_ids=news_ev_codes,
                    formula=sentiment_summary.formula,
                    formula_op="mean",
                    inputs_json={"values": scores},
                    computed_value=sentiment_summary.overall_score,
                    units="sentiment_score",
                )
            )

        if multi_sentiment.item_scores:
            ev_union = [
                *[a.evidence_id for a in sentiment_summary.articles if a.evidence_id],
                *[f.evidence_id for f in multi_sentiment.filing_items if f.evidence_id],
            ]
            if ev_union:
                claims.append(
                    ClaimCandidate(
                        claim_text=(
                            f"Combined multi-source sentiment across {len(ev_union)} news & filing item(s) is "
                            f"{multi_sentiment.combined_label} ({multi_sentiment.combined_score:+.3f}; "
                            f"news={multi_sentiment.news_score if multi_sentiment.news_score is not None else 'n/a'}, "
                            f"filings={multi_sentiment.filing_score if multi_sentiment.filing_score is not None else 'n/a'})."
                        ),
                        claim_type="derived",
                        evidence_ids=ev_union,
                        formula=multi_sentiment.formula,
                        formula_op="mean",
                        inputs_json={"values": multi_sentiment.item_scores},
                        computed_value=multi_sentiment.combined_score,
                        units="sentiment_score",
                    )
                )
        return claims

    def _build_claim_candidates(
        self,
        *,
        sym: str,
        company_name: str,
        quote_data: dict[str, Any],
        quote_ev_code: str | None,
        technicals: PriceTechnicals,
        fundamentals: FundamentalsPackage,
        fund_ev_by_period: dict[str, str],
        annual_ev_codes: list[str],
        filing_ev_codes: list[str],
        corp_actions_count: int,
        pdf_filings_count: int,
        sentiment_summary: SentimentSummary,
        multi_sentiment: MultiSourceSentimentSummary,
        news_ev_codes: list[str],
    ) -> list[ClaimCandidate]:
        """Assemble all candidate claims across price, fundamentals, disclosures, and sentiment."""
        return [
            *self._build_price_and_technical_claims(
                sym=sym,
                company_name=company_name,
                quote_data=quote_data,
                quote_ev_code=quote_ev_code,
                technicals=technicals,
            ),
            *self._build_fundamental_claims(
                sym=sym,
                fundamentals=fundamentals,
                fund_ev_by_period=fund_ev_by_period,
            ),
            *self._build_disclosure_and_sentiment_claims(
                sym=sym,
                annual_ev_codes=annual_ev_codes,
                filing_ev_codes=filing_ev_codes,
                corp_actions_count=corp_actions_count,
                pdf_filings_count=pdf_filings_count,
                sentiment_summary=sentiment_summary,
                multi_sentiment=multi_sentiment,
                news_ev_codes=news_ev_codes,
            ),
        ]

    async def get_research_run(self, db: AsyncSession, run_id: uuid.UUID) -> dict[str, Any] | None:
        """Load a complete persisted research run with evidence citations and beginner summary."""
        res = await db.execute(select(ResearchRun).where(ResearchRun.id == run_id))
        run = res.scalar_one_or_none()
        if run is None:
            return None

        claims_res = await db.execute(select(ResearchClaim).where(ResearchClaim.run_id == run_id))
        claims = claims_res.scalars().all()

        ev_res = await db.execute(
            select(EvidenceChunk, Document)
            .join(Document, EvidenceChunk.document_id == Document.id)
            .where(EvidenceChunk.run_id == run_id)
            .order_by(EvidenceChunk.evidence_code)
        )
        evidence_list = [
            {
                "id": str(chunk.id),
                "document_id": str(doc.id),
                "evidence_code": chunk.evidence_code,
                "source_type": doc.source_type,
                "publisher": doc.publisher,
                "document_title": doc.title,
                "document_url": doc.document_url,
                "document_hash": doc.document_hash,
                "reporting_period": doc.reporting_period,
                "published_at": doc.published_at.isoformat() if doc.published_at else None,
                "retrieved_at": doc.retrieved_at.isoformat(),
                "page_number": chunk.page_number,
                "section": chunk.section,
                "exact_excerpt": chunk.exact_excerpt,
                "structured_data": chunk.structured_data,
                "verification_status": chunk.verification_status,
            }
            for chunk, doc in ev_res.all()
        ]
        ev_lookup = {ev["evidence_code"]: ev for ev in evidence_list}

        def _resolve_citations(ev_ids: list[str] | None) -> list[dict[str, Any]]:
            links: list[dict[str, Any]] = []
            for eid in (ev_ids or []):
                ev = ev_lookup.get(eid)
                if ev:
                    links.append(
                        {
                            "evidence_code": ev["evidence_code"],
                            "document_id": ev["document_id"],
                            "document_title": ev["document_title"],
                            "document_url": ev["document_url"],
                            "document_hash": ev["document_hash"],
                            "publisher": ev["publisher"],
                            "page_number": ev["page_number"],
                            "section": ev["section"],
                            "passage": ev["exact_excerpt"],
                            "retrieved_at": ev["retrieved_at"],
                        }
                    )
            return links

        payload = {
            "run_id": str(run.id),
            "symbol": run.symbol,
            "phase": run.phase,
            "status": run.status,
            "debate_status": run.debate_status or "not_run",
            "created_at": run.created_at.isoformat(),
            "completed_at": run.completed_at.isoformat() if run.completed_at else None,
            "market_summary": run.market_summary_json,
            "fundamentals": run.fundamentals_json,
            "filings_summary": run.filings_summary_json,
            "news_sentiment": run.news_sentiment_json,
            "derived_metrics": run.derived_metrics_json,
            "validation_summary": run.validation_summary_json,
            "judge_decision": run.judge_decision_json,
            "claims": [
                {
                    "id": str(c.id),
                    "claim_text": c.claim_text,
                    "claim_type": c.claim_type,
                    "evidence_ids": c.evidence_ids,
                    "citations": _resolve_citations(c.evidence_ids),
                    "formula": c.formula,
                    "inputs_json": c.inputs_json,
                    "computed_value": c.computed_value,
                    "units": c.units,
                    "reporting_period": c.reporting_period,
                    "verification_status": c.verification_status,
                    "is_hallucination": c.verification_status == "HALLUCINATION" or not bool(c.evidence_ids),
                    "validation_notes": c.validation_notes,
                }
                for c in claims
            ],
            "evidence": evidence_list,
        }
        payload["beginner_summary"] = build_beginner_explanation(payload).model_dump(mode="json")
        return payload

    async def list_research_runs(self, db: AsyncSession, symbol: str | None = None) -> list[dict[str, Any]]:
        """List the 20 most recent research runs optionally filtered by NSE symbol."""
        stmt = select(ResearchRun).order_by(ResearchRun.created_at.desc()).limit(20)
        if symbol:
            stmt = stmt.where(ResearchRun.symbol == symbol.strip().upper())
        res = await db.execute(stmt)
        runs = res.scalars().all()
        return [
            {
                "run_id": str(r.id),
                "symbol": r.symbol,
                "phase": r.phase,
                "status": r.status,
                "created_at": r.created_at.isoformat(),
                "completed_at": r.completed_at.isoformat() if r.completed_at else None,
                "validation_summary": r.validation_summary_json,
            }
            for r in runs
        ]

    async def search_run_evidence(self, db: AsyncSession, run_id: uuid.UUID, query: str) -> list[dict[str, Any]]:
        """Rank a run's `EV_xxx` chunks by embedding cosine similarity plus exact lexical bonus."""
        q_emb = compute_text_embedding(query)
        ev_res = await db.execute(
            select(EvidenceChunk, Document)
            .join(Document, EvidenceChunk.document_id == Document.id)
            .where(EvidenceChunk.run_id == run_id)
        )
        scored = []
        q_lower = query.lower()
        for chunk, doc in ev_res.all():
            cos = cosine_similarity(q_emb, chunk.embedding_vector or [])
            lex_bonus = 0.25 if q_lower in chunk.exact_excerpt.lower() or q_lower in doc.title.lower() else 0.0
            scored.append(
                (
                    cos + lex_bonus,
                    {
                        "id": str(chunk.id),
                        "evidence_code": chunk.evidence_code,
                        "score": round(cos + lex_bonus, 4),
                        "source_type": doc.source_type,
                        "publisher": doc.publisher,
                        "document_title": doc.title,
                        "document_url": doc.document_url,
                        "document_hash": doc.document_hash,
                        "page_number": chunk.page_number,
                        "section": chunk.section,
                        "exact_excerpt": chunk.exact_excerpt,
                        "retrieved_at": doc.retrieved_at.isoformat(),
                    },
                )
            )
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return [item for _, item in scored]

    async def get_evidence_detail(self, db: AsyncSession, evidence_id: uuid.UUID) -> dict[str, Any] | None:
        """Fetch full provenance metadata and exact excerpt for a single `EvidenceChunk`."""
        res = await db.execute(
            select(EvidenceChunk, Document)
            .join(Document, EvidenceChunk.document_id == Document.id)
            .where(EvidenceChunk.id == evidence_id)
        )
        row = res.first()
        if not row:
            return None
        chunk, doc = row
        return {
            "id": str(chunk.id),
            "run_id": str(chunk.run_id) if chunk.run_id else None,
            "evidence_code": chunk.evidence_code,
            "symbol": chunk.symbol,
            "source_type": doc.source_type,
            "publisher": doc.publisher,
            "document_title": doc.title,
            "document_url": doc.document_url,
            "document_hash": doc.document_hash,
            "reporting_period": doc.reporting_period,
            "published_at": doc.published_at.isoformat() if doc.published_at else None,
            "retrieved_at": doc.retrieved_at.isoformat(),
            "page_number": chunk.page_number,
            "section": chunk.section,
            "exact_excerpt": chunk.exact_excerpt,
            "structured_data": chunk.structured_data,
            "verification_status": chunk.verification_status,
        }
