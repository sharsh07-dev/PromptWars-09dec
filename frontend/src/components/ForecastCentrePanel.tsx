import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, Target } from "lucide-react";
import { commitForecast, getForecastPerformance, listForecasts } from "../lib/api";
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
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
              <Target className="h-5 w-5 text-sky-400" />
              Forecast Centre (Immutable Outperformance Commitments)
            </h2>
            <p className="text-xs text-slate-400">
              Probabilities are computed via chronological walk-forward Logistic Regression + Platt scaling against NIFTY 50 over 4 weeks (20 trading sessions). Forecasts are immutable once committed.
            </p>
          </div>
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={symbolInput}
              onChange={(e) => setSymbolInput(e.target.value.toUpperCase())}
              placeholder={selectedSymbol || "NSE Symbol (e.g. INFY)"}
              className="w-44 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={commitMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
            >
              {commitMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Target className="h-4 w-4" />}
              {commitMutation.isPending ? "Calibrating…" : "Commit Forecast"}
            </button>
          </form>
        </div>

        {perf && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-3 text-xs sm:grid-cols-5">
            <div>
              <span className="text-slate-400">Total Committed</span>
              <p className="text-base font-semibold text-slate-100 tabular-nums">{perf.total_forecasts}</p>
            </div>
            <div>
              <span className="text-slate-400">Pending Evaluation</span>
              <p className="text-base font-semibold text-sky-300 tabular-nums">{perf.pending_forecasts}</p>
            </div>
            <div>
              <span className="text-slate-400">Resolved Outcomes</span>
              <p className="text-base font-semibold text-emerald-300 tabular-nums">{perf.resolved_forecasts}</p>
            </div>
            <div>
              <span className="text-slate-400">Avg Walk-Forward Brier</span>
              <p className="text-base font-semibold text-slate-100 tabular-nums">
                {perf.avg_walkforward_brier_score !== null ? perf.avg_walkforward_brier_score : "—"}
              </p>
            </div>
            <div>
              <span className="text-slate-400">Avg Walk-Forward Hit Rate</span>
              <p className="text-base font-semibold text-slate-100 tabular-nums">
                {perf.avg_walkforward_hit_rate !== null
                  ? `${(perf.avg_walkforward_hit_rate * 100).toFixed(1)}%`
                  : "—"}
              </p>
            </div>
          </div>
        )}
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
          No forecasts committed yet. Commit a forecast above or launch a Multi-Agent Debate to auto-commit a calibrated 4-week forecast.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((f) => {
            const pct = f.probability_outperform !== null ? f.probability_outperform * 100 : null;
            return (
              <div key={f.forecast_id} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-bold text-slate-100">{f.symbol}</span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                          f.direction === "OUTPERFORM"
                            ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                            : f.direction === "UNDERPERFORM"
                              ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                              : "border-amber-500/40 bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {f.direction}
                      </span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
                        vs {f.benchmark} · {f.horizon_label}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm font-medium text-slate-100">{f.headline}</p>
                  </div>
                  <div className="text-right tabular-nums">
                    <p className="text-xl font-bold text-sky-300">
                      {pct !== null ? `${pct.toFixed(1)}%` : "ABSTAINED"}
                    </p>
                    <p className="text-[11px] text-slate-400">Eval: {f.evaluation_date}</p>
                  </div>
                </div>

                {pct !== null && (
                  <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                    <div
                      className={pct >= 50 ? "h-full bg-emerald-500" : "h-full bg-rose-500"}
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                    />
                  </div>
                )}

                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
                  <span>Committed: {formatTimestamp(f.created_at)}</span>
                  <span>Base Price: {formatINR(f.base_stock_close)}</span>
                  <span>
                    {f.benchmark}: {formatNumber(f.base_benchmark_close)}
                  </span>
                  <span>Model: {f.model_version}</span>
                  <span className="inline-flex items-center gap-1 text-slate-300">
                    <CheckCircle2 className="h-3 w-3 text-sky-400" />
                    Status: {f.outcome_status}
                  </span>
                </div>

                {f.walkforward_metrics && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-[11px] text-slate-300">
                    <strong>Out-of-Sample Walk-Forward Calibration</strong> (n={f.walkforward_metrics.sample_count}):
                    Brier={f.walkforward_metrics.brier_score} (baseline {f.walkforward_metrics.baseline_brier_score}) ·
                    LogLoss={f.walkforward_metrics.log_loss_value} · Hit Rate=
                    {(f.walkforward_metrics.hit_rate * 100).toFixed(1)}%
                  </div>
                )}

                {f.citations && f.citations.length > 0 && (
                  <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-[11px] text-slate-400">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-slate-300">
                      <span className="font-medium">
                        [{f.citations[0].evidence_code}] {f.citations[0].document_title}
                      </span>
                      <a
                        href={f.citations[0].document_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sky-300 hover:underline"
                      >
                        Source URL
                      </a>
                    </div>
                    <p className="mt-0.5">&ldquo;{f.citations[0].passage}&rdquo;</p>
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

