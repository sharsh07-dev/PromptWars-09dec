import { logWarn } from "../logger.mjs";
import { callMcpTool, fetchWithTimeout } from "./http.mjs";
import {
  normalizeCandleDto,
  normalizeIndexSnapshotDto,
  normalizeMoverDto,
  normalizeQuoteDto,
} from "./normalizers.mjs";

export const NSE_CMMKT_MCP = "https://mcp.nseindia.in/cmmkt/mcp";
export const NSE_BHAVCOPY_MCP = "https://mcp.nseindia.in/bhavcopy/cm/mcp";
const YAHOO_SEARCH_URL = "https://query1.finance.yahoo.com/v1/finance/search";

export async function resolveYahooMetadata(query) {
  try {
    const url = `${YAHOO_SEARCH_URL}?q=${encodeURIComponent(query)}&quotesCount=8&newsCount=0`;
    const resp = await fetchWithTimeout(url, { headers: { "User-Agent": "SignalDesk/1.0" } }, 5500);
    if (!resp.ok) return [];
    const data = await resp.json();
    const out = [];
    const seen = new Set();
    for (const q of data.quotes || []) {
      const rawSym = String(q.symbol || "").toUpperCase();
      const exch = String(q.exchange || "").toUpperCase();
      let sym = "";
      if (rawSym.endsWith(".NS") || exch === "NSI" || exch === "NSE") sym = rawSym.replace(/\.NS$/, "");
      else if (rawSym.endsWith(".BO") || exch === "BOM") sym = rawSym.replace(/\.BO$/, "");
      else if (q.quoteType === "EQUITY" && /^[A-Z]{1,12}$/.test(rawSym)) sym = rawSym;
      if (!sym || seen.has(sym)) continue;
      seen.add(sym);
      out.push({
        symbol: sym,
        name: q.longname || q.shortname || null,
        sector: q.sectorDisp || q.sector || null,
        industry: q.industryDisp || q.industry || null,
      });
    }
    return out;
  } catch (err) {
    logWarn("yahoo_metadata_lookup_failed", err);
    return [];
  }
}

export async function getMarketOverview() {
  const fetchedAt = new Date().toISOString();
  const [indicesRes, breadthRes, gainersRes, losersRes] = await Promise.allSettled([
    callMcpTool(NSE_CMMKT_MCP, "cm_get_live_indices", { group: "broad", nameFilter: "" }),
    callMcpTool(NSE_BHAVCOPY_MCP, "get_market_breadth", { date: "" }),
    callMcpTool(NSE_CMMKT_MCP, "cm_get_live_gainers", {}),
    callMcpTool(NSE_CMMKT_MCP, "cm_get_live_losers", {}),
  ]);

  const indices = [];
  if (indicesRes.status === "fulfilled") {
    const p = indicesRes.value;
    const map = p.indices || {};
    const list = map.broad || Object.values(map)[0] || [];
    for (const idx of list.slice(0, 12)) {
      indices.push(normalizeIndexSnapshotDto(idx, p, fetchedAt));
    }
  }

  let breadth = null;
  if (breadthRes.status === "fulfilled") {
    const b = breadthRes.value;
    breadth = {
      trade_date: b.date || null,
      total_stocks: Number(b.total_stocks || 0),
      advances: Number(b.advances || 0),
      declines: Number(b.declines || 0),
      unchanged: Number(b.unchanged || 0),
      ad_ratio: b.ad_ratio ?? null,
      total_volume: Number(b.total_volume || 0),
      fetched_at: fetchedAt,
      provider: "NSE_MCP",
      data_status: "available",
    };
  }

  const extractMovers = (res) => {
    if (res.status !== "fulfilled") return [];
    const rows = res.value?.data?.NIFTY?.data || [];
    return rows.slice(0, 8).map(normalizeMoverDto);
  };

  return {
    indices,
    breadth,
    gainers: extractMovers(gainersRes),
    losers: extractMovers(losersRes),
    fetched_at: fetchedAt,
    provider: "NSE_MCP",
  };
}

export async function searchCompanies(query) {
  const cleanQ = String(query || "").trim();
  if (!cleanQ) return [];
  const [mcpRes, metaRes] = await Promise.allSettled([
    callMcpTool(NSE_BHAVCOPY_MCP, "search_symbols", { query: cleanQ.toUpperCase() }),
    resolveYahooMetadata(cleanQ),
  ]);

  const map = new Map();
  if (mcpRes.status === "fulfilled") {
    for (const item of (mcpRes.value.results || []).slice(0, 15)) {
      const sym = String(item.symbol || "").toUpperCase();
      if (!sym) continue;
      map.set(sym, {
        symbol: sym,
        exchange: "NSE",
        name: null,
        sector: null,
        industry: null,
        last_close: item.last_close ?? null,
        pct_change: item.pct_change ?? null,
        last_date: item.last_date ?? null,
        provider: "NSE_MCP",
      });
    }
  }
  if (metaRes.status === "fulfilled") {
    for (const m of metaRes.value.slice(0, 6)) {
      if (map.has(m.symbol)) {
        const cur = map.get(m.symbol);
        cur.name = cur.name || m.name;
        cur.sector = cur.sector || m.sector;
        cur.industry = cur.industry || m.industry;
      } else {
        try {
          const lk = await callMcpTool(NSE_BHAVCOPY_MCP, "search_symbols", { query: m.symbol });
          const exact = (lk.results || []).find((r) => String(r.symbol || "").toUpperCase() === m.symbol);
          if (exact) {
            map.set(m.symbol, {
              symbol: m.symbol,
              exchange: "NSE",
              name: m.name,
              sector: m.sector,
              industry: m.industry,
              last_close: exact.last_close ?? null,
              pct_change: exact.pct_change ?? null,
              last_date: exact.last_date ?? null,
              provider: "NSE_MCP",
            });
          }
        } catch (err) {
          logWarn("company_fallback_lookup_failed", err);
        }
      }
    }
  }
  const upperQ = cleanQ.toUpperCase();
  return [...map.values()]
    .sort((a, b) => {
      const rank = (x) =>
        x.symbol === upperQ ? 0 : x.symbol.startsWith(upperQ) ? 1 : (x.name || "").toUpperCase().includes(upperQ) ? 2 : 3;
      return rank(a) - rank(b) || a.symbol.localeCompare(b.symbol);
    })
    .slice(0, 15);
}

export async function getQuote(symbol) {
  const sym = String(symbol || "").trim().toUpperCase();
  const fetchedAt = new Date().toISOString();
  try {
    let payload = await callMcpTool(NSE_CMMKT_MCP, "cm_get_stock_quote", { symbol: sym });
    let stock = payload.stock;
    if (!stock) {
      const sme = await callMcpTool(NSE_CMMKT_MCP, "cm_get_sme_stocks", { limit: 10, symbolFilter: sym }).catch(
        (err) => {
          logWarn("sme_stock_fallback_failed", err, { sym });
          return {};
        }
      );
      const match = (sme.stocks || []).find((s) => String(s.symbol || "").toUpperCase() === sym);
      if (match) {
        payload = { updatedAt: sme.updatedAt, stock: match };
        stock = match;
      }
    }
    return normalizeQuoteDto({ sym, stock, payload, fetchedAt });
  } catch (err) {
    return normalizeQuoteDto({ sym, fetchedAt, errorMessage: String(err?.message || err) });
  }
}

export async function getIndexQuote(indexName = "NIFTY 50") {
  try {
    const payload = await callMcpTool(NSE_CMMKT_MCP, "cm_get_index_quote", { indexName });
    const idx = payload.index;
    return idx ? { index_name: idx.indexName || indexName, last: idx.last ?? null } : null;
  } catch (err) {
    logWarn("index_quote_lookup_failed", err, { indexName });
    return null;
  }
}

export async function getCorporateActions(symbol) {
  const sym = String(symbol || "").trim().toUpperCase();
  try {
    const payload = await callMcpTool(NSE_BHAVCOPY_MCP, "get_corporate_actions", { symbol: sym, fromDate: "", toDate: "" });
    return (payload.actions || []).map((a) => ({
      ex_date: String(a.exDate || ""),
      action_type: String(a.actionType || "OTHER"),
      purpose: String(a.purpose || ""),
      adjustment_factor: a.adjustmentFactor ?? null,
    }));
  } catch (err) {
    logWarn("corporate_actions_lookup_failed", err, { symbol });
    return [];
  }
}

export async function getCompanyDetail(symbol) {
  const sym = String(symbol || "").trim().toUpperCase();
  const [metaList, quote, actions] = await Promise.all([
    resolveYahooMetadata(sym),
    getQuote(sym),
    getCorporateActions(sym),
  ]);
  if (quote.data_status === "unavailable") return null;
  const meta = metaList.find((m) => m.symbol === sym) || metaList[0] || {};
  return {
    company: {
      symbol: sym,
      exchange: "NSE",
      series: quote.series || "EQ",
      name: meta.name || sym,
      sector: meta.sector || null,
      industry: meta.industry || null,
      isin: null,
      resolved_via: "NSE_MCP",
    },
    quote,
    corporate_actions: actions,
  };
}

export async function getStockHistory(symbol, months = 6) {
  const sym = String(symbol || "").trim().toUpperCase();
  const fetchedAt = new Date().toISOString();
  const bounded = Math.max(1, Math.min(Number(months || 6), 24));
  const chunks = Math.max(1, Math.ceil(bounded / 3));
  const byDate = new Map();
  let cursor = "";
  for (let c = 0; c < chunks; c++) {
    try {
      const p = await callMcpTool(NSE_BHAVCOPY_MCP, "get_stock_history", { symbol: sym, months: bounded, endDate: cursor });
      const rows = p.data || [];
      for (const r of rows) {
        const normalized = normalizeCandleDto(r);
        if (normalized) byDate.set(normalized.trade_date, normalized);
      }
      const next = String(p.next_end_date || "").trim();
      if (!next || next === cursor || rows.length === 0) break;
      cursor = next;
    } catch (err) {
      logWarn("stock_history_fallback_chunk_failed", err, { symbol: sym });
      break;
    }
  }
  const candles = [...byDate.values()].sort((a, b) => a.trade_date.localeCompare(b.trade_date));
  const first = candles[0];
  const last = candles[candles.length - 1];
  const summary =
    candles.length > 1
      ? {
          first_close: first.close,
          last_close: last.close,
          return_pct: Number((((last.close - first.close) / first.close) * 100).toFixed(2)),
          period_low: Math.min(...candles.map((c) => c.low)),
          period_high: Math.max(...candles.map((c) => c.high)),
          avg_daily_vol: Math.round(candles.reduce((s, c) => s + c.volume, 0) / candles.length),
        }
      : {};
  return {
    symbol: sym,
    exchange: "NSE",
    from_date: first?.trade_date || null,
    to_date: last?.trade_date || null,
    trading_days: candles.length,
    summary,
    candles,
    duplicate_dates_removed: 0,
    out_of_order_fixed: 0,
    fetched_at: fetchedAt,
    provider: "NSE_MCP",
    data_status: candles.length > 0 ? "available" : "unavailable",
    error_message: candles.length > 0 ? null : `No historical OHLCV returned for '${sym}'.`,
  };
}

export async function getIndexHistory(indexName = "NIFTY 50", months = 18) {
  const bounded = Math.max(1, Math.min(Number(months || 18), 24));
  const chunks = Math.max(1, Math.ceil(bounded / 12));
  const byDate = new Map();
  let cursor = "";
  for (let c = 0; c < chunks; c++) {
    try {
      const p = await callMcpTool(NSE_BHAVCOPY_MCP, "get_index_history", { indexName, months: bounded, endDate: cursor });
      const rows = p.data || [];
      for (const r of rows) {
        if (r.date && r.close != null && Number.isFinite(Number(r.close))) {
          byDate.set(String(r.date), { date: String(r.date), close: Number(r.close) });
        }
      }
      const next = String(p.next_end_date || "").trim();
      if (!next || next === cursor || rows.length === 0) break;
      cursor = next;
    } catch (err) {
      logWarn("index_history_fallback_chunk_failed", err, { indexName });
      break;
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}
