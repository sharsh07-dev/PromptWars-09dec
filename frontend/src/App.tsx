import { lazy, Suspense, useEffect, useState, type ComponentType } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  Compass,
  Download,
  FileSearch,
  FlaskConical,
  Globe,
  LayoutDashboard,
  Search,
  Settings,
  ShieldAlert,
  Target,
  Wallet,
  WifiOff,
} from "lucide-react";
import { SUPPORTED_LANGUAGES, useTranslation } from "./i18n";
import { getHealth } from "./lib/api";
import { useAppStore, type ActiveTab } from "./store/useAppStore";
import { MarketOverviewPanel } from "./components/MarketOverviewPanel";
import { ErrorBoundary } from "./components/ErrorBoundary";

function lazyWithRetry<T extends ComponentType<Record<string, never>>>(
  loader: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      const mod = await loader();
      sessionStorage.removeItem("arthiq_chunk_reload");
      return mod;
    } catch (err) {
      const alreadyRetried = sessionStorage.getItem("arthiq_chunk_reload") === "1";
      const msg = String(err instanceof Error ? err.message : err || "");
      if (!alreadyRetried && /dynamically imported module|ChunkLoadError|MIME type|Loading chunk/i.test(msg)) {
        sessionStorage.setItem("arthiq_chunk_reload", "1");
        window.location.reload();
        return new Promise<{ default: T }>(() => {});
      }
      throw err;
    }
  });
}

const CompanyExplorer = lazyWithRetry(() =>
  import("./components/CompanyExplorer").then((m) => ({ default: m.CompanyExplorer }))
);
const ResearchReportPanel = lazyWithRetry(() =>
  import("./components/ResearchReportPanel").then((m) => ({ default: m.ResearchReportPanel }))
);
const ForecastCentrePanel = lazyWithRetry(() =>
  import("./components/ForecastCentrePanel").then((m) => ({ default: m.ForecastCentrePanel }))
);
const PaperPortfolioPanel = lazyWithRetry(() =>
  import("./components/PaperPortfolioPanel").then((m) => ({ default: m.PaperPortfolioPanel }))
);
const MarketShockArenaPanel = lazyWithRetry(() =>
  import("./components/MarketShockArenaPanel").then((m) => ({ default: m.MarketShockArenaPanel }))
);
const EvidenceExplorerPanel = lazyWithRetry(() =>
  import("./components/EvidenceExplorerPanel").then((m) => ({ default: m.EvidenceExplorerPanel }))
);
const SettingsPanel = lazyWithRetry(() =>
  import("./components/SettingsPanel").then((m) => ({ default: m.SettingsPanel }))
);

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function BrandIllustration() {
  return (
    <div className="relative hidden select-none lg:flex items-center justify-center" aria-hidden="true">
      <svg
        className="pointer-events-none absolute -left-8 -top-4 h-28 w-44 text-[#849C28]"
        viewBox="0 0 200 130"
        fill="none"
      >
        <path d="M18 18v14M11 25h14" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
        <path d="M162 14l10 10M172 14l-10 10" stroke="#5D6E1E" strokeWidth="3" strokeLinecap="round" />
        <circle cx="46" cy="96" r="5" fill="currentColor" />
        <circle cx="182" cy="84" r="4" fill="#5D6E1E" />
      </svg>

      <div className="relative rounded-[24px] border-4 border-[#FFFFFF] bg-[#FFFFFF] p-1 shadow-[0_10px_26px_-10px_rgba(93,110,30,0.35)]">
        <div className="flex h-28 w-32 items-center justify-center rounded-[18px] border border-[#E5E5E5] bg-[#F8F8F8] p-2">
          <svg viewBox="0 0 120 96" className="h-22 w-24" fill="none">
            <ellipse cx="60" cy="88" rx="32" ry="4.5" fill="#E5E5E5" />
            <path
              d="M60 12C43 12 31 31 28 51C25 71 39 84 60 84C81 84 95 71 92 51C89 31 77 12 60 12Z"
              fill="#849C28"
              stroke="#5D6E1E"
              strokeWidth="3.5"
            />
            <path
              d="M60 22C48 22 39 36 37 51C35 66 45 76 60 76C75 76 85 66 83 51C81 36 72 22 60 22Z"
              fill="#C4EB2B"
            />
            <path d="M60 12C60 6 66 3 72 6C69 12 64 13 60 12Z" fill="#5D6E1E" />
            <rect x="42" y="34" width="15" height="11" rx="4" fill="#FFFFFF" stroke="#111111" strokeWidth="2.5" />
            <rect x="63" y="34" width="15" height="11" rx="4" fill="#FFFFFF" stroke="#111111" strokeWidth="2.5" />
            <path d="M57 39h6" stroke="#111111" strokeWidth="2.5" />
            <circle cx="49.5" cy="39.5" r="2.2" fill="#111111" />
            <circle cx="70.5" cy="39.5" r="2.2" fill="#111111" />
            <path d="M55 50c2.8 2.8 7.2 2.8 10 0" stroke="#111111" strokeWidth="2.4" strokeLinecap="round" />
            <circle cx="60" cy="64" r="10.5" fill="#5D6E1E" />
            <path
              d="M54 67l4-4 3 2.5 5-5.5"
              stroke="#C4EB2B"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>
    </div>
  );
}

function PanelLoader() {
  const { t } = useTranslation();
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">{t("hero.loadingView")}</span>
      <div className="h-32 animate-pulse rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF]" />
      <div className="h-56 animate-pulse rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF]" />
    </div>
  );
}

export function App() {
  const queryClient = useQueryClient();
  const { activeTab, setActiveTab, setSelectedSymbol } = useAppStore();
  const { t, language, setLanguage } = useTranslation();
  const [heroTicker, setHeroTicker] = useState("");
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
    retry: 1,
    enabled: isOnline,
  });

  const handleHeroJump = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = heroTicker.trim().toUpperCase();
    if (cleaned) {
      setSelectedSymbol(cleaned);
      setActiveTab("explore");
      setHeroTicker("");
    } else {
      setActiveTab("research");
    }
  };

  const navBtn = (tab: ActiveTab, label: string, Icon: typeof LayoutDashboard) => {
    const active = activeTab === tab;
    return (
      <button
        id={`tab-${tab}`}
        type="button"
        role="tab"
        aria-selected={active}
        aria-controls="workspace-panel"
        onClick={() => setActiveTab(tab)}
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111] ${
          active
            ? "bg-[#111111] text-[#FFFFFF] shadow-xs"
            : "bg-[#FFFFFF]/65 text-[#111111] hover:bg-[#FFFFFF]"
        }`}
      >
        <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="whitespace-nowrap">{label}</span>
      </button>
    );
  };

  const heroMeta = {
    headline: t(`tab.${activeTab}.headline`),
    subtext: t(`tab.${activeTab}.subtext`),
  };
  const apiReady = healthQuery.data?.status === "ok";

  return (
    <div className="min-h-screen bg-[#F8F8F8] text-[#111111] flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:bg-[#111111] focus:px-4 focus:py-2 focus:text-xs focus:font-bold focus:text-[#FFFFFF]"
      >
        {t("nav.skipToMain")}
      </a>

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[#849C28]/35 bg-[#C4EB2B]">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2.5 px-4 py-2.5">
          <button
            type="button"
            onClick={() => setActiveTab("dashboard")}
            className="flex items-center rounded-xl border border-[#5D6E1E]/25 bg-[#FFFFFF] px-2.5 py-1 shadow-xs shrink-0 transition hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
          >
            <img
              src="/arthiq-logo.png"
              alt={t("brand.name")}
              className="h-8 w-auto object-contain"
            />
            <span className="sr-only">{t("brand.returnOverview")}</span>
          </button>

          <nav
            role="tablist"
            aria-label={t("nav.ariaLabel")}
            className="order-3 xl:order-2 flex w-full xl:w-auto flex-wrap items-center gap-1"
          >
            {navBtn("dashboard", t("nav.markets"), LayoutDashboard)}
            {navBtn("explore", t("nav.stocks"), Compass)}
            {navBtn("research", t("nav.research"), FlaskConical)}
            {navBtn("forecasts", t("nav.forecasts"), Target)}
            {navBtn("portfolio", t("nav.portfolio"), Wallet)}
            {navBtn("shocks", t("nav.shocks"), ShieldAlert)}
            {navBtn("evidence", t("nav.sources"), FileSearch)}
            {navBtn("settings", t("nav.settings"), Settings)}
          </nav>

          <div className="order-2 xl:order-3 flex items-center gap-2 text-[11px] shrink-0" aria-live="polite">
            <div
              role="group"
              aria-label={t("lang.selectAria")}
              className="inline-flex items-center gap-0.5 rounded-full border border-[#5D6E1E]/40 bg-[#FFFFFF] p-0.5 shadow-xs"
            >
              <Globe className="ml-1.5 h-3 w-3 text-[#5D6E1E]" aria-hidden="true" />
              {SUPPORTED_LANGUAGES.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  aria-pressed={language === opt.code}
                  onClick={() => setLanguage(opt.code)}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-extrabold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#111111] ${
                    language === opt.code
                      ? "bg-[#111111] text-[#FFFFFF]"
                      : "text-[#111111] hover:bg-[#E5E5E5]"
                  }`}
                >
                  {opt.shortLabel}
                  <span className="sr-only"> ({opt.nativeLabel})</span>
                </button>
              ))}
            </div>
            {installPrompt && (
              <button
                type="button"
                onClick={async () => {
                  await installPrompt.prompt();
                  setInstallPrompt(null);
                }}
                className="inline-flex items-center gap-1 rounded-full bg-[#111111] px-2.5 py-1 font-bold text-[#FFFFFF] hover:bg-[#5D6E1E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
              >
                <Download className="h-3 w-3" aria-hidden="true" />
                {t("status.installApp")}
              </button>
            )}
            {!isOnline ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#111111] px-2.5 py-1 font-bold text-[#C4EB2B]">
                <WifiOff className="h-3 w-3" aria-hidden="true" />
                {t("status.offline")}
              </span>
            ) : (
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-bold ${
                  apiReady
                    ? "border-[#5D6E1E]/40 bg-[#FFFFFF] text-[#111111]"
                    : healthQuery.isError
                      ? "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]"
                      : "border-[#5D6E1E]/40 bg-[#FFFFFF]/90 text-[#3D4A11]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 rounded-full ${
                    apiReady ? "bg-[#5D6E1E]" : healthQuery.isError ? "bg-[#B91C1C]" : "bg-[#595959]"
                  }`}
                />
                {apiReady
                  ? t("status.liveFeed")
                  : healthQuery.isError
                    ? t("status.reconnecting")
                    : t("status.connecting")}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section aria-label={t("hero.regionAria")} className="relative overflow-hidden border-b border-[#849C28]/30 bg-[#C4EB2B]">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-6 px-4 py-5">
          <div className="max-w-2xl space-y-2.5">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#111111] sm:text-3xl">
              {heroMeta.headline}
            </h1>
            <p className="text-xs sm:text-sm font-semibold text-[#3D4A11]">{heroMeta.subtext}</p>

            <form onSubmit={handleHeroJump} className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
              <div className="relative flex-1 max-w-md">
                <label htmlFor="hero-ticker-input" className="sr-only">
                  {t("hero.inputAria")}
                </label>
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#595959]"
                  aria-hidden="true"
                />
                <input
                  id="hero-ticker-input"
                  type="text"
                  value={heroTicker}
                  onChange={(e) => setHeroTicker(e.target.value.toUpperCase())}
                  placeholder={t("hero.placeholder")}
                  className="w-full rounded-full border border-[#5D6E1E]/30 bg-[#FFFFFF] py-2 pl-10 pr-4 text-sm font-medium text-[#111111] placeholder-[#595959] shadow-xs focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#111111] px-5 py-2 text-sm font-bold text-[#FFFFFF] shadow-xs transition hover:bg-[#5D6E1E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
              >
                {heroTicker.trim() ? t("hero.ctaAnalyze") : t("hero.ctaResearch")}
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          </div>

          <BrandIllustration />
        </div>
      </section>

      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 focus:outline-none">
        <p role="status" aria-live="polite" className="sr-only">
          {t("hero.activeSection", { headline: heroMeta.headline })}
        </p>
        <div id="workspace-panel" role="tabpanel" aria-labelledby={`tab-${activeTab}`}>
          <ErrorBoundary resetKey={activeTab}>
            <Suspense fallback={<PanelLoader />}>
              {activeTab === "dashboard" && <MarketOverviewPanel />}
              {activeTab === "explore" && <CompanyExplorer />}
              {activeTab === "research" && <ResearchReportPanel />}
              {activeTab === "forecasts" && <ForecastCentrePanel />}
              {activeTab === "portfolio" && <PaperPortfolioPanel />}
              {activeTab === "shocks" && <MarketShockArenaPanel />}
              {activeTab === "evidence" && <EvidenceExplorerPanel />}
              {activeTab === "settings" && <SettingsPanel />}
            </Suspense>
          </ErrorBoundary>
        </div>
      </main>

      <footer className="border-t border-[#E5E5E5] bg-[#FFFFFF] py-3">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 text-[11px] text-[#595959]">
          <span>{t("footer.left")}</span>
          <span>{t("footer.right")}</span>
        </div>
      </footer>
    </div>
  );
}

export default App;
