export type ShockType = "real_shock" | "fake_shock" | "poisoned_document";

export type ShockClassification =
  | "Verified"
  | "Corroborated"
  | "Unverified"
  | "Contradicted"
  | "Suspicious / potentially manipulated";

export interface MarketShockRecord {
  shock_id: string;
  symbol: string;
  shock_type: ShockType;
  title: string;
  input_text: string;
  source_url: string | null;
  source_hash: string;
  classification: ShockClassification;
  injection_detected: boolean;
  injection_patterns: string[];
  corroboration: {
    classification: ShockClassification;
    primary_source_available: boolean;
    independent_corroboration_count: number;
    corroborating_publishers: string[];
    dates_and_numbers_consistent: boolean;
    company_or_macro_match: boolean;
    contradiction_details: string[];
    reasoning: string;
  };
  agent_response: {
    thesis_updated: boolean;
    debate_executed?: boolean;
    previous_run_id?: string | null;
    updated_run_id?: string | null;
    judge_direction?: string;
    bull_reaction: string;
    bear_reaction: string;
    quant_reaction: string;
    judge_decision: string;
    localized_summary?: { hi?: string; mr?: string };
    forecast_before?: { direction: string; probability_outperform: number | null; headline?: string } | null;
    forecast_after?: { direction: string; probability_outperform: number | null; headline?: string } | null;
  };
  portfolio_impact: {
    risk_limits_modified: boolean;
    sector: string;
    sector_exposure_pct: number;
    stress_test_minus_10pct?: { stressed_drawdown_pct: number } | null;
    recommended_action: string;
  };
  audit_report: {
    timestamp: string;
    source_url_verified?: boolean;
    source_url_reason?: string | null;
    quarantined_fragments?: string[];
  };
  created_at: string;
}

export interface AuditLogRecord {
  id: string;
  event_type: string;
  severity: string;
  actor: string;
  symbol: string | null;
  message: string;
  details: Record<string, unknown> | null;
  created_at: string;
}

