export interface RiskRules {
  starting_capital: number;
  max_single_stock_pct: number;
  max_sector_pct: number;
  min_cash_reserve_pct: number;
  max_portfolio_exposure_pct: number;
  drawdown_review_threshold_pct: number;
}

export interface RiskCheckItem {
  rule: string;
  limit: string;
  observed: string;
  passed: boolean;
  detail: string;
}

export interface RiskValidationResult {
  approved: boolean;
  decision: "APPROVED" | "REJECTED";
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  execution_price: number;
  order_value: number;
  checks: RiskCheckItem[];
  rejection_reasons: string[];
}

export interface PortfolioPosition {
  id: string;
  symbol: string;
  sector: string;
  quantity: number;
  avg_cost: number;
  last_price: number;
  market_value: number;
  allocation_pct: number;
  unrealized_pnl: number;
  unrealized_pnl_pct: number;
}

export interface SectorExposureItem {
  sector: string;
  market_value: number;
  allocation_pct: number;
  limit_pct: number;
}

export interface PaperTransaction {
  id: string;
  symbol: string;
  sector: string;
  side: "BUY" | "SELL";
  requested_allocation_pct: number | null;
  quantity: number;
  execution_price: number;
  order_value: number;
  status: "APPROVED" | "REJECTED";
  rejection_reason: string | null;
  risk_checks: RiskCheckItem[];
  created_at: string;
}

export interface PortfolioSummary {
  portfolio_id: string;
  name: string;
  paper_trading_only: boolean;
  initial_capital: number;
  cash_balance: number;
  invested_value: number;
  total_equity: number;
  peak_equity: number;
  cash_pct: number;
  exposure_pct: number;
  total_pnl: number;
  total_pnl_pct: number;
  drawdown_pct: number;
  benchmark: string;
  benchmark_start_level: number | null;
  benchmark_current_level: number | null;
  benchmark_return_pct: number | null;
  risk_rules: RiskRules;
  positions: PortfolioPosition[];
  sector_exposure: SectorExposureItem[];
  transactions: PaperTransaction[];
  updated_at: string;
}

export interface AllocationResponse {
  validation: RiskValidationResult;
  quote_citation?: {
    document_title: string;
    document_url: string;
    publisher: string;
    passage: string;
    retrieved_at: string | null;
    run_id: string | null;
  };
  transaction_id: string;
  portfolio: PortfolioSummary;
}

export interface PortfolioStressResult {
  scenario: string;
  market_drop_pct: number;
  sector_filter: string | null;
  affected_symbols: string[];
  baseline_equity: number;
  stressed_equity: number;
  equity_change: number;
  baseline_drawdown_pct: number;
  stressed_drawdown_pct: number;
  drawdown_limit_pct: number;
  drawdown_guard_triggered: boolean;
  new_buy_allowed_under_stress: boolean;
  stress_gate_message: string;
}

