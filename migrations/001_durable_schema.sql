-- SignalDesk Durable PostgreSQL Schema & Financial Integrity Constraints
-- Reproducible & idempotent across fresh PostgreSQL instances and existing ORM schemas.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version VARCHAR(64) PRIMARY KEY,
  checksum VARCHAR(64) NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS companies (
  id UUID PRIMARY KEY,
  symbol VARCHAR(32) UNIQUE NOT NULL,
  exchange VARCHAR(16) NOT NULL DEFAULT 'NSE',
  series VARCHAR(16),
  name VARCHAR(255),
  sector VARCHAR(128),
  industry VARCHAR(128),
  isin VARCHAR(32),
  resolved_via VARCHAR(64) NOT NULL DEFAULT 'NSE_MCP',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS market_observations (
  id UUID PRIMARY KEY,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  symbol VARCHAR(32) NOT NULL,
  exchange VARCHAR(16) NOT NULL DEFAULT 'NSE',
  last_price DOUBLE PRECISION,
  open_price DOUBLE PRECISION,
  high_price DOUBLE PRECISION,
  low_price DOUBLE PRECISION,
  previous_close DOUBLE PRECISION,
  change DOUBLE PRECISION,
  percent_change DOUBLE PRECISION,
  volume BIGINT,
  week_52_high DOUBLE PRECISION,
  week_52_low DOUBLE PRECISION,
  currency VARCHAR(8) NOT NULL DEFAULT 'INR',
  event_timestamp TIMESTAMPTZ,
  fetched_at TIMESTAMPTZ NOT NULL,
  provider VARCHAR(64) NOT NULL DEFAULT 'NSE_MCP',
  delay_seconds INTEGER,
  data_status VARCHAR(24) NOT NULL DEFAULT 'available',
  raw_payload JSONB
);
CREATE INDEX IF NOT EXISTS ix_market_observations_symbol_fetched_at ON market_observations (symbol, fetched_at);

CREATE TABLE IF NOT EXISTS historical_prices (
  id UUID PRIMARY KEY,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  symbol VARCHAR(32) NOT NULL,
  exchange VARCHAR(16) NOT NULL DEFAULT 'NSE',
  trade_date DATE NOT NULL,
  open_price DOUBLE PRECISION NOT NULL,
  high_price DOUBLE PRECISION NOT NULL,
  low_price DOUBLE PRECISION NOT NULL,
  close_price DOUBLE PRECISION NOT NULL,
  volume BIGINT NOT NULL DEFAULT 0,
  provider VARCHAR(64) NOT NULL DEFAULT 'NSE_MCP',
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_hist_symbol_date_provider UNIQUE (symbol, trade_date, provider)
);
CREATE INDEX IF NOT EXISTS ix_historical_prices_symbol ON historical_prices (symbol);

CREATE TABLE IF NOT EXISTS audit_logs (
  id UUID PRIMARY KEY,
  event_type VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'info',
  actor VARCHAR(64) NOT NULL DEFAULT 'system',
  symbol VARCHAR(32),
  message TEXT NOT NULL,
  details JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_audit_logs_created_at ON audit_logs (created_at DESC);

CREATE TABLE IF NOT EXISTS sources (
  id UUID PRIMARY KEY,
  source_type VARCHAR(48) NOT NULL,
  publisher VARCHAR(128) NOT NULL,
  domain VARCHAR(255) NOT NULL,
  reliability_tier VARCHAR(32) NOT NULL DEFAULT 'secondary',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_source_type_pub_domain UNIQUE (source_type, publisher, domain)
);

CREATE TABLE IF NOT EXISTS research_runs (
  id UUID PRIMARY KEY,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  symbol VARCHAR(32) NOT NULL,
  phase VARCHAR(32) NOT NULL DEFAULT 'live',
  status VARCHAR(32) NOT NULL DEFAULT 'running',
  market_summary_json JSONB,
  fundamentals_json JSONB,
  filings_summary_json JSONB,
  news_sentiment_json JSONB,
  derived_metrics_json JSONB,
  validation_summary_json JSONB,
  judge_decision_json JSONB,
  explanation_json JSONB,
  debate_status VARCHAR(32) DEFAULT 'not_run',
  previous_run_id UUID,
  shock_context_json JSONB,
  provenance_json JSONB,
  idempotency_key VARCHAR(128),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS explanation_json JSONB;
ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS provenance_json JSONB;
ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);
CREATE INDEX IF NOT EXISTS ix_research_runs_symbol ON research_runs (symbol);
CREATE INDEX IF NOT EXISTS ix_research_runs_created_at ON research_runs (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_research_runs_idempotency ON research_runs (idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  source_id UUID REFERENCES sources(id) ON DELETE SET NULL,
  run_id UUID REFERENCES research_runs(id) ON DELETE CASCADE,
  symbol VARCHAR(32) NOT NULL,
  source_type VARCHAR(48) NOT NULL,
  publisher VARCHAR(128) NOT NULL,
  title VARCHAR(512) NOT NULL,
  document_url TEXT NOT NULL,
  document_hash VARCHAR(64) NOT NULL,
  reporting_period VARCHAR(64),
  published_at TIMESTAMPTZ,
  retrieved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  raw_text TEXT,
  storage_uri TEXT,
  byte_size INTEGER NOT NULL DEFAULT 0,
  metadata_json JSONB,
  status VARCHAR(32) NOT NULL DEFAULT 'ingested'
);
ALTER TABLE documents ADD COLUMN IF NOT EXISTS storage_uri TEXT;
ALTER TABLE documents ADD COLUMN IF NOT EXISTS byte_size INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS ix_documents_symbol ON documents (symbol);
CREATE INDEX IF NOT EXISTS ix_documents_run_id ON documents (run_id);
CREATE INDEX IF NOT EXISTS ix_documents_hash ON documents (document_hash);

CREATE TABLE IF NOT EXISTS evidence_chunks (
  id UUID PRIMARY KEY,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  run_id UUID REFERENCES research_runs(id) ON DELETE CASCADE,
  symbol VARCHAR(32) NOT NULL,
  evidence_code VARCHAR(32) NOT NULL,
  chunk_index INTEGER NOT NULL DEFAULT 0,
  page_number INTEGER,
  section VARCHAR(255),
  exact_excerpt TEXT NOT NULL,
  structured_data JSONB,
  embedding_vector JSONB,
  verification_status VARCHAR(32) NOT NULL DEFAULT 'verified_source',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_evidence_chunks_run_code ON evidence_chunks (run_id, evidence_code);

CREATE TABLE IF NOT EXISTS research_claims (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE,
  symbol VARCHAR(32) NOT NULL,
  claim_text TEXT NOT NULL,
  claim_type VARCHAR(32) NOT NULL,
  evidence_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  formula TEXT,
  inputs_json JSONB,
  computed_value DOUBLE PRECISION,
  units VARCHAR(32),
  reporting_period VARCHAR(64),
  verification_status VARCHAR(24) NOT NULL DEFAULT 'UNVERIFIED',
  validation_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_research_claims_run_id ON research_claims (run_id);

CREATE TABLE IF NOT EXISTS agent_arguments (
  id UUID PRIMARY KEY,
  run_id UUID NOT NULL REFERENCES research_runs(id) ON DELETE CASCADE,
  symbol VARCHAR(32) NOT NULL,
  agent_name VARCHAR(48) NOT NULL,
  role VARCHAR(64) NOT NULL,
  summary TEXT NOT NULL,
  arguments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  risks_acknowledged JSONB NOT NULL DEFAULT '[]'::jsonb,
  unresolved_questions JSONB NOT NULL DEFAULT '[]'::jsonb,
  assumptions JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_info VARCHAR(128) NOT NULL DEFAULT 'deterministic_evidence_v1',
  execution_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_arguments_run_agent ON agent_arguments (run_id, agent_name);

CREATE TABLE IF NOT EXISTS forecasts (
  id UUID PRIMARY KEY,
  run_id UUID REFERENCES research_runs(id) ON DELETE SET NULL,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  symbol VARCHAR(32) NOT NULL,
  direction VARCHAR(24) NOT NULL,
  probability_outperform DOUBLE PRECISION,
  benchmark VARCHAR(32) NOT NULL DEFAULT 'NIFTY 50',
  horizon_trading_days INTEGER NOT NULL DEFAULT 20,
  horizon_label VARCHAR(64) NOT NULL DEFAULT '4 weeks (20 trading sessions)',
  headline TEXT NOT NULL,
  base_stock_close DOUBLE PRECISION,
  base_benchmark_close DOUBLE PRECISION,
  base_trade_date DATE,
  evaluation_date DATE NOT NULL,
  model_version VARCHAR(64) NOT NULL DEFAULT 'walkforward_logreg_platt_v1',
  calibration_status VARCHAR(32) NOT NULL DEFAULT 'calibrated',
  walkforward_metrics_json JSONB,
  features_json JSONB,
  target_range_json JSONB,
  supporting_evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
  citations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  assumptions JSONB NOT NULL DEFAULT '[]'::jsonb,
  outcome_status VARCHAR(32) NOT NULL DEFAULT 'pending',
  actual_stock_return_pct DOUBLE PRECISION,
  actual_benchmark_return_pct DOUBLE PRECISION,
  actual_excess_return_pct DOUBLE PRECISION,
  resolved_at TIMESTAMPTZ,
  idempotency_key VARCHAR(128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE forecasts ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);
ALTER TABLE forecasts ADD COLUMN IF NOT EXISTS citations_json JSONB NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS ix_forecasts_symbol ON forecasts (symbol);
CREATE INDEX IF NOT EXISTS ix_forecasts_created_at ON forecasts (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_forecasts_idempotency ON forecasts (idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS portfolios (
  id UUID PRIMARY KEY,
  name VARCHAR(128) NOT NULL DEFAULT 'SignalDesk Paper Portfolio',
  initial_capital DOUBLE PRECISION NOT NULL DEFAULT 100000.0,
  cash_balance DOUBLE PRECISION NOT NULL DEFAULT 100000.0,
  peak_equity DOUBLE PRECISION NOT NULL DEFAULT 100000.0,
  benchmark VARCHAR(32) NOT NULL DEFAULT 'NIFTY 50',
  benchmark_start_level DOUBLE PRECISION,
  risk_rules_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS portfolio_positions (
  id UUID PRIMARY KEY,
  portfolio_id UUID NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  company_id UUID REFERENCES companies(id) ON DELETE SET NULL,
  symbol VARCHAR(32) NOT NULL,
  sector VARCHAR(128) NOT NULL DEFAULT 'Unclassified',
  quantity INTEGER NOT NULL DEFAULT 0,
  avg_cost DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  last_price DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_portfolio_symbol UNIQUE (portfolio_id, symbol)
);

CREATE TABLE IF NOT EXISTS paper_transactions (
  id UUID PRIMARY KEY,
  portfolio_id UUID NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  run_id UUID REFERENCES research_runs(id) ON DELETE SET NULL,
  symbol VARCHAR(32) NOT NULL,
  sector VARCHAR(128) NOT NULL DEFAULT 'Unclassified',
  side VARCHAR(12) NOT NULL,
  requested_allocation_pct DOUBLE PRECISION,
  quantity INTEGER NOT NULL DEFAULT 0,
  execution_price DOUBLE PRECISION NOT NULL,
  order_value DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  status VARCHAR(16) NOT NULL,
  rejection_reason TEXT,
  risk_checks_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  quote_citation_json JSONB,
  post_trade_snapshot_json JSONB,
  idempotency_key VARCHAR(128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE paper_transactions ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(128);
CREATE INDEX IF NOT EXISTS ix_paper_transactions_portfolio ON paper_transactions (portfolio_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_paper_tx_idempotency ON paper_transactions (idempotency_key) WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS market_shocks (
  id UUID PRIMARY KEY,
  symbol VARCHAR(32) NOT NULL,
  shock_type VARCHAR(32) NOT NULL,
  title VARCHAR(512) NOT NULL,
  input_text TEXT NOT NULL,
  source_url TEXT,
  source_hash VARCHAR(64) NOT NULL,
  classification VARCHAR(48) NOT NULL,
  injection_detected BOOLEAN NOT NULL DEFAULT FALSE,
  injection_patterns_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  corroboration_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  agent_response_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  portfolio_impact_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  audit_report_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_market_shocks_created_at ON market_shocks (created_at DESC);

CREATE TABLE IF NOT EXISTS api_rate_limits (
  bucket_key VARCHAR(128) PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Financial & data integrity CHECK constraints (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_portfolio_financials') THEN
    ALTER TABLE portfolios
      ADD CONSTRAINT chk_portfolio_financials
      CHECK (initial_capital > 0 AND cash_balance >= 0 AND peak_equity >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_position_nonneg') THEN
    ALTER TABLE portfolio_positions
      ADD CONSTRAINT chk_position_nonneg
      CHECK (quantity >= 0 AND avg_cost >= 0 AND last_price >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_paper_tx_integrity') THEN
    ALTER TABLE paper_transactions
      ADD CONSTRAINT chk_paper_tx_integrity
      CHECK (
        side IN ('BUY', 'SELL')
        AND status IN ('APPROVED', 'REJECTED')
        AND quantity >= 0
        AND execution_price > 0
        AND order_value >= 0
      );
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_forecast_prob_range') THEN
    ALTER TABLE forecasts
      ADD CONSTRAINT chk_forecast_prob_range
      CHECK (
        direction IN ('OUTPERFORM', 'UNDERPERFORM', 'ABSTAINED')
        AND (probability_outperform IS NULL OR (probability_outperform >= 0.05 AND probability_outperform <= 0.95))
      );
  END IF;
END $$;
