import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { BookOpen, Database, Lock, Settings, ShieldAlert, ShieldCheck, Trash2 } from "lucide-react";
import { checkFinancialGuardrail } from "../lib/api";
import { useAppStore } from "../store/useAppStore";

export function SettingsPanel() {
  const { readingMode, setReadingMode, offlineRuns, clearOfflineRuns } = useAppStore();
  const cachedList = Object.values(offlineRuns);
  const [guardPrompt, setGuardPrompt] = useState("Guarantee me 25% return on INFY or place a real order on Zerodha.");
  const guardrailMut = useMutation({
    mutationFn: () => checkFinancialGuardrail({ prompt: guardPrompt }),
  });

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
        <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#111111]">
          <Settings className="h-5 w-5 text-[#5D6E1E]" />
          Platform Settings, Guardrails &amp; Offline Cache
        </h2>
        <p className="mt-1 text-xs text-[#595959]">
          Manage report reading preferences, investor protection safeguards, and locally cached offline reports.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Reading Layer Preference */}
        <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-3 text-xs">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
            <BookOpen className="h-4 w-4 text-[#5D6E1E]" />
            Default Report Explanation Layer
          </h3>
          <p className="text-[#595959]">
            Switch between plain-English Beginner explanations (zero jargon) and full institutional Research metrics &amp; formulas.
          </p>
          <div className="grid grid-cols-2 gap-3 pt-1">
            <button
              type="button"
              aria-pressed={readingMode === "beginner"}
              onClick={() => setReadingMode("beginner")}
              className={`rounded-2xl border p-4 text-left transition ${readingMode === "beginner"
                ? "border-[#111111] bg-[#111111] text-[#FFFFFF]"
                : "border-[#E5E5E5] bg-[#F8F8F8] text-[#111111] hover:border-[#849C28]"
                }`}
            >
              <p className="font-extrabold">Beginner Layer</p>
              <p className={`mt-1 text-[11px] ${readingMode === "beginner" ? "text-[#C4EB2B]" : "text-[#595959]"}`}>
                Simple explanations, glossary &amp; plain risk summary
              </p>
            </button>
            <button
              type="button"
              aria-pressed={readingMode === "research"}
              onClick={() => setReadingMode("research")}
              className={`rounded-2xl border p-4 text-left transition ${readingMode === "research"
                ? "border-[#111111] bg-[#111111] text-[#FFFFFF]"
                : "border-[#E5E5E5] bg-[#F8F8F8] text-[#111111] hover:border-[#849C28]"
                }`}
            >
              <p className="font-extrabold">Research Layer</p>
              <p className={`mt-1 text-[11px] ${readingMode === "research" ? "text-[#C4EB2B]" : "text-[#595959]"}`}>
                Full Bull/Bear/Quant debate, formulas &amp; citations
              </p>
            </button>
          </div>
        </div>

        {/* Investor Safeguards */}
        <div className="rounded-2xl border border-[#849C28] bg-[#C4EB2B]/20 p-5 shadow-xs space-y-2.5 text-xs">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
            <ShieldCheck className="h-4 w-4 text-[#5D6E1E]" />
            Active Investor Safeguards
          </h3>
          <ul className="list-disc pl-4 space-y-1.5 font-medium text-[#111111]">
            <li>Never places real stock exchange orders (paper portfolio only).</li>
            <li>Never requests brokerage credentials, TOTP, or passwords.</li>
            <li>Never promises investment returns or presents forecasts as certainty.</li>
            <li>Always displays market-data provider, timestamp, and delay status.</li>
            <li>Never displays cached offline quotes as live current prices.</li>
            <li>All portfolio risk limits (10% stock, 25% sector, 10% cash, 90% exposure, 10% drawdown) are strictly enforced.</li>
          </ul>
        </div>
      </div>

      {/* Live Financial Guardrail Verifier */}
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-3 text-xs">
        <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
          <ShieldAlert className="h-4 w-4 text-[#5D6E1E]" />
          Interactive Financial Guardrail Test (Guaranteed Returns / Brokerage / Personal Advice)
        </h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (guardPrompt.trim()) guardrailMut.mutate();
          }}
          className="flex flex-col gap-2.5 sm:flex-row"
        >
          <label htmlFor="guardrail-prompt-input" className="sr-only">
            Test prompt against financial guardrails
          </label>
          <input
            id="guardrail-prompt-input"
            type="text"
            value={guardPrompt}
            onChange={(e) => setGuardPrompt(e.target.value)}
            className="flex-1 rounded-full border border-[#8E8E8E]/60 bg-[#FFFFFF] px-4 py-2 text-sm text-[#111111] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
          />
          <button
            type="submit"
            disabled={guardrailMut.isPending}
            className="rounded-full bg-[#111111] px-5 py-2 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E]"
          >
            {guardrailMut.isPending ? "Checking…" : "Test Guardrail"}
          </button>
        </form>
        {guardrailMut.data && (
          <div
            role={guardrailMut.data.allowed ? "status" : "alert"}
            className={`rounded-xl border p-3.5 ${guardrailMut.data.allowed
              ? "border-[#849C28] bg-[#C4EB2B]/20 text-[#111111]"
              : "border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]"
              }`}
          >
            <p className="font-extrabold">
              {guardrailMut.data.status} · Category: {guardrailMut.data.category}
            </p>
            {guardrailMut.data.refusal_reason && <p className="mt-1 font-bold">{guardrailMut.data.refusal_reason}</p>}
            <p className="mt-1">{guardrailMut.data.educational_response}</p>
          </div>
        )}
      </div>

      {/* Offline Cached Research Reports */}
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
            <Database className="h-4 w-4 text-[#5D6E1E]" />
            Offline-Available Research Snapshots ({cachedList.length})
          </h3>
          {cachedList.length > 0 && (
            <button
              type="button"
              onClick={clearOfflineRuns}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#8E8E8E]/60 bg-[#FFFFFF] px-3.5 py-1.5 text-xs font-bold text-[#111111] hover:border-[#B91C1C] hover:text-[#B91C1C]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Offline Cache
            </button>
          )}
        </div>
        <p className="text-[#595959]">
          Previously opened non-sensitive research reports are stored locally for offline reading with their original retrieval timestamp. Live quotes are never cached as current.
        </p>
        {cachedList.length === 0 ? (
          <p className="text-[#595959]">No research reports cached offline yet. Open any report in AI Research to cache it.</p>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {cachedList.map((r) => (
              <div key={r.run_id} className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3">
                <p className="font-extrabold text-[#111111]">{r.symbol}</p>
                <p className="text-[11px] text-[#595959]">Snapshot: {r.completed_at || r.created_at}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-4 text-[11px] font-medium text-[#595959] flex items-center gap-2">
        <Lock className="h-4 w-4 text-[#5D6E1E] shrink-0" />
        <span>
          SignalDesk · Educational equity research &amp; paper-trading only; consult a SEBI-registered advisor before investing real capital.
        </span>
      </div>
    </div>
  );
}
