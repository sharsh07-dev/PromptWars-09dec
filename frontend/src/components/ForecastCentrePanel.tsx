import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, RefreshCw, Target } from "lucide-react";
import { commitForecast, evaluateForecasts, getForecastPerformance, listForecasts } from "../lib/api";
import { formatINR, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export function ForecastCentrePanel() {
  const queryClient = useQueryClient();
  const selectedSymbol = useAppStore((s) => s.selectedSymbol);
  const [symbolInput, setSymbolInput] = useState(selectedSymbol ?? "");

  const forecastsQuery = useQuery({
    queryKey: ["forecasts"],
    queryFn: () => listForecasts(),
  });

  const perfQuery = useQuery({
    queryKey: ["forecast-performance"],
    queryFn: getForecastPerformance,
  });

  const commitMutation = useMutation({
    mutationFn: (sym: string) => commitForecast(sym),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["forecasts"] });
      queryClient.invalidateQueries({ queryKey: ["forecast-performance"] });
    },
  });

  const evaluateMutation = useMutation({
    mutationFn: evaluateForecasts,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["forecasts"] });
      queryClient.invalidateQueries({ queryKey: ["forecast-performance"] });
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const target = (symbolInput || selectedSymbol || "").trim().toUpperCase();
    if (target) {
      commitMutation.mutate(target);
    }
  };

  const perf = perfQuery.data;
  const items = forecastsQuery.data ?? [];

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#111111]">
              <Target className="h-5 w-5 text-[#5D6E1E]" />
              Forecast Centre (Immutable Outperformance Commitments)
            </h2>
            <p className="text-xs text-[#595959]">
              Walk-forward statistical probabilities &amp; empirical return bands vs. NIFTY 50 over 20 trading sessions. Committed forecasts remain immutable.
            </p>
          </div>
          <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
            <label htmlFor="forecast-symbol-input" className="sr-only">
              NSE symbol for 4-week forecast
            </label>
            <input
              id="forecast-symbol-input"
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              placeholder={selectedSymbol || "NSE Symbol (e.g. INFY)"}
              className="w-full min-w-0 sm:w-44 rounded-full border border-[#8E8E8E] bg-[#FFFFFF] px-4 py-2 text-sm font-medium text-[#111111] placeholder-[#595959] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
            />
            <button
              type="submit"
              disabled={commitMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#111111] px-5 py-2 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
            >
              {commitMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Target className="h-4 w-4 text-[#C4EB2B]" aria-hidden="true" />
              )}
              {commitMutation.isPending ? "Calibrating…" : "Commit Forecast"}
            </button>
            <button
              type="button"
              onClick={() => evaluateMutation.mutate()}
              disabled={evaluateMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#8E8E8E]/60 bg-[#FFFFFF] px-4 py-2 text-xs font-bold text-[#111111] hover:bg-[#F8F8F8] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${evaluateMutation.isPending ? "animate-spin" : ""}`} aria-hidden="true" />
              {evaluateMutation.isPending ? "Evaluating…" : "Evaluate Matured"}
            </button>
          </form>
        </div>
        {(commitMutation.isError || evaluateMutation.isError) && (
          <p role="alert" className="mt-2 text-xs font-semibold text-[#B91C1C]">
            {commitMutation.error instanceof Error
              ? commitMutation.error.message
              : evaluateMutation.error instanceof Error
                ? evaluateMutation.error.message
                : "Forecast request failed."}
          </p>
        )}
        {evaluateMutation.data && (
          <p role="status" aria-live="polite" className="mt-2 text-xs font-medium text-[#5D6E1E]">
            Matured forecast evaluation complete: {evaluateMutation.data.evaluated_count} forecast(s) resolved.
          </p>
        )}

        {perf && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[#E5E5E5] pt-4 text-xs sm:grid-cols-5">
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Total Committed</span>
              <p className="text-base font-extrabold text-[#111111] tabular-nums">{perf.total_forecasts}</p>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Pending Evaluation</span>
              <p className="text-base font-extrabold text-[#5D6E1E] tabular-nums">{perf.pending_forecasts}</p>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Resolved Outcomes</span>
              <p className="text-base font-extrabold text-[#111111] tabular-nums">{perf.resolved_forecasts}</p>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Avg Walk-Forward Brier</span>
              <p className="text-base font-extrabold text-[#111111] tabular-nums">
                {perf.avg_walkforward_brier_score !== null ? perf.avg_walkforward_brier_score : "—"}
              </p>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Avg Walk-Forward Hit Rate</span>
              <p className="text-base font-extrabold text-[#5D6E1E] tabular-nums">
                {perf.avg_walkforward_hit_rate !== null
                  ? `${(perf.avg_walkforward_hit_rate * 100).toFixed(1)}%`
                  : "—"}
              </p>
            </div>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div className="rounded-2xl border-2 border-dashed border-[#8E8E8E]/50 bg-[#FFFFFF] p-10 text-center text-sm text-[#595959]">
          No forecasts committed yet. Commit a forecast above or launch a Multi-Agent Debate to auto-commit a calibrated 4-week forecast.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((f) => {
            const pct = f.probability_outperform !== null ? f.probability_outperform * 100 : null;
            return (
              <div key={f.forecast_id} className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-extrabold text-[#111111]">{f.symbol}</span>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          f.direction === "OUTPERFORM"
                            ? "bg-[#C4EB2B] text-[#111111] border border-[#849C28]"
                            : f.direction === "UNDERPERFORM"
                              ? "border border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                              : "bg-[#FEF3C7] text-[#92400E]"
                        }`}
                      >
                        {f.direction}
                      </span>
                      <span className="rounded-full bg-[#E5E5E5] px-2.5 py-0.5 font-semibold text-[#111111]">
                        vs {f.benchmark} · {f.horizon_label}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm font-bold text-[#111111]">{f.headline}</p>
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="text-2xl font-extrabold text-[#111111]">
                      {pct !== null ? `${pct.toFixed(1)}%` : "ABSTAINED"}
                    </p>
                    <p className="text-[11px] font-medium text-[#595959]">Eval: {f.evaluation_date}</p>
                  </div>
                </div>

                {/* Active Electric Lime progress bar on Light Ash Gray track */}
                {pct !== null && (
                  <div
                    role="progressbar"
                    aria-valuenow={Math.round(pct)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${f.symbol} calibrated ${f.direction} probability ${pct.toFixed(1)}% vs ${f.benchmark}`}
                    className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5E5E5]"
                  >
                    <div
                      className={pct >= 50 ? "h-full rounded-full bg-[#C4EB2B]" : "h-full rounded-full bg-[#111111]"}
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>
                )}

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-medium text-[#595959]">
                  <span>Committed: {formatTimestamp(f.created_at)}</span>
                  <span>Base Price: {formatINR(f.base_stock_close)}</span>
                  <span>
                    {f.benchmark}: {formatNumber(f.base_benchmark_close)}
                  </span>
                  <span>Model: {f.model_version}</span>
                  <span className="inline-flex items-center gap-1 font-bold text-[#5D6E1E]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Status: {f.outcome_status}
                  </span>
                </div>

                {f.walkforward_metrics && (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3 text-[11px] text-[#111111]">
                    <strong>Out-of-Sample Walk-Forward Calibration</strong> (n={f.walkforward_metrics.sample_count}):
                    Brier={f.walkforward_metrics.brier_score} (baseline {f.walkforward_metrics.baseline_brier_score}) ·
                    LogLoss={f.walkforward_metrics.log_loss_value} · Hit Rate=
                    {(f.walkforward_metrics.hit_rate * 100).toFixed(1)}%
                  </div>
                )}

                {f.target_range && (
                  <div className="rounded-xl border border-[#849C28]/45 bg-[#C4EB2B]/20 p-3 text-[11px] text-[#111111]">
                    <strong>20D Empirical Target Band (p25–p75 IQR):</strong> Return{" "}
                    <span className="font-bold">
                      {f.target_range.expected_return_low_pct >= 0 ? "+" : ""}
                      {f.target_range.expected_return_low_pct}% to{" "}
                      {f.target_range.expected_return_high_pct >= 0 ? "+" : ""}
                      {f.target_range.expected_return_high_pct}%
                    </span>{" "}
                    (mid {f.target_range.expected_return_mid_pct >= 0 ? "+" : ""}
                    {f.target_range.expected_return_mid_pct}%) · Indicative Price Range{" "}
                    <span className="font-bold">
                      {formatINR(f.target_range.target_price_low)} – {formatINR(f.target_range.target_price_high)}
                    </span>{" "}
                    (median {formatINR(f.target_range.target_price_mid)})
                  </div>
                )}

                {f.citations && f.citations.length > 0 && (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3 text-[11px] text-[#595959]">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[#111111]">
                      <span className="font-bold">
                        [{f.citations[0].evidence_code}] {f.citations[0].document_title}
                      </span>
                      <a
                        href={f.citations[0].document_url}
                        target="_blank"
                        rel="noreferrer"
                        className="font-bold text-[#5D6E1E] hover:underline"
                      >
                        Source URL
                      </a>
                    </div>
                    <p className="mt-1">&ldquo;{f.citations[0].passage}&rdquo;</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
