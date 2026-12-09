import asyncio
import hashlib
import logging
import math
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urlparse

import pymupdf  # PyMuPDF
import httpx
import yfinance as yf
from pydantic import BaseModel, Field

from app.config import Settings, get_settings
from app.services.security_guard import SecurityGuard

logger = logging.getLogger(__name__)


class FilingPageChunk(BaseModel):
    page_number: int
    section: str
    excerpt: str


class FilingDocumentRecord(BaseModel):
    symbol: str
    publisher: str
    source_type: str = "exchange_filing"
    title: str
    document_url: str
    document_hash: str
    published_at: datetime | None = None
    retrieved_at: datetime
    page_count: int = 0
    chunks: list[FilingPageChunk] = Field(default_factory=list)
    extraction_status: str = "parsed"


class QuarterlyFinancialRow(BaseModel):
    period_end: str
    revenue: float | None = None
    operating_income: float | None = None
    net_income: float | None = None
    diluted_eps: float | None = None
    operating_cash_flow: float | None = None
    free_cash_flow: float | None = None
    total_debt: float | None = None
    stockholders_equity: float | None = None


class FundamentalsPackage(BaseModel):
    symbol: str
    yf_ticker: str
    source_url: str
    publisher: str = "Yahoo Finance / NSE Filings"
    currency: str = "INR"
    retrieved_at: datetime
    data_status: str = "available"
    company_name: str | None = None
    sector: str | None = None
    industry: str | None = None
    market_cap: float | None = None
    trailing_pe: float | None = None
    trailing_eps: float | None = None
    quarterly_rows: list[QuarterlyFinancialRow] = Field(default_factory=list)
    annual_rows: list[QuarterlyFinancialRow] = Field(default_factory=list)
    calendar_info: dict[str, Any] = Field(default_factory=dict)
    document_hash: str
    error_message: str | None = None


def _safe_float(val: Any) -> float | None:
    if val is None:
        return None
    try:
        f = float(val)
        return None if math.isnan(f) or math.isinf(f) else round(f, 4)
    except (TypeError, ValueError):
        return None


def _parse_nse_rss_date(raw: str | None) -> datetime | None:
    if not raw:
        return None
    text = raw.strip()
    try:
        dt = parsedate_to_datetime(text)
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    for fmt in ("%d-%b-%Y %H:%M:%S", "%d-%b-%Y %H:%M", "%Y-%m-%d %H:%M:%S"):
        try:
            # NSE RSS timestamps are IST
            from zoneinfo import ZoneInfo

            return datetime.strptime(text, fmt).replace(tzinfo=ZoneInfo("Asia/Kolkata")).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def _extract_pdf_chunks(pdf_bytes: bytes, max_pages: int) -> tuple[int, list[FilingPageChunk]]:
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    try:
        total_pages = len(doc)
        chunks: list[FilingPageChunk] = []
        for idx in range(min(total_pages, max_pages)):
            page = doc[idx]
            text = re.sub(r"\s+", " ", page.get_text("text") or "").strip()
            if not text:
                continue
            # Split long page text into clean <=900 char sanitized evidence chunks
            for start in range(0, min(len(text), 2700), 900):
                raw_excerpt = text[start : start + 900].strip()
                if len(raw_excerpt) < 40:
                    continue
                scan = SecurityGuard.scan_and_sanitize(raw_excerpt)
                chunks.append(
                    FilingPageChunk(
                        page_number=idx + 1,
                        section=f"Page {idx + 1}" + (" [SANITIZED]" if scan.injection_detected else ""),
                        excerpt=scan.sanitized_text,
                    )
                )
        return total_pages, chunks
    finally:
        doc.close()


class FilingsProvider:
    """Fetches official NSE RSS filings (PyMuPDF extraction) and structured financial statements."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    def _is_allowed_filing_url(self, url: str) -> bool:
        return SecurityGuard.validate_external_url(
            url, allowed_domains=self.settings.allowed_filing_domains
        ).allowed

    async def fetch_nse_filings(
        self, symbol: str, company_name: str | None = None, max_filings: int = 3
    ) -> tuple[list[FilingDocumentRecord], str]:
        sym = symbol.strip().upper()
        retrieved_at = datetime.now(timezone.utc)

        # Build strict matching patterns for symbol and core company name words
        name_core = ""
        if company_name:
            cleaned = re.sub(r"\b(limited|ltd|india|industries|corporation|corp|inc)\b", "", company_name, flags=re.I)
            name_core = re.sub(r"\s+", " ", cleaned).strip().lower()

        matched_items: list[dict[str, Any]] = []
        feed_errors: list[str] = []

        for feed_url in [self.settings.nse_announcements_rss_url, self.settings.nse_financial_results_rss_url]:
            try:
                async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                    resp = await client.get(feed_url, headers={"User-Agent": "Mozilla/5.0"})
                    resp.raise_for_status()
                root = ET.fromstring(resp.content)
            except Exception as exc:
                feed_errors.append(f"{feed_url}: {type(exc).__name__}")
                continue

            for item in root.findall(".//item"):
                title = (item.findtext("title") or "").strip()
                link = (item.findtext("link") or "").strip()
                desc = (item.findtext("description") or "").strip()
                pub_raw = (item.findtext("pubDate") or "").strip()
                if not title or not link:
                    continue

                haystack = f"{title} {desc} {link}".lower()
                sym_match = bool(
                    re.search(rf"(?<![a-z0-9]){re.escape(sym.lower())}(?![a-z0-9])", haystack)
                    or f"/{sym.lower()}_" in link.lower()
                )
                name_match = bool(name_core and len(name_core) >= 4 and name_core in title.lower())
                if sym_match or name_match:
                    matched_items.append(
                        {
                            "title": title,
                            "link": link,
                            "desc": desc,
                            "published_at": _parse_nse_rss_date(pub_raw),
                        }
                    )

        # Deduplicate links & take latest
        seen_links: set[str] = set()
        unique_items: list[dict[str, Any]] = []
        for it in matched_items:
            if it["link"] in seen_links:
                continue
            seen_links.add(it["link"])
            unique_items.append(it)
            if len(unique_items) >= max_filings:
                break

        filings: list[FilingDocumentRecord] = []
        for it in unique_items:
            url = it["link"]
            title = it["title"]
            desc = it["desc"]
            pub_dt = it["published_at"]

            if url.lower().endswith(".pdf") and self._is_allowed_filing_url(url):
                try:
                    async with httpx.AsyncClient(timeout=12.0, follow_redirects=True) as client:
                        pdf_resp = await client.get(url, headers={"User-Agent": "Mozilla/5.0"})
                        pdf_resp.raise_for_status()
                        pdf_bytes = pdf_resp.content
                    if len(pdf_bytes) > self.settings.max_pdf_bytes:
                        raise ValueError("PDF exceeds max_pdf_bytes limit")
                    doc_hash = hashlib.sha256(pdf_bytes).hexdigest()
                    page_count, chunks = await asyncio.to_thread(
                        _extract_pdf_chunks, pdf_bytes, self.settings.max_pdf_pages_per_filing
                    )
                    if not chunks and desc:
                        chunks = [FilingPageChunk(page_number=1, section="Announcement Summary", excerpt=desc[:900])]
                    filings.append(
                        FilingDocumentRecord(
                            symbol=sym,
                            publisher="NSE Corporate Filings",
                            title=f"{title} — {desc[:120]}" if desc else title,
                            document_url=url,
                            document_hash=doc_hash,
                            published_at=pub_dt,
                            retrieved_at=retrieved_at,
                            page_count=page_count,
                            chunks=chunks,
                            extraction_status="parsed_pdf",
                        )
                    )
                    continue
                except Exception as exc:
                    logger.warning("Failed to parse NSE PDF %s: %s", url, exc)

            # Fallback to RSS metadata summary if URL is non-PDF or blocked
            text_excerpt = desc or title
            doc_hash = hashlib.sha256(f"{url}|{text_excerpt}".encode("utf-8")).hexdigest()
            filings.append(
                FilingDocumentRecord(
                    symbol=sym,
                    publisher="NSE Corporate Filings",
                    title=title,
                    document_url=url,
                    document_hash=doc_hash,
                    published_at=pub_dt,
                    retrieved_at=retrieved_at,
                    page_count=0,
                    chunks=[FilingPageChunk(page_number=1, section="Exchange Announcement", excerpt=text_excerpt[:900])],
                    extraction_status="rss_metadata_only",
                )
            )

        status = "available" if not feed_errors or filings else f"degraded ({'; '.join(feed_errors)})"
        return filings, status

    def _fetch_yfinance_sync(self, symbol: str) -> FundamentalsPackage:
        sym = symbol.strip().upper()
        yf_ticker = f"{sym}.NS"
        retrieved_at = datetime.now(timezone.utc)
        source_url = f"https://finance.yahoo.com/quote/{yf_ticker}/financials"

        try:
            ticker = yf.Ticker(yf_ticker)
            info = ticker.info or {}
            q_inc = ticker.quarterly_income_stmt
            q_bs = ticker.quarterly_balance_sheet
            q_cf = ticker.quarterly_cashflow
            a_inc = ticker.income_stmt
            a_bs = ticker.balance_sheet
            a_cf = ticker.cashflow

            def _pick_series(df: Any, candidates: list[str]) -> dict[str, float | None]:
                if df is None or getattr(df, "empty", True):
                    return {}
                row_label = None
                lower_map = {str(idx).lower(): idx for idx in df.index}
                for c in candidates:
                    if c.lower() in lower_map:
                        row_label = lower_map[c.lower()]
                        break
                if row_label is None:
                    return {}
                out: dict[str, float | None] = {}
                for col in df.columns:
                    p_str = col.strftime("%Y-%m-%d") if hasattr(col, "strftime") else str(col)[:10]
                    out[p_str] = _safe_float(df.loc[row_label, col])
                return out

            def _build_rows(inc: Any, bs: Any, cf: Any, limit: int) -> list[QuarterlyFinancialRow]:
                rev_map = _pick_series(inc, ["Total Revenue", "Operating Revenue"])
                op_inc_map = _pick_series(inc, ["Operating Income", "Total Operating Income As Reported", "EBIT"])
                net_inc_map = _pick_series(inc, ["Net Income", "Net Income Common Stockholders"])
                eps_map = _pick_series(inc, ["Diluted EPS", "Basic EPS"])
                ocf_map = _pick_series(cf, ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"])
                fcf_map = _pick_series(cf, ["Free Cash Flow"])
                debt_map = _pick_series(bs, ["Total Debt"])
                eq_map = _pick_series(bs, ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"])

                periods = sorted(
                    set(rev_map) | set(op_inc_map) | set(net_inc_map) | set(eq_map),
                    reverse=True,
                )[:limit]
                return [
                    QuarterlyFinancialRow(
                        period_end=p,
                        revenue=rev_map.get(p),
                        operating_income=op_inc_map.get(p),
                        net_income=net_inc_map.get(p),
                        diluted_eps=eps_map.get(p),
                        operating_cash_flow=ocf_map.get(p),
                        free_cash_flow=fcf_map.get(p),
                        total_debt=debt_map.get(p),
                        stockholders_equity=eq_map.get(p),
                    )
                    for p in periods
                ]

            rows = _build_rows(q_inc, q_bs, q_cf, limit=6)
            annual_rows = _build_rows(a_inc, a_bs, a_cf, limit=4)

            cal_clean: dict[str, Any] = {}
            try:
                raw_cal = ticker.calendar
                if isinstance(raw_cal, dict):
                    for k, v in raw_cal.items():
                        if isinstance(v, list):
                            cal_clean[str(k)] = [x.isoformat() if hasattr(x, "isoformat") else x for x in v]
                        elif hasattr(v, "isoformat"):
                            cal_clean[str(k)] = v.isoformat()
                        else:
                            cal_clean[str(k)] = v
            except Exception:
                pass

            payload_sig = f"{yf_ticker}|{len(rows)}|{len(annual_rows)}|{info.get('marketCap')}|{rows[0].period_end if rows else ''}"
            doc_hash = hashlib.sha256(payload_sig.encode("utf-8")).hexdigest()

            return FundamentalsPackage(
                symbol=sym,
                yf_ticker=yf_ticker,
                source_url=source_url,
                currency=str(info.get("financialCurrency") or info.get("currency") or "INR"),
                retrieved_at=retrieved_at,
                data_status="available" if rows or annual_rows or info.get("marketCap") else "unavailable",
                company_name=info.get("longName") or info.get("shortName"),
                sector=info.get("sector"),
                industry=info.get("industry"),
                market_cap=_safe_float(info.get("marketCap")),
                trailing_pe=_safe_float(info.get("trailingPE")),
                trailing_eps=_safe_float(info.get("trailingEps")),
                quarterly_rows=rows,
                annual_rows=annual_rows,
                calendar_info=cal_clean,
                document_hash=doc_hash,
                error_message=None if (rows or annual_rows) else "No quarterly or annual statement rows returned.",
            )
        except Exception as exc:
            return FundamentalsPackage(
                symbol=sym,
                yf_ticker=yf_ticker,
                source_url=source_url,
                retrieved_at=retrieved_at,
                data_status="unavailable",
                document_hash=hashlib.sha256(f"{yf_ticker}|error".encode("utf-8")).hexdigest(),
                error_message=str(exc),
            )

    async def fetch_fundamentals(self, symbol: str) -> FundamentalsPackage:
        return await asyncio.to_thread(self._fetch_yfinance_sync, symbol)
