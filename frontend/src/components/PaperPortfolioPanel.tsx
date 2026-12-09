import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  Loader2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import { getPortfolio, proposePortfolioAllocation, resetPortfolio } from "../lib/api";
import { formatINR, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import type { AllocationResponse } from "../types/portfolio";

export function PaperPortfolioPanel() {
  const queryClient = useQueryClient();
  const { selectedSymbol, activeRunId } = useAppStore();
  const [symbol, setSymbol] = useState(selectedSymbol ?? "");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [sizingMode, setSizingMode] = useState<"pct" | "qty">("pct");
  const [allocPct, setAllocPct] = useState("8");
  const [qtyInput, setQtyInput] = useState("5");
  const [lastOrder, setLastOrder] = useState<AllocationResponse | null>(null);

  const portfolioQuery = useQuery({
    queryKey: ["portfolio"],
    queryFn: getPortfolio,
  });

  const allocateMutation = useMutation({
    mutationFn: proposePortfolioAllocation,
    onSuccess: (res) => {
      setLastOrder(res);
      queryClient.setQueryData(["portfolio"], res.portfolio);
    },
  });

  const resetMutation = useMutation({
    mutationFn: resetPortfolio,
    onSuccess: (p) => {
      setLastOrder(null);
      queryClient.setQueryData(["portfolio"], p);
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const sym = (symbol || selectedSymbol || "").trim().toUpperCase();
    if (!sym) return;
    if (sizingMode === "pct") {
      const pct = Number(allocPct);
      if (!Number.isFinite(pct) || pct <= 0) return;
      allocateMutation.mutate({ symbol: sym, side, allocation_pct: pct, run_id: activeRunId });
    } else {
      const qty = Math.floor(Number(qtyInput));
      if (!Number.isFinite(qty) || qty <= 0) return;
      allocateMutation.mutate({ symbol: sym, side, quantity: qty, run_id: activeRunId });
    }
  };

  const p = portfolioQuery.data;

  return (
    <div className="space-y-6">
      {/* Guardrails + Header */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
              <Wallet className="h-5 w-5 text-sky-400" />
              Risk-Managed Paper Portfolio
            </h2>
            <p className="text-xs text-slate-400">
              Virtual simulation only (₹1,00,000 initial capital). All orders pass an independent deterministic Risk Engine—AI agents can never bypass hard portfolio limits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => resetMutation.mutate()}
            disabled={resetMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs font-medium text-slate-300 hover:border-slate-600 hover:text-slate-100"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Paper Account
          </button>
        </div>

        {p && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
            <div>
              <span className="text-slate-400">Total Equity</span>
              <p className="mt-0.5 text-base font-bold text-slate-100 tabular-nums">
                {formatINR(p.total_equity)}
              </p>
            </div>
            <div>
              <span className="text-slate-400">Virtual Cash ({p.cash_pct}%)</span>
              <p className="mt-0.5 text-base font-semibold text-emerald-300 tabular-nums">
                {formatINR(p.cash_balance)}
              </p>
              <span className="text-[10px] text-slate-500">Min reserve: {p.risk_rules.min_cash_reserve_pct}%</span>
            </div>
            <div>
              <span className="text-slate-400">Exposure</span>
              <p className="mt-0.5 text-base font-semibold text-sky-300 tabular-nums">{p.exposure_pct}%</p>
              <span className="text-[10px] text-slate-500">Max: {p.risk_rules.max_portfolio_exposure_pct}%</span>
            </div>
            <div>
              <span className="text-slate-400">Total P&amp;L</span>
              <p
                className={`mt-0.5 text-base font-semibold tabular-nums ${
                  p.total_pnl >= 0 ? "text-emerald-300" : "text-rose-300"
                }`}
              >
                {p.total_pnl >= 0 ? "+" : ""}
                {formatINR(p.total_pnl)} ({p.total_pnl_pct >= 0 ? "+" : ""}
                {formatNumber(p.total_pnl_pct)}%)
              </p>
            </div>
            <div>
              <span className="text-slate-400">Drawdown</span>
              <p
                className={`mt-0.5 text-base font-semibold tabular-nums ${
                  p.drawdown_pct >= p.risk_rules.drawdown_review_threshold_pct
                    ? "text-rose-300"
                    : "text-slate-200"
                }`}
              >
                {formatNumber(p.drawdown_pct)}%
              </p>
              <span className="text-[10px] text-slate-500">
                Guard: &lt;{p.risk_rules.drawdown_review_threshold_pct}%
              </span>
            </div>
            <div>
              <span className="text-slate-400">{p.benchmark} Benchmark</span>
              <p className="mt-0.5 text-base font-semibold text-slate-200 tabular-nums">
                {p.benchmark_return_pct !== null
                  ? `${p.benchmark_return_pct >= 0 ? "+" : ""}${formatNumber(p.benchmark_return_pct)}%`
                  : "—"}
              </p>
              <span className="text-[10px] text-slate-500">
                Level: {formatNumber(p.benchmark_current_level)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Allocation Proposal Form + Risk Gate Result */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-sky-300">
            <ShieldCheck className="h-4 w-4" />
            Propose Virtual Allocation
          </h3>

          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-slate-400">NSE Symbol</label>
                <input
                  type="text"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  placeholder={selectedSymbol || "e.g. INFY"}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-400">Order Side</label>
                <div className="grid grid-cols-2 gap-1 rounded-lg border border-slate-700 bg-slate-950 p-1">
                  {(["BUY", "SELL"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setSide(s)}
                      className={`rounded-md py-1.5 font-semibold transition ${
                        side === s
                          ? s === "BUY"
                            ? "bg-emerald-500 text-slate-950"
                            : "bg-rose-500 text-slate-950"
                          : "text-slate-400"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block text-slate-400">Sizing Mode</label>
                <select
                  value={sizingMode}
                  onChange={(e) => setSizingMode(e.target.value as "pct" | "qty")}
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                >
                  <option value="pct">Target Allocation (%)</option>
                  <option value="qty">Exact Share Quantity</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-slate-400">
                  {sizingMode === "pct" ? "Allocation % (max 10%)" : "Quantity (shares)"}
                </label>
                {sizingMode === "pct" ? (
                  <input
                    type="number"
                    step="0.5"
                    min="0.5"
                    max="100"
                    value={allocPct}
                    onChange={(e) => setAllocPct(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                ) : (
                  <input
                    type="number"
                    step="1"
                    min="1"
                    value={qtyInput}
                    onChange={(e) => setQtyInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
                  />
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={allocateMutation.isPending}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-sky-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
            >
              {allocateMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Validate Through Risk Engine &amp; Execute Paper Order
            </button>

            {allocateMutation.isError && (
              <p className="text-rose-300">
                {allocateMutation.error instanceof Error
                  ? allocateMutation.error.message
                  : "Order evaluation failed"}
              </p>
            )}
          </form>

          {p && (
            <div className="border-t border-slate-800 pt-3 text-[11px] text-slate-400">
              Active Hard Limits: Single-stock &le; {p.risk_rules.max_single_stock_pct}% · Sector &le;{" "}
              {p.risk_rules.max_sector_pct}% · Min Cash &ge; {p.risk_rules.min_cash_reserve_pct}% · Max Exposure &le;{" "}
              {p.risk_rules.max_portfolio_exposure_pct}% · Drawdown &lt; {p.risk_rules.drawdown_review_threshold_pct}%
            </div>
          )}
        </div>

        {/* Latest Risk Engine Evaluation */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <ShieldAlert className="h-4 w-4 text-sky-400" />
            Risk Engine Decision Audit
          </h3>

          {!lastOrder ? (
            <p className="text-xs text-slate-400">
              Submit a virtual allocation on the left (try 8% to see an approval, or 15% to see the deterministic Risk Engine reject an over-concentrated order).
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div
                className={`rounded-lg border p-3 ${
                  lastOrder.validation.approved
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-200"
                }`}
              >
                <div className="flex items-center justify-between font-semibold">
                  <span>
                    {lastOrder.validation.decision}: {lastOrder.validation.side}{" "}
                    {lastOrder.validation.quantity} {lastOrder.validation.symbol} @{" "}
                    {formatINR(lastOrder.validation.execution_price)}
                  </span>
                  <span>{formatINR(lastOrder.validation.order_value)}</span>
                </div>
                {lastOrder.validation.rejection_reasons.length > 0 && (
                  <p className="mt-1 text-[11px]">
                    {lastOrder.validation.rejection_reasons.join(" ")}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                {lastOrder.validation.checks.map((chk, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded border border-slate-800 bg-slate-950/70 px-3 py-2"
                  >
                    <div className="flex items-center gap-2">
                      {chk.passed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-rose-400" />
                      )}
                      <span className="font-medium text-slate-200">{chk.rule}</span>
                    </div>
                    <span className="text-slate-400 tabular-nums">
                      {chk.observed} <span className="text-slate-600">(limit {chk.limit})</span>
                    </span>
                  </div>
                ))}
              </div>

              {lastOrder.quote_citation && (
                <div className="rounded border border-slate-800 bg-slate-950/70 p-2.5 text-[11px] text-slate-400">
                  <span className="font-semibold text-slate-300">
                    {lastOrder.quote_citation.document_title} ({lastOrder.quote_citation.publisher}):
                  </span>{" "}
                  {lastOrder.quote_citation.passage}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Holdings + Sector Exposure */}
      {p && (
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 lg:col-span-2">
            <h3 className="mb-3 text-sm font-semibold text-slate-200">
              Virtual Holdings ({p.positions.length})
            </h3>
            {p.positions.length === 0 ? (
              <p className="text-xs text-slate-400">No open virtual positions yet. 100% cash.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="py-2 pr-3">Symbol</th>
                      <th className="py-2 pr-3">Sector</th>
                      <th className="py-2 pr-3 text-right">Qty</th>
                      <th className="py-2 pr-3 text-right">Avg Cost</th>
                      <th className="py-2 pr-3 text-right">Last Price</th>
                      <th className="py-2 pr-3 text-right">Value</th>
                      <th className="py-2 pr-3 text-right">Weight</th>
                      <th className="py-2 text-right">Unrealized P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70 tabular-nums">
                    {p.positions.map((pos) => (
                      <tr key={pos.id}>
                        <td className="py-2 pr-3 font-semibold text-slate-100">{pos.symbol}</td>
                        <td className="py-2 pr-3 text-slate-400">{pos.sector}</td>
                        <td className="py-2 pr-3 text-right text-slate-200">{pos.quantity}</td>
                        <td className="py-2 pr-3 text-right text-slate-300">{formatINR(pos.avg_cost)}</td>
                        <td className="py-2 pr-3 text-right text-slate-200">{formatINR(pos.last_price)}</td>
                        <td className="py-2 pr-3 text-right text-slate-100">{formatINR(pos.market_value)}</td>
                        <td className="py-2 pr-3 text-right text-sky-300">{pos.allocation_pct}%</td>
                        <td
                          className={`py-2 text-right font-semibold ${
                            pos.unrealized_pnl >= 0 ? "text-emerald-300" : "text-rose-300"
                          }`}
                        >
                          {pos.unrealized_pnl >= 0 ? "+" : ""}
                          {formatINR(pos.unrealized_pnl)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
            <h3 className="mb-3 text-sm font-semibold text-slate-200">
              Sector Exposure (25% Limit)
            </h3>
            {p.sector_exposure.length === 0 ? (
              <p className="text-xs text-slate-400">No sector exposure yet.</p>
            ) : (
              <div className="space-y-3 text-xs">
                {p.sector_exposure.map((sec) => {
                  const ratio = Math.min(100, (sec.allocation_pct / sec.limit_pct) * 100);
                  return (
                    <div key={sec.sector} className="space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-200">{sec.sector}</span>
                        <span className="tabular-nums text-slate-300">
                          {sec.allocation_pct}% / {sec.limit_pct}%
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={sec.allocation_pct > sec.limit_pct ? "h-full bg-rose-500" : "h-full bg-sky-500"}
                          style={{ width: `${ratio}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Transaction History (Approved & Rejected) */}
      {p && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
          <h3 className="mb-3 text-sm font-semibold text-slate-200">
            Paper Transaction History ({p.transactions.length})
          </h3>
          {p.transactions.length === 0 ? (
            <p className="text-xs text-slate-400">No paper transactions recorded yet.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {p.transactions.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                          t.status === "APPROVED"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {t.status}
                      </span>
                      <span className="font-semibold text-slate-100">
                        {t.side} {t.quantity} {t.symbol}
                      </span>
                      <span className="text-slate-400">
                        @ {formatINR(t.execution_price)} ({formatINR(t.order_value)})
                      </span>
                    </div>
                    {t.rejection_reason && (
                      <p className="text-[11px] text-rose-300">{t.rejection_reason}</p>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-500">{formatTimestamp(t.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

