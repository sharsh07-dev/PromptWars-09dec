import { logWarn } from "../logger.mjs";
import { fetchWithTimeout, sha256Hex, validateExternalUrl } from "./http.mjs";
import { extractTextFromPdfBuffer, normalizeFilingDto, parseRssItems, stripTags } from "./normalizers.mjs";
import { resolveYahooMetadata } from "./marketProvider.mjs";

const NSE_ANN_RSS = "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml";
const RBI_PRESS_RSS = "https://www.rbi.org.in/pressreleases_rss.xml";
const SEBI_PRESS_RSS = "https://www.sebi.gov.in/sebirss.xml";
const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";

const ADR_SEC_TICKERS = {
  INFY: "INFY",
  HDFCBANK: "HDB",
  ICICIBANK: "IBN",
  WIPRO: "WIT",
  DRREDDY: "RDY",
  MMYT: "MMYT",
  SIFY: "SIFY",
};

export async function fetchFundamentals(symbol) {
  const sym = String(symbol || "").trim().toUpperCase();
  const yfTicker = `${sym}.NS`;
  const retrievedAt = new Date().toISOString();
  const sourceUrl = `https://finance.yahoo.com/quote/${yfTicker}/financials`;
  try {
    const metaList = await resolveYahooMetadata(sym);
    const meta = metaList.find((m) => m.symbol === sym) || metaList[0] || {};
    const url = `https://query1.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      yfTicker
    )}?modules=price,summaryDetail,defaultKeyStatistics,incomeStatementHistoryQuarterly,balanceSheetHistoryQuarterly,cashflowStatementHistoryQuarterly`;
    const resp = await fetchWithTimeout(url, { headers: { "User-Agent": "ARTHIQ/1.0" } }, 7500);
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

export async function fetchFilingsAndSec(symbol) {
  const sym = String(symbol || "").trim().toUpperCase();
  const retrievedAt = new Date().toISOString();
  const filings = [];
  let nseStatus = "available";
  let secStatus = "not_us_listed";

  try {
    const resp = await fetchWithTimeout(NSE_ANN_RSS, { headers: { "User-Agent": "Mozilla/5.0" } }, 7000);
    if (resp.ok) {
      const xml = await resp.text();
      for (const it of parseRssItems(xml, 40)) {
        const hay = `${it.title} ${it.description} ${it.link}`.toLowerCase();
        if (hay.includes(sym.toLowerCase())) {
          let excerpt = stripTags(`${it.title}. ${it.description}`).slice(0, 800);
          let statusTag = "nse_rss_verified";
          if (String(it.link || "").toLowerCase().endsWith(".pdf") && validateExternalUrl(it.link).allowed) {
            try {
              const pResp = await fetchWithTimeout(it.link, { headers: { "User-Agent": "Mozilla/5.0" } }, 4500);
              if (pResp.ok) {
                const pdfBuf = Buffer.from(await pResp.arrayBuffer()).subarray(0, 2 * 1024 * 1024);
                const parsedTxt = extractTextFromPdfBuffer(pdfBuf);
                if (parsedTxt.length >= 40) {
                  excerpt = `${it.title}. ${parsedTxt}`.slice(0, 900);
                  statusTag = "nse_pdf_parsed";
                }
              }
            } catch {
              // Fall back cleanly to NSE RSS description if PDF attachment fetch times out
            }
          }
          filings.push(
            normalizeFilingDto({
              symbol: sym,
              publisher: "NSE Corporate Filings",
              sourceType: "exchange_filing",
              title: it.title,
              documentUrl: it.link,
              publishedAt: it.pubDate ? new Date(it.pubDate).toISOString() : null,
              retrievedAt,
              extractionStatus: statusTag,
              excerpt,
            })
          );
          if (filings.length >= 3) break;
        }
      }
    } else {
      nseStatus = `degraded (HTTP ${resp.status})`;
    }
  } catch (err) {
    logWarn("nse_announcements_rss_failed", err, { symbol: sym });
    nseStatus = "unavailable";
  }

  const target = ADR_SEC_TICKERS[sym];
  if (target) {
    try {
      const ua = "ARTHIQ/1.0 (educational-research@arthiq.local)";
      const r1 = await fetchWithTimeout(SEC_TICKERS_URL, { headers: { "User-Agent": ua } }, 7000);
      if (r1.ok) {
        const tJson = await r1.json();
        const match = Object.values(tJson).find((x) => String(x.ticker || "").toUpperCase() === target);
        if (match) {
          const cik = String(match.cik_str).padStart(10, "0");
          const r2 = await fetchWithTimeout(
            `https://data.sec.gov/submissions/CIK${cik}.json`,
            { headers: { "User-Agent": ua } },
            7000
          );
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
              filings.push(
                normalizeFilingDto({
                  symbol: sym,
                  publisher: "SEC EDGAR",
                  sourceType: "sec_filing",
                  title: `SEC Form ${forms[i]} (${dates[i]}) — ${descs[i] || match.title}`,
                  documentUrl: docUrl,
                  publishedAt: `${dates[i]}T00:00:00Z`,
                  retrievedAt,
                  extractionStatus: "sec_edgar_index",
                  excerpt: `SEC EDGAR ${forms[i]} for ${match.title} (CIK ${cik}) filed ${dates[i]}: ${descs[i] || docs[i]}.`,
                  hashSeed: `${docUrl}|${dates[i]}`,
                })
              );
              count++;
            }
            secStatus = count > 0 ? "available" : "no_recent_filings";
          }
        }
      }
    } catch (err) {
      logWarn("sec_edgar_submissions_failed", err, { symbol: sym });
      secStatus = "unavailable";
    }
  }

  return {
    filings,
    feed_status: secStatus === "available" ? `${nseStatus}; SEC_EDGAR:available` : nseStatus,
  };
}

async function fetchRegulatoryFeedItems(feedUrl, sourceLabel) {
  try {
    const resp = await fetchWithTimeout(feedUrl, { headers: { "User-Agent": "Mozilla/5.0" } }, 6500);
    if (!resp.ok) return [];
    const xml = await resp.text();
    return parseRssItems(xml, 10).map((it) => ({
      publisher: sourceLabel,
      title: it.title,
      document_url: it.link,
      excerpt: stripTags(`${it.title}. ${it.description}`).slice(0, 700),
    }));
  } catch (err) {
    logWarn("regulatory_rss_failed", err, { feedUrl });
    return [];
  }
}

export async function fetchRbiPressReleases() {
  const [rbiItems, sebiItems] = await Promise.all([
    fetchRegulatoryFeedItems(RBI_PRESS_RSS, "RBI Official Press Release"),
    fetchRegulatoryFeedItems(SEBI_PRESS_RSS, "SEBI Official Feed"),
  ]);
  return [...rbiItems, ...sebiItems];
}
