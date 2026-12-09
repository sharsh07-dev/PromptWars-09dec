import { Layers, ShieldCheck } from "lucide-react";

const PHASES = [
  { id: 1, name: "Data Foundation" },
  { id: 2, name: "Research & Evidence" },
  { id: 3, name: "Multi-Agent Debate" },
  { id: 4, name: "Forecast & Risk" },
  { id: 5, name: "Security & Shock" },
  { id: 6, name: "PWA & Polish" },
];

export function PhaseStatusBar() {
  return (
    <div className="border-b border-slate-800 bg-slate-900/70">
      <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1 text-xs font-medium text-slate-400">
            <Layers className="h-3.5 w-3.5 text-sky-400" />
            All 6 Phases Complete:
          </span>
          {PHASES.map((phase) => (
            <span
              key={phase.id}
              className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300"
            >
              P{phase.id}: {phase.name}
            </span>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
          <span>
            Educational &amp; Paper-Trading Only · No real orders · Beginner + Research layers · Installable PWA
          </span>
        </div>
      </div>
    </div>
  );
}
