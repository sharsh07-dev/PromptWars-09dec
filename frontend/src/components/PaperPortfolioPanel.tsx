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
import { getPortfolio, proposePortfolioAllocation, resetPortfolio, stressTestPortfolio } from "../lib/api";
import { formatINR, formatNumber, formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import type { AllocationResponse, PortfolioStressResult } from "../types/portfolio";

export function PaperPortfolioPanel() {
  const queryClient = useQueryClient();
  const { selectedSymbol, activeRunId } = useAppStore();
  const [symbol, setSymbol] = useState(selectedSymbol ?? "");
  const [side, setSide] = useState<"BUY" | "SELL">("BUY");
  const [sizingMode, setSizingMode] = useState<"pct" | "qty">("pct");
  const [allocPct, setAllocPct] = useState("8");
  const [qtyInput, setQtyInput] = useState("5");
  const [lastOrder, setLastOrder] = useState<AllocationResponse | null>(null);
  const [stressResult, setStressResult] = useState<PortfolioStressResult | null>(null);

  const stressMutation = useMutation({
    mutationFn: stressTestPortfolio,
    onSuccess: (res) => setStressResult(res),
  });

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
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#111111]">
              <Wallet className="h-5 w-5 text-[#5D6E1E]" />
              Risk-Managed Paper Portfolio
            </h2>
            <p className="text-xs text-[#595959]">
              Simulated ₹1,00,000 capital governed by hard position, sector, liquidity, and drawdown limits.
            </p>
          </div>
          <button
            type="button"
            onClick={() => resetMutation.mutate()}
            disabled={resetMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-full border border-[#8E8E8E]/60 bg-[#FFFFFF] px-4 py-1.5 text-xs font-bold text-[#111111] transition hover:border-[#111111] hover:bg-[#E5E5E5]"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Paper Account
          </button>
        </div>

        {p && (
          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-[#E5E5E5] pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Total Equity</span>
              <p className="mt-0.5 text-base font-extrabold text-[#111111] tabular-nums">
                {formatINR(p.total_equity)}
              </p>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Virtual Cash ({p.cash_pct}%)</span>
              <p className="mt-0.5 text-base font-extrabold text-[#5D6E1E] tabular-nums">
                {formatINR(p.cash_balance)}
              </p>
              <span className="text-[10px] text-[#595959]">Min reserve: {p.risk_rules.min_cash_reserve_pct}%</span>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Exposure</span>
              <p className="mt-0.5 text-base font-extrabold text-[#111111] tabular-nums">{p.exposure_pct}%</p>
              <span className="text-[10px] text-[#595959]">Max: {p.risk_rules.max_portfolio_exposure_pct}%</span>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Total P&amp;L</span>
              <p
                className={`mt-0.5 text-base font-extrabold tabular-nums ${
                  p.total_pnl >= 0 ? "text-[#5D6E1E]" : "text-[#B91C1C]"
                }`}
              >
                {p.total_pnl >= 0 ? "+" : ""}
                {formatINR(p.total_pnl)} ({p.total_pnl_pct >= 0 ? "+" : ""}
                {formatNumber(p.total_pnl_pct)}%)
              </p>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">Drawdown</span>
              <p
                className={`mt-0.5 text-base font-extrabold tabular-nums ${
                  p.drawdown_pct >= p.risk_rules.drawdown_review_threshold_pct
                    ? "text-[#B91C1C]"
                    : "text-[#111111]"
                }`}
              >
                {formatNumber(p.drawdown_pct)}%
              </p>
              <span className="text-[10px] text-[#595959]">
                Guard: &lt;{p.risk_rules.drawdown_review_threshold_pct}%
              </span>
            </div>
            <div className="rounded-xl bg-[#F8F8F8] p-3 border border-[#E5E5E5]">
              <span className="text-[#595959]">{p.benchmark} Benchmark</span>
              <p className="mt-0.5 text-base font-extrabold text-[#111111] tabular-nums">
                {p.benchmark_return_pct !== null
                  ? `${p.benchmark_return_pct >= 0 ? "+" : ""}${formatNumber(p.benchmark_return_pct)}%`
                  : "—"}
              </p>
              <span className="text-[10px] text-[#595959]">
                Level: {formatNumber(p.benchmark_current_level)}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Allocation Proposal Form + Risk Gate Result */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-4">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
            <ShieldCheck className="h-4 w-4 text-[#5D6E1E]" />
            Propose Virtual Allocation
          </h3>

          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="portfolio-symbol-input" className="mb-1 block font-bold text-[#595959]">NSE Symbol</label>
                <input
                  id="portfolio-symbol-input"
                  type="text"
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value.toUpperCase())}
                  placeholder={selectedSymbol || "e.g. INFY"}
                  className="w-full rounded-xl border border-[#8E8E8E] bg-[#FFFFFF] px-3.5 py-2 text-sm font-semibold text-[#111111] placeholder-[#595959] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
                />
              </div>
              <div>
                <label className="mb-1 block font-bold text-[#595959]">Order Side</label>
                <div className="grid grid-cols-2 gap-1 rounded-full border border-[#E5E5E5] bg-[#F8F8F8] p-1">
                  {(["BUY", "SELL"] as const).map((s) => (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={side === s}
                      onClick={() => setSide(s)}
                      className={`rounded-full py-1.5 font-extrabold transition ${
                        side === s
                          ? s === "BUY"
                            ? "bg-[#C4EB2B] text-[#111111]"
                            : "bg-[#111111] text-[#FFFFFF]"
                          : "text-[#595959]"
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
                <label htmlFor="portfolio-sizing-mode" className="mb-1 block font-bold text-[#595959]">Sizing Mode</label>
                <select
                  id="portfolio-sizing-mode"
                  value={sizingMode}
                  onChange={(e) => setSizingMode(e.target.value as "pct" | "qty")}
                  className="w-full rounded-xl border border-[#8E8E8E] bg-[#FFFFFF] px-3 py-2 text-sm font-semibold text-[#111111] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
                >
                  <option value="pct">Target Allocation (%)</option>
                  <option value="qty">Exact Share Quantity</option>
                </select>
              </div>
              <div>
                <label htmlFor="portfolio-sizing-value" className="mb-1 block font-bold text-[#595959]">
                  {sizingMode === "pct" ? "Allocation % (max 10%)" : "Quantity (shares)"}
                </label>
                {sizingMode === "pct" ? (
                  <input
                    id="portfolio-sizing-value"
                    type="number"
                    step="0.5"
                    min="0.5"
                    max="100"
                    value={allocPct}
                    onChange={(e) => setAllocPct(e.target.value)}
                    className="w-full rounded-xl border border-[#8E8E8E] bg-[#FFFFFF] px-3 py-2 text-sm font-semibold text-[#111111] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
                  />
                ) : (
                  <input
                    id="portfolio-sizing-value"
                    type="number"
                    step="1"
                    min="1"
                    value={qtyInput}
                    onChange={(e) => setQtyInput(e.target.value)}
                    className="w-full rounded-xl border border-[#8E8E8E] bg-[#FFFFFF] px-3 py-2 text-sm font-semibold text-[#111111] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
                  />
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={allocateMutation.isPending}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#111111] px-5 py-2.5 text-xs font-bold text-[#FFFFFF] transition hover:bg-[#5D6E1E] disabled:opacity-60"
            >
              {allocateMutation.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Validate Through Risk Engine &amp; Execute Paper Order
            </button>

            {allocateMutation.isError && (
              <p role="alert" className="font-semibold text-[#B91C1C]">
                {allocateMutation.error instanceof Error
                  ? allocateMutation.error.message
                  : "Order evaluation failed"}
              </p>
            )}
          </form>

          {p && (
            <div className="border-t border-[#E5E5E5] pt-3 text-[11px] font-medium text-[#595959]">
              Active Hard Limits: Single-stock &le; {p.risk_rules.max_single_stock_pct}% · Sector &le;{" "}
              {p.risk_rules.max_sector_pct}% · Min Cash &ge; {p.risk_rules.min_cash_reserve_pct}% · Max Exposure &le;{" "}
              {p.risk_rules.max_portfolio_exposure_pct}% · Drawdown &lt; {p.risk_rules.drawdown_review_threshold_pct}%
            </div>
          )}
        </div>

        {/* Latest Risk Engine Evaluation */}
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-3">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
            <ShieldAlert className="h-4 w-4 text-[#5D6E1E]" />
            Risk Engine Decision Audit
          </h3>

          {!lastOrder ? (
            <p className="rounded-xl border border-dashed border-[#8E8E8E]/50 bg-[#F8F8F8] p-4 text-xs text-[#595959]">
              Submit a simulated order on the left (e.g., 8% to preview approval, or 15% to verify single-stock risk rejection).
            </p>
          ) : (
            <div className="space-y-3 text-xs">
              <div
                role={lastOrder.validation.approved ? "status" : "alert"}
                className={`rounded-xl border p-3.5 ${
                  lastOrder.validation.approved
                    ? "border-[#849C28] bg-[#C4EB2B]/25 text-[#111111]"
                    : "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                }`}
              >
                <div className="flex items-center justify-between font-extrabold">
                  <span>
                    {lastOrder.validation.decision}: {lastOrder.validation.side}{" "}
                    {lastOrder.validation.quantity} {lastOrder.validation.symbol} @{" "}
                    {formatINR(lastOrder.validation.execution_price)}
                  </span>
                  <span>{formatINR(lastOrder.validation.order_value)}</span>
                </div>
                {lastOrder.validation.rejection_reasons.length > 0 && (
                  <p className="mt-1 text-[11px] font-semibold">
                    {lastOrder.validation.rejection_reasons.join(" ")}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                {lastOrder.validation.checks.map((chk, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] px-3 py-2"
                  >
                    <div className="flex items-center gap-2">
                      {chk.passed ? (
                        <CheckCircle2 className="h-4 w-4 text-[#5D6E1E]" />
                      ) : (
                        <XCircle className="h-4 w-4 text-[#B91C1C]" />
                      )}
                      <span className="font-bold text-[#111111]">{chk.rule}</span>
                    </div>
                    <span className="font-semibold text-[#111111] tabular-nums">
                      {chk.observed} <span className="text-[#595959]">(limit {chk.limit})</span>
                    </span>
                  </div>
                ))}
              </div>

              {lastOrder.quote_citation && (
                <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3 text-[11px] text-[#595959]">
                  <span className="font-bold text-[#111111]">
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
          <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs lg:col-span-2">
            <h3 className="mb-3 text-sm font-extrabold text-[#111111]">
              Virtual Holdings ({p.positions.length})
            </h3>
            {p.positions.length === 0 ? (
              <p className="text-xs text-[#595959]">No open virtual positions yet. 100% cash.</p>
            ) : (
              <div
                tabIndex={0}
                role="region"
                aria-label="Virtual portfolio holdings table"
                className="overflow-x-auto rounded-xl border border-[#E5E5E5] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
              >
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">Virtual portfolio holdings and unrealized profit and loss</caption>
                  <thead className="bg-[#E5E5E5]/60 font-bold text-[#111111]">
                    <tr>
                      <th scope="col" className="py-2.5 px-3">Symbol</th>
                      <th scope="col" className="py-2.5 px-3">Sector</th>
                      <th scope="col" className="py-2.5 px-3 text-right">Qty</th>
                      <th scope="col" className="py-2.5 px-3 text-right">Avg Cost</th>
                      <th scope="col" className="py-2.5 px-3 text-right">Last Price</th>
                      <th scope="col" className="py-2.5 px-3 text-right">Value</th>
                      <th scope="col" className="py-2.5 px-3 text-right">Weight</th>
                      <th scope="col" className="py-2.5 px-3 text-right">Unrealized P&amp;L</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E5E5] tabular-nums bg-[#FFFFFF]">
                    {p.positions.map((pos) => (
                      <tr key={pos.id} className="hover:bg-[#F8F8F8]">
                        <td className="py-2 px-3 font-extrabold text-[#111111]">{pos.symbol}</td>
                        <td className="py-2 px-3 text-[#595959]">{pos.sector}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">{pos.quantity}</td>
                        <td className="py-2 px-3 text-right text-[#595959]">{formatINR(pos.avg_cost)}</td>
                        <td className="py-2 px-3 text-right text-[#111111]">{formatINR(pos.last_price)}</td>
                        <td className="py-2 px-3 text-right font-bold text-[#111111]">{formatINR(pos.market_value)}</td>
                        <td className="py-2 px-3 text-right font-bold text-[#5D6E1E]">{pos.allocation_pct}%</td>
                        <td
                          className={`py-2 px-3 text-right font-extrabold ${
                            pos.unrealized_pnl >= 0 ? "text-[#5D6E1E]" : "text-[#B91C1C]"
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

          <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
            <h3 className="mb-3 text-sm font-extrabold text-[#111111]">
              Sector Exposure (25% Limit)
            </h3>
            {p.sector_exposure.length === 0 ? (
              <p className="text-xs text-[#595959]">No sector exposure yet.</p>
            ) : (
              <div className="space-y-3 text-xs">
                {p.sector_exposure.map((sec) => {
                  const ratio = Math.min(100, (sec.allocation_pct / sec.limit_pct) * 100);
                  return (
                    <div key={sec.sector} className="space-y-1">
                      <div className="flex justify-between">
                        <span className="font-bold text-[#111111]">{sec.sector}</span>
                        <span className="tabular-nums font-semibold text-[#595959]">
                          {sec.allocation_pct}% / {sec.limit_pct}%
                        </span>
                      </div>
                      <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#E5E5E5]">
                        <div
                          className={sec.allocation_pct > sec.limit_pct ? "h-full bg-[#B91C1C]" : "h-full bg-[#C4EB2B]"}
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

      {/* Market Stress-Test Simulator */}
      {p && (
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-[#111111]">
                Portfolio Market Decline Stress-Test Simulator
              </h3>
              <p className="text-[#595959]">
                Simulate broad market declines against current virtual holdings without modifying capital.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {[5, 10, 20].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  disabled={stressMutation.isPending}
                  onClick={() => stressMutation.mutate({ market_drop_pct: pct })}
                  className="rounded-full bg-[#111111] px-4 py-1.5 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E] disabled:opacity-50"
                >
                  Simulate -{pct}% Crash
                </button>
              ))}
            </div>
          </div>
          {stressResult && (
            <div
              className={`rounded-xl border p-3.5 ${
                stressResult.drawdown_guard_triggered
                  ? "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
                  : "border-[#849C28] bg-[#C4EB2B]/25 text-[#111111]"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold">
                <span>{stressResult.scenario}</span>
                <span>
                  Stressed Equity: {formatINR(stressResult.stressed_equity)} ({formatINR(stressResult.equity_change)}) ·
                  Drawdown: {stressResult.stressed_drawdown_pct}%
                </span>
              </div>
              <p className="mt-1 font-medium">{stressResult.stress_gate_message}</p>
            </div>
          )}
        </div>
      )}

      {/* Transaction History (Approved & Rejected) */}
      {p && (
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
          <h3 className="mb-3 text-sm font-extrabold text-[#111111]">
            Paper Transaction History ({p.transactions.length})
          </h3>
          {p.transactions.length === 0 ? (
            <p className="text-xs text-[#595959]">No paper transactions recorded yet.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {p.transactions.map((t) => (
                <div
                  key={t.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                          t.status === "APPROVED"
                            ? "bg-[#C4EB2B] text-[#111111]"
                            : "bg-[#FEE2E2] text-[#B91C1C]"
                        }`}
                      >
                        {t.status}
                      </span>
                      <span className="font-extrabold text-[#111111]">
                        {t.side} {t.quantity} {t.symbol}
                      </span>
                      <span className="text-[#595959]">
                        @ {formatINR(t.execution_price)} ({formatINR(t.order_value)})
                      </span>
                    </div>
                    {t.rejection_reason && (
                      <p className="text-[11px] font-semibold text-[#B91C1C]">{t.rejection_reason}</p>
                    )}
                  </div>
                  <span className="text-[11px] text-[#595959]">{formatTimestamp(t.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
