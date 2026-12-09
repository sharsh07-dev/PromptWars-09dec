import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axe from "axe-core";
import App from "../App";

function createTestClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

describe("SignalDesk Accessibility & Interactive Tab Navigation", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        let payload: unknown = {};
        if (url.includes("/health")) {
          payload = { status: "ok", phase: "live", database: "connected", provider: "NSE_MCP" };
        } else if (url.includes("/api/v1/market/overview")) {
          payload = {
            fetched_at: "2026-12-09T10:00:00Z",
            provider: "NSE_MCP",
            indices: [
              {
                index_name: "NIFTY 50",
                group: "broad",
                last: 25963.35,
                previous_close: 25900.0,
                change: 63.35,
                percent_change: 0.24,
                data_status: "delayed",
                provider: "NSE_MCP",
                fetched_at: "2026-12-09T10:00:00Z",
              },
            ],
            breadth: { advances: 1200, declines: 900, unchanged: 80, total_stocks: 2180 },
            gainers: [],
            losers: [],
            movers_updated_at: "2026-12-09T10:00:00Z",
          };
        } else if (url.includes("/api/v1/companies/search")) {
          payload = [{ symbol: "TITAN", name: "Titan Company Limited", exchange: "NSE", sector: "Consumer Cyclical" }];
        } else if (url.includes("/api/v1/companies/")) {
          payload = {
            company: { symbol: "TITAN", name: "Titan Company Limited", exchange: "NSE", sector: "Consumer Cyclical" },
            quote: { symbol: "TITAN", last_price: 4765.8, previous_close: 4828.7, percent_change: -1.3, data_status: "delayed", provider: "NSE_MCP", fetched_at: "2026-12-09T10:00:00Z" },
            history: { symbol: "TITAN", candles: [], summary: {} },
            corporate_actions: [],
          };
        } else if (url.includes("/api/v1/forecasts/performance")) {
          payload = { total_forecasts: 0, evaluated_count: 0, pending_count: 0, brier_score: null, hit_rate: null, calibration_bins: [] };
        } else if (url.includes("/api/v1/forecasts")) {
          payload = [];
        } else if (url.includes("/api/v1/portfolio")) {
          payload = {
            portfolio_id: "p1",
            name: "SignalDesk Paper Portfolio",
            paper_trading_only: true,
            initial_capital: 100000,
            cash_balance: 100000,
            invested_value: 0,
            total_equity: 100000,
            peak_equity: 100000,
            cash_pct: 100,
            exposure_pct: 0,
            total_pnl: 0,
            total_pnl_pct: 0,
            drawdown_pct: 0,
            benchmark: "NIFTY 50",
            risk_rules: { starting_capital: 100000, max_single_stock_pct: 10, max_sector_pct: 25, min_cash_reserve_pct: 10, max_portfolio_exposure_pct: 90, drawdown_review_threshold_pct: 10 },
            positions: [],
            sector_exposure: [],
            transactions: [],
            updated_at: "2026-12-09T10:00:00Z",
          };
        } else if (url.includes("/api/v1/shocks/audit-logs")) {
          payload = [];
        } else if (url.includes("/api/v1/shocks") || url.includes("/api/v1/research/runs")) {
          payload = [];
        }
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders all 8 tabs cleanly and passes axe-core WCAG 2.2 AA checks on every tab", async () => {
    const qc = createTestClient();
    const { container } = render(
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    );

    await waitFor(() => expect(screen.getByRole("tablist")).toBeTruthy());
    expect(screen.getByRole("tabpanel")).toBeTruthy();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.length).toBe(8);

    for (const tab of tabs) {
      fireEvent.click(tab);
      await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"));
      // Allow Suspense lazy chunk + React Query settle
      await waitFor(() => expect(screen.queryByText(/Loading workspace view/i)).toBeNull());

      const results = await axe.run(container, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
        rules: {
          // jsdom lacks computed stylesheets/layout for color-contrast; verified in real Chrome
          "color-contrast": { enabled: false },
        },
      });
      expect(results.violations).toEqual([]);
    }
  });
});
