import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Calendar, Loader2, Search, Sparkles, Star } from "lucide-react";
import { createResearchRun, getCompanyDetail, getMarketHistory, searchCompanies } from "../lib/api";
import { formatCompactNumber, formatINR, formatNumber } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { DataFreshnessBadge } from "./DataFreshnessBadge";

const RANGE_OPTIONS = [
  { label: "1M", months: 1 },
  { label: "3M", months: 3 },
  { label: "6M", months: 6 },
  { label: "1Y", months: 12 },
];

export function CompanyExplorer() {
  const {
    selectedSymbol,
    setSelectedSymbol,
    historyMonths,
    setHistoryMonths,
    watchlist,
    toggleWatchlist,
    setActiveRunId,
    setActiveTab,
  } = useAppStore();

  const researchMutation = useMutation({
    mutationFn: (symbol: string) => createResearchRun(symbol),
    onSuccess: (run) => {
      setActiveRunId(run.run_id);
      setActiveTab("research");
    },
  });

  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");

  const searchQuery = useQuery({
    queryKey: ["company-search", submittedQuery],
    queryFn: () => searchCompanies(submittedQuery),
    enabled: submittedQuery.trim().length > 0,
  });

  const detailQuery = useQuery({
    queryKey: ["company-detail", selectedSymbol],
    queryFn: () => getCompanyDetail(selectedSymbol!),
    enabled: Boolean(selectedSymbol),
    refetchInterval: 60_000,
  });

  const historyQuery = useQuery({
    queryKey: ["company-history", selectedSymbol, historyMonths],
    queryFn: () => getMarketHistory(selectedSymbol!, historyMonths),
    enabled: Boolean(selectedSymbol),
  });

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      setSubmittedQuery(query.trim());
    }
  };

  const detail = detailQuery.data;
  const quote = detail?.quote;
  const isStarred = selectedSymbol ? watchlist.includes(selectedSymbol) : false;

  return (
    <div className="space-y-6">
      {/* Dynamic Search Bar */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <form onSubmit={handleSearch} className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search any NSE stock by company name or symbol (e.g. Infosys, RELIANCE, TCS, HDFCBANK)"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2.5 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-sky-500 px-5 py-2.5 text-sm font-semibold text-slate-950 transition hover:bg-sky-400"
          >
            Search NSE
          </button>
        </form>

        {searchQuery.isFetching && (
          <p className="mt-3 text-xs text-slate-400">Querying live NSE MCP &amp; symbol resolver…</p>
        )}

        {searchQuery.data && (
          <div className="mt-3">
            {searchQuery.data.length === 0 ? (
              <p className="text-xs text-amber-300">
                No NSE symbols matched "{submittedQuery}". Try an NSE ticker or full company name.
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {searchQuery.data.map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    onClick={() => setSelectedSymbol(item.symbol)}
                    className={`flex items-center justify-between rounded-lg border p-2.5 text-left transition ${
                      selectedSymbol === item.symbol
                        ? "border-sky-500 bg-sky-500/10"
                        : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                    }`}
                  >
                    <div className="min-w-0 pr-2">
                      <p className="font-semibold text-slate-100">{item.symbol}</p>
                      <p className="truncate text-xs text-slate-400">
                        {item.name || item.sector || "NSE Equity"}
                      </p>
                    </div>
                    <div className="shrink-0 text-right text-xs tabular-nums">
                      <p className="font-medium text-slate-200">{formatINR(item.last_close)}</p>
                      {item.pct_change !== null && (
                        <p className={item.pct_change >= 0 ? "text-emerald-300" : "text-rose-300"}>
                          {item.pct_change >= 0 ? "+" : ""}
                          {formatNumber(item.pct_change)}%
                        </p>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Selected Company Details */}
      {!selectedSymbol && (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
          Search for any NSE-listed company above or select a stock from the Market Overview to inspect live quotes, historical OHLCV charts, and corporate actions.
        </div>
      )}

      {selectedSymbol && detailQuery.isLoading && (
        <div className="h-48 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
      )}

      {selectedSymbol && detailQuery.isError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-5 text-sm text-rose-200">
          Failed to resolve {selectedSymbol}:{" "}
          {detailQuery.error instanceof Error ? detailQuery.error.message : "Unknown error"}
        </div>
      )}

      {detail && quote && (
        <div className="space-y-5">
          {/* Quote Header */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-2xl font-bold text-slate-100">{detail.company.symbol}</h2>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-xs font-medium text-slate-300">
                    {detail.company.exchange} · {detail.company.series || "EQ"}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleWatchlist(detail.company.symbol)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      isStarred
                        ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                        : "border-slate-700 bg-slate-800 text-slate-300 hover:border-slate-600"
                    }`}
                  >
                    <Star className={`h-3.5 w-3.5 ${isStarred ? "fill-amber-300" : ""}`} />
                    {isStarred ? "Watchlisted" : "Add to Watchlist"}
                  </button>
                </div>
                <p className="mt-1 text-sm text-slate-300">
                  {detail.company.name || detail.company.symbol}
                  {detail.company.sector ? ` · ${detail.company.sector}` : ""}
                  {detail.company.industry ? ` (${detail.company.industry})` : ""}
                </p>

                <div className="mt-4 flex flex-wrap items-baseline gap-3">
                  <span className="text-3xl font-bold tabular-nums text-slate-100">
                    {formatINR(quote.last_price)}
                  </span>
                  {quote.change !== null && quote.percent_change !== null && (
                    <span
                      className={`text-sm font-semibold tabular-nums ${
                        quote.change >= 0 ? "text-emerald-300" : "text-rose-300"
                      }`}
                    >
                      {quote.change >= 0 ? "+" : ""}
                      {formatNumber(quote.change)} ({quote.percent_change >= 0 ? "+" : ""}
                      {formatNumber(quote.percent_change)}%)
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-3 lg:items-end">
                <DataFreshnessBadge
                  status={quote.data_status}
                  provider={quote.provider}
                  eventTimestamp={quote.event_timestamp}
                  fetchedAt={quote.fetched_at}
                  delaySeconds={quote.delay_seconds}
                  freshnessLabel={quote.freshness_label}
                />
                <button
                  type="button"
                  onClick={() => researchMutation.mutate(detail.company.symbol)}
                  disabled={researchMutation.isPending}
                  className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
                >
                  {researchMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  {researchMutation.isPending
                    ? "Running Phase 2 Research…"
                    : "Run Source-Backed Research"}
                </button>
                {researchMutation.isError && (
                  <p className="text-xs text-rose-300">
                    {researchMutation.error instanceof Error
                      ? researchMutation.error.message
                      : "Research failed"}
                  </p>
                )}
              </div>
            </div>

            {/* Key Quote Metrics */}
            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-slate-800 pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <span className="text-slate-400">Open</span>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">
                  {formatINR(quote.open_price)}
                </p>
              </div>
              <div>
                <span className="text-slate-400">Prev Close</span>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">
                  {formatINR(quote.previous_close)}
                </p>
              </div>
              <div>
                <span className="text-slate-400">Day Range</span>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">
                  {formatNumber(quote.low_price)} – {formatNumber(quote.high_price)}
                </p>
              </div>
              <div>
                <span className="text-slate-400">52W Range</span>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">
                  {formatNumber(quote.week_52_low)} – {formatNumber(quote.week_52_high)}
                </p>
              </div>
              <div>
                <span className="text-slate-400">Volume</span>
                <p className="mt-0.5 text-sm font-semibold tabular-nums text-slate-100">
                  {formatCompactNumber(quote.volume)}
                </p>
              </div>
              <div>
                <span className="text-slate-400">30D Change</span>
                <p
                  className={`mt-0.5 text-sm font-semibold tabular-nums ${
                    (quote.per_change_30d ?? 0) >= 0 ? "text-emerald-300" : "text-rose-300"
                  }`}
                >
                  {quote.per_change_30d !== null
                    ? `${quote.per_change_30d >= 0 ? "+" : ""}${formatNumber(quote.per_change_30d)}%`
                    : "—"}
                </p>
              </div>
            </div>
          </div>

          {/* Historical OHLCV Chart */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-200">
                  Historical Close &amp; Volume ({detail.company.symbol})
                </h3>
                {historyQuery.data && (
                  <p className="text-xs text-slate-400">
                    {historyQuery.data.from_date} to {historyQuery.data.to_date} ·{" "}
                    {historyQuery.data.trading_days} trading days · Source: {historyQuery.data.provider}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.months}
                    type="button"
                    onClick={() => setHistoryMonths(opt.months)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                      historyMonths === opt.months
                        ? "bg-sky-500 text-slate-950"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {historyQuery.isLoading ? (
              <div className="mt-4 h-72 animate-pulse rounded-lg bg-slate-800/50" />
            ) : historyQuery.isError || !historyQuery.data || historyQuery.data.candles.length === 0 ? (
              <p className="mt-4 text-xs text-rose-300">
                Historical OHLCV data unavailable for {selectedSymbol}.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={historyQuery.data.candles}>
                      <defs>
                        <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.35} />
                          <stop offset="95%" stopColor="#38bdf8" stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                      <XAxis dataKey="trade_date" tick={{ fill: "#94a3b8", fontSize: 11 }} minTickGap={24} />
                      <YAxis
                        domain={["auto", "auto"]}
                        tick={{ fill: "#94a3b8", fontSize: 11 }}
                        width={60}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0f172a",
                          borderColor: "#334155",
                          borderRadius: "8px",
                          fontSize: "12px",
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="close"
                        name="Close (INR)"
                        stroke="#38bdf8"
                        strokeWidth={2}
                        fill="url(#priceFill)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>

                <div className="h-28 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={historyQuery.data.candles}>
                      <XAxis dataKey="trade_date" hide />
                      <YAxis tick={{ fill: "#64748b", fontSize: 10 }} width={60} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#0f172a",
                          borderColor: "#334155",
                          borderRadius: "8px",
                          fontSize: "12px",
                        }}
                      />
                      <Bar dataKey="volume" name="Volume" fill="#475569" radius={[2, 2, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {historyQuery.data.summary && (
                  <div className="grid grid-cols-2 gap-3 border-t border-slate-800 pt-3 text-xs sm:grid-cols-4">
                    <div>
                      <span className="text-slate-400">Period Return</span>
                      <p
                        className={`font-semibold tabular-nums ${
                          (historyQuery.data.summary.return_pct ?? 0) >= 0
                            ? "text-emerald-300"
                            : "text-rose-300"
                        }`}
                      >
                        {formatNumber(historyQuery.data.summary.return_pct)}%
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">Period Low</span>
                      <p className="font-semibold tabular-nums text-slate-100">
                        {formatINR(historyQuery.data.summary.period_low)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">Period High</span>
                      <p className="font-semibold tabular-nums text-slate-100">
                        {formatINR(historyQuery.data.summary.period_high)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-400">Avg Daily Volume</span>
                      <p className="font-semibold tabular-nums text-slate-100">
                        {formatCompactNumber(historyQuery.data.summary.avg_daily_vol)}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Corporate Actions */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-slate-200">
              <Calendar className="h-4 w-4 text-sky-400" />
              Corporate Actions (NSE Bhavcopy MCP)
            </h3>
            {detail.corporate_actions.length === 0 ? (
              <p className="text-xs text-slate-400">No recent corporate actions found for {detail.company.symbol}.</p>
            ) : (
              <div className="divide-y divide-slate-800 text-xs">
                {detail.corporate_actions.map((ca, idx) => (
                  <div key={`${ca.ex_date}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-300">
                        {ca.ex_date}
                      </span>
                      <span className="rounded bg-sky-500/15 px-2 py-0.5 font-semibold text-sky-300">
                        {ca.action_type}
                      </span>
                      <span className="text-slate-200">{ca.purpose}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

