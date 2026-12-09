import asyncio
import hashlib
import logging
import math
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urljoin

import pymupdf  # PyMuPDF
import httpx
import yfinance as yf
from pydantic import BaseModel, Field

from app.config import Settings, get_settings
from app.services.freshness import parse_rss_datetime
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

    _shared_cache: dict[str, tuple[float, Any]] = {}
    _MAX_CACHE_ENTRIES = 256

    @classmethod
    def clear_cache(cls) -> None:
        """Clear shared RSS/SEC metadata cache (for isolated tests)."""
        cls._shared_cache.clear()

    def _cache_get(self, key: str, ttl_sec: float) -> Any | None:
        entry = self._shared_cache.get(key)
        if not entry:
            return None
        ts, val = entry
        if (time.monotonic() - ts) > ttl_sec:
            self._shared_cache.pop(key, None)
            return None
        return val

    def _cache_set(self, key: str, value: Any) -> None:
        if len(self._shared_cache) >= self._MAX_CACHE_ENTRIES:
            now = time.monotonic()
            expired = [k for k, (ts, _) in self._shared_cache.items() if now - ts > 120.0]
            for k in expired:
                self._shared_cache.pop(k, None)
            while len(self._shared_cache) >= self._MAX_CACHE_ENTRIES:
                self._shared_cache.pop(next(iter(self._shared_cache)))
        self._shared_cache[key] = (time.monotonic(), value)

    async def _safe_get_with_redirects(
        self,
        client: httpx.AsyncClient,
        url: str,
        *,
        allowed_domains: list[str] | None = None,
        max_hops: int = 3,
    ) -> httpx.Response:
        """Fetch an external URL while re-validating every redirect hop against SSRF rules."""
        cur_url = url
        for _ in range(max_hops + 1):
            check = SecurityGuard.validate_external_url(cur_url, allowed_domains=allowed_domains)
            if not check.allowed:
                raise PermissionError(f"Blocked redirect/URL: {check.reason}")
            resp = await client.get(cur_url, headers={"User-Agent": "Mozilla/5.0"}, follow_redirects=False)
            if resp.status_code in {301, 302, 303, 307, 308}:
                loc = resp.headers.get("location")
                if not loc:
                    raise ValueError(f"HTTP {resp.status_code} redirect missing Location header")
                cur_url = urljoin(cur_url, loc)
                continue
            return resp
        raise ValueError("Exceeded maximum HTTP redirect hops")

    async def _fetch_xml_items_cached(self, feed_url: str, ttl_sec: float = 120.0) -> tuple[list[dict[str, str]], str | None]:
        cache_key = f"rss:{feed_url}"
        cached = self._cache_get(cache_key, ttl_sec=ttl_sec)
        if cached is not None:
            return cached, None
        try:
            async with httpx.AsyncClient(timeout=10.0, follow_redirects=True) as client:
                resp = await client.get(feed_url, headers={"User-Agent": "Mozilla/5.0"})
                resp.raise_for_status()
            root = ET.fromstring(resp.content)
            parsed = [
                {
                    "title": (it.findtext("title") or "").strip(),
                    "link": (it.findtext("link") or "").strip(),
                    "desc": (it.findtext("description") or "").strip(),
                    "pub_raw": (it.findtext("pubDate") or "").strip(),
                }
                for it in root.findall(".//item")
            ]
            self._cache_set(cache_key, parsed)
            return parsed, None
        except Exception as exc:
            return [], f"{feed_url}: {type(exc).__name__}"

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

        feed_urls = [self.settings.nse_announcements_rss_url, self.settings.nse_financial_results_rss_url]
        feed_results = await asyncio.gather(*(self._fetch_xml_items_cached(u) for u in feed_urls))
        for items, err in feed_results:
            if err:
                feed_errors.append(err)
                continue
            for item in items:
                title = item["title"]
                link = item["link"]
                desc = item["desc"]
                pub_raw = item["pub_raw"]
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
                            "published_at": parse_rss_datetime(pub_raw, default_ist=True),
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
                    async with httpx.AsyncClient(timeout=12.0) as client:
                        pdf_resp = await self._safe_get_with_redirects(
                            client, url, allowed_domains=self.settings.allowed_filing_domains
                        )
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

    async def fetch_sec_filings(
        self, symbol: str, company_name: str | None = None, max_filings: int = 2
    ) -> tuple[list[FilingDocumentRecord], str]:
        """Fetch recent SEC EDGAR 20-F / 6-K filings when an Indian equity also carries a US ADR listing."""
        sym = symbol.strip().upper()
        adr_map = {
            "INFY": "INFY",
            "HDFCBANK": "HDB",
            "ICICIBANK": "IBN",
            "WIPRO": "WIT",
            "DRREDDY": "RDY",
            "SIFY": "SIFY",
            "MMYT": "MMYT",
            "WNS": "WNS",
        }
        target_ticker = adr_map.get(sym, sym)
        retrieved_at = datetime.now(timezone.utc)
        headers = {"User-Agent": self.settings.sec_user_agent, "Accept": "application/json"}

        try:
            async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
                tickers_data = self._cache_get("sec_company_tickers", ttl_sec=3600.0)
                if tickers_data is None:
                    tickers_resp = await client.get(self.settings.sec_company_tickers_url, headers=headers)
                    tickers_resp.raise_for_status()
                    tickers_data = tickers_resp.json()
                    self._cache_set("sec_company_tickers", tickers_data)

                matched_cik: str | None = None
                matched_title = company_name or sym
                name_clean = re.sub(r"\b(limited|ltd|india|industries)\b", "", (company_name or ""), flags=re.I).strip().lower()
                for item in tickers_data.values():
                    tkr = str(item.get("ticker") or "").upper()
                    ttl = str(item.get("title") or "").lower()
                    if tkr == target_ticker or (name_clean and len(name_clean) >= 5 and name_clean in ttl and any(k in ttl for k in ("limited", "ltd", "india", "infosys", "hdfc", "icici", "wipro", "dr. reddy"))):
                        matched_cik = str(item.get("cik_str")).zfill(10)
                        matched_title = str(item.get("title") or matched_title)
                        break

                if not matched_cik:
                    return [], "not_us_listed"

                sub_url = f"https://data.sec.gov/submissions/CIK{matched_cik}.json"
                sub_resp = await client.get(sub_url, headers=headers)
                sub_resp.raise_for_status()
                sub = sub_resp.json()
        except Exception as exc:
            return [], f"unavailable ({type(exc).__name__})"

        recent = (sub.get("filings") or {}).get("recent") or {}
        forms = recent.get("form") or []
        dates = recent.get("filingDate") or []
        acc_nums = recent.get("accessionNumber") or []
        prim_docs = recent.get("primaryDocument") or []
        descs = recent.get("primaryDocDescription") or []

        filings: list[FilingDocumentRecord] = []
        cik_int = str(int(matched_cik))
        for form, fdate, acc, pdoc, desc in zip(forms, dates, acc_nums, prim_docs, descs):
            if str(form).upper() not in {"20-F", "6-K", "10-K", "10-Q"}:
                continue
            acc_no_dash = str(acc).replace("-", "")
            doc_url = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_no_dash}/{pdoc}"
            excerpt = f"SEC EDGAR {form} for {matched_title} (CIK {matched_cik}) filed {fdate}: {desc or pdoc}."
            scan = SecurityGuard.scan_and_sanitize(excerpt)
            pub_dt = None
            try:
                pub_dt = datetime.strptime(str(fdate), "%Y-%m-%d").replace(tzinfo=timezone.utc)
            except ValueError:
                pass
            filings.append(
                FilingDocumentRecord(
                    symbol=sym,
                    publisher="SEC EDGAR",
                    source_type="sec_filing",
                    title=f"SEC Form {form} ({fdate}) — {desc or matched_title}",
                    document_url=doc_url,
                    document_hash=hashlib.sha256(f"{doc_url}|{fdate}|{form}".encode("utf-8")).hexdigest(),
                    published_at=pub_dt,
                    retrieved_at=retrieved_at,
                    page_count=1,
                    chunks=[
                        FilingPageChunk(
                            page_number=1,
                            section=f"SEC {form} Filing ({fdate})",
                            excerpt=scan.sanitized_text,
                        )
                    ],
                    extraction_status="sec_edgar_index",
                )
            )
            if len(filings) >= max_filings:
                break

        return filings, "available" if filings else "no_recent_filings"

    async def fetch_regulatory_press_releases(self, max_items: int = 12) -> tuple[list[FilingDocumentRecord], dict[str, str]]:
        """Fetch official RBI press releases and SEBI announcements for macro/fraud primary verification."""
        retrieved_at = datetime.now(timezone.utc)
        records: list[FilingDocumentRecord] = []
        statuses: dict[str, str] = {}

        feeds = [
            ("RBI Official Press Release", self.settings.rbi_press_rss_url, "RBI"),
            ("SEBI Official Feed", self.settings.sebi_rss_url, "SEBI"),
        ]
        fetched_feeds = await asyncio.gather(*(self._fetch_xml_items_cached(u) for _, u, _ in feeds))
        for (publisher, _feed_url, sym_tag), (items, err) in zip(feeds, fetched_feeds):
            if err:
                statuses[sym_tag] = f"unavailable ({err.split(': ')[-1]})"
                continue
            statuses[sym_tag] = "available"
            for item in items[:max_items]:
                title = item["title"]
                link = item["link"]
                desc = re.sub(r"<[^>]+>", " ", item["desc"]).strip()
                pub_raw = item["pub_raw"]
                if not title or not link:
                    continue
                excerpt_raw = f"{title}. {desc}"[:900].strip()
                scan = SecurityGuard.scan_and_sanitize(excerpt_raw)
                records.append(
                    FilingDocumentRecord(
                        symbol=sym_tag,
                        publisher=publisher,
                        source_type="regulatory_release",
                        title=title,
                        document_url=link,
                        document_hash=hashlib.sha256(f"{link}|{title}".encode("utf-8")).hexdigest(),
                        published_at=parse_rss_datetime(pub_raw, default_ist=True),
                        retrieved_at=retrieved_at,
                        page_count=1,
                        chunks=[
                            FilingPageChunk(
                                page_number=1,
                                section=f"{sym_tag} Official Release",
                                excerpt=scan.sanitized_text,
                            )
                        ],
                        extraction_status="official_rss",
                    )
                )

        return records, statuses

    async def fetch_and_verify_primary_url(self, url: str) -> tuple[bool, str, str]:
        """Fetch an allowlisted primary regulatory URL and verify HTTP 200 + non-empty sanitized text."""
        url_check = SecurityGuard.validate_external_url(url, allowed_domains=self.settings.allowed_filing_domains)
        if not url_check.allowed:
            return False, url_check.reason, ""

        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                resp = await self._safe_get_with_redirects(
                    client, url, allowed_domains=self.settings.allowed_filing_domains
                )
                if resp.status_code != 200:
                    return False, f"Primary source URL returned HTTP {resp.status_code} (not found/unverified).", ""
                raw_bytes = resp.content[: self.settings.max_pdf_bytes]
                ctype = (resp.headers.get("content-type") or "").lower()
        except PermissionError as exc:
            return False, str(exc), ""
        except Exception as exc:
            return False, f"Failed to fetch primary URL ({type(exc).__name__}).", ""

        if "pdf" in ctype or url.lower().endswith(".pdf"):
            try:
                _, chunks = await asyncio.to_thread(_extract_pdf_chunks, raw_bytes, 4)
                extracted = " ".join(c.excerpt for c in chunks)
            except Exception as exc:
                return False, f"Failed to parse primary PDF ({type(exc).__name__}).", ""
        else:
            html_txt = raw_bytes.decode("utf-8", errors="ignore")
            no_scripts = re.sub(r"<(script|style)\b[\s\S]*?</\1>", " ", html_txt, flags=re.I)
            extracted = re.sub(r"<[^>]+>", " ", no_scripts)
            extracted = re.sub(r"\s+", " ", extracted).strip()[:6000]

        if len(extracted) < 40:
            return False, "Fetched primary URL contained insufficient verifiable text.", ""

        scan = SecurityGuard.scan_and_sanitize(extracted)
        if scan.injection_detected:
            return False, "Fetched primary URL contained suspicious injection content.", ""

        return True, "Primary URL fetched and sanitized successfully.", scan.sanitized_text
