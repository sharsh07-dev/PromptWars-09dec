import crypto from "node:crypto";

const NSE_CMMKT_MCP = "https://mcp.nseindia.in/cmmkt/mcp";
const NSE_BHAVCOPY_MCP = "https://mcp.nseindia.in/bhavcopy/cm/mcp";
const YAHOO_SEARCH_URL = "https://query1.finance.yahoo.com/v1/finance/search";
const GOOGLE_NEWS_RSS = "https://news.google.com/rss/search";
const YAHOO_RSS = "https://feeds.finance.yahoo.com/rss/2.0/headline";
const NSE_ANN_RSS = "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml";
const RBI_PRESS_RSS = "https://www.rbi.org.in/pressreleases_rss.xml";
const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";

const ALLOWED_DOMAINS = [
  "nsearchives.nseindia.com",
  "nsearchives.nseindia.in",
  "www.nseindia.com",
  "www.bseindia.com",
  "www.rbi.org.in",
  "rbi.org.in",
  "www.sebi.gov.in",
  "sebi.gov.in",
  "www.sec.gov",
  "data.sec.gov",
];

export function sha256Hex(str) {
  return crypto.createHash("sha256").update(str || "", "utf8").digest("hex");
}

function withTimeout(ms = 9000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(id) };
}

export async function callMcpTool(serverUrl, toolName, args) {
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = withTimeout(9000);
    try {
      const resp = await fetch(serverUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: toolName, arguments: args },
        }),
        signal: t.signal,
      });
      t.clear();
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const body = await resp.json();
      if (body.error) throw new Error(JSON.stringify(body.error));
      const res = body.result || {};
      if (res.isError) throw new Error(res.content?.[0]?.text || "MCP tool error");
      const rawText = res.content?.[0]?.text;
      if (!rawText) throw new Error(`Empty MCP response from ${toolName}`);
      return JSON.parse(rawText);
    } catch (err) {
      t.clear();
      lastErr = err;
    }
  }
  throw lastErr || new Error(`${toolName} failed`);
}

function parseNseTimestamp(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || s === "-" || s === "null") return null;
  const isoTry = new Date(s);
  if (!Number.isNaN(isoTry.getTime()) && (s.includes("T") || s.includes("Z") || s.includes("+"))) {
    return isoTry.toISOString();
  }
  // Common NSE format: DD-Mon-YYYY HH:MM:SS (IST +05:30)
  const m = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const months = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
    const mon = months[m[2].toLowerCase()];
    if (mon !== undefined) {
      const yr = Number(m[3]);
      const dy = Number(m[1]);
      const hh = Number(m[4] || 15);
      const mm = Number(m[5] || 30);
      const ss = Number(m[6] || 0);
      const utcMs = Date.UTC(yr, mon, dy, hh, mm, ss) - 5.5 * 3600 * 1000;
      return new Date(utcMs).toISOString();
    }
  }
  return Number.isNaN(isoTry.getTime()) ? null : isoTry.toISOString();
}

function evaluateFreshness(eventTs, providerUpdatedAt, fetchedIso) {
  const refIso = eventTs || providerUpdatedAt;
  if (!refIso) {
    return {
      delay_seconds: null,
      data_status: "delayed",
      freshness_label: "Near real-time (~1–3m delayed)",
    };
  }
  const delaySec = Math.max(0, Math.round((new Date(fetchedIso).getTime() - new Date(refIso).getTime()) / 1000));
  if (delaySec <= 300) {
    return { delay_seconds: delaySec, data_status: "available", freshness_label: "Near real-time feed" };
  }
  return { delay_seconds: delaySec, data_status: "delayed", freshness_label: "Market closed or delayed exchange snapshot" };
}

async function resolveYahooMetadata(query) {
  const t = withTimeout(5500);
  try {
    const url = `${YAHOO_SEARCH_URL}?q=${encodeURIComponent(query)}&quotesCount=8&newsCount=0`;
    const resp = await fetch(url, { headers: { "User-Agent": "SignalDesk/1.0" }, signal: t.signal });
    t.clear();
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
  } catch {
    t.clear();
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
      indices.push({
        index_name: idx.indexName || "UNKNOWN",
        group: "broad",
        last: idx.last ?? null,
        previous_close: idx.previousClose ?? null,
        change: idx.change ?? null,
        percent_change: idx.percChange ?? null,
        open_price: idx.open ?? null,
        high_price: idx.high ?? null,
        low_price: idx.low ?? null,
        year_high: idx.yearHigh ?? null,
        year_low: idx.yearLow ?? null,
        event_timestamp: parseNseTimestamp(idx.timeVal || p.nseTimestamp || p.updatedAt),
        fetched_at: fetchedAt,
        provider: "NSE_MCP",
        delay_seconds: null,
        data_status: "delayed",
      });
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
    return rows.slice(0, 8).map((r) => ({
      symbol: String(r.symbol || ""),
      series: r.series || null,
      ltp: Number(r.ltp || 0),
      prev_price: r.prev_price !== undefined ? Number(r.prev_price) : null,
      percent_change: Number(r.perChange || 0),
      open_price: r.open_price !== undefined ? Number(r.open_price) : null,
      high_price: r.high_price !== undefined ? Number(r.high_price) : null,
      low_price: r.low_price !== undefined ? Number(r.low_price) : null,
      trade_quantity: r.trade_quantity ? String(r.trade_quantity) : null,
      turnover: r.turnover ? String(r.turnover) : null,
    }));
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
        } catch {
          // skip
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
      const sme = await callMcpTool(NSE_CMMKT_MCP, "cm_get_sme_stocks", { limit: 10, symbolFilter: sym }).catch(() => ({}));
      const match = (sme.stocks || []).find((s) => String(s.symbol || "").toUpperCase() === sym);
      if (match) {
        payload = { updatedAt: sme.updatedAt, stock: match };
        stock = match;
      }
    }
    if (!stock) {
      return {
        symbol: sym,
        exchange: "NSE",
        series: null,
        last_price: null,
        open_price: null,
        high_price: null,
        low_price: null,
        previous_close: null,
        change: null,
        percent_change: null,
        volume: null,
        week_52_high: null,
        week_52_low: null,
        per_change_30d: null,
        currency: "INR",
        event_timestamp: null,
        fetched_at: fetchedAt,
        provider: "NSE_MCP",
        delay_seconds: null,
        data_status: "unavailable",
        freshness_label: "Symbol quote unavailable from NSE MCP",
        error_message: `No quote returned for '${sym}'.`,
      };
    }
    const provUpdated = parseNseTimestamp(payload.updatedAt);
    const eventTs = parseNseTimestamp(stock.latestTimestamp) || provUpdated;
    const fresh = evaluateFreshness(eventTs, provUpdated, fetchedAt);
    return {
      symbol: String(stock.symbol || sym).toUpperCase(),
      exchange: "NSE",
      series: stock.series || null,
      last_price: stock.lastTradedPrice ?? null,
      open_price: stock.openPrice ?? null,
      high_price: stock.highPrice ?? null,
      low_price: stock.lowPrice ?? null,
      previous_close: stock.preClosePrice ?? null,
      change: stock.change ?? null,
      percent_change: stock.perChange ?? null,
      volume: stock.volume ?? null,
      week_52_high: stock.fiftyTwoWeekHigh ?? null,
      week_52_low: stock.fiftyTwoWeekLow ?? null,
      per_change_30d: stock.perChange30d ?? null,
      currency: "INR",
      event_timestamp: eventTs,
      fetched_at: fetchedAt,
      provider: "NSE_MCP",
      delay_seconds: fresh.delay_seconds,
      data_status: fresh.data_status,
      freshness_label: fresh.freshness_label,
      error_message: null,
    };
  } catch (err) {
    return {
      symbol: sym,
      exchange: "NSE",
      series: null,
      last_price: null,
      open_price: null,
      high_price: null,
      low_price: null,
      previous_close: null,
      change: null,
      percent_change: null,
      volume: null,
      week_52_high: null,
      week_52_low: null,
      per_change_30d: null,
      currency: "INR",
      event_timestamp: null,
      fetched_at: fetchedAt,
      provider: "NSE_MCP",
      delay_seconds: null,
      data_status: "unavailable",
      freshness_label: "NSE MCP feed unreachable",
      error_message: String(err?.message || err),
    };
  }
}

export async function getIndexQuote(indexName = "NIFTY 50") {
  try {
    const payload = await callMcpTool(NSE_CMMKT_MCP, "cm_get_index_quote", { indexName });
    const idx = payload.index;
    return idx ? { index_name: idx.indexName || indexName, last: idx.last ?? null } : null;
  } catch {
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
  } catch {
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
        if (!r.date || r.close == null) continue;
        byDate.set(String(r.date), {
          trade_date: String(r.date),
          open: Number(r.open),
          high: Number(r.high),
          low: Number(r.low),
          close: Number(r.close),
          prev_close: r.prevClose != null ? Number(r.prevClose) : null,
          volume: Number(r.volume || 0),
        });
      }
      const next = String(p.next_end_date || "").trim();
      if (!next || next === cursor || rows.length === 0) break;
      cursor = next;
    } catch {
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
        if (r.date && r.close != null) byDate.set(String(r.date), { date: String(r.date), close: Number(r.close) });
      }
      const next = String(p.next_end_date || "").trim();
      if (!next || next === cursor || rows.length === 0) break;
      cursor = next;
    } catch {
      break;
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function stripTags(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function parseRssItems(xml, limit = 15) {
  const items = [];
  const itemMatches = String(xml || "").match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const block of itemMatches.slice(0, limit)) {
    const pick = (tag) => {
      const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
      return m ? stripTags(m[1]) : "";
    };
    const srcMatch = block.match(/<source\b[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/i);
    items.push({
      title: pick("title"),
      link: pick("link"),
      description: pick("description"),
      pubDate: pick("pubDate"),
      publisher: srcMatch ? stripTags(srcMatch[2]) : "",
      sourceUrl: srcMatch ? srcMatch[1] : "",
    });
  }
  return items;
}

export async function discoverNews(symbol, companyName) {
  const sym = String(symbol || "").trim().toUpperCase();
  const term = String(companyName || sym).replace(/\b(Limited|Ltd\.?)\b/gi, "").trim() || sym;
  const retrievedAt = new Date().toISOString();

  const fetchRss = async (url, feedName, defaultPub) => {
    const t = withTimeout(7000);
    try {
      const resp = await fetch(url, { headers: { "User-Agent": "SignalDesk/1.0" }, signal: t.signal });
      t.clear();
      if (!resp.ok) return { articles: [], status: `unavailable (HTTP ${resp.status})` };
      const xml = await resp.text();
      const parsed = parseRssItems(xml, 18)
        .filter((x) => x.title && x.link)
        .map((x) => {
          const pub = x.publisher || defaultPub;
          let cleanTitle = x.title;
          if (pub && cleanTitle.endsWith(` - ${pub}`)) {
            cleanTitle = cleanTitle.slice(0, -` - ${pub}`.length).trim();
          }
          const dt = x.pubDate ? new Date(x.pubDate) : null;
          const pubIso = dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
          const snip = x.description && x.description.length > cleanTitle.length ? x.description.slice(0, 500) : cleanTitle;
          let domain = "news.google.com";
          try {
            domain = new URL(x.sourceUrl || x.link).hostname.toLowerCase();
          } catch {
            domain = "unknown";
          }
          return {
            title: cleanTitle,
            url: x.link,
            publisher: pub,
            domain,
            source_feed: feedName,
            published_at: pubIso,
            retrieved_at: retrievedAt,
            snippet: snip,
            document_hash: sha256Hex(`${x.link}|${cleanTitle}`),
          };
        });
      return { articles: parsed, status: "available" };
    } catch (err) {
      t.clear();
      return { articles: [], status: `unavailable (${err?.name || "Error"})` };
    }
  };

  const gUrl = `${GOOGLE_NEWS_RSS}?q=${encodeURIComponent(`${term} ${sym} NSE stock`)}&hl=en-IN&gl=IN&ceid=IN:en`;
  const yUrl = `${YAHOO_RSS}?s=${encodeURIComponent(sym)}.NS&region=IN&lang=en-IN`;
  const [gRes, yRes] = await Promise.all([
    fetchRss(gUrl, "GOOGLE_NEWS_RSS", "Google News"),
    fetchRss(yUrl, "YAHOO_FINANCE_RSS", "Yahoo Finance"),
  ]);

  const seenUrls = new Set();
  const seenTitles = new Set();
  const deduped = [];
  let duplicatesRemoved = 0;
  for (const art of [...gRes.articles, ...yRes.articles]) {
    const uKey = art.url.split("#")[0];
    const tKey = art.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seenUrls.has(uKey) || (tKey && seenTitles.has(tKey))) {
      duplicatesRemoved++;
      continue;
    }
    seenUrls.add(uKey);
    if (tKey) seenTitles.add(tKey);
    deduped.push(art);
  }
  deduped.sort((a, b) => (b.published_at ? Date.parse(b.published_at) : 0) - (a.published_at ? Date.parse(a.published_at) : 0));

  const articles = deduped.slice(0, 18);
  return {
    symbol: sym,
    articles,
    feed_status: {
      GOOGLE_NEWS_RSS: gRes.status,
      YAHOO_FINANCE_RSS: yRes.status,
    },
    duplicates_removed: duplicatesRemoved,
    retrieved_at: retrievedAt,
  };
}

export async function fetchFundamentals(symbol) {
  const sym = String(symbol || "").trim().toUpperCase();
  const yfTicker = `${sym}.NS`;
  const retrievedAt = new Date().toISOString();
  const sourceUrl = `https://finance.yahoo.com/quote/${yfTicker}/financials`;
  const t = withTimeout(7500);
  try {
    const metaList = await resolveYahooMetadata(sym);
    const meta = metaList.find((m) => m.symbol === sym) || metaList[0] || {};
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      yfTicker
    )}?modules=price,summaryDetail,defaultKeyStatistics,incomeStatementHistoryQuarterly,balanceSheetHistoryQuarterly,cashflowStatementHistoryQuarterly`;
    const resp = await fetch(url, { headers: { "User-Agent": "SignalDesk/1.0" }, signal: t.signal });
    t.clear();
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = await resp.json();
    const res = json?.quoteSummary?.result?.[0] || {};
    const priceMod = res.price || {};
    const det = res.summaryDetail || {};
    const ks = res.defaultKeyStatistics || {};
    const incRows = res.incomeStatementHistoryQuarterly?.incomeStatementHistory || [];
    const bsRows = res.balanceSheetHistoryQuarterly?.balanceSheetStatements || [];
    const cfRows = res.cashflowStatementHistoryQuarterly?.cashflowStatements || [];

    const quarterlyRows = incRows.slice(0, 6).map((inc, idx) => {
      const pEnd = inc.endDate?.fmt || String(inc.endDate?.raw || `Q${idx + 1}`);
      const bs = bsRows[idx] || {};
      const cf = cfRows[idx] || {};
      return {
        period_end: pEnd,
        revenue: inc.totalRevenue?.raw ?? null,
        operating_income: inc.operatingIncome?.raw ?? inc.ebit?.raw ?? null,
        net_income: inc.netIncome?.raw ?? null,
        diluted_eps: ks.trailingEps?.raw ?? null,
        operating_cash_flow: cf.totalCashFromOperatingActivities?.raw ?? null,
        free_cash_flow: null,
        total_debt: bs.longTermDebt?.raw ?? null,
        stockholders_equity: bs.totalStockholderEquity?.raw ?? null,
      };
    });

    return {
      symbol: sym,
      yf_ticker: yfTicker,
      source_url: sourceUrl,
      publisher: "Yahoo Finance / NSE Filings",
      currency: priceMod.currency || "INR",
      retrieved_at: retrievedAt,
      data_status: quarterlyRows.length > 0 || priceMod.marketCap?.raw ? "available" : "unavailable",
      company_name: meta.name || priceMod.longName || priceMod.shortName || sym,
      sector: meta.sector || null,
      industry: meta.industry || null,
      market_cap: priceMod.marketCap?.raw ?? null,
      trailing_pe: det.trailingPE?.raw ?? null,
      trailing_eps: ks.trailingEps?.raw ?? null,
      quarterly_rows: quarterlyRows,
      annual_rows: [],
      calendar_info: {},
      document_hash: sha256Hex(`${yfTicker}|${quarterlyRows.length}|${priceMod.marketCap?.raw || ""}`),
      error_message: quarterlyRows.length > 0 ? null : "Detailed quarterly rows unavailable via Yahoo summary",
    };
  } catch (err) {
    t.clear();
    const metaList = await resolveYahooMetadata(sym).catch(() => []);
    const meta = metaList.find((m) => m.symbol === sym) || metaList[0] || {};
    return {
      symbol: sym,
      yf_ticker: yfTicker,
      source_url: sourceUrl,
      publisher: "Yahoo Finance / NSE Filings",
      currency: "INR",
      retrieved_at: retrievedAt,
      data_status: "unavailable",
      company_name: meta.name || sym,
      sector: meta.sector || null,
      industry: meta.industry || null,
      market_cap: null,
      trailing_pe: null,
      trailing_eps: null,
      quarterly_rows: [],
      annual_rows: [],
      calendar_info: {},
      document_hash: sha256Hex(`${yfTicker}|fallback`),
      error_message: String(err?.message || err),
    };
  }
}

export async function fetchFilingsAndSec(symbol, companyName) {
  const sym = String(symbol || "").trim().toUpperCase();
  const retrievedAt = new Date().toISOString();
  const filings = [];
  let nseStatus = "available";
  let secStatus = "not_us_listed";

  // 1. NSE RSS Announcements
  const t1 = withTimeout(7000);
  try {
    const resp = await fetch(NSE_ANN_RSS, { headers: { "User-Agent": "Mozilla/5.0" }, signal: t1.signal });
    t1.clear();
    if (resp.ok) {
      const xml = await resp.text();
      const items = parseRssItems(xml, 40);
      for (const it of items) {
        const hay = `${it.title} ${it.description} ${it.link}`.toLowerCase();
        if (hay.includes(sym.toLowerCase())) {
          filings.push({
            symbol: sym,
            publisher: "NSE Corporate Filings",
            source_type: "exchange_filing",
            title: it.title,
            document_url: it.link,
            document_hash: sha256Hex(`${it.link}|${it.title}`),
            published_at: it.pubDate ? new Date(it.pubDate).toISOString() : null,
            retrieved_at: retrievedAt,
            page_count: 1,
            extraction_status: "nse_rss_verified",
            chunk_count: 1,
            excerpt: stripTags(`${it.title}. ${it.description}`).slice(0, 800),
          });
          if (filings.length >= 3) break;
        }
      }
    } else {
      nseStatus = `degraded (HTTP ${resp.status})`;
    }
  } catch {
    t1.clear();
    nseStatus = "unavailable";
  }

  // 2. SEC EDGAR ADR Filings
  const adrMap = { INFY: "INFY", HDFCBANK: "HDB", ICICIBANK: "IBN", WIPRO: "WIT", DRREDDY: "RDY", MMYT: "MMYT", SIFY: "SIFY" };
  const target = adrMap[sym];
  if (target) {
    const t2 = withTimeout(7000);
    try {
      const ua = "SignalDesk/1.0 (educational-research@signaldesk.local)";
      const r1 = await fetch(SEC_TICKERS_URL, { headers: { "User-Agent": ua }, signal: t2.signal });
      if (r1.ok) {
        const tJson = await r1.json();
        const match = Object.values(tJson).find((x) => String(x.ticker || "").toUpperCase() === target);
        if (match) {
          const cik = String(match.cik_str).padStart(10, "0");
          const r2 = await fetch(`https://data.sec.gov/submissions/CIK${cik}.json`, {
            headers: { "User-Agent": ua },
            signal: t2.signal,
          });
          if (r2.ok) {
            const sub = await r2.json();
            const rec = sub.filings?.recent || {};
            const forms = rec.form || [];
            const dates = rec.filingDate || [];
            const accs = rec.accessionNumber || [];
            const docs = rec.primaryDocument || [];
            const descs = rec.primaryDocDescription || [];
            let count = 0;
            for (let i = 0; i < forms.length && count < 2; i++) {
              if (!["20-F", "6-K", "10-K", "10-Q"].includes(String(forms[i]).toUpperCase())) continue;
              const docUrl = `https://www.sec.gov/Archives/edgar/data/${Number(cik)}/${String(accs[i]).replace(/-/g, "")}/${docs[i]}`;
              filings.push({
                symbol: sym,
                publisher: "SEC EDGAR",
                source_type: "sec_filing",
                title: `SEC Form ${forms[i]} (${dates[i]}) — ${descs[i] || match.title}`,
                document_url: docUrl,
                document_hash: sha256Hex(`${docUrl}|${dates[i]}`),
                published_at: `${dates[i]}T00:00:00Z`,
                retrieved_at: retrievedAt,
                page_count: 1,
                extraction_status: "sec_edgar_index",
                chunk_count: 1,
                excerpt: `SEC EDGAR ${forms[i]} for ${match.title} (CIK ${cik}) filed ${dates[i]}: ${descs[i] || docs[i]}.`,
              });
              count++;
            }
            secStatus = count > 0 ? "available" : "no_recent_filings";
          }
        }
      }
      t2.clear();
    } catch {
      t2.clear();
      secStatus = "unavailable";
    }
  }

  return {
    filings,
    feed_status: secStatus === "available" ? `${nseStatus}; SEC_EDGAR:available` : nseStatus,
  };
}

export async function fetchRbiPressReleases() {
  const t = withTimeout(6500);
  try {
    const resp = await fetch(RBI_PRESS_RSS, { headers: { "User-Agent": "Mozilla/5.0" }, signal: t.signal });
    t.clear();
    if (!resp.ok) return [];
    const xml = await resp.text();
    return parseRssItems(xml, 10).map((it) => ({
      title: it.title,
      document_url: it.link,
      excerpt: stripTags(`${it.title}. ${it.description}`).slice(0, 700),
    }));
  } catch {
    t.clear();
    return [];
  }
}

export function validateExternalUrl(url) {
  try {
    const u = new URL(String(url || "").trim());
    if (!["http:", "https:"].includes(u.protocol)) {
      return { allowed: false, reason: `Blocked scheme '${u.protocol}'.`, domain: null };
    }
    if (u.username || u.password) {
      return { allowed: false, reason: "Blocked embedded credentials in URL.", domain: null };
    }
    const rawHost = u.hostname.toLowerCase();
    const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    const isRfc1918_172 = /^172\.(1[6-9]|2\d|3[01])\./.test(host);
    const isPrivateV6 =
      host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd");
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.startsWith("127.") ||
      host === "0.0.0.0" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      host.startsWith("169.254.") ||
      isRfc1918_172 ||
      isPrivateV6 ||
      host.endsWith(".local")
    ) {
      return { allowed: false, reason: `Blocked local/private host '${host}'.`, domain: host };
    }
    const ok = ALLOWED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
    if (!ok) return { allowed: false, reason: `Domain '${host}' is not in allowlisted source domains.`, domain: host };
    return { allowed: true, reason: "Valid external URL.", domain: host };
  } catch {
    return { allowed: false, reason: "Malformed URL.", domain: null };
  }
}

export async function fetchAndVerifyPrimaryUrl(url) {
  let curUrl = url;
  const t = withTimeout(7500);
  try {
    let resp = null;
    for (let hop = 0; hop < 4; hop++) {
      const check = validateExternalUrl(curUrl);
      if (!check.allowed) {
        t.clear();
        return { verified: false, reason: check.reason, text: "" };
      }
      resp = await fetch(curUrl, { headers: { "User-Agent": "Mozilla/5.0" }, redirect: "manual", signal: t.signal });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        if (!loc) {
          t.clear();
          return { verified: false, reason: `Redirect HTTP ${resp.status} missing Location header.`, text: "" };
        }
        curUrl = new URL(loc, curUrl).toString();
        continue;
      }
      break;
    }
    t.clear();
    if (!resp || resp.status >= 300 && resp.status < 400) {
      return { verified: false, reason: "Exceeded maximum redirect hops.", text: "" };
    }
    if (resp.status !== 200) {
      return { verified: false, reason: `Primary source URL returned HTTP ${resp.status} (not found/unverified).`, text: "" };
    }
    const raw = (await resp.text()).slice(0, 120000);
    const cleaned = stripTags(raw.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")).slice(0, 5000);
    if (cleaned.length < 40) return { verified: false, reason: "Fetched primary URL contained insufficient verifiable text.", text: "" };
    return { verified: true, reason: "Primary URL fetched and verified.", text: cleaned };
  } catch (err) {
    t.clear();
    return { verified: false, reason: `Failed to fetch primary URL (${err?.name || "Error"}).`, text: "" };
  }
}
