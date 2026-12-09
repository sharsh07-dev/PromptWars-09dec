import { BookOpen, Database, Lock, Settings, ShieldCheck, Trash2 } from "lucide-react";
import { useAppStore } from "../store/useAppStore";

export function SettingsPanel() {
  const { readingMode, setReadingMode, offlineRuns, clearOfflineRuns } = useAppStore();
  const cachedList = Object.values(offlineRuns);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
          <Settings className="h-5 w-5 text-sky-400" />
          Platform Settings, Guardrails &amp; Offline Cache
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          Configure your explanation layer, inspect non-negotiable investor protection guardrails (PRD FR-09), and manage offline-cached research snapshots.
        </p>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Reading Layer Preference */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-sky-300">
            <BookOpen className="h-4 w-4" />
            Default Report Explanation Layer
          </h3>
          <p className="text-slate-400">
            Switch between plain-English Beginner explanations (zero jargon) and full institutional Research metrics &amp; formulas.
          </p>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={() => setReadingMode("beginner")}
              className={`rounded-lg border p-3 text-left transition ${
                readingMode === "beginner"
                  ? "border-sky-500 bg-sky-500/15 text-sky-200"
                  : "border-slate-800 bg-slate-950 text-slate-300"
              }`}
            >
              <p className="font-semibold">Beginner Layer</p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Simple explanations, glossary &amp; plain risk summary
              </p>
            </button>
            <button
              type="button"
              onClick={() => setReadingMode("research")}
              className={`rounded-lg border p-3 text-left transition ${
                readingMode === "research"
                  ? "border-sky-500 bg-sky-500/15 text-sky-200"
                  : "border-slate-800 bg-slate-950 text-slate-300"
              }`}
            >
              <p className="font-semibold">Research Layer</p>
              <p className="mt-0.5 text-[11px] text-slate-400">
                Full Bull/Bear/Quant debate, formulas &amp; citations
              </p>
            </button>
          </div>
        </div>

        {/* Investor Protection Guardrails (FR-09) */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-2.5 text-xs">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-emerald-300">
            <ShieldCheck className="h-4 w-4" />
            Active Investor Protection Guardrails (FR-09)
          </h3>
          <ul className="list-disc pl-4 space-y-1 text-slate-300">
            <li>Never places real stock exchange orders (paper portfolio only).</li>
            <li>Never requests brokerage credentials, TOTP, or passwords.</li>
            <li>Never promises investment returns or presents forecasts as certainty.</li>
            <li>Always displays market-data provider, timestamp, and delay status.</li>
            <li>Never displays cached offline quotes as live current prices.</li>
            <li>All portfolio risk limits (10% stock, 25% sector, 10% cash, 90% exposure, 10% drawdown) are locked deterministically.</li>
          </ul>
        </div>
      </div>

      {/* Offline Cached Research Reports */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-200">
            <Database className="h-4 w-4 text-sky-400" />
            Offline-Available Research Snapshots ({cachedList.length})
          </h3>
          {cachedList.length > 0 && (
            <button
              type="button"
              onClick={clearOfflineRuns}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-300 hover:border-rose-500/50 hover:text-rose-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Offline Cache
            </button>
          )}
        </div>
        <p className="text-slate-400">
          Previously opened non-sensitive research reports are stored locally for offline reading with their original retrieval timestamp. Live quotes are never cached as current.
        </p>
        {cachedList.length === 0 ? (
          <p className="text-slate-500">No research reports cached offline yet. Open any report in AI Research to cache it.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {cachedList.map((r) => (
              <div key={r.run_id} className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <p className="font-semibold text-slate-100">{r.symbol}</p>
                <p className="text-[11px] text-slate-400">Snapshot: {r.completed_at || r.created_at}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-4 text-[11px] text-slate-400 flex items-center gap-2">
        <Lock className="h-4 w-4 text-slate-500 shrink-0" />
        <span>
          SignalDesk v1.0 · Educational &amp; research simulation only; consult a SEBI-registered advisor before making real investment decisions.
        </span>
      </div>
    </div>
  );
}

