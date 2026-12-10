import { useQuery } from "@tanstack/react-query";
import { Activity, ArrowDownRight, ArrowUpRight, RefreshCw, TrendingDown, TrendingUp } from "lucide-react";
import { useTranslation } from "../i18n";
import { getMarketOverview } from "../lib/api";
import { formatCompactNumber, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export function MarketOverviewPanel() {
  const setSelectedSymbol = useAppStore((s) => s.setSelectedSymbol);
  const watchlist = useAppStore((s) => s.watchlist);
  const { t, locale } = useTranslation();

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: ["market-overview"],
    queryFn: getMarketOverview,
    refetchInterval: 60_000,
  });

  if (isLoading) {
    return (
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[1, 2, 3, 4].map((n) => (
          <div key={n} className="h-28 animate-pulse rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF]" />
        ))}
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div role="alert" className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] p-5 text-sm text-[#B91C1C]">
        <p className="font-bold">{t("market.unavailableTitle")}</p>
        <p className="mt-1 text-[#991B1B]">
          {error instanceof Error ? error.message : t("market.unavailableFallback")}
        </p>
        <button
          type="button"
          onClick={() => refetch()}
          className="mt-3 rounded-full bg-[#111111] px-4 py-1.5 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E]"
        >
          {t("common.retry")}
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
          <h2 className="text-lg font-extrabold tracking-tight text-[#111111]">{t("market.title")}</h2>
          <p className="text-xs font-medium text-[#595959]">
            {t("common.source")}: <span className="font-semibold text-[#5D6E1E]">{data.provider}</span> ·{" "}
            {t("freshness.retrieved", { ts: formatTimestamp(data.fetched_at) })} · {t("market.subtitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={() => refetch()}
          disabled={isFetching}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#8E8E8E]/60 bg-[#FFFFFF] px-4 py-2 text-xs font-bold text-[#111111] transition hover:border-[#111111] hover:bg-[#E5E5E5]/40 disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
          {t("common.refresh")}
        </button>
      </div>

      {/* Indices Grid */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {topIndices.map((idx) => {
          const positive = (idx.change ?? 0) >= 0;
          return (
            <div
              key={idx.index_name}
              className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-4 shadow-xs transition hover:border-[#849C28]"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#595959]">
                    {idx.index_name}
                  </p>
                  <p className="mt-1 text-2xl font-extrabold tabular-nums text-[#111111]">
                    {formatNumber(idx.last)}
                  </p>
                </div>
                <span
                  className={`inline-flex items-center gap-0.5 rounded-full px-2.5 py-0.5 text-xs font-bold tabular-nums ${
                    positive
                      ? "bg-[#C4EB2B] text-[#111111]"
                      : "border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                  }`}
                >
                  {positive ? (
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  ) : (
                    <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  {positive ? t("market.upPrefix") : t("market.downPrefix")}
                  {formatNumber(idx.percent_change)}%
                </span>
              </div>
              <div className="mt-3 flex items-center justify-between border-t border-[#E5E5E5] pt-2.5 text-xs font-medium text-[#595959] tabular-nums">
                <span>
                  {t("market.change")}{" "}
                  <strong className={positive ? "text-[#5D6E1E]" : "text-[#B91C1C]"}>
                    {positive ? "+" : ""}
                    {formatNumber(idx.change)}
                  </strong>
                </span>
                <span>
                  {t("market.prev")} {formatNumber(idx.previous_close)}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Market Breadth + Watchlist */}
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs lg:col-span-2">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
              <Activity className="h-4 w-4 text-[#5D6E1E]" aria-hidden="true" />
              {t("market.breadthTitle")} {breadth?.trade_date ? `(${breadth.trade_date})` : ""}
            </h3>
            {breadth?.ad_ratio !== null && breadth?.ad_ratio !== undefined && (
              <span className="rounded-full bg-[#E5E5E5] px-2.5 py-0.5 text-xs font-bold text-[#111111]">
                {t("market.adRatio", { ratio: breadth.ad_ratio })}
              </span>
            )}
          </div>
          {breadth ? (
            <div className="mt-4 space-y-4">
              <div
                role="img"
                aria-label={`${t("market.breadthTitle")}: ${breadth.advances} ${t("market.advances")} (${advPct.toFixed(1)}%), ${breadth.declines} ${t("market.declines")} (${decPct.toFixed(1)}%), ${breadth.unchanged} ${t("market.unchanged")}`}
                className="flex h-3.5 w-full overflow-hidden rounded-full bg-[#E5E5E5]"
              >
                <div className="bg-[#C4EB2B]" style={{ width: `${advPct}%` }} />
                <div className="bg-[#111111]/75" style={{ width: `${decPct}%` }} />
              </div>
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="font-semibold text-[#595959]">{t("market.advances")}</span>
                  <p className="mt-0.5 text-base font-extrabold text-[#5D6E1E] tabular-nums">
                    {breadth.advances.toLocaleString(locale)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="font-semibold text-[#595959]">{t("market.declines")}</span>
                  <p className="mt-0.5 text-base font-extrabold text-[#B91C1C] tabular-nums">
                    {breadth.declines.toLocaleString(locale)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="font-semibold text-[#595959]">{t("market.unchanged")}</span>
                  <p className="mt-0.5 text-base font-extrabold text-[#111111] tabular-nums">
                    {breadth.unchanged.toLocaleString(locale)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="font-semibold text-[#595959]">{t("market.totalVolume")}</span>
                  <p className="mt-0.5 text-base font-extrabold text-[#111111] tabular-nums">
                    {formatCompactNumber(breadth.total_volume)}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-xs text-[#595959]">{t("market.breadthUnavailable")}</p>
          )}
        </div>

        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
          <h3 className="text-sm font-extrabold text-[#111111]">{t("market.watchlistTitle")}</h3>
          {watchlist.length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-[#8E8E8E]/60 bg-[#F8F8F8] p-4 text-xs text-[#595959]">
              {t("market.watchlistEmpty")}
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {watchlist.map((sym) => (
                <button
                  key={sym}
                  type="button"
                  onClick={() => setSelectedSymbol(sym)}
                  className="rounded-full border border-[#111111] bg-[#C4EB2B] px-3 py-1 text-xs font-extrabold text-[#111111] transition hover:bg-[#111111] hover:text-[#FFFFFF]"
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
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold text-[#5D6E1E]">
            <TrendingUp className="h-4 w-4 text-[#849C28]" aria-hidden="true" />
            {t("market.topGainers")}
          </h3>
          <div className="divide-y divide-[#E5E5E5]">
            {data.gainers.map((m) => (
              <button
                key={m.symbol}
                type="button"
                onClick={() => setSelectedSymbol(m.symbol)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left text-sm transition hover:bg-[#C4EB2B]/20"
              >
                <div>
                  <span className="font-bold text-[#111111]">{m.symbol}</span>
                  {m.turnover && <span className="ml-2 text-xs text-[#595959]">₹{m.turnover}</span>}
                </div>
                <div className="text-right tabular-nums">
                  <span className="font-semibold text-[#111111]">₹{formatNumber(m.ltp)}</span>
                  <span className="ml-2 rounded-full bg-[#C4EB2B] px-2 py-0.5 text-xs font-bold text-[#111111]">
                    +{formatNumber(m.percent_change)}%
                  </span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
          <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold text-[#B91C1C]">
            <TrendingDown className="h-4 w-4" aria-hidden="true" />
            {t("market.topLosers")}
          </h3>
          <div className="divide-y divide-[#E5E5E5]">
            {data.losers.map((m) => (
              <button
                key={m.symbol}
                type="button"
                onClick={() => setSelectedSymbol(m.symbol)}
                className="flex w-full items-center justify-between rounded-lg px-2 py-2.5 text-left text-sm transition hover:bg-[#F8F8F8]"
              >
                <div>
                  <span className="font-bold text-[#111111]">{m.symbol}</span>
                  {m.turnover && <span className="ml-2 text-xs text-[#595959]">₹{m.turnover}</span>}
                </div>
                <div className="text-right tabular-nums">
                  <span className="font-semibold text-[#111111]">₹{formatNumber(m.ltp)}</span>
                  <span className="ml-2 rounded-full border border-[#FECACA] bg-[#FEF2F2] px-2 py-0.5 text-xs font-bold text-[#B91C1C]">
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
