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
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
        <form onSubmit={handleSearch} className="flex flex-col gap-3 sm:flex-row">
          <div className="relative flex-1">
            <label htmlFor="company-search-input" className="sr-only">
              Search NSE stock by company name or symbol
            </label>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#595959]" aria-hidden="true" />
            <input
              id="company-search-input"
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search any NSE stock by company name or symbol (e.g. Infosys, RELIANCE, TCS, HDFCBANK)"
              className="w-full rounded-full border border-[#8E8E8E] bg-[#FFFFFF] py-2.5 pl-10 pr-4 text-sm text-[#111111] placeholder-[#595959] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
            />
          </div>
          <button
            type="submit"
            className="rounded-full bg-[#111111] px-6 py-2.5 text-sm font-bold text-[#FFFFFF] transition hover:bg-[#5D6E1E]"
          >
            Search NSE
          </button>
        </form>

        {searchQuery.isFetching && (
          <p className="mt-3 text-xs font-medium text-[#5D6E1E]">Searching live NSE listings…</p>
        )}

        {searchQuery.data && (
          <div className="mt-4">
            {searchQuery.data.length === 0 ? (
              <p className="text-xs font-semibold text-[#92400E]">
                No NSE symbols matched "{submittedQuery}". Try an NSE ticker or full company name.
              </p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {searchQuery.data.map((item) => (
                  <button
                    key={item.symbol}
                    type="button"
                    onClick={() => setSelectedSymbol(item.symbol)}
                    className={`flex items-center justify-between rounded-xl border p-3 text-left transition ${
                      selectedSymbol === item.symbol
                        ? "border-2 border-[#111111] bg-[#C4EB2B]/25"
                        : "border-[#E5E5E5] bg-[#F8F8F8] hover:border-[#849C28] hover:bg-[#FFFFFF]"
                    }`}
                  >
                    <div className="min-w-0 pr-2">
                      <p className="font-extrabold text-[#111111]">{item.symbol}</p>
                      <p className="truncate text-xs text-[#595959]">
                        {item.name || item.sector || "NSE Equity"}
                      </p>
                    </div>
                    <div className="shrink-0 text-right text-xs tabular-nums">
                      <p className="font-bold text-[#111111]">{formatINR(item.last_close)}</p>
                      {item.pct_change !== null && (
                        <p className={item.pct_change >= 0 ? "font-bold text-[#5D6E1E]" : "font-bold text-[#B91C1C]"}>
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
        <div className="rounded-2xl border-2 border-dashed border-[#8E8E8E]/50 bg-[#FFFFFF] p-10 text-center text-sm text-[#595959]">
          Search for any NSE-listed company above or select a stock from the Market Overview to inspect live quotes, historical OHLCV charts, and corporate actions.
        </div>
      )}

      {selectedSymbol && detailQuery.isLoading && (
        <div className="h-48 animate-pulse rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF]" />
      )}

      {selectedSymbol && detailQuery.isError && (
        <div className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-5 text-sm text-[#B91C1C]">
          Failed to resolve {selectedSymbol}:{" "}
          {detailQuery.error instanceof Error ? detailQuery.error.message : "Unknown error"}
        </div>
      )}

      {detail && quote && (
        <div className="space-y-5">
          {/* Quote Header */}
          <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-2xl font-extrabold tracking-tight text-[#111111]">
                    {detail.company.symbol}
                  </h2>
                  <span className="rounded-full bg-[#E5E5E5] px-2.5 py-0.5 text-xs font-bold text-[#111111]">
                    {detail.company.exchange} · {detail.company.series || "EQ"}
                  </span>
                  <button
                    type="button"
                    onClick={() => toggleWatchlist(detail.company.symbol)}
                    className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-bold transition ${
                      isStarred
                        ? "border-[#111111] bg-[#C4EB2B] text-[#111111]"
                        : "border-[#8E8E8E]/60 bg-[#FFFFFF] text-[#111111] hover:bg-[#E5E5E5]"
                    }`}
                  >
                    <Star className={`h-3.5 w-3.5 ${isStarred ? "fill-[#111111]" : ""}`} />
                    {isStarred ? "Watchlisted" : "Add to Watchlist"}
                  </button>
                </div>
                <p className="mt-1.5 text-sm font-medium text-[#5D6E1E]">
                  {detail.company.name || detail.company.symbol}
                  {detail.company.sector ? ` · ${detail.company.sector}` : ""}
                  {detail.company.industry ? ` (${detail.company.industry})` : ""}
                </p>

                <div className="mt-4 flex flex-wrap items-baseline gap-3">
                  <span className="text-3xl font-extrabold tabular-nums text-[#111111]">
                    {formatINR(quote.last_price)}
                  </span>
                  {quote.change !== null && quote.percent_change !== null && (
                    <span
                      className={`rounded-full px-3 py-0.5 text-sm font-bold tabular-nums ${
                        quote.change >= 0
                          ? "bg-[#C4EB2B] text-[#111111]"
                          : "border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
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
                  className="inline-flex items-center gap-2 rounded-full bg-[#111111] px-5 py-2.5 text-xs font-bold text-[#FFFFFF] transition hover:bg-[#5D6E1E] disabled:opacity-60"
                >
                  {researchMutation.isPending ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5 text-[#C4EB2B]" />
                  )}
                  {researchMutation.isPending
                    ? "Generating Research…"
                    : "Run Equity Research"}
                </button>
                {researchMutation.isError && (
                  <p className="text-xs font-semibold text-[#B91C1C]">
                    {researchMutation.error instanceof Error
                      ? researchMutation.error.message
                      : "Research failed"}
                  </p>
                )}
              </div>
            </div>

            {/* Key Quote Metrics */}
            <div className="mt-5 grid grid-cols-2 gap-3 border-t border-[#E5E5E5] pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <div className="rounded-xl bg-[#F8F8F8] p-2.5 border border-[#E5E5E5]">
                <span className="font-medium text-[#595959]">Open</span>
                <p className="mt-0.5 text-sm font-bold tabular-nums text-[#111111]">
                  {formatINR(quote.open_price)}
                </p>
              </div>
              <div className="rounded-xl bg-[#F8F8F8] p-2.5 border border-[#E5E5E5]">
                <span className="font-medium text-[#595959]">Prev Close</span>
                <p className="mt-0.5 text-sm font-bold tabular-nums text-[#111111]">
                  {formatINR(quote.previous_close)}
                </p>
              </div>
              <div className="rounded-xl bg-[#F8F8F8] p-2.5 border border-[#E5E5E5]">
                <span className="font-medium text-[#595959]">Day Range</span>
                <p className="mt-0.5 text-sm font-bold tabular-nums text-[#111111]">
                  {formatNumber(quote.low_price)} – {formatNumber(quote.high_price)}
                </p>
              </div>
              <div className="rounded-xl bg-[#F8F8F8] p-2.5 border border-[#E5E5E5]">
                <span className="font-medium text-[#595959]">52W Range</span>
                <p className="mt-0.5 text-sm font-bold tabular-nums text-[#111111]">
                  {formatNumber(quote.week_52_low)} – {formatNumber(quote.week_52_high)}
                </p>
              </div>
              <div className="rounded-xl bg-[#F8F8F8] p-2.5 border border-[#E5E5E5]">
                <span className="font-medium text-[#595959]">Volume</span>
                <p className="mt-0.5 text-sm font-bold tabular-nums text-[#111111]">
                  {formatCompactNumber(quote.volume)}
                </p>
              </div>
              <div className="rounded-xl bg-[#F8F8F8] p-2.5 border border-[#E5E5E5]">
                <span className="font-medium text-[#595959]">30D Change</span>
                <p
                  className={`mt-0.5 text-sm font-bold tabular-nums ${
                    (quote.per_change_30d ?? 0) >= 0 ? "text-[#5D6E1E]" : "text-[#B91C1C]"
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
          <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-extrabold text-[#111111]">
                  Historical Close &amp; Volume ({detail.company.symbol})
                </h3>
                {historyQuery.data && (
                  <p className="text-xs text-[#595959]">
                    {historyQuery.data.from_date} to {historyQuery.data.to_date} ·{" "}
                    {historyQuery.data.trading_days} trading days · Source: {historyQuery.data.provider}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1 rounded-full border border-[#E5E5E5] bg-[#F8F8F8] p-1">
                {RANGE_OPTIONS.map((opt) => (
                  <button
                    key={opt.months}
                    type="button"
                    onClick={() => setHistoryMonths(opt.months)}
                    className={`rounded-full px-3 py-1 text-xs font-bold transition ${
                      historyMonths === opt.months
                        ? "bg-[#111111] text-[#FFFFFF]"
                        : "text-[#595959] hover:text-[#111111]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {historyQuery.isLoading ? (
              <div className="mt-4 h-72 animate-pulse rounded-xl bg-[#E5E5E5]/60" />
            ) : historyQuery.isError || !historyQuery.data || historyQuery.data.candles.length === 0 ? (
              <p className="mt-4 text-xs font-semibold text-[#B91C1C]">
                Historical OHLCV data unavailable for {selectedSymbol}.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div
                  className="h-64 w-full"
                  role="img"
                  aria-label={`Closing price area chart for ${detail.company.symbol} over ${historyMonths} months returning ${formatNumber(historyQuery.data.summary?.return_pct)} percent`}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={historyQuery.data.candles}>
                      <defs>
                        <linearGradient id="priceFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor="#C4EB2B" stopOpacity={0.55} />
                          <stop offset="95%" stopColor="#C4EB2B" stopOpacity={0.04} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E5E5E5" />
                      <XAxis dataKey="trade_date" tick={{ fill: "#595959", fontSize: 11 }} minTickGap={24} />
                      <YAxis
                        domain={["auto", "auto"]}
                        tick={{ fill: "#595959", fontSize: 11 }}
                        width={60}
                      />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#FFFFFF",
                          borderColor: "#111111",
                          color: "#111111",
                          borderRadius: "12px",
                          fontSize: "12px",
                          fontWeight: 600,
                        }}
                      />
                      <Area
                        type="monotone"
                        dataKey="close"
                        name="Close (INR)"
                        stroke="#5D6E1E"
                        strokeWidth={2.5}
                        fill="url(#priceFill)"
                      />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>

                <div
                  className="h-28 w-full"
                  role="img"
                  aria-label={`Daily trading volume bar chart for ${detail.company.symbol}, average daily volume ${formatCompactNumber(historyQuery.data.summary?.avg_daily_vol)}`}
                >
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={historyQuery.data.candles}>
                      <XAxis dataKey="trade_date" hide />
                      <YAxis tick={{ fill: "#595959", fontSize: 10 }} width={60} />
                      <Tooltip
                        contentStyle={{
                          backgroundColor: "#FFFFFF",
                          borderColor: "#111111",
                          color: "#111111",
                          borderRadius: "12px",
                          fontSize: "12px",
                        }}
                      />
                      <Bar dataKey="volume" name="Volume" fill="#849C28" radius={[3, 3, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {historyQuery.data.summary && (
                  <div className="grid grid-cols-2 gap-3 border-t border-[#E5E5E5] pt-3 text-xs sm:grid-cols-4">
                    <div>
                      <span className="font-medium text-[#595959]">Period Return</span>
                      <p
                        className={`font-extrabold tabular-nums ${
                          (historyQuery.data.summary.return_pct ?? 0) >= 0
                            ? "text-[#5D6E1E]"
                            : "text-[#B91C1C]"
                        }`}
                      >
                        {formatNumber(historyQuery.data.summary.return_pct)}%
                      </p>
                    </div>
                    <div>
                      <span className="font-medium text-[#595959]">Period Low</span>
                      <p className="font-extrabold tabular-nums text-[#111111]">
                        {formatINR(historyQuery.data.summary.period_low)}
                      </p>
                    </div>
                    <div>
                      <span className="font-medium text-[#595959]">Period High</span>
                      <p className="font-extrabold tabular-nums text-[#111111]">
                        {formatINR(historyQuery.data.summary.period_high)}
                      </p>
                    </div>
                    <div>
                      <span className="font-medium text-[#595959]">Avg Daily Volume</span>
                      <p className="font-extrabold tabular-nums text-[#111111]">
                        {formatCompactNumber(historyQuery.data.summary.avg_daily_vol)}
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Corporate Actions */}
          <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
            <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold text-[#111111]">
              <Calendar className="h-4 w-4 text-[#5D6E1E]" />
              Corporate Actions (NSE)
            </h3>
            {detail.corporate_actions.length === 0 ? (
              <p className="text-xs text-[#595959]">No recent corporate actions found for {detail.company.symbol}.</p>
            ) : (
              <div className="divide-y divide-[#E5E5E5] text-xs">
                {detail.corporate_actions.map((ca, idx) => (
                  <div key={`${ca.ex_date}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-[#E5E5E5] px-2 py-0.5 font-mono font-bold text-[#111111]">
                        {ca.ex_date}
                      </span>
                      <span className="rounded-full bg-[#C4EB2B] px-2.5 py-0.5 font-bold text-[#111111]">
                        {ca.action_type}
                      </span>
                      <span className="font-medium text-[#111111]">{ca.purpose}</span>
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
