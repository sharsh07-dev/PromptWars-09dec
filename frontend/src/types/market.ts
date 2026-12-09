export type DataStatus = "available" | "delayed" | "stale" | "unavailable";

export interface CompanySearchResult {
  symbol: string;
  exchange: string;
  name: string | null;
  sector: string | null;
  industry: string | null;
  last_close: number | null;
  pct_change: number | null;
  last_date: string | null;
  provider: string;
}

export interface CompanyProfile {
  symbol: string;
  exchange: string;
  series: string | null;
  name: string | null;
  sector: string | null;
  industry: string | null;
  isin: string | null;
  resolved_via: string;
}

export interface MarketQuote {
  symbol: string;
  exchange: string;
  series: string | null;
  last_price: number | null;
  open_price: number | null;
  high_price: number | null;
  low_price: number | null;
  previous_close: number | null;
  change: number | null;
  percent_change: number | null;
  volume: number | null;
  week_52_high: number | null;
  week_52_low: number | null;
  per_change_30d: number | null;
  currency: string;
  event_timestamp: string | null;
  fetched_at: string;
  provider: string;
  delay_seconds: number | null;
  data_status: DataStatus;
  freshness_label: string;
  error_message: string | null;
}

export interface CorporateAction {
  ex_date: string;
  action_type: string;
  purpose: string;
  adjustment_factor: number | null;
}

export interface CompanyDetailResponse {
  company: CompanyProfile;
  quote: MarketQuote;
  corporate_actions: CorporateAction[];
}

export interface HistoricalCandle {
  trade_date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  prev_close: number | null;
  volume: number;
}

export interface HistoricalSeries {
  symbol: string;
  exchange: string;
  from_date: string | null;
  to_date: string | null;
  trading_days: number;
  summary: {
    first_close?: number;
    return_pct?: number;
    period_low?: number;
    period_high?: number;
    avg_daily_vol?: number;
    last_close?: number;
  };
  candles: HistoricalCandle[];
  duplicate_dates_removed: number;
  out_of_order_fixed: boolean;
  fetched_at: string;
  provider: string;
  data_status: DataStatus;
  error_message: string | null;
}

export interface IndexQuote {
  index_name: string;
  group: string | null;
  last: number | null;
  previous_close: number | null;
  change: number | null;
  percent_change: number | null;
  open_price: number | null;
  high_price: number | null;
  low_price: number | null;
  year_high: number | null;
  year_low: number | null;
  event_timestamp: string | null;
  fetched_at: string;
  provider: string;
  delay_seconds: number | null;
  data_status: DataStatus;
}

export interface MarketBreadth {
  trade_date: string | null;
  total_stocks: number;
  advances: number;
  declines: number;
  unchanged: number;
  ad_ratio: number | null;
  total_volume: number;
  fetched_at: string;
  provider: string;
  data_status: DataStatus;
}

export interface MarketMover {
  symbol: string;
  series: string | null;
  ltp: number;
  prev_price: number | null;
  percent_change: number;
  open_price: number | null;
  high_price: number | null;
  low_price: number | null;
  trade_quantity: string | null;
  turnover: string | null;
}

export interface MarketOverviewResponse {
  fetched_at: string;
  provider: string;
  indices: IndexQuote[];
  breadth: MarketBreadth | null;
  gainers: MarketMover[];
  losers: MarketMover[];
  movers_updated_at: string | null;
}

export interface HealthResponse {
  status: string;
  phase: string;
  database: string;
  provider: string;
}

