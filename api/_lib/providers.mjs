/**
 * Backward-compatible facade for modular data-provider adapters (`api/_lib/providers/*`).
 *
 * Canonical Ownership:
 * - Local/container Python backend (`backend/app/services/*`) owns FastAPI research execution
 *   when deployed behind `SIGNALDESK_BACKEND_URL`.
 * - Vercel Node serverless (`api/_lib/providers/*`) provides modular, validated HTTP/MCP/RSS
 *   integrations with zero duplicated orchestration inside route handlers.
 */
export {
  ALLOWED_DOMAINS,
  callMcpTool,
  fetchAndVerifyPrimaryUrl,
  isBlockedIpLiteral,
  sha256Hex,
  validateExternalUrl,
  validateExternalUrlWithDns,
} from "./providers/http.mjs";
export {
  getCompanyDetail,
  getCorporateActions,
  getIndexHistory,
  getIndexQuote,
  getMarketOverview,
  getQuote,
  getStockHistory,
  searchCompanies,
} from "./providers/marketProvider.mjs";
export { discoverNews } from "./providers/newsProvider.mjs";
export { fetchFilingsAndSec, fetchFundamentals, fetchRbiPressReleases } from "./providers/filingsProvider.mjs";
export { extractTextFromPdfBuffer } from "./providers/normalizers.mjs";
