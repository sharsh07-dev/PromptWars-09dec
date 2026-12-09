import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BarChart3,
  Compass,
  Download,
  FileSearch,
  FlaskConical,
  LayoutDashboard,
  Settings,
  ShieldAlert,
  Target,
  Wallet,
  WifiOff,
} from "lucide-react";
import { getHealth } from "./lib/api";
import { useAppStore, type ActiveTab } from "./store/useAppStore";
import { PhaseStatusBar } from "./components/PhaseStatusBar";
import { MarketOverviewPanel } from "./components/MarketOverviewPanel";
import { CompanyExplorer } from "./components/CompanyExplorer";
import { ResearchReportPanel } from "./components/ResearchReportPanel";
import { ForecastCentrePanel } from "./components/ForecastCentrePanel";
import { PaperPortfolioPanel } from "./components/PaperPortfolioPanel";
import { MarketShockArenaPanel } from "./components/MarketShockArenaPanel";
import { EvidenceExplorerPanel } from "./components/EvidenceExplorerPanel";
import { SettingsPanel } from "./components/SettingsPanel";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function App() {
  const queryClient = useQueryClient();
  const { activeTab, setActiveTab } = useAppStore();
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== "undefined" ? navigator.onLine : true));
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      queryClient.invalidateQueries();
    };
    const onOffline = () => setIsOnline(false);
    const onInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("beforeinstallprompt", onInstall);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("beforeinstallprompt", onInstall);
    };
  }, [queryClient]);

  const healthQuery = useQuery({
    queryKey: ["health"],
    queryFn: getHealth,
    refetchInterval: 30_000,
    enabled: isOnline,
  });

  const navBtn = (tab: ActiveTab, label: string, Icon: typeof LayoutDashboard) => (
    <button
      type="button"
      onClick={() => setActiveTab(tab)}
      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
        activeTab === tab ? "bg-sky-500 text-slate-950" : "text-slate-300 hover:bg-slate-800"
      }`}
    >
      <Icon className="h-3.5 w-3.5" />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-800 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-sky-500/30 bg-sky-500/15 text-sky-400">
              <BarChart3 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-base font-bold tracking-tight text-slate-100">SignalDesk</h1>
              <p className="text-[11px] text-slate-400">Autonomous AI Equity Research Desk (NSE/BSE)</p>
            </div>
          </div>

          <nav className="flex max-w-full items-center gap-1 overflow-x-auto rounded-lg border border-slate-800 bg-slate-900 p-1">
            {navBtn("dashboard", "Dashboard", LayoutDashboard)}
            {navBtn("explore", "Explore Stocks", Compass)}
            {navBtn("research", "AI Research", FlaskConical)}
            {navBtn("forecasts", "Forecasts", Target)}
            {navBtn("portfolio", "Paper Portfolio", Wallet)}
            {navBtn("shocks", "Shock Arena", ShieldAlert)}
            {navBtn("evidence", "Evidence", FileSearch)}
            {navBtn("settings", "Settings", Settings)}
          </nav>

          <div className="flex items-center gap-2 text-xs">
            {installPrompt && (
              <button
                type="button"
                onClick={async () => {
                  await installPrompt.prompt();
                  setInstallPrompt(null);
                }}
                className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-sky-300 hover:bg-sky-500/25"
              >
                <Download className="h-3 w-3" />
                Install App
              </button>
            )}
            {!isOnline ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-amber-300">
                <WifiOff className="h-3.5 w-3.5" />
                Offline (Cached Reports Only)
              </span>
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
                  healthQuery.data?.status === "ok"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                    : "border-amber-500/30 bg-amber-500/10 text-amber-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    healthQuery.data?.status === "ok" ? "bg-emerald-400" : "bg-amber-400"
                  }`}
                />
                {healthQuery.data?.status === "ok" ? "API & DB Connected" : "Checking API…"}
              </span>
            )}
          </div>
        </div>
        <PhaseStatusBar />
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6">
        {activeTab === "dashboard" && <MarketOverviewPanel />}
        {activeTab === "explore" && <CompanyExplorer />}
        {activeTab === "research" && <ResearchReportPanel />}
        {activeTab === "forecasts" && <ForecastCentrePanel />}
        {activeTab === "portfolio" && <PaperPortfolioPanel />}
        {activeTab === "shocks" && <MarketShockArenaPanel />}
        {activeTab === "evidence" && <EvidenceExplorerPanel />}
        {activeTab === "settings" && <SettingsPanel />}
      </main>
    </div>
  );
}

export default App;
