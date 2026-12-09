import { getProviderChain } from "./_lib/llm.mjs";
import { getCompanyDetail, getIndexQuote, getMarketOverview, getQuote, getStockHistory, searchCompanies } from "./_lib/providers.mjs";
import { evaluateGuardrail } from "./_lib/engines.mjs";
import { HttpPayloadError, checkRateLimit, loadStore, readJsonBody, resetRateLimiter, saveStore, sendJson } from "./_lib/store.mjs";
import { commitForecastFlow, evaluateForecastsFlow, getForecastPerformanceFlow, runDebateFlow, runResearchFlow } from "./_lib/researchFlow.mjs";
import { buildPortfolioSummary, proposeAllocationFlow, resetPortfolioFlow, runShockFlow, stressTestFlow, uploadShockPdfFlow } from "./_lib/portfolioFlow.mjs";

export { resetRateLimiter };

export default async function handler(req, res) {
  try {
    const urlObj = new URL(req.url, "http://localhost");
    const pathname = urlObj.searchParams.get("__path") || urlObj.pathname;
    const method = (req.method || "GET").toUpperCase();
    const rl = checkRateLimit(req);
    if (!rl.allowed) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { detail: `Rate limit exceeded (${rl.limit}/min). Try again shortly.` });
    }

    if (pathname === "/health") {
      return sendJson(res, 200, { status: "ok", phase: "live", database: "connected", provider: "NSE_MCP", llm_providers: getProviderChain() });
    }
    if (pathname === "/api/v1/market/overview" && method === "GET") return sendJson(res, 200, await getMarketOverview());
    if (pathname === "/api/v1/companies/search" && method === "GET") return sendJson(res, 200, await searchCompanies(urlObj.searchParams.get("q") || ""));

    if (pathname.startsWith("/api/v1/companies/") && method === "GET") {
      const sym = decodeURIComponent(pathname.replace("/api/v1/companies/", ""));
      const detail = await getCompanyDetail(sym);
      return detail ? sendJson(res, 200, detail) : sendJson(res, 404, { detail: `Company '${sym}' not found.` });
    }
    if (pathname.startsWith("/api/v1/market/quote/") && method === "GET") {
      const sym = decodeURIComponent(pathname.replace("/api/v1/market/quote/", ""));
      const q = await getQuote(sym);
      return q.data_status === "unavailable" && String(q.error_message || "").toLowerCase().includes("no quote")
        ? sendJson(res, 404, { detail: q.error_message })
        : sendJson(res, 200, q);
    }
    if (pathname.startsWith("/api/v1/market/history/") && method === "GET") {
      const sym = decodeURIComponent(pathname.replace("/api/v1/market/history/", ""));
      return sendJson(res, 200, await getStockHistory(sym, Number(urlObj.searchParams.get("months") || 6)));
    }

    if (pathname === "/api/v1/research/guardrails/check" && method === "POST") {
      const body = await readJsonBody(req);
      return sendJson(res, 200, evaluateGuardrail(body.prompt, body.symbol));
    }
    if (pathname === "/api/v1/research/runs" && method === "POST") {
      const body = await readJsonBody(req);
      if (!body.symbol) return sendJson(res, 422, { detail: "Symbol is required." });
      return sendJson(res, 200, await runResearchFlow(body.symbol));
    }
    if (pathname === "/api/v1/research/runs" && method === "GET") {
      const runs = Object.values(loadStore().runs).sort((a, b) => b.created_at.localeCompare(a.created_at));
      return sendJson(res, 200, runs.map((r) => ({ run_id: r.run_id, symbol: r.symbol, phase: r.phase, status: r.status, created_at: r.created_at, completed_at: r.completed_at, validation_summary: r.validation_summary })));
    }

    const debateMatch = pathname.match(/^\/api\/v1\/research\/runs\/([^/]+)\/debate$/);
    if (debateMatch && method === "POST") {
      const out = await runDebateFlow(decodeURIComponent(debateMatch[1]));
      return out ? sendJson(res, 200, out) : sendJson(res, 404, { detail: "Research run not found." });
    }
    const agentsMatch = pathname.match(/^\/api\/v1\/research\/runs\/([^/]+)\/agents$/);
    if (agentsMatch && method === "GET") {
      const deb = loadStore().debates[decodeURIComponent(agentsMatch[1])];
      return deb ? sendJson(res, 200, deb) : sendJson(res, 404, { detail: "Debate not yet available." });
    }
    const streamMatch = pathname.match(/^\/api\/v1\/research\/runs\/([^/]+)\/stream$/);
    if (streamMatch && method === "GET") {
      const deb = await runDebateFlow(decodeURIComponent(streamMatch[1]));
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      if (!deb) return res.end(`event: error\ndata: ${JSON.stringify({ detail: "Research run not found" })}\n\n`);
      const nodes = ["prepare_brief", "bull_node", "bear_node", "quant_node", "judge_node", "claim_validation_gate", "forecast_commit"];
      const payload = nodes.map((node) => `event: node\ndata: ${JSON.stringify({ node, symbol: deb.symbol })}\n\n`).join("");
      return res.end(`${payload}event: completed\ndata: ${JSON.stringify(deb)}\n\n`);
    }
    const evSearchMatch = pathname.match(/^\/api\/v1\/research\/runs\/([^/]+)\/evidence$/);
    if (evSearchMatch && method === "GET") {
      const run = loadStore().runs[decodeURIComponent(evSearchMatch[1])];
      if (!run) return sendJson(res, 404, { detail: "Research run not found." });
      const q = (urlObj.searchParams.get("q") || "").trim().toLowerCase();
      return sendJson(res, 200, q ? run.evidence.filter((e) => `${e.document_title} ${e.exact_excerpt} ${e.publisher}`.toLowerCase().includes(q)) : run.evidence);
    }
    const runGetMatch = pathname.match(/^\/api\/v1\/research\/runs\/([^/]+)$/);
    if (runGetMatch && method === "GET") {
      const run = loadStore().runs[decodeURIComponent(runGetMatch[1])];
      return run ? sendJson(res, 200, run) : sendJson(res, 404, { detail: "Research run not found." });
    }

    if (pathname === "/api/v1/forecasts/commit" && method === "POST") {
      const body = await readJsonBody(req);
      if (!body.symbol) return sendJson(res, 422, { detail: "Symbol is required." });
      return sendJson(res, 200, await commitForecastFlow(body.symbol, body.run_id || null));
    }
    if (pathname === "/api/v1/forecasts/evaluate" && method === "POST") return sendJson(res, 200, await evaluateForecastsFlow());
    if (pathname === "/api/v1/forecasts" && method === "GET") return sendJson(res, 200, loadStore().forecasts);
    if (pathname === "/api/v1/forecasts/performance" && method === "GET") return sendJson(res, 200, getForecastPerformanceFlow());

    if (pathname === "/api/v1/portfolio" && method === "GET") {
      const store = loadStore();
      const idx = await getIndexQuote("NIFTY 50");
      if (!store.portfolio.benchmark_start_level && idx?.last) store.portfolio.benchmark_start_level = idx.last;
      saveStore(store);
      return sendJson(res, 200, buildPortfolioSummary(store, idx?.last || null));
    }
    if (pathname === "/api/v1/portfolio/allocations" && method === "POST") return sendJson(res, 200, await proposeAllocationFlow(await readJsonBody(req)));
    if (pathname === "/api/v1/portfolio/stress-test" && method === "POST") return sendJson(res, 200, stressTestFlow(await readJsonBody(req)));
    if (pathname === "/api/v1/portfolio/reset" && method === "POST") return sendJson(res, 200, await resetPortfolioFlow());

    if (pathname === "/api/v1/shocks/upload-pdf" && method === "POST") {
      const maxPdfBytes = 8 * 1024 * 1024;
      const chunks = [];
      let total = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > maxPdfBytes) throw new HttpPayloadError(413, "Uploaded file exceeds 8 MB limit.");
        chunks.push(buf);
      }
      const rawLatin = Buffer.concat(chunks).toString("latin1");
      if (!rawLatin.includes("%PDF-")) throw new HttpPayloadError(415, "Uploaded payload is not a valid PDF document.");
      return sendJson(res, 200, await uploadShockPdfFlow(rawLatin));
    }
    if (pathname === "/api/v1/shocks/run" && method === "POST") return sendJson(res, 200, await runShockFlow(await readJsonBody(req)));
    if (pathname === "/api/v1/shocks" && method === "GET") return sendJson(res, 200, loadStore().shocks);
    if (pathname === "/api/v1/shocks/audit-logs/recent" && method === "GET") return sendJson(res, 200, loadStore().auditLogs);

    return sendJson(res, 404, { detail: `Endpoint ${method} ${pathname} not found.` });
  } catch (err) {
    if (err instanceof HttpPayloadError) return sendJson(res, err.status, { detail: err.message });
    return sendJson(res, 500, { detail: "Internal server error." });
  }
}
