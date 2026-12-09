import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowDownRight, ArrowUpRight, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import { getMarketOverview } from "../lib/api";
import { formatCompactNumber, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export function MarketOverviewPanel() {
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const watchlist = useAppStore((s) => s.watchlist);

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ["market-overview"],
    queryFn: getMarketOverview,
    refetchInterval: 60_000,
  });

  if (isLoading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-28 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
        ))}
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-5 text-sm text-rose-200">
        <p className="font-semibold">Live NSE market overview unavailable</p>
        <p className="mt-1 text-rose-300/90">
          {error instanceof Error ? error.message : "Could not reach NSE MCP provider."}
        </p>
        <button
          type="button"
          onClick={() => refetch()}
          className="mt-3 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-100 hover:bg-rose-500/30"
        >
          Retry NSE MCP
        </button>
      </div>
    );
  }

  const topIndices = data.indices.slice(0, 6);
  const breadth = data.breadth;
  const advPct = breadth && breadth.total_stocks > 0 ? (breadth.advances / breadth.total_stocks) * 100 : 0;
  const decPct = breadth && breadth.total_stocks > 0 ? (breadth.declines / breadth.total_stocks) * 100 : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">Indian Market Overview</h2>
          <p className="text-xs text-slate-400">
            Source: {data.provider} · Retrieved {formatTimestamp(data.fetched_at)} · Near real-time (~1–3m delayed)
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Indices Grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {topIndices.map((idx) => {
          const positive = (idx.change ?? 0) >= 0;
          return (
            <div
              key={idx.index_name}
              className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 transition hover:border-slate-700"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
                    {idx.index_name}
                  </p>
                  <p className="mt-1 text-2xl font-bold tabular-nums text-slate-100">
                    {formatNumber(idx.last)}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums ${
                    positive
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-rose-500/15 text-rose-300"
                  }`}
                >
                  {positive ? <ArrowUpRight className="h-3.5 w-3.5" /> : <ArrowDownRight className="h-3.5 w-3.5" />}
                  {positive ? "+" : ""}
                  {formatNumber(idx.percent_change)}%
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between text-xs text-slate-400 tabular-nums">
                <span>
                  Change: {positive ? "+" : ""}
                  {formatNumber(idx.change)}
                </span>
                <span>Prev: {formatNumber(idx.previous_close)}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Market Breadth + Watchlist */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 lg:col-span-2">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
              <Activity className="h-4 w-4 text-sky-400" />
              NSE Market Breadth {breadth?.trade_date ? `(${breadth.trade_date})` : ""}
            </h3>
            {breadth?.ad_ratio !== null && breadth?.ad_ratio !== undefined && (
              <span className="text-xs text-slate-400">A/D Ratio: {breadth.ad_ratio}</span>
            )}
          </div>
          {breadth ? (
            <div className="mt-4 space-y-3">
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-800">
                <div className="bg-emerald-500" style={{ width: `${advPct}%` }} />
                <div className="bg-rose-500" style={{ width: `${decPct}%` }} />
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div>
                  <span className="text-slate-400">Advances</span>
                  <p className="text-base font-semibold text-emerald-300 tabular-nums">
                    {breadth.advances.toLocaleString("en-IN")}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Declines</span>
                  <p className="text-base font-semibold text-rose-300 tabular-nums">
                    {breadth.declines.toLocaleString("en-IN")}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Unchanged</span>
                  <p className="text-base font-semibold text-slate-300 tabular-nums">
                    {breadth.unchanged.toLocaleString("en-IN")}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Total Volume</span>
                  <p className="text-base font-semibold text-slate-100 tabular-nums">
                    {formatCompactNumber(breadth.total_volume)}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-slate-400">Market breadth data unavailable.</p>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="text-sm font-semibold text-slate-200">Your Watchlist</h3>
          {watchlist.length === 0 ? (
            <p className="mt-3 text-xs text-slate-400">
              No saved symbols yet. Search for any NSE stock or pick a mover below to inspect and star it.
            </p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {watchlist.map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => setSelectedSymbol(sym)}
                  className="rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-semibold text-sky-300 hover:border-sky-500/50 hover:bg-slate-800"
                >
                  {sym}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top Gainers & Losers */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <TrendingUp className="h-4 w-4" />
            NIFTY 50 Top Gainers
          </h3>
          <div className="divide-y divide-slate-800/80">
            {data.gainers.map((m) => (
              <button
                key={m.symbol}
                type="button"
                onClick={() => setSelectedSymbol(m.symbol)}
                className="flex w-full items-center justify-between py-2.5 text-left text-sm transition hover:bg-slate-800/40 px-2 rounded"
              >
                <div>
                  <span className="font-semibold text-slate-100">{m.symbol}</span>
                  {m.turnover && <span className="ml-2 text-xs text-slate-500">₹{m.turnover}</span>}
                </div>
                <div className="text-right tabular-nums">
                  <span className="font-medium text-slate-200">₹{formatNumber(m.ltp)}</span>
                  <span className="ml-2 text-xs font-semibold text-emerald-300">
                    +{formatNumber(m.percent_change)}%
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-rose-300">
            <TrendingDown className="h-4 w-4" />
            NIFTY 50 Top Losers
          </h3>
          <div className="divide-y divide-slate-800/80">
            {data.losers.map((m) => (
              <button
                key={m.symbol}
                type="button"
                onClick={() => setSelectedSymbol(m.symbol)}
                className="flex w-full items-center justify-between py-2.5 text-left text-sm transition hover:bg-slate-800/40 px-2 rounded"
              >
                <div>
                  <span className="font-semibold text-slate-100">{m.symbol}</span>
                  {m.turnover && <span className="ml-2 text-xs text-slate-500">₹{m.turnover}</span>}
                </div>
                <div className="text-right tabular-nums">
                  <span className="font-medium text-slate-200">₹{formatNumber(m.ltp)}</span>
                  <span className="ml-2 text-xs font-semibold text-rose-300">
                    {formatNumber(m.percent_change)}%
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

