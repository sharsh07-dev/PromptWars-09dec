import { create } from "zustand";
import type { ResearchRunDetail } from "../types/research";

const WATCHLIST_KEY = "signaldesk_watchlist";
const OFFLINE_RUNS_KEY = "signaldesk_offline_runs";
const READING_MODE_KEY = "signaldesk_reading_mode";

function loadWatchlist(): string[] {
  try {
    const raw = localStorage.getItem(WATCHLIST_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function loadOfflineRuns(): Record<string, ResearchRunDetail> {
  try {
    const raw = localStorage.getItem(OFFLINE_RUNS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function loadReadingMode(): "beginner" | "research" {
  try {
    const v = localStorage.getItem(READING_MODE_KEY);
    return v === "beginner" ? "beginner" : "research";
  } catch {
    return "research";
  }
}

export type ActiveTab =
  | "dashboard"
  | "explore"
  | "research"
  | "forecasts"
  | "portfolio"
  | "shocks"
  | "evidence"
  | "settings";

interface AppState {
  selectedSymbol: string | null;
  historyMonths: number;
  watchlist: string[];
  activeTab: ActiveTab;
  activeRunId: string | null;
  selectedEvidenceCode: string | null;
  readingMode: "beginner" | "research";
  offlineRuns: Record<string, ResearchRunDetail>;
  setSelectedSymbol: (symbol: string | null) => void;
  setHistoryMonths: (months: number) => void;
  setActiveTab: (tab: ActiveTab) => void;
  setActiveRunId: (runId: string | null) => void;
  setReadingMode: (mode: "beginner" | "research") => void;
  cacheOfflineRun: (run: ResearchRunDetail) => void;
  clearOfflineRuns: () => void;
  inspectEvidence: (evidenceCode: string) => void;
  toggleWatchlist: (symbol: string) => void;
}

export const useAppStore = create<AppState>((set) => ({
  selectedSymbol: null,
  historyMonths: 6,
  watchlist: loadWatchlist(),
  activeTab: "dashboard",
  activeRunId: null,
  selectedEvidenceCode: null,
  readingMode: loadReadingMode(),
  offlineRuns: loadOfflineRuns(),
  setSelectedSymbol: (symbol) =>
    set({
      selectedSymbol: symbol ? symbol.toUpperCase() : null,
      activeTab: symbol ? "explore" : "dashboard",
    }),
  setHistoryMonths: (months) => set({ historyMonths: months }),
  setActiveTab: (tab) => set({ activeTab: tab }),
  setActiveRunId: (runId) => set({ activeRunId: runId }),
  setReadingMode: (mode) => {
    try {
      localStorage.setItem(READING_MODE_KEY, mode);
    } catch {
      // ignore
    }
    set({ readingMode: mode });
  },
  cacheOfflineRun: (run) =>
    set((state) => {
      const next = { ...state.offlineRuns, [run.run_id]: run };
      // Keep max 10 most recent runs offline
      const keys = Object.keys(next);
      if (keys.length > 10) {
        delete next[keys[0]];
      }
      try {
        localStorage.setItem(OFFLINE_RUNS_KEY, JSON.stringify(next));
      } catch {
        // ignore quota
      }
      return { offlineRuns: next };
    }),
  clearOfflineRuns: () => {
    try {
      localStorage.removeItem(OFFLINE_RUNS_KEY);
    } catch {
      // ignore
    }
    set({ offlineRuns: {} });
  },
  inspectEvidence: (evidenceCode) =>
    set({ selectedEvidenceCode: evidenceCode, activeTab: "evidence" }),
  toggleWatchlist: (symbol) =>
    set((state) => {
      const sym = symbol.toUpperCase();
      const exists = state.watchlist.includes(sym);
      const next = exists
        ? state.watchlist.filter((s) => s !== sym)
        : [sym, ...state.watchlist].slice(0, 20);
      try {
        localStorage.setItem(WATCHLIST_KEY, JSON.stringify(next));
      } catch {
        // ignore storage failures
      }
      return { watchlist: next };
    }),
}));
