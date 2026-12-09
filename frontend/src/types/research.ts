import type { MarketQuote } from "./market";

export type VerificationStatus = "VERIFIED" | "UNVERIFIED" | "CONTRADICTED" | "HALLUCINATION";

export interface CitationLink {
  evidence_code: string;
  document_id?: string | null;
  document_title: string;
  document_url: string;
  document_hash: string;
  publisher: string;
  page_number?: number | null;
  section?: string | null;
  passage: string;
  retrieved_at: string;
}

export interface ValidationSummary {
  total_claims: number;
  verified_count: number;
  unverified_count: number;
  contradicted_count: number;
  hallucination_count?: number;
  evidence_coverage_pct: number;
  all_derived_reproducible: boolean;
}

export interface ResearchClaim {
  id: string;
  claim_text: string;
  claim_type: "factual" | "derived" | "sentiment";
  evidence_ids: string[];
  citations?: CitationLink[];
  formula: string | null;
  inputs_json: Record<string, unknown> | null;
  computed_value: number | null;
  units: string | null;
  reporting_period: string | null;
  verification_status: VerificationStatus;
  is_hallucination?: boolean;
  validation_notes: string | null;
}

export interface EvidenceItem {
  id: string;
  evidence_code: string;
  source_type: string;
  publisher: string;
  document_title: string;
  document_url: string;
  document_hash: string;
  reporting_period: string | null;
  published_at: string | null;
  retrieved_at: string;
  page_number: number | null;
  section: string | null;
  exact_excerpt: string;
  structured_data: Record<string, unknown> | null;
  verification_status?: string;
  score?: number;
}

export interface QuarterlyFinancialRow {
  period_end: string;
  revenue: number | null;
  operating_income: number | null;
  net_income: number | null;
  diluted_eps: number | null;
  operating_cash_flow: number | null;
  free_cash_flow: number | null;
  total_debt: number | null;
  stockholders_equity: number | null;
}

export interface FundamentalsPackage {
  symbol: string;
  yf_ticker: string;
  source_url: string;
  publisher: string;
  currency: string;
  retrieved_at: string;
  data_status: string;
  company_name: string | null;
  sector: string | null;
  industry: string | null;
  market_cap: number | null;
  trailing_pe: number | null;
  trailing_eps: number | null;
  quarterly_rows: QuarterlyFinancialRow[];
  annual_rows?: QuarterlyFinancialRow[];
  calendar_info?: Record<string, unknown>;
  document_hash: string;
  error_message: string | null;
}

export interface ArticleSentiment {
  title: string;
  url: string;
  publisher: string;
  published_at: string | null;
  score: number;
  label: "positive" | "neutral" | "negative";
  matched_drivers: string[];
  evidence_id: string | null;
}

export interface SentimentSummary {
  article_count: number;
  overall_score: number;
  overall_label: "positive" | "neutral" | "negative";
  positive_count: number;
  neutral_count: number;
  negative_count: number;
  conflict_detected: boolean;
  formula: string;
  articles: ArticleSentiment[];
}

export interface FilingSummaryItem {
  title: string;
  document_url: string;
  document_hash: string;
  published_at: string | null;
  retrieved_at: string;
  page_count: number;
  extraction_status: string;
  chunk_count: number;
}

export interface GlossaryTerm {
  term: string;
  plain_meaning: string;
}

export interface LocalizedSummary {
  language: string;
  headline: string;
  what_happened: string[];
  why_it_matters: string[];
  what_the_risks_are: string[];
  what_remains_uncertain: string[];
  educational_disclosure: string;
}

export interface BeginnerExplanation {
  headline: string;
  what_happened: string[];
  why_it_matters: string[];
  what_the_risks_are: string[];
  what_remains_uncertain: string[];
  verified_facts?: string[];
  assumptions_and_opinions?: string[];
  glossary: GlossaryTerm[];
  translations?: Record<string, LocalizedSummary>;
  educational_disclosure: string;
}

export interface ResearchRunDetail {
  run_id: string;
  symbol: string;
  phase: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  market_summary: {
    quote: MarketQuote;
    technicals: {
      sma_20: number | null;
      sma_50: number | null;
      annualized_volatility_pct: number | null;
      daily_volatility_pct: number | null;
      stock_return_3m_pct: number | null;
      benchmark_return_3m_pct: number | null;
      relative_strength_3m_pct: number | null;
      avg_volume_20d: number | null;
    };
    history_days: number;
  } | null;
  fundamentals: FundamentalsPackage | null;
  filings_summary: {
    feed_status: string;
    filings_count: number;
    corporate_actions_count?: number;
    corporate_actions?: Array<{
      ex_date: string;
      action_type: string;
      purpose: string;
      adjustment_factor: number | null;
    }>;
    filings: FilingSummaryItem[];
  } | null;
  news_sentiment: {
    feed_status: Record<string, string>;
    duplicates_removed: number;
    sentiment: SentimentSummary;
    multi_source_sentiment?: {
      news_score: number | null;
      filing_score: number | null;
      combined_score: number;
      combined_label: "positive" | "neutral" | "negative";
    };
  } | null;
  derived_metrics: ResearchClaim[] | null;
  validation_summary: ValidationSummary | null;
  debate_status?: string;
  beginner_summary?: BeginnerExplanation | null;
  claims: ResearchClaim[];
  evidence: EvidenceItem[];
}

export interface AgentArgumentItem {
  claim: string;
  claim_type: "factual" | "derived" | "analytical";
  evidence_ids: string[];
  citations?: CitationLink[];
  reasoning: string;
  confidence: number;
  verification_status: VerificationStatus;
  is_hallucination?: boolean;
  validation_notes: string | null;
}

export interface AgentReport {
  agent: "bull_researcher" | "bear_researcher" | "quant_researcher";
  role: string;
  summary: string;
  arguments: AgentArgumentItem[];
  risks_acknowledged: string[];
  unresolved_questions: string[];
  assumptions: string[];
  model_info: string;
  execution_mode?: string;
  error_detail?: string | null;
  execution_ms: number;
}

export interface DisagreementPoint {
  topic: string;
  bull_view: string;
  bear_view: string;
  quant_view: string | null;
  status: "unresolved" | "resolved_with_evidence";
  evidence_ids: string[];
}

export interface JudgeDecision {
  agent: "judge_agent";
  direction: "BULLISH" | "BEARISH" | "NEUTRAL";
  final_thesis: string;
  areas_of_agreement: string[];
  key_disagreements: DisagreementPoint[];
  strongest_arguments: string[];
  weak_argument_challenges?: string[];
  rejected_claims: string[];
  unresolved_uncertainties: string[];
  reasoning: string;
  evidence_ids: string[];
  model_info: string;
  execution_mode?: string;
  degraded_agents?: string[];
  execution_ms: number;
}

export interface DebateGateSummary {
  total_agent_claims: number;
  verified_claims: number;
  unverified_claims: number;
  contradicted_claims: number;
  hallucination_claims?: number;
  disagreements_preserved: number;
}

export interface CalibrationBin {
  bin_label: string;
  mean_predicted: number;
  observed_rate: number;
  count: number;
}

export interface WalkForwardMetrics {
  sample_count: number;
  brier_score: number;
  baseline_brier_score: number;
  log_loss_value: number;
  hit_rate: number;
  base_outperform_rate: number;
  calibration_bins: CalibrationBin[];
}

export interface TargetRange {
  expected_return_low_pct: number;
  expected_return_mid_pct: number;
  expected_return_high_pct: number;
  expected_excess_return_low_pct: number;
  expected_excess_return_mid_pct: number;
  expected_excess_return_high_pct: number;
  target_price_low: number | null;
  target_price_mid: number | null;
  target_price_high: number | null;
  basis: string;
}

export interface ForecastRecord {
  forecast_id: string;
  run_id: string | null;
  symbol: string;
  direction: "OUTPERFORM" | "UNDERPERFORM" | "ABSTAINED";
  probability_outperform: number | null;
  target_range?: TargetRange | null;
  benchmark: string;
  horizon_trading_days: number;
  horizon_label: string;
  headline: string;
  base_stock_close: number | null;
  base_benchmark_close: number | null;
  base_trade_date: string | null;
  evaluation_date: string;
  model_version: string;
  calibration_status: string;
  walkforward_metrics: WalkForwardMetrics | null;
  features: Record<string, number> | null;
  supporting_evidence: string[];
  citations?: CitationLink[];
  assumptions: string[];
  outcome_status: string;
  actual_stock_return_pct: number | null;
  actual_benchmark_return_pct: number | null;
  actual_excess_return_pct: number | null;
  resolved_at: string | null;
  created_at: string;
}

export interface ForecastPerformanceSummary {
  total_forecasts: number;
  pending_forecasts: number;
  resolved_forecasts: number;
  live_brier_score: number | null;
  live_hit_rate: number | null;
  avg_walkforward_brier_score: number | null;
  avg_walkforward_hit_rate: number | null;
  checked_at: string;
}

export interface MultiAgentDebateResult {
  run_id: string;
  symbol: string;
  debate_status: string;
  bull: AgentReport;
  bear: AgentReport;
  quant: AgentReport;
  judge: JudgeDecision;
  gate_summary: DebateGateSummary;
  forecast?: ForecastRecord | null;
}

export interface ResearchRunListItem {
  run_id: string;
  symbol: string;
  phase: string;
  status: string;
  created_at: string;
  completed_at: string | null;
  validation_summary: ValidationSummary | null;
}

