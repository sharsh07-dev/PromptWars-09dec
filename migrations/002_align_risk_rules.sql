-- Normalize legacy paper-portfolio risk limits to canonical ARTHIQ guardrails (10/25/90/10/10)
UPDATE portfolios
SET risk_rules_json = jsonb_build_object(
      'max_single_stock_pct', 10,
      'max_sector_pct', 25,
      'max_exposure_pct', 90,
      'min_cash_reserve_pct', 10,
      'drawdown_review_threshold_pct', 10
    ),
    updated_at = NOW()
WHERE (risk_rules_json->>'max_single_stock_pct') IS NULL
   OR (risk_rules_json->>'max_single_stock_pct')::numeric > 10
   OR (risk_rules_json->>'max_sector_pct')::numeric > 25
   OR (risk_rules_json->>'drawdown_review_threshold_pct')::numeric > 10;
