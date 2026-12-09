import type {
  CompanyDetailResponse,
  CompanySearchResult,
  HealthResponse,
  HistoricalSeries,
  MarketOverviewResponse,
  MarketQuote,
} from "../types/market";
import type {
  EvidenceItem,
  ForecastPerformanceSummary,
  ForecastRecord,
  MultiAgentDebateResult,
  ResearchRunDetail,
  ResearchRunListItem,
} from "../types/research";
import type { AllocationResponse, PortfolioStressResult, PortfolioSummary } from "../types/portfolio";
import type { AuditLogRecord, MarketShockRecord, ShockType } from "../types/shock";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

async function parseJsonSafe<T>(res: Response): Promise<T> {
  const ctype = (res.headers.get("content-type") || "").toLowerCase();
  const raw = await res.text();
  if (!ctype.includes("application/json")) {
    throw new Error(
      res.ok
        ? "Unexpected response from market server. Please retry."
        : `Market service temporarily unavailable (HTTP ${res.status})`
    );
  }
  const body = JSON.parse(raw);
  if (!res.ok) {
    throw new Error(body?.detail ? String(body.detail) : `Request failed (HTTP ${res.status})`);
  }
  return body as T;
}

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`);
  return parseJsonSafe<T>(res);
}

async function postJson<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return parseJsonSafe<T>(res);
}

export function getHealth(): Promise<HealthResponse> {
  return fetchJson<HealthResponse>("/health");
}

export function getMarketOverview(): Promise<MarketOverviewResponse> {
  return fetchJson<MarketOverviewResponse>("/api/v1/market/overview");
}

export function searchCompanies(query: string): Promise<CompanySearchResult[]> {
  return fetchJson<CompanySearchResult[]>(
    `/api/v1/companies/search?q=${encodeURIComponent(query)}`
  );
}

export function getCompanyDetail(symbol: string): Promise<CompanyDetailResponse> {
  return fetchJson<CompanyDetailResponse>(
    `/api/v1/companies/${encodeURIComponent(symbol)}`
  );
}

export function getMarketQuote(symbol: string): Promise<MarketQuote> {
  return fetchJson<MarketQuote>(
    `/api/v1/market/quote/${encodeURIComponent(symbol)}`
  );
}

export function getMarketHistory(symbol: string, months = 6): Promise<HistoricalSeries> {
  return fetchJson<HistoricalSeries>(
    `/api/v1/market/history/${encodeURIComponent(symbol)}?months=${months}`
  );
}

export function createResearchRun(symbol: string): Promise<ResearchRunDetail> {
  return postJson<ResearchRunDetail>("/api/v1/research/runs", { symbol });
}

export function listResearchRuns(symbol?: string): Promise<ResearchRunListItem[]> {
  const q = symbol ? `?symbol=${encodeURIComponent(symbol)}` : "";
  return fetchJson<ResearchRunListItem[]>(`/api/v1/research/runs${q}`);
}

export function getResearchRun(runId: string): Promise<ResearchRunDetail> {
  return fetchJson<ResearchRunDetail>(`/api/v1/research/runs/${encodeURIComponent(runId)}`);
}

export function searchRunEvidence(runId: string, query: string): Promise<EvidenceItem[]> {
  return fetchJson<EvidenceItem[]>(
    `/api/v1/research/runs/${encodeURIComponent(runId)}/evidence?q=${encodeURIComponent(query)}`
  );
}

export function runMultiAgentDebate(runId: string): Promise<MultiAgentDebateResult> {
  return postJson<MultiAgentDebateResult>(
    `/api/v1/research/runs/${encodeURIComponent(runId)}/debate`
  );
}

export function getMultiAgentDebate(runId: string): Promise<MultiAgentDebateResult> {
  return fetchJson<MultiAgentDebateResult>(
    `/api/v1/research/runs/${encodeURIComponent(runId)}/agents`
  );
}

export function getDebateStreamUrl(runId: string): string {
  return `${API_BASE}/api/v1/research/runs/${encodeURIComponent(runId)}/stream`;
}

export function commitForecast(symbol: string, runId?: string | null): Promise<ForecastRecord> {
  return postJson<ForecastRecord>("/api/v1/forecasts/commit", {
    symbol,
    run_id: runId ?? null,
  });
}

export function listForecasts(symbol?: string): Promise<ForecastRecord[]> {
  const q = symbol ? `?symbol=${encodeURIComponent(symbol)}` : "";
  return fetchJson<ForecastRecord[]>(`/api/v1/forecasts${q}`);
}

export function getForecastPerformance(): Promise<ForecastPerformanceSummary> {
  return fetchJson<ForecastPerformanceSummary>("/api/v1/forecasts/performance");
}

export function evaluateForecasts(): Promise<{ evaluated_count: number; resolved_ids: string[] }> {
  return postJson<{ evaluated_count: number; resolved_ids: string[] }>("/api/v1/forecasts/evaluate");
}

export function getPortfolio(): Promise<PortfolioSummary> {
  return fetchJson<PortfolioSummary>("/api/v1/portfolio");
}

export function proposePortfolioAllocation(payload: {
  symbol: string;
  side: "BUY" | "SELL";
  allocation_pct?: number;
  quantity?: number;
  run_id?: string | null;
}): Promise<AllocationResponse> {
  return postJson<AllocationResponse>("/api/v1/portfolio/allocations", payload);
}

export function resetPortfolio(): Promise<PortfolioSummary> {
  return postJson<PortfolioSummary>("/api/v1/portfolio/reset");
}

export function stressTestPortfolio(payload: {
  market_drop_pct: number;
  sector_filter?: string | null;
}): Promise<PortfolioStressResult> {
  return postJson<PortfolioStressResult>("/api/v1/portfolio/stress-test", payload);
}

export function checkFinancialGuardrail(payload: {
  prompt: string;
  symbol?: string | null;
}): Promise<{
  allowed: boolean;
  status: string;
  category: string;
  refusal_reason: string | null;
  educational_response: string;
  disclosures: string[];
}> {
  return postJson("/api/v1/research/guardrails/check", payload);
}

export function runMarketShock(payload: {
  symbol: string;
  shock_type: ShockType;
  title: string;
  input_text: string;
  source_url?: string | null;
}): Promise<MarketShockRecord> {
  return postJson<MarketShockRecord>("/api/v1/shocks/run", payload);
}

export async function uploadShockPdf(formData: FormData): Promise<MarketShockRecord> {
  const res = await fetch(`${API_BASE}/api/v1/shocks/upload-pdf`, {
    method: "POST",
    body: formData,
  });
  return parseJsonSafe<MarketShockRecord>(res);
}

export function listMarketShocks(): Promise<MarketShockRecord[]> {
  return fetchJson<MarketShockRecord[]>("/api/v1/shocks");
}

export function listAuditLogs(): Promise<AuditLogRecord[]> {
  return fetchJson<AuditLogRecord[]>("/api/v1/shocks/audit-logs/recent");
}
