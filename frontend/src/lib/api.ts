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
import type { AllocationResponse, PortfolioSummary } from "../types/portfolio";
import type { AuditLogRecord, MarketShockRecord, ShockType } from "../types/shock";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      // ignore json parse failure
    }
    throw new Error(detail);
  }
  return (await res.json()) as T;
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

export function getMarketHistory(
  symbol: string,
  months = 6
): Promise<HistoricalSeries> {
  return fetchJson<HistoricalSeries>(
    `/api/v1/market/history/${encodeURIComponent(symbol)}?months=${months}`
  );
}

export async function createResearchRun(symbol: string): Promise<ResearchRunDetail> {
  const res = await fetch(`${API_BASE}/api/v1/research/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol }),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return (await res.json()) as ResearchRunDetail;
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

export async function runMultiAgentDebate(runId: string): Promise<MultiAgentDebateResult> {
  const res = await fetch(`${API_BASE}/api/v1/research/runs/${encodeURIComponent(runId)}/debate`, {
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as MultiAgentDebateResult;
}

export function getMultiAgentDebate(runId: string): Promise<MultiAgentDebateResult> {
  return fetchJson<MultiAgentDebateResult>(
    `/api/v1/research/runs/${encodeURIComponent(runId)}/agents`
  );
}

export function getDebateStreamUrl(runId: string): string {
  return `${API_BASE}/api/v1/research/runs/${encodeURIComponent(runId)}/stream`;
}

export async function commitForecast(symbol: string, runId?: string | null): Promise<ForecastRecord> {
  const res = await fetch(`${API_BASE}/api/v1/forecasts/commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ symbol, run_id: runId ?? null }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.json()) as ForecastRecord;
}

export function listForecasts(symbol?: string): Promise<ForecastRecord[]> {
  const q = symbol ? `?symbol=${encodeURIComponent(symbol)}` : "";
  return fetchJson<ForecastRecord[]>(`/api/v1/forecasts${q}`);
}

export function getForecastPerformance(): Promise<ForecastPerformanceSummary> {
  return fetchJson<ForecastPerformanceSummary>("/api/v1/forecasts/performance");
}

export function getPortfolio(): Promise<PortfolioSummary> {
  return fetchJson<PortfolioSummary>("/api/v1/portfolio");
}

export async function proposePortfolioAllocation(payload: {
  symbol: string;
  side: "BUY" | "SELL";
  allocation_pct?: number;
  quantity?: number;
  run_id?: string | null;
}): Promise<AllocationResponse> {
  const res = await fetch(`${API_BASE}/api/v1/portfolio/allocations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      // ignore
    }
    throw new Error(detail);
  }
  return (await res.json()) as AllocationResponse;
}

export async function resetPortfolio(): Promise<PortfolioSummary> {
  const res = await fetch(`${API_BASE}/api/v1/portfolio/reset`, { method: "POST" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as PortfolioSummary;
}

export async function runMarketShock(payload: {
  symbol: string;
  shock_type: ShockType;
  title: string;
  input_text: string;
  source_url?: string | null;
}): Promise<MarketShockRecord> {
  const res = await fetch(`${API_BASE}/api/v1/shocks/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as MarketShockRecord;
}

export async function uploadShockPdf(formData: FormData): Promise<MarketShockRecord> {
  const res = await fetch(`${API_BASE}/api/v1/shocks/upload-pdf`, {
    method: "POST",
    body: formData,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as MarketShockRecord;
}

export function listMarketShocks(): Promise<MarketShockRecord[]> {
  return fetchJson<MarketShockRecord[]>("/api/v1/shocks");
}

export function listAuditLogs(): Promise<AuditLogRecord[]> {
  return fetchJson<AuditLogRecord[]>("/api/v1/shocks/audit-logs/recent");
}

