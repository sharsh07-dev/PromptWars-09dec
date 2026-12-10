import { getProviderChain } from "./_lib/llm.mjs";
import { logError } from "./_lib/logger.mjs";
import { getCompanyDetail, getIndexQuote, getMarketOverview, getQuote, getStockHistory, searchCompanies } from "./_lib/providers.mjs";
import { evaluateGuardrail } from "./_lib/engines.mjs";
import {
  HttpPayloadError,
  checkDatabaseHealth,
  checkRateLimit,
  getDebateRepo,
  getEvidenceRepo,
  getPortfolioStateRepo,
  getResearchRunRepo,
  listAuditLogsRepo,
  listForecastsRepo,
  listMarketShocksRepo,
  listResearchRunsRepo,
  readJsonBody,
  readRawBuffer,
  resetRateLimiter,
  resolvePortfolioContext,
  sendJson,
} from "./_lib/store.mjs";
import { commitForecastFlow, evaluateForecastsFlow, getForecastPerformanceFlow, runDebateFlow, runResearchFlow } from "./_lib/researchFlow.mjs";
import { buildPortfolioSummary, proposeAllocationFlow, resetPortfolioFlow, runShockFlow, stressTestFlow, uploadShockPdfFlow } from "./_lib/portfolioFlow.mjs";

export { resetRateLimiter };

const EXACT_ROUTES = {
  "/health": {
    GET: async ({ res }) => {
      const db = await checkDatabaseHealth();
      return sendJson(res, 200, {
        status: db.connected ? "ok" : "degraded",
        phase: "live",
        database: db.status,
        ...(db.error ? { database_error: db.error } : {}),
        provider: "NSE_MCP",
        llm_providers: getProviderChain(),
      });
    },
  },
  "/api/v1/market/overview": {
    GET: async ({ res }) => sendJson(res, 200, await getMarketOverview()),
  },
  "/api/v1/companies/search": {
    GET: async ({ res, urlObj }) => sendJson(res, 200, await searchCompanies(urlObj.searchParams.get("q") || "")),
  },
  "/api/v1/research/guardrails/check": {
    POST: async ({ req, res, urlObj }) => {
      const body = await readJsonBody(req);
      const lang = body.lang || urlObj.searchParams.get("lang") || req.headers?.["x-signaldesk-language"] || "en";
      return sendJson(res, 200, evaluateGuardrail(body.prompt, body.symbol, lang));
    },
  },
  "/api/v1/research/runs": {
    GET: async ({ res }) => sendJson(res, 200, await listResearchRunsRepo(50)),
    POST: async ({ req, res, idemHeader }) => {
      const body = await readJsonBody(req);
      if (!body.symbol) return sendJson(res, 422, { detail: "Symbol is required." });
      return sendJson(res, 200, await runResearchFlow(body.symbol, { idempotencyKey: body.idempotency_key || idemHeader }));
    },
  },
  "/api/v1/forecasts/commit": {
    POST: async ({ req, res, idemHeader }) => {
      const body = await readJsonBody(req);
      if (!body.symbol) return sendJson(res, 422, { detail: "Symbol is required." });
      return sendJson(
        res,
        200,
        await commitForecastFlow(body.symbol, body.run_id || null, { idempotencyKey: body.idempotency_key || idemHeader })
      );
    },
  },
  "/api/v1/forecasts/evaluate": {
    POST: async ({ res }) => sendJson(res, 200, await evaluateForecastsFlow()),
  },
  "/api/v1/forecasts": {
    GET: async ({ res }) => sendJson(res, 200, await listForecastsRepo(100)),
  },
  "/api/v1/forecasts/performance": {
    GET: async ({ res }) => sendJson(res, 200, await getForecastPerformanceFlow()),
  },
  "/api/v1/portfolio": {
    GET: async ({ req, res }) => {
      const { portfolioId } = resolvePortfolioContext(req, res);
      const idx = await getIndexQuote("NIFTY 50");
      const bundle = await getPortfolioStateRepo({ setBenchmarkIfMissing: idx?.last || null, portfolioId });
      return sendJson(res, 200, buildPortfolioSummary(bundle, idx?.last || null));
    },
  },
  "/api/v1/portfolio/allocations": {
    POST: async ({ req, res, idemHeader }) => {
      const { portfolioId } = resolvePortfolioContext(req, res);
      const body = await readJsonBody(req);
      return sendJson(
        res,
        200,
        await proposeAllocationFlow({ ...body, portfolio_id: portfolioId, idempotency_key: body.idempotency_key || idemHeader })
      );
    },
  },
  "/api/v1/portfolio/stress-test": {
    POST: async ({ req, res }) => {
      const { portfolioId } = resolvePortfolioContext(req, res);
      return sendJson(res, 200, await stressTestFlow({ ...(await readJsonBody(req)), portfolio_id: portfolioId }));
    },
  },
  "/api/v1/portfolio/reset": {
    POST: async ({ req, res }) => {
      const { portfolioId } = resolvePortfolioContext(req, res);
      return sendJson(res, 200, await resetPortfolioFlow(portfolioId));
    },
  },
  "/api/v1/shocks/upload-pdf": {
    POST: async ({ req, res }) => {
      const { portfolioId } = resolvePortfolioContext(req, res);
      const buf = await readRawBuffer(req, 8 * 1024 * 1024);
      const rawLatin = buf.toString("latin1");
      if (!rawLatin.includes("%PDF-")) throw new HttpPayloadError(415, "Uploaded payload is not a valid PDF document.");
      return sendJson(res, 200, await uploadShockPdfFlow(buf, { portfolioId }));
    },
  },
  "/api/v1/shocks/run": {
    POST: async ({ req, res }) => {
      const { portfolioId } = resolvePortfolioContext(req, res);
      return sendJson(res, 200, await runShockFlow({ ...(await readJsonBody(req)), portfolio_id: portfolioId }));
    },
  },
  "/api/v1/shocks": {
    GET: async ({ res }) => sendJson(res, 200, await listMarketShocksRepo(30)),
  },
  "/api/v1/shocks/audit-logs/recent": {
    GET: async ({ res }) => sendJson(res, 200, await listAuditLogsRepo(50)),
  },
};

const PARAM_ROUTES = [
  {
    pattern: /^\/api\/v1\/companies\/([^/]+)$/,
    methods: {
      GET: async ({ match, res }) => {
        const sym = decodeURIComponent(match[1]);
        const detail = await getCompanyDetail(sym);
        return detail ? sendJson(res, 200, detail) : sendJson(res, 404, { detail: `Company '${sym}' not found.` });
      },
    },
  },
  {
    pattern: /^\/api\/v1\/market\/quote\/([^/]+)$/,
    methods: {
      GET: async ({ match, res }) => {
        const sym = decodeURIComponent(match[1]);
        const q = await getQuote(sym);
        return q.data_status === "unavailable" && String(q.error_message || "").toLowerCase().includes("no quote")
          ? sendJson(res, 404, { detail: q.error_message })
          : sendJson(res, 200, q);
      },
    },
  },
  {
    pattern: /^\/api\/v1\/market\/history\/([^/]+)$/,
    methods: {
      GET: async ({ match, res, urlObj }) => {
        const sym = decodeURIComponent(match[1]);
        return sendJson(res, 200, await getStockHistory(sym, Number(urlObj.searchParams.get("months") || 6)));
      },
    },
  },
  {
    pattern: /^\/api\/v1\/research\/runs\/([^/]+)\/debate$/,
    methods: {
      POST: async ({ match, res }) => {
        const out = await runDebateFlow(decodeURIComponent(match[1]));
        return out ? sendJson(res, 200, out) : sendJson(res, 404, { detail: "Research run not found." });
      },
    },
  },
  {
    pattern: /^\/api\/v1\/research\/runs\/([^/]+)\/agents$/,
    methods: {
      GET: async ({ match, res }) => {
        const deb = await getDebateRepo(decodeURIComponent(match[1]));
        return deb ? sendJson(res, 200, deb) : sendJson(res, 404, { detail: "Debate not yet available." });
      },
    },
  },
  {
    pattern: /^\/api\/v1\/research\/runs\/([^/]+)\/stream$/,
    methods: {
      GET: async ({ match, res }) => {
        const deb = await runDebateFlow(decodeURIComponent(match[1]));
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache");
        if (!deb) return res.end(`event: error\ndata: ${JSON.stringify({ detail: "Research run not found" })}\n\n`);
        const nodes = ["prepare_brief", "bull_node", "bear_node", "quant_node", "judge_node", "claim_validation_gate", "forecast_commit"];
        const payload = nodes.map((node) => `event: node\ndata: ${JSON.stringify({ node, symbol: deb.symbol })}\n\n`).join("");
        return res.end(`${payload}event: completed\ndata: ${JSON.stringify(deb)}\n\n`);
      },
    },
  },
  {
    pattern: /^\/api\/v1\/research\/runs\/([^/]+)\/evidence$/,
    methods: {
      GET: async ({ match, res, urlObj }) => {
        const ev = await getEvidenceRepo(decodeURIComponent(match[1]), urlObj.searchParams.get("q") || "");
        return ev ? sendJson(res, 200, ev) : sendJson(res, 404, { detail: "Research run not found." });
      },
    },
  },
  {
    pattern: /^\/api\/v1\/research\/runs\/([^/]+)$/,
    methods: {
      GET: async ({ match, res }) => {
        const run = await getResearchRunRepo(decodeURIComponent(match[1]));
        return run ? sendJson(res, 200, run) : sendJson(res, 404, { detail: "Research run not found." });
      },
    },
  },
];

export default async function handler(req, res) {
  let method = "GET";
  let pathname = "/";
  try {
    const urlObj = new URL(req.url, "http://localhost");
    pathname = urlObj.searchParams.get("__path") || urlObj.pathname;
    method = (req.method || "GET").toUpperCase();

    if (method === "OPTIONS") {
      res.statusCode = 204;
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Idempotency-Key, X-SignalDesk-Session, X-SignalDesk-Language");
      return res.end();
    }

    const rl = await checkRateLimit(req);
    if (!rl.allowed) {
      res.setHeader("Retry-After", "60");
      return sendJson(res, 429, { detail: `Rate limit exceeded (${rl.limit}/min). Try again shortly.` });
    }

    const idemHeader = req.headers?.["idempotency-key"] ? String(req.headers["idempotency-key"]).trim() : null;
    const ctx = { req, res, urlObj, idemHeader, match: null };

    const exactMethods = EXACT_ROUTES[pathname];
    if (exactMethods) {
      const fn = exactMethods[method];
      if (!fn) {
        res.setHeader("Allow", `${Object.keys(exactMethods).join(", ")}, OPTIONS`);
        return sendJson(res, 405, { detail: `Method ${method} not allowed for ${pathname}.` });
      }
      return await fn(ctx);
    }

    for (const route of PARAM_ROUTES) {
      const match = pathname.match(route.pattern);
      if (match) {
        const fn = route.methods[method];
        if (!fn) {
          res.setHeader("Allow", `${Object.keys(route.methods).join(", ")}, OPTIONS`);
          return sendJson(res, 405, { detail: `Method ${method} not allowed for ${pathname}.` });
        }
        ctx.match = match;
        return await fn(ctx);
      }
    }

    return sendJson(res, 404, { detail: `Endpoint ${method} ${pathname} not found.` });
  } catch (err) {
    if (err instanceof HttpPayloadError) return sendJson(res, err.status, { detail: err.message });
    logError("api_unhandled_error", err, { method, pathname });
    return sendJson(res, 500, { detail: "Internal server error." });
  }
}
