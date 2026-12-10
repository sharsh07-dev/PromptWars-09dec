import asyncio
import json
import logging
from datetime import UTC, date, datetime
from typing import Any, cast

import httpx

from app.config import Settings, get_settings
from app.providers.base import (
    CompanyProfile,
    CompanySearchResult,
    CorporateAction,
    HistoricalCandle,
    HistoricalSeries,
    IndexQuote,
    MarketBreadth,
    MarketDataProvider,
    MarketMover,
    MarketQuote,
)
from app.services.freshness import (
    clean_historical_candles,
    evaluate_quote_freshness,
    parse_nse_timestamp,
)
from app.services.ttl_cache import TTLCache

logger = logging.getLogger(__name__)


class MCPClientError(RuntimeError):
    """Raised when an NSE MCP call fails or returns malformed output."""


class NSEMarketDataProvider(MarketDataProvider):
    """Live market data adapter backed by official NSE MCP servers (PRD Section 11.2)."""

    PROVIDER_NAME = "NSE_MCP"
    YAHOO_SEARCH_URL = "https://query1.finance.yahoo.com/v1/finance/search"

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._ttl_cache = TTLCache(max_entries=256, default_stale_sec=600.0)

    def clear_cache(self) -> None:
        """Clear cached index history and company metadata entries."""
        self._ttl_cache.clear()

    def _cache_get(self, key: str, ttl_sec: float) -> Any | None:
        return self._ttl_cache.get(key, ttl_sec)

    def _cache_set(self, key: str, value: Any) -> Any:
        return self._ttl_cache.set(key, value)

    async def _call_mcp_tool(self, server_url: str, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        payload = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
        }
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }

        last_err: Exception | None = None
        async with httpx.AsyncClient(
            timeout=self.settings.http_timeout_seconds,
            limits=httpx.Limits(max_connections=20, max_keepalive_connections=10),
        ) as client:
            for attempt in range(3):
                try:
                    resp = await client.post(server_url, json=payload, headers=headers)
                    resp.raise_for_status()
                    body = resp.json()
                    if "error" in body:
                        raise MCPClientError(f"MCP error from {tool_name}: {body['error']}")
                    result = body.get("result", {})
                    if result.get("isError"):
                        msg = (result.get("content") or [{}])[0].get("text", "Unknown MCP tool error")
                        raise MCPClientError(msg)
                    content = result.get("content") or []
                    if not content or "text" not in content[0]:
                        raise MCPClientError(f"Empty content from {tool_name}")
                    return cast(dict[str, Any], json.loads(content[0]["text"]))
                except (httpx.HTTPError, json.JSONDecodeError, MCPClientError) as exc:
                    last_err = exc
                    if attempt < 2:
                        await asyncio.sleep(0.35 * (2**attempt))

        raise MCPClientError(f"{tool_name} failed after retries: {last_err}")

    async def _resolve_company_metadata(self, query: str) -> list[dict[str, str | None]]:
        """Dynamically resolve company names (e.g., 'Infosys') to NSE symbols without hardcoded lists."""
        cache_key = f"meta:{query.strip().lower()}"
        cached = self._cache_get(cache_key, ttl_sec=300.0)
        if isinstance(cached, list):
            return cast(list[dict[str, str | None]], cached)
        headers = {"User-Agent": "SignalDesk/0.1"}
        params: dict[str, str | int] = {"q": query, "quotesCount": 8, "newsCount": 0}
        try:
            async with httpx.AsyncClient(timeout=6.0) as client:
                resp = await client.get(self.YAHOO_SEARCH_URL, params=params, headers=headers)
                resp.raise_for_status()
                quotes = resp.json().get("quotes", [])
        except Exception as exc:
            logger.debug("Company metadata resolver unavailable for %s: %s", query, exc)
            return []

        resolved: list[dict[str, str | None]] = []
        seen_symbols: set[str] = set()
        for q in quotes:
            raw_sym = str(q.get("symbol") or "").upper()
            exch = str(q.get("exchange") or "").upper()
            # Prefer NSE (.NS / NSI) or known Indian equity tickers; map .NS -> NSE ticker
            if raw_sym.endswith(".NS") or exch in {"NSI", "NSE"}:
                nse_sym = raw_sym.removesuffix(".NS")
            elif raw_sym.endswith(".BO") or exch == "BOM":
                nse_sym = raw_sym.removesuffix(".BO")
            elif q.get("quoteType") == "EQUITY" and raw_sym.isalpha() and len(raw_sym) <= 12:
                nse_sym = raw_sym
            else:
                continue

            if not nse_sym or nse_sym in seen_symbols:
                continue
            seen_symbols.add(nse_sym)
            resolved.append(
                {
                    "symbol": nse_sym,
                    "name": q.get("longname") or q.get("shortname"),
                    "sector": q.get("sectorDisp") or q.get("sector"),
                    "industry": q.get("industryDisp") or q.get("industry"),
                }
            )
        return self._cache_set(cache_key, resolved) if resolved else []

    async def search_company(self, query: str) -> list[CompanySearchResult]:
        """Search NSE symbols and company names dynamically via NSE MCP."""
        clean_q = query.strip()
        if not clean_q:
            return []

        results_by_symbol: dict[str, CompanySearchResult] = {}

        # 1. Direct NSE MCP symbol search + optional name-to-symbol lookup in parallel
        mcp_task = self._call_mcp_tool(
            self.settings.nse_bhavcopy_mcp_url,
            "search_symbols",
            {"query": clean_q.upper()},
        )
        meta_task = self._resolve_company_metadata(clean_q)
        mcp_res, meta_res = await asyncio.gather(mcp_task, meta_task, return_exceptions=True)

        if isinstance(mcp_res, dict):
            for item in mcp_res.get("results", [])[:15]:
                sym = str(item.get("symbol", "")).upper()
                if not sym:
                    continue
                results_by_symbol[sym] = CompanySearchResult(
                    symbol=sym,
                    exchange="NSE",
                    last_close=item.get("last_close"),
                    pct_change=item.get("pct_change"),
                    last_date=item.get("last_date"),
                    provider=self.PROVIDER_NAME,
                )

        # 2. Enrich or validate company-name matches against NSE MCP
        if isinstance(meta_res, list):
            for meta in meta_res[:6]:
                sym = str(meta.get("symbol") or "").upper()
                if not sym:
                    continue
                if sym in results_by_symbol:
                    existing = results_by_symbol[sym]
                    existing.name = existing.name or meta.get("name")
                    existing.sector = existing.sector or meta.get("sector")
                    existing.industry = existing.industry or meta.get("industry")
                else:
                    # Validate that this symbol actually exists on NSE MCP before returning it
                    try:
                        lookup = await self._call_mcp_tool(
                            self.settings.nse_bhavcopy_mcp_url,
                            "search_symbols",
                            {"query": sym},
                        )
                        exact = next(
                            (r for r in lookup.get("results", []) if str(r.get("symbol", "")).upper() == sym),
                            None,
                        )
                        if exact:
                            results_by_symbol[sym] = CompanySearchResult(
                                symbol=sym,
                                exchange="NSE",
                                name=meta.get("name"),
                                sector=meta.get("sector"),
                                industry=meta.get("industry"),
                                last_close=exact.get("last_close"),
                                pct_change=exact.get("pct_change"),
                                last_date=exact.get("last_date"),
                                provider=self.PROVIDER_NAME,
                            )
                    except Exception:
                        continue

        # Sort exact symbol match first, then symbol/name prefix matches, then named companies
        upper_q = clean_q.upper()
        sorted_results = sorted(
            results_by_symbol.values(),
            key=lambda r: (
                0
                if r.symbol == upper_q
                else (
                    1
                    if r.symbol.startswith(upper_q)
                    else (
                        2
                        if (r.name and r.name.upper().startswith(upper_q))
                        else (3 if (r.name and upper_q in r.name.upper()) else 4)
                    )
                ),
                0 if r.name else 1,
                r.symbol,
            ),
        )
        return sorted_results[:15]

    async def get_company_profile(self, symbol: str) -> CompanyProfile | None:
        """Resolve company metadata, series, and sector/industry classification."""
        sym = symbol.strip().upper()
        if not sym:
            return None

        meta_task = self._resolve_company_metadata(sym)
        quote_task = self.get_quote(sym)
        meta_res, quote = await asyncio.gather(meta_task, quote_task, return_exceptions=True)

        if isinstance(quote, Exception) or (isinstance(quote, MarketQuote) and quote.data_status == "unavailable"):
            return None

        matched_meta = None
        if isinstance(meta_res, list):
            matched_meta = next((m for m in meta_res if str(m.get("symbol", "")).upper() == sym), None)
            if not matched_meta and meta_res:
                matched_meta = meta_res[0]

        return CompanyProfile(
            symbol=sym,
            exchange="NSE",
            series=quote.series if isinstance(quote, MarketQuote) else "EQ",
            name=matched_meta.get("name") if matched_meta else sym,
            sector=matched_meta.get("sector") if matched_meta else None,
            industry=matched_meta.get("industry") if matched_meta else None,
            resolved_via=self.PROVIDER_NAME,
        )

    async def get_quote(self, symbol: str) -> MarketQuote:
        """Fetch near-real-time NSE quote with explicit staleness evaluation."""
        sym = symbol.strip().upper()
        fetched_at = datetime.now(UTC)
        try:
            payload = await self._call_mcp_tool(
                self.settings.nse_cmmkt_mcp_url,
                "cm_get_stock_quote",
                {"symbol": sym},
            )
            stock = payload.get("stock")
            if not stock:
                # Fallback to SME segment for SME-listed NSE equities
                try:
                    sme_payload = await self._call_mcp_tool(
                        self.settings.nse_cmmkt_mcp_url,
                        "cm_get_sme_stocks",
                        {"limit": 10, "symbolFilter": sym},
                    )
                    sme_match = next(
                        (s for s in (sme_payload.get("stocks") or []) if str(s.get("symbol") or "").upper() == sym),
                        None,
                    )
                    if sme_match:
                        payload = {"updatedAt": sme_payload.get("updatedAt"), "stock": sme_match}
                        stock = sme_match
                except Exception:
                    pass
            if not stock:
                return MarketQuote(
                    symbol=sym,
                    fetched_at=fetched_at,
                    provider=self.PROVIDER_NAME,
                    data_status="unavailable",
                    freshness_label="Symbol quote unavailable from NSE MCP",
                    error_message=f"No quote returned for symbol '{sym}'.",
                )

            provider_updated_at = parse_nse_timestamp(payload.get("updatedAt"))
            event_ts = parse_nse_timestamp(stock.get("latestTimestamp")) or provider_updated_at
            delay_seconds, data_status, freshness_label = evaluate_quote_freshness(
                event_timestamp=event_ts,
                provider_updated_at=provider_updated_at,
                fetched_at=fetched_at,
                stale_after_seconds=self.settings.quote_stale_after_seconds,
                expected_delay_label=self.settings.expected_delay_label,
            )

            return MarketQuote(
                symbol=str(stock.get("symbol") or sym).upper(),
                exchange="NSE",
                series=stock.get("series"),
                last_price=stock.get("lastTradedPrice"),
                open_price=stock.get("openPrice"),
                high_price=stock.get("highPrice"),
                low_price=stock.get("lowPrice"),
                previous_close=stock.get("preClosePrice"),
                change=stock.get("change"),
                percent_change=stock.get("perChange"),
                volume=stock.get("volume"),
                week_52_high=stock.get("fiftyTwoWeekHigh"),
                week_52_low=stock.get("fiftyTwoWeekLow"),
                per_change_30d=stock.get("perChange30d"),
                currency="INR",
                event_timestamp=event_ts,
                fetched_at=fetched_at,
                provider=self.PROVIDER_NAME,
                delay_seconds=delay_seconds,
                data_status=data_status,
                freshness_label=freshness_label,
            )
        except Exception as exc:
            return MarketQuote(
                symbol=sym,
                fetched_at=fetched_at,
                provider=self.PROVIDER_NAME,
                data_status="unavailable",
                freshness_label="NSE MCP feed unreachable",
                error_message=str(exc),
            )

    async def get_history(self, symbol: str, months: int = 6, end_date: str = "") -> HistoricalSeries:
        """Fetch paginated daily OHLCV history up to 24 months and clean chronologically."""
        sym = symbol.strip().upper()
        fetched_at = datetime.now(UTC)
        bounded_months = max(1, min(months, 24))
        max_chunks = max(1, (bounded_months + 2) // 3)
        try:
            parsed: list[HistoricalCandle] = []
            cursor_end = end_date
            last_summary: dict[str, Any] = {}
            for _ in range(max_chunks):
                payload = await self._call_mcp_tool(
                    self.settings.nse_bhavcopy_mcp_url,
                    "get_stock_history",
                    {"symbol": sym, "months": bounded_months, "endDate": cursor_end},
                )
                if not last_summary and payload.get("summary"):
                    last_summary = payload.get("summary") or {}
                raw_rows = payload.get("data") or []
                for row in raw_rows:
                    raw_date = row.get("date")
                    if not raw_date:
                        continue
                    try:
                        parsed.append(
                            HistoricalCandle(
                                trade_date=date.fromisoformat(str(raw_date)),
                                open=float(row["open"]),
                                high=float(row["high"]),
                                low=float(row["low"]),
                                close=float(row["close"]),
                                prev_close=float(row["prevClose"]) if row.get("prevClose") is not None else None,
                                volume=int(row.get("volume") or 0),
                            )
                        )
                    except (KeyError, TypeError, ValueError):
                        continue
                next_end = str(payload.get("next_end_date") or "").strip()
                if not next_end or next_end == cursor_end or not raw_rows:
                    break
                cursor_end = next_end

            candles, duplicates, out_of_order = clean_historical_candles(parsed)
            from_d = candles[0].trade_date if candles else None
            to_d = candles[-1].trade_date if candles else None
            if candles and len(candles) > 1:
                first_c = candles[0].close
                last_c = candles[-1].close
                last_summary = {
                    "first_close": first_c,
                    "last_close": last_c,
                    "return_pct": round(((last_c - first_c) / first_c) * 100.0, 2) if first_c else 0.0,
                    "period_low": min(c.low for c in candles),
                    "period_high": max(c.high for c in candles),
                    "avg_daily_vol": int(sum(c.volume for c in candles) / len(candles)),
                }

            return HistoricalSeries(
                symbol=sym,
                exchange="NSE",
                from_date=from_d,
                to_date=to_d,
                trading_days=len(candles),
                summary=last_summary,
                candles=candles,
                duplicate_dates_removed=duplicates,
                out_of_order_fixed=out_of_order,
                fetched_at=fetched_at,
                provider=self.PROVIDER_NAME,
                data_status="available" if candles else "unavailable",
                error_message=None if candles else f"No historical OHLCV data returned for '{sym}'.",
            )
        except Exception as exc:
            return HistoricalSeries(
                symbol=sym,
                fetched_at=fetched_at,
                provider=self.PROVIDER_NAME,
                data_status="unavailable",
                error_message=str(exc),
            )

    async def get_index_history(self, index_name: str = "NIFTY 50", months: int = 18) -> list[dict[str, Any]]:
        """Fetch cached 18-month benchmark index close history from NSE Bhavcopy MCP."""
        cache_key = f"idx_hist:{index_name}:{months}"
        cached = self._cache_get(cache_key, ttl_sec=600.0)
        if isinstance(cached, list):
            return cast(list[dict[str, Any]], cached)
        bounded_months = max(1, min(months, 24))
        max_chunks = max(1, (bounded_months + 11) // 12)
        rows_by_date: dict[str, dict[str, Any]] = {}
        cursor_end = ""
        for _ in range(max_chunks):
            try:
                payload = await self._call_mcp_tool(
                    self.settings.nse_bhavcopy_mcp_url,
                    "get_index_history",
                    {"indexName": index_name, "months": bounded_months, "endDate": cursor_end},
                )
            except Exception as exc:
                logger.warning("Failed to fetch index history %s: %s", index_name, exc)
                break
            data = payload.get("data") or []
            for r in data:
                d = str(r.get("date") or "")
                if d and r.get("close") is not None:
                    rows_by_date[d] = r
            next_end = str(payload.get("next_end_date") or "").strip()
            if not next_end or next_end == cursor_end or not data:
                break
            cursor_end = next_end
        out = [rows_by_date[d] for d in sorted(rows_by_date.keys())]
        if out:
            self._cache_set(cache_key, out)
        return out

    async def get_index_data(self, index_name: str = "NIFTY 50") -> IndexQuote | None:
        """Fetch latest quote and intraday range for a single NSE index."""
        fetched_at = datetime.now(UTC)
        try:
            payload = await self._call_mcp_tool(
                self.settings.nse_cmmkt_mcp_url,
                "cm_get_index_quote",
                {"indexName": index_name},
            )
            idx = payload.get("index")
            if not idx:
                return None
            provider_updated_at = parse_nse_timestamp(payload.get("updatedAt"))
            event_ts = parse_nse_timestamp(idx.get("timeVal") or payload.get("nseTimestamp")) or provider_updated_at
            delay_seconds, data_status, _ = evaluate_quote_freshness(
                event_timestamp=event_ts,
                provider_updated_at=provider_updated_at,
                fetched_at=fetched_at,
                stale_after_seconds=self.settings.quote_stale_after_seconds,
            )
            return IndexQuote(
                index_name=idx.get("indexName") or index_name,
                group=payload.get("group"),
                last=idx.get("last"),
                previous_close=idx.get("previousClose"),
                change=idx.get("change"),
                percent_change=idx.get("percChange"),
                open_price=idx.get("open"),
                high_price=idx.get("high"),
                low_price=idx.get("low"),
                year_high=idx.get("yearHigh"),
                year_low=idx.get("yearLow"),
                event_timestamp=event_ts,
                fetched_at=fetched_at,
                provider=self.PROVIDER_NAME,
                delay_seconds=delay_seconds,
                data_status=data_status,
            )
        except Exception as exc:
            logger.warning("Failed to fetch index %s: %s", index_name, exc)
            return None

    async def get_indices(self, group: str = "broad") -> list[IndexQuote]:
        """List latest values for a group of NSE benchmark indices."""
        fetched_at = datetime.now(UTC)
        try:
            payload = await self._call_mcp_tool(
                self.settings.nse_cmmkt_mcp_url,
                "cm_get_live_indices",
                {"group": group, "nameFilter": ""},
            )
            provider_updated_at = parse_nse_timestamp(payload.get("updatedAt"))
            event_ts = parse_nse_timestamp(payload.get("nseTimestamp")) or provider_updated_at
            delay_seconds, data_status, _ = evaluate_quote_freshness(
                event_timestamp=event_ts,
                provider_updated_at=provider_updated_at,
                fetched_at=fetched_at,
                stale_after_seconds=self.settings.quote_stale_after_seconds,
            )
            indices_map = payload.get("indices") or {}
            items: list[dict[str, Any]] = indices_map.get(group) or next(iter(indices_map.values()), [])
            quotes: list[IndexQuote] = []
            for idx in items[:12]:
                quotes.append(
                    IndexQuote(
                        index_name=idx.get("indexName", "UNKNOWN"),
                        group=group,
                        last=idx.get("last"),
                        previous_close=idx.get("previousClose"),
                        change=idx.get("change"),
                        percent_change=idx.get("percChange"),
                        open_price=idx.get("open"),
                        high_price=idx.get("high"),
                        low_price=idx.get("low"),
                        event_timestamp=parse_nse_timestamp(idx.get("timeVal")) or event_ts,
                        fetched_at=fetched_at,
                        provider=self.PROVIDER_NAME,
                        delay_seconds=delay_seconds,
                        data_status=data_status,
                    )
                )
            return quotes
        except Exception as exc:
            logger.warning("Failed to fetch indices group %s: %s", group, exc)
            return []

    async def get_corporate_actions(self, symbol: str) -> list[CorporateAction]:
        """Fetch corporate actions (splits, bonuses, dividends) from NSE Bhavcopy MCP."""
        sym = symbol.strip().upper()
        try:
            payload = await self._call_mcp_tool(
                self.settings.nse_bhavcopy_mcp_url,
                "get_corporate_actions",
                {"symbol": sym, "fromDate": "", "toDate": ""},
            )
            return [
                CorporateAction(
                    ex_date=str(a.get("exDate") or ""),
                    action_type=str(a.get("actionType") or "OTHER"),
                    purpose=str(a.get("purpose") or ""),
                    adjustment_factor=a.get("adjustmentFactor"),
                )
                for a in (payload.get("actions") or [])
            ]
        except Exception as exc:
            logger.warning("Failed to fetch corporate actions for %s: %s", sym, exc)
            return []

    async def get_market_breadth(self) -> MarketBreadth | None:
        """Fetch advance/decline breadth metrics across NSE equities."""
        fetched_at = datetime.now(UTC)
        try:
            payload = await self._call_mcp_tool(
                self.settings.nse_bhavcopy_mcp_url,
                "get_market_breadth",
                {"date": ""},
            )
            return MarketBreadth(
                trade_date=payload.get("date"),
                total_stocks=int(payload.get("total_stocks") or 0),
                advances=int(payload.get("advances") or 0),
                declines=int(payload.get("declines") or 0),
                unchanged=int(payload.get("unchanged") or 0),
                ad_ratio=payload.get("ad_ratio"),
                total_volume=int(payload.get("total_volume") or 0),
                fetched_at=fetched_at,
                provider=self.PROVIDER_NAME,
                data_status="available",
            )
        except Exception as exc:
            logger.warning("Failed to fetch market breadth: %s", exc)
            return None

    async def get_top_movers(self) -> tuple[list[MarketMover], list[MarketMover], datetime | None]:
        """Fetch intraday top NIFTY gainers and losers concurrently."""
        try:
            g_res, l_res = await asyncio.gather(
                self._call_mcp_tool(self.settings.nse_cmmkt_mcp_url, "cm_get_live_gainers", {}),
                self._call_mcp_tool(self.settings.nse_cmmkt_mcp_url, "cm_get_live_losers", {}),
            )

            def _extract(payload: dict[str, Any]) -> list[MarketMover]:
                nifty_rows = ((payload.get("data") or {}).get("NIFTY") or {}).get("data") or []
                movers: list[MarketMover] = []
                for row in nifty_rows[:8]:
                    movers.append(
                        MarketMover(
                            symbol=str(row.get("symbol") or ""),
                            series=row.get("series"),
                            ltp=float(row.get("ltp") or 0),
                            prev_price=float(row["prev_price"]) if row.get("prev_price") is not None else None,
                            percent_change=float(row.get("perChange") or 0),
                            open_price=float(row["open_price"]) if row.get("open_price") is not None else None,
                            high_price=float(row["high_price"]) if row.get("high_price") is not None else None,
                            low_price=float(row["low_price"]) if row.get("low_price") is not None else None,
                            trade_quantity=str(row.get("trade_quantity")) if row.get("trade_quantity") else None,
                            turnover=str(row.get("turnover")) if row.get("turnover") else None,
                        )
                    )
                return movers

            updated_at = parse_nse_timestamp(g_res.get("updatedAt") or l_res.get("updatedAt"))
            return _extract(g_res), _extract(l_res), updated_at
        except Exception as exc:
            logger.warning("Failed to fetch top movers: %s", exc)
            return [], [], None
