import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  FileText,
  FlaskConical,
  HelpCircle,
  Loader2,
  Newspaper,
  SearchCheck,
  TrendingUp,
  WifiOff,
  XCircle,
} from "lucide-react";
import { createResearchRun, getResearchRun, listResearchRuns } from "../lib/api";
import { formatCompactNumber, formatINR, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import type { VerificationStatus } from "../types/research";
import { AgentDebatePanel } from "./AgentDebatePanel";

const VERIFY_BADGE: Record<VerificationStatus, { cls: string; icon: typeof CheckCircle2 }> = {
  VERIFIED: { cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300", icon: CheckCircle2 },
  UNVERIFIED: { cls: "border-amber-500/40 bg-amber-500/15 text-amber-300", icon: AlertTriangle },
  CONTRADICTED: { cls: "border-rose-500/40 bg-rose-500/15 text-rose-300", icon: XCircle },
  HALLUCINATION: { cls: "border-rose-500/60 bg-rose-600/20 text-rose-200", icon: XCircle },
};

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
    mutationFn: (sym: string) => createResearchRun(sym),
    onSuccess: (created) => {
      setActiveRunId(created.run_id);
      cacheOfflineRun(created);
      queryClient.invalidateQueries({ queryKey: ["research-runs"] });
      queryClient.setQueryData(["research-run", created.run_id], created);
    },
  });

  const handleStart = (e: React.FormEvent) => {
    e.preventDefault();
    const target = (symbolInput || selectedSymbol || "").trim().toUpperCase();
    if (target) {
      runMutation.mutate(target);
    }
  };

  const cachedFallback = effectiveRunId ? offlineRuns[effectiveRunId] : undefined;
  const usingOfflineSnapshot = !runDetailQuery.data && Boolean(cachedFallback);
  const run = runDetailQuery.data ?? cachedFallback;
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
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              Source-Backed Company Research Engine (Phase 2)
            </h2>
            <p className="text-xs text-slate-400">
              Researches NSE prices &amp; technicals, official filings (PyMuPDF), quarterly financials, and deduplicated news &amp; sentiment with deterministic citation validation.
            </p>
          </div>
          <form onSubmit={handleStart} className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              placeholder={selectedSymbol || "NSE Symbol (e.g. INFY)"}
              className="w-48 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={runMutation.isPending}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
            >
              {runMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <FlaskConical className="h-4 w-4" />
              )}
              {runMutation.isPending ? "Ingesting & Validating…" : "Run Research"}
            </button>
          </form>
        </div>

        {runMutation.isError && (
          <p className="mt-2 text-xs text-rose-300">
            {runMutation.error instanceof Error ? runMutation.error.message : "Research run failed"}
          </p>
        )}

        {runsListQuery.data && runsListQuery.data.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-3">
            <span className="text-xs text-slate-400">Recent Runs:</span>
            {runsListQuery.data.slice(0, 6).map((item) => (
              <button
                key={item.run_id}
                type="button"
                onClick={() => setActiveRunId(item.run_id)}
                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                  effectiveRunId === item.run_id
                    ? "border-sky-500 bg-sky-500/15 text-sky-300"
                    : "border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700"
                }`}
              >
                {item.symbol} ·{" "}
                {item.validation_summary
                  ? `${item.validation_summary.verified_count}/${item.validation_summary.total_claims} verified`
                  : item.status}
              </button>
            ))}
          </div>
        )}
      </div>

      {!effectiveRunId && !runMutation.isPending && (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
          Enter any NSE stock symbol (such as <code className="text-sky-300">INFY</code> or{" "}
          <code className="text-sky-300">RELIANCE</code>) above and click <strong>Run Research</strong> to ingest live prices, filings, financials, news, sentiment, and validated citations.
        </div>
      )}

      {runDetailQuery.isLoading && (
        <div className="h-60 animate-pulse rounded-xl border border-slate-800 bg-slate-900/60" />
      )}

      {run && (
        <div className="space-y-6">
          {/* Two-Layer Mode Toggle + Offline Snapshot Banner */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 px-4 py-3">
            <div className="flex items-center gap-2 text-xs">
              <BookOpen className="h-4 w-4 text-sky-400" />
              <span className="font-semibold text-slate-200">Explanation Layer:</span>
              <div className="inline-flex rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                <button
                  type="button"
                  onClick={() => setReadingMode("beginner")}
                  className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                    readingMode === "beginner" ? "bg-sky-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Beginner Layer
                </button>
                <button
                  type="button"
                  onClick={() => setReadingMode("research")}
                  className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
                    readingMode === "research" ? "bg-sky-500 text-slate-950" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Research Layer
                </button>
              </div>
            </div>
            {usingOfflineSnapshot && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-[11px] font-medium text-amber-200">
                <WifiOff className="h-3.5 w-3.5" />
                Cached Offline Snapshot (Retrieved {formatTimestamp(run.completed_at || run.created_at)}) — Not live quotes
              </span>
            )}
          </div>

          {/* Beginner Layer View (FR-08) */}
          {readingMode === "beginner" && beginner && (
            <div className="rounded-xl border border-sky-500/35 bg-sky-500/5 p-5 space-y-4">
              <div>
                <h3 className="text-base font-bold text-slate-100">{beginner.headline}</h3>
                <p className="mt-1 text-xs text-slate-400">{beginner.educational_disclosure}</p>
              </div>

              <div className="grid gap-4 md:grid-cols-2 text-xs">
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 space-y-1.5">
                  <h4 className="font-semibold text-sky-300">1. What Happened</h4>
                  <ul className="list-disc pl-4 space-y-1 text-slate-200">
                    {beginner.what_happened.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 space-y-1.5">
                  <h4 className="font-semibold text-emerald-300">2. Why It Matters</h4>
                  <ul className="list-disc pl-4 space-y-1 text-slate-200">
                    {beginner.why_it_matters.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 space-y-1.5">
                  <h4 className="font-semibold text-rose-300">3. What the Risks Are</h4>
                  <ul className="list-disc pl-4 space-y-1 text-slate-200">
                    {beginner.what_the_risks_are.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 space-y-1.5">
                  <h4 className="font-semibold text-amber-300">4. What Remains Uncertain</h4>
                  <ul className="list-disc pl-4 space-y-1 text-slate-200">
                    {beginner.what_remains_uncertain.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 text-xs space-y-2">
                <h4 className="flex items-center gap-1.5 font-semibold text-slate-200">
                  <HelpCircle className="h-3.5 w-3.5 text-sky-400" />
                  Plain-English Financial Glossary
                </h4>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {beginner.glossary.map((g) => (
                    <div key={g.term} className="rounded border border-slate-800/80 bg-slate-900/70 p-2">
                      <p className="font-semibold text-sky-300">{g.term}</p>
                      <p className="mt-0.5 text-[11px] text-slate-400">{g.plain_meaning}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Neat Validation Scorecard */}
          {validation && (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <SearchCheck className="h-5 w-5 text-emerald-400" />
                  <div>
                    <h3 className="text-sm font-semibold text-slate-100">
                      Citation &amp; Formula Validation Summary ({run.symbol})
                    </h3>
                    <p className="text-xs text-slate-400">
                      Run ID: <span className="font-mono">{run.run_id.slice(0, 8)}</span> · Completed{" "}
                      {formatTimestamp(run.completed_at)} · {run.evidence.length} hashed evidence chunks
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-3 text-xs tabular-nums">
                  <div className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5">
                    <span className="text-slate-400">Verified: </span>
                    <strong className="text-emerald-300">
                      {validation.verified_count}/{validation.total_claims}
                    </strong>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5">
                    <span className="text-slate-400">Evidence Coverage: </span>
                    <strong className="text-sky-300">{validation.evidence_coverage_pct}%</strong>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5">
                    <span className="text-slate-400">Derived Reproducible: </span>
                    <strong className={validation.all_derived_reproducible ? "text-emerald-300" : "text-rose-300"}>
                      {validation.all_derived_reproducible ? "YES" : "NO"}
                    </strong>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Phase 3: Multi-Agent Debate & Judge Verdict */}
          <AgentDebatePanel runId={run.run_id} symbol={run.symbol} />

          {/* Pillar 1 & 3: Prices/Technicals + News/Sentiment */}
          <div className="grid gap-4 lg:grid-cols-2">
            {/* Prices & Technicals */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
              <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold text-sky-300">
                <TrendingUp className="h-4 w-4" />
                1. Prices &amp; Technicals (NSE MCP)
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-slate-400">Last Price</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-100 tabular-nums">
                    {formatINR(quote?.last_price)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">20D SMA</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-100 tabular-nums">
                    {formatINR(tech?.sma_20)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">50D SMA</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-100 tabular-nums">
                    {formatINR(tech?.sma_50)}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">Annualized Volatility</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-100 tabular-nums">
                    {tech?.annualized_volatility_pct !== null && tech?.annualized_volatility_pct !== undefined
                      ? `${formatNumber(tech.annualized_volatility_pct)}%`
                      : "—"}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">3M Stock Return</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-100 tabular-nums">
                    {tech?.stock_return_3m_pct !== null && tech?.stock_return_3m_pct !== undefined
                      ? `${formatNumber(tech.stock_return_3m_pct)}%`
                      : "—"}
                  </p>
                </div>
                <div>
                  <span className="text-slate-400">3M vs NIFTY 50</span>
                  <p className="mt-0.5 text-sm font-semibold text-slate-100 tabular-nums">
                    {tech?.relative_strength_3m_pct !== null && tech?.relative_strength_3m_pct !== undefined
                      ? `${tech.relative_strength_3m_pct >= 0 ? "+" : ""}${formatNumber(tech.relative_strength_3m_pct)}%`
                      : "—"}
                  </p>
                </div>
              </div>
            </div>

            {/* News & Sentiment */}
            <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-sky-300">
                  <Newspaper className="h-4 w-4" />
                  2. News &amp; Sentiment ({sentiment?.article_count ?? 0} articles)
                </h3>
                {sentiment && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase ${
                      sentiment.overall_label === "positive"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : sentiment.overall_label === "negative"
                          ? "bg-rose-500/15 text-rose-300"
                          : "bg-slate-800 text-slate-300"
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
                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2">
                      <span className="text-slate-400">Multi-Source Combined:</span>
                      <strong className="text-sky-300">
                        {run.news_sentiment.multi_source_sentiment.combined_label.toUpperCase()} (
                        {run.news_sentiment.multi_source_sentiment.combined_score >= 0 ? "+" : ""}
                        {run.news_sentiment.multi_source_sentiment.combined_score.toFixed(3)})
                      </strong>
                      {run.news_sentiment.multi_source_sentiment.filing_score !== null && (
                        <span className="text-slate-400">
                          Filings/Actions:{" "}
                          {run.news_sentiment.multi_source_sentiment.filing_score >= 0 ? "+" : ""}
                          {run.news_sentiment.multi_source_sentiment.filing_score.toFixed(3)}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-3 text-slate-300">
                    <span className="text-emerald-300">Positive: {sentiment.positive_count}</span>
                    <span className="text-slate-400">Neutral: {sentiment.neutral_count}</span>
                    <span className="text-rose-300">Negative: {sentiment.negative_count}</span>
                    {sentiment.conflict_detected && (
                      <span className="rounded bg-amber-500/15 px-2 py-0.5 text-amber-300">
                        Conflicting signals present
                      </span>
                    )}
                  </div>
                  <div className="max-h-48 space-y-2 overflow-y-auto pr-1">
                    {sentiment.articles.slice(0, 8).map((art, i) => (
                      <div key={i} className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <a
                            href={art.url}
                            target="_blank"
                            rel="noreferrer"
                            className="font-medium text-slate-200 hover:text-sky-300"
                          >
                            {art.title}
                          </a>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${
                              art.label === "positive"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : art.label === "negative"
                                  ? "bg-rose-500/15 text-rose-300"
                                  : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {art.score >= 0 ? "+" : ""}
                            {art.score.toFixed(2)}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                          <span>{art.publisher}</span>
                          {art.evidence_id && (
                            <button
                              type="button"
                              onClick={() => inspectEvidence(art.evidence_id!)}
                              className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-sky-300 hover:bg-sky-500/25"
                            >
                              {art.evidence_id}
                            </button>
                          )}
                          {art.matched_drivers.length > 0 && (
                            <span className="text-slate-500">
                              Drivers: {art.matched_drivers.join(", ")}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-400">No news articles discovered.</p>
              )}
            </div>
          </div>

          {/* Pillar 2: Filings & Quarterly Fundamentals */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-sky-300">
                <FileText className="h-4 w-4" />
                3. Filings &amp; Quarterly Fundamentals
              </h3>
              {fundamentals && (
                <span className="text-xs text-slate-400">
                  Market Cap: {formatCompactNumber(fundamentals.market_cap)} · P/E:{" "}
                  {formatNumber(fundamentals.trailing_pe)} · EPS: {formatINR(fundamentals.trailing_eps)}
                </span>
              )}
            </div>

            {fundamentals?.quarterly_rows && fundamentals.quarterly_rows.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Period End</th>
                      <th className="py-2 pr-3 text-right">Revenue</th>
                      <th className="py-2 pr-3 text-right">Operating Inc.</th>
                      <th className="py-2 pr-3 text-right">Net Income</th>
                      <th className="py-2 pr-3 text-right">Diluted EPS</th>
                      <th className="py-2 text-right">Operating CF</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 tabular-nums">
                    {fundamentals.quarterly_rows.map((r) => (
                      <tr key={r.period_end}>
                        <td className="py-2 pr-3 font-mono text-slate-200">{r.period_end}</td>
                        <td className="py-2 pr-3 text-right text-slate-200">{formatCompactNumber(r.revenue)}</td>
                        <td className="py-2 pr-3 text-right text-slate-200">
                          {formatCompactNumber(r.operating_income)}
                        </td>
                        <td className="py-2 pr-3 text-right text-slate-200">{formatCompactNumber(r.net_income)}</td>
                        <td className="py-2 pr-3 text-right text-slate-200">{formatNumber(r.diluted_eps)}</td>
                        <td className="py-2 text-right text-slate-200">
                          {formatCompactNumber(r.operating_cash_flow)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-slate-400">Structured quarterly statements unavailable.</p>
            )}

            <div className="mt-4 border-t border-slate-800 pt-3">
              <p className="mb-2 text-xs font-semibold text-slate-300">
                NSE Corporate Filings ({filings?.filings_count ?? 0} live PDFs ·{" "}
                {filings?.corporate_actions_count ?? 0} official corporate actions ·{" "}
                {fundamentals?.annual_rows?.length ?? 0} annual statements · Feed: {filings?.feed_status ?? "—"})
              </p>
              {filings && filings.filings.length > 0 ? (
                <div className="space-y-2 text-xs">
                  {filings.filings.map((f, idx) => (
                    <div
                      key={idx}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-200">{f.title}</p>
                        <p className="text-[11px] text-slate-400">
                          SHA-256: <span className="font-mono">{f.document_hash.slice(0, 14)}…</span> ·{" "}
                          {f.extraction_status} ({f.chunk_count} chunk{f.chunk_count === 1 ? "" : "s"})
                        </p>
                      </div>
                      <a
                        href={f.document_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 rounded bg-slate-800 px-2.5 py-1 text-sky-300 hover:bg-slate-700"
                      >
                        Open PDF <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-slate-400">
                  No matching announcements in the latest NSE RSS window for {run.symbol}.
                </p>
              )}
            </div>
          </div>

          {/* Pillar 4: Validated Claims & Derived Calculations */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <h3 className="mb-3 text-sm font-semibold text-sky-300">
              4. Validated Claims &amp; Derived Calculations ({run.claims.length})
            </h3>
            <div className="space-y-3">
              {run.claims.map((claim) => {
                const badge = VERIFY_BADGE[claim.verification_status];
                const Icon = badge.icon;
                return (
                  <div key={claim.id} className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-sm font-medium text-slate-100">{claim.claim_text}</p>
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {claim.verification_status}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 uppercase text-slate-300">
                        {claim.claim_type}
                      </span>
                      {claim.reporting_period && <span>Period: {claim.reporting_period}</span>}
                      {claim.formula && (
                        <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-sky-300 border border-slate-800">
                          Formula: {claim.formula}
                        </span>
                      )}
                      {claim.evidence_ids.map((eid) => (
                        <button
                          key={eid}
                          type="button"
                          onClick={() => inspectEvidence(eid)}
                          className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-sky-300 hover:bg-sky-500/25"
                        >
                          {eid}
                        </button>
                      ))}
                    </div>

                    {claim.validation_notes && (
                      <p className="mt-1.5 text-[11px] text-slate-400">{claim.validation_notes}</p>
                    )}

                    {claim.citations && claim.citations.length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-slate-800/80 pt-2">
                        {claim.citations.slice(0, 2).map((ct) => (
                          <div key={ct.evidence_code} className="rounded bg-slate-900/90 px-2.5 py-1.5 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
                              <span className="font-medium">
                                [{ct.evidence_code}] {ct.document_title}
                                {ct.page_number ? ` (p.${ct.page_number})` : ""}
                              </span>
                              <a
                                href={ct.document_url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-sky-300 hover:underline"
                              >
                                Source
                              </a>
                            </div>
                            <p className="mt-0.5 line-clamp-2 text-slate-400">&ldquo;{ct.passage}&rdquo;</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

