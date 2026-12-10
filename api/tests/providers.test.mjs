import test from "node:test";
import assert from "node:assert/strict";

import {
  callMcpTool,
  fetchAndVerifyPrimaryUrl,
  isBlockedIpLiteral,
  parseMcpResponseBody,
  sha256Hex,
  validateExternalUrl,
  validateExternalUrlWithDns,
} from "../_lib/providers/http.mjs";
import {
  evaluateFreshness,
  normalizeCandleDto,
  normalizeQuoteDto,
  parseNseTimestamp,
  parseRssItems,
  stripTags,
} from "../_lib/providers/normalizers.mjs";
import {
  getCompanyDetail,
  getCorporateActions,
  getIndexHistory,
  getIndexQuote,
  getMarketOverview,
  getQuote,
  getStockHistory,
  searchCompanies,
} from "../_lib/providers/marketProvider.mjs";
import { discoverNews } from "../_lib/providers/newsProvider.mjs";
import { fetchFilingsAndSec, fetchFundamentals, fetchRbiPressReleases } from "../_lib/providers/filingsProvider.mjs";

function mcpOk(payload) {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ text: JSON.stringify(payload) }] } }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

test("provider HTTP/MCP parser handles JSON-RPC, SSE streams, and malformed responses", async () => {
  assert.match(sha256Hex("signaldesk"), /^[0-9a-f]{64}$/);
  assert.deepEqual(
    parseMcpResponseBody(
      `event: message\ndata: ${JSON.stringify({ result: { content: [{ text: JSON.stringify({ ok: 1 }) }] } })}`,
      "test_tool"
    ),
    { ok: 1 }
  );
  assert.throws(() => parseMcpResponseBody("", "t"), /Empty HTTP body/);
  assert.throws(() => parseMcpResponseBody("event: ping\n", "t"), /Malformed SSE/);
  assert.throws(() => parseMcpResponseBody("<html>blocked</html>", "t"), /Non-JSON/);
  assert.throws(() => parseMcpResponseBody(JSON.stringify({ error: { code: -32000 } }), "t"), /-32000/);
  assert.throws(
    () => parseMcpResponseBody(JSON.stringify({ result: { isError: true, content: [{ text: "boom" }] } }), "t"),
    /boom/
  );
  assert.throws(() => parseMcpResponseBody(JSON.stringify({ result: {} }), "t"), /Empty MCP/);
  assert.throws(
    () => parseMcpResponseBody(JSON.stringify({ result: { content: [{ text: "{bad" }] } }), "t"),
    /Invalid JSON tool payload/
  );

  const prevFetch = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async () => {
      calls++;
      if (calls === 1) return new Response("err", { status: 503 });
      return mcpOk({ recovered: true });
    };
    const out = await callMcpTool("https://mcp.nseindia.in/cmmkt/mcp", "cm_test", {});
    assert.deepEqual(out, { recovered: true });
    assert.equal(calls, 2);

    globalThis.fetch = async () => new Response("down", { status: 502 });
    await assert.rejects(() => callMcpTool("https://mcp.nseindia.in/cmmkt/mcp", "cm_fail", {}, { retries: 1 }), /HTTP 502/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("provider SSRF guard blocks private IPs, DNS rebinding, bad schemes, and redirect loops", async () => {
  assert.equal(isBlockedIpLiteral("127.0.0.1"), true);
  assert.equal(isBlockedIpLiteral("100.64.0.1"), true);
  assert.equal(isBlockedIpLiteral("::ffff:127.0.0.1"), true);
  assert.equal(isBlockedIpLiteral("1.1.1.1"), false);
  assert.equal(validateExternalUrl("ftp://www.nseindia.com/file").allowed, false);
  assert.equal(validateExternalUrl("https://evil.example.com/news").allowed, false);
  assert.equal(validateExternalUrl("not a url").allowed, false);

  const dnsBad = await validateExternalUrlWithDns("https://www.rbi.org.in/press.html", async () => [{ address: "127.0.0.1" }]);
  assert.equal(dnsBad.allowed, false);
  assert.match(dnsBad.reason, /private\/local address/);

  const dnsGood = await validateExternalUrlWithDns("https://www.rbi.org.in/press.html", async () => [{ address: "23.45.67.89" }]);
  assert.equal(dnsGood.allowed, true);

  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("", { status: 302 });
    const noLoc = await fetchAndVerifyPrimaryUrl("https://www.rbi.org.in/a");
    assert.equal(noLoc.verified, false);
    assert.match(noLoc.reason, /missing Location/);

    globalThis.fetch = async () => new Response("", { status: 301, headers: { location: "https://www.rbi.org.in/loop" } });
    const tooMany = await fetchAndVerifyPrimaryUrl("https://www.rbi.org.in/loop");
    assert.equal(tooMany.verified, false);
    assert.match(tooMany.reason, /Exceeded/);

    globalThis.fetch = async () => new Response("Not found", { status: 404 });
    const notFound = await fetchAndVerifyPrimaryUrl("https://www.rbi.org.in/404");
    assert.equal(notFound.verified, false);
    assert.match(notFound.reason, /HTTP 404/);

    globalThis.fetch = async () => new Response("short", { status: 200 });
    const shortRes = await fetchAndVerifyPrimaryUrl("https://www.rbi.org.in/s");
    assert.equal(shortRes.verified, false);

    globalThis.fetch = async () =>
      new Response(
        "<html><script>alert(1)</script><body><p>Reserve Bank of India MPC keeps repo rate at 6.50 percent following policy review.</p></body></html>",
        { status: 200 }
      );
    const valid = await fetchAndVerifyPrimaryUrl("https://www.rbi.org.in/mpc", {
      lookupFn: async () => [{ address: "23.1.2.3" }],
    });
    assert.equal(valid.verified, true);
    assert.match(valid.text, /Reserve Bank of India/);
    assert.equal(valid.text.includes("alert"), false);

    globalThis.fetch = async () => {
      throw new Error("network reset");
    };
    const errRes = await fetchAndVerifyPrimaryUrl("https://www.rbi.org.in/err");
    assert.equal(errRes.verified, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("provider normalizers parse IST timestamps, freshness, candles, quotes, and RSS cleanly", () => {
  assert.equal(parseNseTimestamp("-"), null);
  assert.equal(parseNseTimestamp("invalid-date"), null);
  assert.equal(parseNseTimestamp("10-Dec-2026 15:30:00"), "2026-12-10T10:00:00.000Z");
  assert.equal(parseNseTimestamp("2026-12-10T10:00:00Z"), "2026-12-10T10:00:00.000Z");

  assert.equal(evaluateFreshness(null, null, "2026-12-10T10:00:00Z").data_status, "delayed");
  assert.equal(evaluateFreshness("2026-12-10T09:58:00Z", null, "2026-12-10T10:00:00Z").data_status, "available");
  assert.equal(evaluateFreshness("2026-12-10T08:00:00Z", null, "2026-12-10T10:00:00Z").data_status, "delayed");

  assert.equal(normalizeCandleDto({ date: "2026-12-10", close: null }), null);
  assert.deepEqual(normalizeCandleDto({ date: "2026-12-10", close: 1500 }), {
    trade_date: "2026-12-10",
    open: 1500,
    high: 1500,
    low: 1500,
    close: 1500,
    prev_close: null,
    volume: 0,
  });

  const unavail = normalizeQuoteDto({ sym: "BAD", fetchedAt: "2026-12-10T10:00:00Z" });
  assert.equal(unavail.data_status, "unavailable");

  const rss = parseRssItems(
    `<rss><channel><item><title><![CDATA[Infosys &amp; Q3 - Mint]]></title><link>https://example.com/1</link><description>Strong revenue</description><pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate><source url="https://livemint.com">Mint</source></item></channel></rss>`,
    5
  );
  assert.equal(rss.length, 1);
  assert.equal(stripTags("<b>Hello &amp; World</b>"), "Hello & World");
});

test("market, news, and filings providers normalize live/mocked payloads and handle partial downtime", async () => {
  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("query1.finance.yahoo.com/v1/finance/search")) {
        return new Response(
          JSON.stringify({
            quotes: [{ symbol: "INFY.NS", exchange: "NSI", longname: "Infosys Limited", sectorDisp: "Technology", industryDisp: "IT Services" }],
          }),
          { status: 200 }
        );
      }
      if (s.includes("query1.finance.yahoo.com/v10/finance/quoteSummary")) {
        return new Response(
          JSON.stringify({
            quoteSummary: {
              result: [
                {
                  price: { currency: "INR", marketCap: { raw: 700000000000 }, longName: "Infosys Limited" },
                  summaryDetail: { trailingPE: { raw: 26.4 } },
                  defaultKeyStatistics: { trailingEps: { raw: 64.2 } },
                  incomeStatementHistoryQuarterly: {
                    incomeStatementHistory: [
                      { endDate: { fmt: "2026-09-30" }, totalRevenue: { raw: 410000000000 }, operatingIncome: { raw: 86000000000 }, netIncome: { raw: 68000000000 } },
                    ],
                  },
                  balanceSheetHistoryQuarterly: { balanceSheetStatements: [{ longTermDebt: { raw: 1000 }, totalStockholderEquity: { raw: 900000 } }] },
                  cashflowStatementHistoryQuarterly: { cashflowStatements: [{ totalCashFromOperatingActivities: { raw: 75000 } }] },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      if (s.includes("news.google.com/rss") || s.includes("feeds.finance.yahoo.com")) {
        return new Response(
          `<rss><channel><item><title>Infosys wins digital deal - Economic Times</title><link>https://et.example/1</link><description>Major cloud transformation contract signed</description><pubDate>Wed, 09 Dec 2026 09:00:00 GMT</pubDate><source url="https://economictimes.indiatimes.com">Economic Times</source></item></channel></rss>`,
          { status: 200 }
        );
      }
      if (s.includes("Online_announcements.xml")) {
        return new Response(
          `<rss><channel><item><title>INFY - Outcome of Board Meeting</title><link>https://nsearchives.nseindia.com/corporate/INFY_Q3.pdf</link><description>INFY board approved Q3 numbers</description><pubDate>Wed, 09 Dec 2026 11:00:00 GMT</pubDate></item></channel></rss>`,
          { status: 200 }
        );
      }
      if (s.includes("INFY_Q3.pdf")) {
        return new Response(
          "%PDF-1.4\n1 0 obj<</Length 65>>stream\nBT (Infosys Q3 consolidated revenue grew 8.4% with operating margin 21.4%.) Tj ET\nendstream\n%%EOF",
          { status: 200 }
        );
      }
      if (s.includes("company_tickers.json")) {
        return new Response(JSON.stringify({ 0: { ticker: "INFY", cik_str: 1067491, title: "INFOSYS LTD" } }), { status: 200 });
      }
      if (s.includes("CIK0001067491.json")) {
        return new Response(
          JSON.stringify({
            filings: {
              recent: {
                form: ["6-K", "4"],
                filingDate: ["2026-12-01", "2026-12-02"],
                accessionNumber: ["0001067491-26-000010", "0001067491-26-000011"],
                primaryDocument: ["a6k.htm", "f4.xml"],
                primaryDocDescription: ["Report of Foreign Issuer", "Insider"],
              },
            },
          }),
          { status: 200 }
        );
      }
      if (s.includes("pressreleases_rss.xml")) {
        return new Response(
          `<rss><channel><item><title>RBI Monetary Policy Statement</title><link>https://www.rbi.org.in/pr/1</link><description>Repo rate remains unchanged</description></item></channel></rss>`,
          { status: 200 }
        );
      }
      if (s.includes("sebirss.xml")) {
        return new Response(
          `<rss><channel><item><title>SEBI Regulatory Circular on Margin Disclosures</title><link>https://www.sebi.gov.in/cir/1</link><description>SEBI updates disclosure norms</description></item></channel></rss>`,
          { status: 200 }
        );
      }
      const rpc = JSON.parse(String(init?.body || "{}"));
      const tool = rpc.params?.name;
      if (tool === "cm_get_live_indices") {
        return mcpOk({ updatedAt: "10-Dec-2026 10:00:00", indices: { broad: [{ indexName: "NIFTY 50", last: 24500, previousClose: 24400, change: 100, percChange: 0.41, timeVal: "10-Dec-2026 10:00:00" }] } });
      }
      if (tool === "get_market_breadth") return mcpOk({ date: "2026-12-10", total_stocks: 2000, advances: 1200, declines: 700, unchanged: 100, ad_ratio: 1.71 });
      if (tool === "cm_get_live_gainers" || tool === "cm_get_live_losers") {
        return mcpOk({ data: { NIFTY: { data: [{ symbol: "INFY", series: "EQ", ltp: 1850, prev_price: 1820, perChange: 1.65 }] } } });
      }
      if (tool === "search_symbols") return mcpOk({ results: [{ symbol: "INFY", last_close: 1850, pct_change: 1.65, last_date: "2026-12-09" }] });
      if (tool === "cm_get_stock_quote") {
        if (rpc.params.arguments.symbol === "BADSYM") return mcpOk({});
        return mcpOk({ updatedAt: "10-Dec-2026 10:00:00", stock: { symbol: "INFY", series: "EQ", lastTradedPrice: 1850, preClosePrice: 1820, change: 30, perChange: 1.65, volume: 1200000 } });
      }
      if (tool === "cm_get_sme_stocks") return mcpOk({ stocks: [] });
      if (tool === "cm_get_index_quote") return mcpOk({ index: { indexName: "NIFTY 50", last: 24500 } });
      if (tool === "get_corporate_actions") return mcpOk({ actions: [{ exDate: "2026-10-25", actionType: "DIVIDEND", purpose: "Interim Dividend", adjustmentFactor: 1.0 }] });
      if (tool === "get_stock_history") {
        return mcpOk({
          data: [
            { date: "2026-12-08", open: 1800, high: 1830, low: 1795, close: 1820, volume: 900000 },
            { date: "2026-12-09", open: 1822, high: 1860, low: 1815, close: 1850, volume: 1100000 },
          ],
          next_end_date: "",
        });
      }
      if (tool === "get_index_history") return mcpOk({ data: [{ date: "2026-12-08", close: 24400 }, { date: "2026-12-09", close: 24500 }] });
      return mcpOk({});
    };

    const ov = await getMarketOverview();
    assert.equal(ov.indices[0].index_name, "NIFTY 50");
    assert.equal(ov.breadth.advances, 1200);
    assert.equal(ov.gainers[0].symbol, "INFY");

    assert.deepEqual(await searchCompanies("   "), []);
    const resSearch = await searchCompanies("INFY");
    assert.equal(resSearch[0].symbol, "INFY");
    assert.equal(resSearch[0].name, "Infosys Limited");

    const q = await getQuote("INFY");
    assert.equal(q.last_price, 1850);
    assert.equal((await getQuote("BADSYM")).data_status, "unavailable");
    assert.equal((await getIndexQuote("NIFTY 50")).last, 24500);
    assert.equal((await getCorporateActions("INFY"))[0].action_type, "DIVIDEND");
    const det = await getCompanyDetail("INFY");
    assert.equal(det.company.sector, "Technology");
    assert.equal(await getCompanyDetail("BADSYM"), null);

    const hist = await getStockHistory("INFY", 6);
    assert.equal(hist.trading_days, 2);
    assert.equal(hist.summary.last_close, 1850);
    assert.equal((await getIndexHistory("NIFTY 50", 6)).length, 2);

    const news = await discoverNews("INFY", "Infosys Limited");
    assert.equal(news.articles.length, 1);
    assert.equal(news.duplicates_removed, 1); // Identical article across Google + Yahoo RSS deduplicated!

    const fund = await fetchFundamentals("INFY");
    assert.equal(fund.data_status, "available");
    assert.equal(fund.quarterly_rows.length, 1);

    const fils = await fetchFilingsAndSec("INFY");
    assert.equal(fils.filings.length, 2);
    assert.equal(fils.filings[0].extraction_status, "nse_pdf_parsed");
    assert.match(fils.filings[0].excerpt, /21\.4%/);
    assert.match(fils.feed_status, /SEC_EDGAR:available/);

    const rbi = await fetchRbiPressReleases();
    assert.equal(rbi.length, 2);
    assert.match(rbi[0].title, /RBI/);
    assert.match(rbi[1].title, /SEBI/);

    // Verify failure resilience paths
    globalThis.fetch = async () => new Response("fail", { status: 503 });
    const badFund = await fetchFundamentals("INFY");
    assert.equal(badFund.data_status, "unavailable");
    const emptyRbi = await fetchRbiPressReleases();
    assert.deepEqual(emptyRbi, []);
    assert.equal(await getIndexQuote("NIFTY 50"), null);
    assert.deepEqual(await getCorporateActions("INFY"), []);
    assert.equal((await getStockHistory("INFY", 3)).data_status, "unavailable");
    assert.deepEqual(await getIndexHistory("NIFTY 50", 3), []);

    // SME fallback, multi-page stock history cursor, and Yahoo->NSE secondary search fill
    let histPage = 0;
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("query1.finance.yahoo.com/v1/finance/search")) {
        return new Response(JSON.stringify({ quotes: [{ symbol: "SMESTOCK.NS", exchange: "NSI", longname: "SME Co" }] }), { status: 200 });
      }
      const rpc = JSON.parse(String(init?.body || "{}"));
      const tool = rpc.params?.name;
      if (tool === "cm_get_stock_quote") return mcpOk({});
      if (tool === "cm_get_sme_stocks") {
        return mcpOk({ updatedAt: "10-Dec-2026 10:00:00", stocks: [{ symbol: "SMESTOCK", series: "SM", lastTradedPrice: 220, preClosePrice: 210, change: 10, perChange: 4.76 }] });
      }
      if (tool === "search_symbols") {
        if (rpc.params.arguments.query === "SME") return mcpOk({ results: [] });
        return mcpOk({ results: [{ symbol: "SMESTOCK", last_close: 220, pct_change: 4.76, last_date: "2026-12-09" }] });
      }
      if (tool === "get_stock_history") {
        histPage++;
        return histPage === 1
          ? mcpOk({ data: [{ date: "2026-12-08", open: 200, high: 215, low: 198, close: 210, volume: 1000 }], next_end_date: "2026-12-07" })
          : mcpOk({ data: [{ date: "2026-12-07", open: 195, high: 205, low: 192, close: 200, volume: 900 }], next_end_date: "" });
      }
      return mcpOk({});
    };
    assert.equal((await getQuote("SMESTOCK")).last_price, 220);
    assert.equal((await searchCompanies("SME"))[0].symbol, "SMESTOCK");
    assert.equal((await getStockHistory("SMESTOCK", 6)).trading_days, 2);

    // Partial failures in overview + non-ADR filings + shortName/missing metrics fallback
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.includes("query1.finance.yahoo.com/v1/finance/search")) return new Response("bad", { status: 500 });
      if (s.includes("query1.finance.yahoo.com/v10/finance/quoteSummary")) {
        return new Response(JSON.stringify({ quoteSummary: { result: [{ price: { shortName: "Reliance" } }] } }), { status: 200 });
      }
      if (s.includes("Online_announcements.xml")) return new Response("down", { status: 502 });
      const rpc = JSON.parse(String(init?.body || "{}"));
      if (rpc.params?.name === "cm_get_live_indices") return mcpOk({ indices: { other: [{ indexName: "NIFTY MIDCAP" }] } });
      return new Response("err", { status: 500 });
    };
    const partialOv = await getMarketOverview();
    assert.equal(partialOv.indices[0].index_name, "NIFTY MIDCAP");
    assert.equal(partialOv.breadth, null);
    const relFund = await fetchFundamentals("RELIANCE");
    assert.equal(relFund.company_name, "Reliance");
    assert.equal(relFund.data_status, "unavailable");
    const relFilings = await fetchFilingsAndSec("RELIANCE");
    assert.match(relFilings.feed_status, /degraded/);
  } finally {
    globalThis.fetch = prevFetch;
  }
});
