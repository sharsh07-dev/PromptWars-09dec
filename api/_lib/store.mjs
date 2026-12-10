/**
 * Backward-compatible facade for modular PostgreSQL repositories and HTTP middleware
 * under `api/_lib/repos/*`.
 */
export {
  DEFAULT_PORTFOLIO_ID,
  DEFAULT_RISK_RULES,
  HttpPayloadError,
  checkDatabaseHealth,
  closeDbPool,
  ensureSchema,
  getDatabaseUrl,
  getPool,
  isDatabaseConfigured,
  isValidUuid,
  resolvePortfolioContext,
  sessionToPortfolioId,
  setPoolForTesting,
  withReadClient,
  withTransaction,
} from "./repos/db.mjs";
export {
  getDebateRepo,
  getEvidenceRepo,
  getResearchRunRepo,
  listResearchRunsRepo,
  saveDebateRepo,
  saveResearchRunRepo,
} from "./repos/researchRepo.mjs";
export {
  commitForecastRepo,
  evaluatePendingForecastsRepo,
  getForecastPerformanceRepo,
  listForecastsRepo,
} from "./repos/forecastRepo.mjs";
export { executePaperTradeRepo, getPortfolioStateRepo, resetPortfolioRepo } from "./repos/portfolioRepo.mjs";
export {
  listAuditLogsRepo,
  listMarketShocksRepo,
  saveMarketShockRepo,
  storeDocumentDurableRepo,
} from "./repos/shockRepo.mjs";
export { checkRateLimit, readJsonBody, readRawBuffer, resetRateLimiter, sendJson } from "./repos/httpMiddleware.mjs";
