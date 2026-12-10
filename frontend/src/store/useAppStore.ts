import { create } from "zustand";
import type { ResearchRunDetail } from "../types/research";

const WATCHLIST_KEY = "signaldesk_watchlist";
const OFFLINE_RUNS_KEY = "signaldesk_offline_runs";
const READING_MODE_KEY = "signaldesk_reading_mode";
const LANGUAGE_KEY = "signaldesk_language";

export type LanguageCode = "en" | "hi" | "mr";

function safeReadStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    console.warn(`Unable to read localStorage key '${key}':`, err);
    return null;
  }
}

function safeWriteStorage(key: string, value: string | null): void {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
  } catch (err) {
    console.warn(`Unable to persist localStorage key '${key}':`, err);
  }
}

function loadWatchlist(): string[] {
  const raw = safeReadStorage(WATCHLIST_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((s) => typeof s === "string") : [];
  } catch (err) {
    console.warn("Corrupted watchlist JSON in localStorage; resetting:", err);
    return [];
  }
}

function loadOfflineRuns(): Record<string, ResearchRunDetail> {
  const raw = safeReadStorage(OFFLINE_RUNS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (err) {
    console.warn("Corrupted offline runs JSON in localStorage; resetting:", err);
    return {};
  }
}

function loadReadingMode(): "beginner" | "research" {
  const v = safeReadStorage(READING_MODE_KEY);
  return v === "beginner" ? "beginner" : "research";
}

function loadLanguage(): LanguageCode {
  const v = safeReadStorage(LANGUAGE_KEY);
  const lang: LanguageCode = v === "hi" || v === "mr" ? v : "en";
  if (typeof document !== "undefined") {
    document.documentElement.lang = lang;
  }
  return lang;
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
  language: LanguageCode;
  offlineRuns: Record<string, ResearchRunDetail>;
  setSelectedSymbol: (symbol: string | null) => void;
  setHistoryMonths: (months: number) => void;
  setActiveTab: (tab: ActiveTab) => void;
  setActiveRunId: (runId: string | null) => void;
  setReadingMode: (mode: "beginner" | "research") => void;
  setLanguage: (lang: LanguageCode) => void;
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
  language: loadLanguage(),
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
    safeWriteStorage(READING_MODE_KEY, mode);
    set({ readingMode: mode });
  },
  setLanguage: (lang) => {
    safeWriteStorage(LANGUAGE_KEY, lang);
    if (typeof document !== "undefined") {
      document.documentElement.lang = lang;
    }
    set({ language: lang });
  },
  cacheOfflineRun: (run) =>
    set((state) => {
      const next = { ...state.offlineRuns, [run.run_id]: run };
      // Keep max 10 most recent runs offline
      const keys = Object.keys(next);
      if (keys.length > 10) {
        delete next[keys[0]];
      }
      safeWriteStorage(OFFLINE_RUNS_KEY, JSON.stringify(next));
      return { offlineRuns: next };
    }),
  clearOfflineRuns: () => {
    safeWriteStorage(OFFLINE_RUNS_KEY, null);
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
      safeWriteStorage(WATCHLIST_KEY, JSON.stringify(next));
      return { watchlist: next };
    }),
}));
