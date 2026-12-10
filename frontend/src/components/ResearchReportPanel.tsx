import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  ExternalLink,
  FileText,
  FlaskConical,
  Loader2,
  Newspaper,
  SearchCheck,
  TrendingUp,
  WifiOff,
} from "lucide-react";
import { useTranslation } from "../i18n";
import { createResearchRun, getResearchRun, listResearchRuns } from "../lib/api";
import { formatCompactNumber, formatINR, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import { AgentDebatePanel } from "./AgentDebatePanel";
import { BeginnerSummaryCard } from "./research/BeginnerSummaryCard";
import { VerifiedClaimsSection } from "./research/VerifiedClaimsSection";

export function ResearchReportPanel() {
  const queryClient = useQueryClient();
  const {
    selectedSymbol,
    activeRunId,
    setActiveRunId,
    inspectEvidence,
    readingMode,
    setReadingMode,
    offlineRuns,
    cacheOfflineRun,
  } = useAppStore();
  const { t } = useTranslation();
  const [symbolInput, setSymbolInput] = useState(selectedSymbol ?? "");

  const runsListQuery = useQuery({
    queryKey: ["research-runs"],
    queryFn: () => listResearchRuns(),
  });

  const cachedList = Object.values(offlineRuns);
  const effectiveRunId = activeRunId ?? runsListQuery.data?.[0]?.run_id ?? cachedList[0]?.run_id ?? null;

  const runDetailQuery = useQuery({
    queryKey: ["research-run", effectiveRunId],
    queryFn: () => getResearchRun(effectiveRunId!),
    enabled: Boolean(effectiveRunId),
  });

  useEffect(() => {
    if (runDetailQuery.data) {
      cacheOfflineRun(runDetailQuery.data);
    }
  }, [runDetailQuery.data, cacheOfflineRun]);

  const runMutation = useMutation({
    mutationFn: (symbol: string) => createResearchRun(symbol),
    onSuccess: (created) => {
      setActiveRunId(created.run_id);
      cacheOfflineRun(created);
      queryClient.setQueryData(["research-run", created.run_id], created);
      queryClient.invalidateQueries({ queryKey: ["research-runs"] });
    },
  });

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    const target = (symbolInput || selectedSymbol || "").trim().toUpperCase();
    if (target) {
      runMutation.mutate(target);
    }
  };

  const cachedRun = effectiveRunId ? offlineRuns[effectiveRunId] : undefined;
  const run = runDetailQuery.data ?? cachedRun;
  const usingOfflineSnapshot = Boolean(!runDetailQuery.data && cachedRun);
  const validation = run?.validation_summary;
  const tech = run?.market_summary?.technicals;
  const quote = run?.market_summary?.quote;
  const fundamentals = run?.fundamentals;
  const filings = run?.filings_summary;
  const sentiment = run?.news_sentiment?.sentiment;
  const beginner = run?.beginner_summary;

  return (
    <div className="space-y-6">
      {/* Run Launcher + History */}
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-extrabold tracking-tight text-[#111111]">{t("research.title")}</h2>
            <p className="text-xs text-[#595959]">{t("research.subtitle")}</p>
          </div>
          <form onSubmit={handleStart} className="flex flex-wrap items-center gap-2">
            <label htmlFor="research-symbol-input" className="sr-only">
              {t("research.inputLabel")}
            </label>
            <input
              id="research-symbol-input"
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              placeholder={selectedSymbol || t("research.inputPlaceholder")}
              className="w-48 rounded-full border border-[#8E8E8E] bg-[#FFFFFF] px-4 py-2 text-sm font-medium text-[#111111] placeholder-[#595959] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
            />
            <button
              type="submit"
              disabled={runMutation.isPending}
              className="inline-flex items-center gap-2 rounded-full bg-[#111111] px-5 py-2 text-sm font-bold text-[#FFFFFF] transition hover:bg-[#5D6E1E] disabled:opacity-60"
            >
              {runMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FlaskConical className="h-4 w-4 text-[#C4EB2B]" />
              )}
              {runMutation.isPending ? t("research.ingesting") : t("research.runBtn")}
            </button>
          </form>
        </div>

        {runMutation.isError && (
          <p className="mt-2 text-xs font-semibold text-[#B91C1C]">
            {runMutation.error instanceof Error ? runMutation.error.message : t("research.runFailed")}
          </p>
        )}

        {runsListQuery.data && runsListQuery.data.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#E5E5E5] pt-3">
            <span className="text-xs font-bold text-[#595959]">{t("research.recentRuns")}</span>
            {runsListQuery.data.slice(0, 6).map((item) => (
              <button
                key={item.run_id}
                type="button"
                onClick={() => setActiveRunId(item.run_id)}
                className={`rounded-full border px-3 py-1 text-xs font-bold transition ${
                  effectiveRunId === item.run_id
                    ? "border-[#111111] bg-[#111111] text-[#FFFFFF]"
                    : "border-[#E5E5E5] bg-[#F8F8F8] text-[#111111] hover:border-[#849C28]"
                }`}
              >
                {item.symbol} ·{" "}
                {item.validation_summary
                  ? `${item.validation_summary.verified_count}/${item.validation_summary.total_claims} ${t("research.verifiedSuffix")}`
                  : item.status}
              </button>
            ))}
          </div>
        )}
      </div>

      {!effectiveRunId && !runMutation.isPending && (
        <div className="rounded-2xl border-2 border-dashed border-[#8E8E8E]/50 bg-[#FFFFFF] p-10 text-center text-sm text-[#595959]">
          {t("research.emptyPrompt")}
        </div>
      )}

      {runDetailQuery.isLoading && (
        <div className="h-60 animate-pulse rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF]" />
      )}

      {run && (
        <div className="space-y-6">
          {/* Two-Layer Mode Toggle + Offline Snapshot Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] px-4 py-3 shadow-xs">
            <div className="flex items-center gap-2.5 text-xs">
              <BookOpen className="h-4 w-4 text-[#5D6E1E]" />
              <span className="font-extrabold text-[#111111]">{t("research.layerLabel")}</span>
              <div className="inline-flex rounded-full border border-[#E5E5E5] bg-[#F8F8F8] p-1">
                <button
                  type="button"
                  onClick={() => setReadingMode("beginner")}
                  className={`rounded-full px-3.5 py-1 text-xs font-bold transition ${
                    readingMode === "beginner"
                      ? "bg-[#111111] text-[#FFFFFF]"
                      : "text-[#595959] hover:text-[#111111]"
                  }`}
                >
                  {t("research.beginnerLayer")}
                </button>
                <button
                  type="button"
                  onClick={() => setReadingMode("research")}
                  className={`rounded-full px-3.5 py-1 text-xs font-bold transition ${
                    readingMode === "research"
                      ? "bg-[#111111] text-[#FFFFFF]"
                      : "text-[#595959] hover:text-[#111111]"
                  }`}
                >
                  {t("research.researchLayer")}
                </button>
              </div>
            </div>
            {usingOfflineSnapshot && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#F59E0B] bg-[#FEF3C7] px-3 py-1 text-[11px] font-bold text-[#92400E]">
                <WifiOff className="h-3.5 w-3.5" />
                {t("research.offlineSnapshot", { ts: formatTimestamp(run.completed_at || run.created_at) })}
              </span>
            )}
          </div>

          {/* Beginner Layer View (FR-08) */}
          {readingMode === "beginner" && beginner && <BeginnerSummaryCard beginner={beginner} />}

          {/* Validation Scorecard */}
          {validation && (
            <div className="rounded-2xl border border-[#849C28] bg-[#C4EB2B]/25 p-4 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#111111] text-[#C4EB2B]">
                    <SearchCheck className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-extrabold text-[#111111]">
                      {t("research.validationTitle", { symbol: run.symbol })}
                    </h3>
                    <p className="text-xs font-medium text-[#5D6E1E]">
                      {t("research.runMeta", {
                        id: run.run_id.slice(0, 8),
                        ts: formatTimestamp(run.completed_at),
                        count: run.evidence.length,
                      })}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2.5 text-xs tabular-nums">
                  <div className="rounded-full border border-[#E5E5E5] bg-[#FFFFFF] px-3.5 py-1.5">
                    <span className="text-[#595959]">{t("research.verified")} </span>
                    <strong className="text-[#5D6E1E]">
                      {validation.verified_count}/{validation.total_claims}
                    </strong>
                  </div>
                  <div className="rounded-full border border-[#E5E5E5] bg-[#FFFFFF] px-3.5 py-1.5">
                    <span className="text-[#595959]">{t("research.evidenceCoverage")} </span>
                    <strong className="text-[#111111]">{validation.evidence_coverage_pct}%</strong>
                  </div>
                  <div className="rounded-full border border-[#E5E5E5] bg-[#FFFFFF] px-3.5 py-1.5">
                    <span className="text-[#595959]">{t("research.derivedReproducible")} </span>
                    <strong className={validation.all_derived_reproducible ? "text-[#5D6E1E]" : "text-[#B91C1C]"}>
                      {validation.all_derived_reproducible ? t("common.yes") : t("common.no")}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Multi-Agent Analyst Consensus */}
          <AgentDebatePanel
            runId={run.run_id}
            symbol={run.symbol}
            debateStatus={run.debate_status}
            offlineSnapshot={usingOfflineSnapshot}
          />

          {/* Pillar 1 & 3: Prices/Technicals + News/Sentiment */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-extrabold text-[#111111]">
                <TrendingUp className="h-4 w-4 text-[#5D6E1E]" />
                {t("research.priceMomentumTitle")}
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="text-[#595959]">{t("research.lastPrice")}</span>
                  <p className="mt-0.5 text-sm font-extrabold text-[#111111] tabular-nums">
                    {formatINR(quote?.last_price)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="text-[#595959]">{t("research.sma20")}</span>
                  <p className="mt-0.5 text-sm font-extrabold text-[#111111] tabular-nums">
                    {formatINR(tech?.sma_20)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="text-[#595959]">{t("research.sma50")}</span>
                  <p className="mt-0.5 text-sm font-extrabold text-[#111111] tabular-nums">
                    {formatINR(tech?.sma_50)}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="text-[#595959]">{t("research.annVol")}</span>
                  <p className="mt-0.5 text-sm font-extrabold text-[#111111] tabular-nums">
                    {tech?.annualized_volatility_pct !== null && tech?.annualized_volatility_pct !== undefined
                      ? `${formatNumber(tech.annualized_volatility_pct)}%`
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="text-[#595959]">{t("research.ret3m")}</span>
                  <p className="mt-0.5 text-sm font-extrabold text-[#111111] tabular-nums">
                    {tech?.stock_return_3m_pct !== null && tech?.stock_return_3m_pct !== undefined
                      ? `${formatNumber(tech.stock_return_3m_pct)}%`
                      : "—"}
                  </p>
                </div>
                <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
                  <span className="text-[#595959]">{t("research.vsNifty")}</span>
                  <p
                    className={`mt-0.5 text-sm font-extrabold tabular-nums ${
                      (tech?.relative_strength_3m_pct ?? 0) >= 0 ? "text-[#5D6E1E]" : "text-[#B91C1C]"
                    }`}
                  >
                    {tech?.relative_strength_3m_pct !== null && tech?.relative_strength_3m_pct !== undefined
                      ? `${tech.relative_strength_3m_pct >= 0 ? "+" : ""}${formatNumber(tech.relative_strength_3m_pct)}%`
                      : "—"}
                  </p>
                </div>
              </div>
            </div>

            {/* News & Sentiment */}
            <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
                  <Newspaper className="h-4 w-4 text-[#5D6E1E]" />
                  {t("research.newsTitle", { count: sentiment?.article_count ?? 0 })}
                </h3>
                {sentiment && (
                  <span
                    className={`rounded-full px-3 py-0.5 text-xs font-bold uppercase ${
                      sentiment.overall_label === "positive"
                        ? "bg-[#C4EB2B] text-[#111111]"
                        : sentiment.overall_label === "negative"
                          ? "border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                          : "bg-[#E5E5E5] text-[#111111]"
                    }`}
                  >
                    {sentiment.overall_label} ({sentiment.overall_score >= 0 ? "+" : ""}
                    {sentiment.overall_score.toFixed(3)})
                  </span>
                )}
              </div>
              {sentiment ? (
                <div className="space-y-3 text-xs">
                  {run.news_sentiment?.multi_source_sentiment && (
                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] px-3 py-2">
                      <span className="font-medium text-[#595959]">{t("research.multiSourceCombined")}</span>
                      <strong className="text-[#5D6E1E]">
                        {run.news_sentiment.multi_source_sentiment.combined_label.toUpperCase()} (
                        {run.news_sentiment.multi_source_sentiment.combined_score >= 0 ? "+" : ""}
                        {run.news_sentiment.multi_source_sentiment.combined_score.toFixed(3)})
                      </strong>
                      {run.news_sentiment.multi_source_sentiment.filing_score !== null && (
                        <span className="text-[#595959]">
                          {t("research.filingsActionsScore")}{" "}
                          {run.news_sentiment.multi_source_sentiment.filing_score >= 0 ? "+" : ""}
                          {run.news_sentiment.multi_source_sentiment.filing_score.toFixed(3)}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-3 font-bold">
                    <span className="text-[#5D6E1E]">
                      {t("research.positiveCount", { count: sentiment.positive_count })}
                    </span>
                    <span className="text-[#595959]">
                      {t("research.neutralCount", { count: sentiment.neutral_count })}
                    </span>
                    <span className="text-[#B91C1C]">
                      {t("research.negativeCount", { count: sentiment.negative_count })}
                    </span>
                    {sentiment.conflict_detected && (
                      <span className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[#92400E]">
                        {t("research.conflictDetected")}
                      </span>
                    )}
                  </div>
                  <div
                    tabIndex={0}
                    role="region"
                    aria-label={t("research.newsRegionAria")}
                    className="max-h-48 space-y-2 overflow-y-auto pr-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
                  >
                    {sentiment.articles.slice(0, 8).map((art, i) => (
                      <div key={i} className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={art.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-bold text-[#111111] hover:text-[#5D6E1E] hover:underline"
                          >
                            {art.title}
                          </a>
                          <span
                            className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                              art.label === "positive"
                                ? "bg-[#C4EB2B] text-[#111111]"
                                : art.label === "negative"
                                  ? "bg-[#FEE2E2] text-[#B91C1C]"
                                  : "bg-[#E5E5E5] text-[#111111]"
                            }`}
                          >
                            {art.score >= 0 ? "+" : ""}
                            {art.score.toFixed(2)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#595959]">
                          <span className="font-medium text-[#111111]">{art.publisher}</span>
                          {art.evidence_id && (
                            <button
                              type="button"
                              onClick={() => inspectEvidence(art.evidence_id!)}
                              className="rounded-full bg-[#111111] px-2 py-0.5 font-mono font-bold text-[#C4EB2B] hover:bg-[#5D6E1E]"
                            >
                              {art.evidence_id}
                            </button>
                          )}
                          {art.matched_drivers.length > 0 && (
                            <span>{t("research.driversPrefix", { drivers: art.matched_drivers.join(", ") })}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-[#595959]">{t("research.noNews")}</p>
              )}
            </div>
          </div>

          {/* Pillar 2: Filings & Quarterly Fundamentals */}
          <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
                <FileText className="h-4 w-4 text-[#5D6E1E]" />
                {t("research.filingsTitle")}
              </h3>
              {fundamentals && (
                <span className="text-xs font-semibold text-[#595959]">
                  {t("research.marketCap")}{" "}
                  <strong className="text-[#111111]">{formatCompactNumber(fundamentals.market_cap)}</strong> ·{" "}
                  {t("research.pe")}{" "}
                  <strong className="text-[#111111]">{formatNumber(fundamentals.trailing_pe)}</strong> ·{" "}
                  {t("research.eps")}{" "}
                  <strong className="text-[#111111]">{formatINR(fundamentals.trailing_eps)}</strong>
                </span>
              )}
            </div>

            {fundamentals?.quarterly_rows && fundamentals.quarterly_rows.length > 0 ? (
              <div
                tabIndex={0}
                role="region"
                aria-label={t("research.quarterlyAria")}
                className="overflow-x-auto rounded-xl border border-[#E5E5E5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
              >
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">{t("research.quarterlyCaption")}</caption>
                  <thead className="bg-[#E5E5E5]/60 font-bold text-[#111111]">
                    <tr>
                      <th scope="col" className="py-2.5 px-3">{t("research.colPeriodEnd")}</th>
                      <th scope="col" className="py-2.5 px-3 text-right">{t("research.colRevenue")}</th>
                      <th scope="col" className="py-2.5 px-3 text-right">{t("research.colOpInc")}</th>
                      <th scope="col" className="py-2.5 px-3 text-right">{t("research.colNetInc")}</th>
                      <th scope="col" className="py-2.5 px-3 text-right">{t("research.colEps")}</th>
                      <th scope="col" className="py-2.5 px-3 text-right">{t("research.colOcf")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E5E5] tabular-nums bg-[#FFFFFF]">
                    {fundamentals.quarterly_rows.map((r) => (
                      <tr key={r.period_end} className="hover:bg-[#F8F8F8]">
                        <td className="py-2 px-3 font-mono font-bold text-[#111111]">{r.period_end}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">{formatCompactNumber(r.revenue)}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">{formatCompactNumber(r.operating_income)}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">{formatCompactNumber(r.net_income)}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">{formatNumber(r.diluted_eps)}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">
                          {formatCompactNumber(r.operating_cash_flow)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-[#595959]">{t("research.noQuarterly")}</p>
            )}

            <div className="mt-4 border-t border-[#E5E5E5] pt-3">
              <p className="mb-2 text-xs font-bold text-[#111111]">
                {t("research.nseFilingsSummary", {
                  filings: filings?.filings_count ?? 0,
                  actions: filings?.corporate_actions_count ?? 0,
                  annual: fundamentals?.annual_rows?.length ?? 0,
                  feed: filings?.feed_status ?? "—",
                })}
              </p>
              {filings && filings.filings.length > 0 ? (
                <div className="space-y-2 text-xs">
                  {filings.filings.map((f, idx) => (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-bold text-[#111111]">{f.title}</p>
                        <p className="text-[11px] text-[#595959]">
                          SHA-256: <span className="font-mono">{f.document_hash.slice(0, 14)}…</span> ·{" "}
                          {f.extraction_status} ({f.chunk_count})
                        </p>
                      </div>
                      <a
                        href={f.document_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded-full bg-[#111111] px-3 py-1 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E]"
                      >
                        {t("research.openPdf")} <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[#595959]">
                  {t("research.noAnnouncements", { symbol: run.symbol })}
                </p>
              )}
            </div>
          </div>

          {/* Pillar 4: Validated Claims & Derived Calculations */}
          <VerifiedClaimsSection claims={run.claims} onInspectEvidence={inspectEvidence} />
        </div>
      )}
    </div>
  );
}
