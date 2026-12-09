from sqlalchemy import text

from app.db import models  # noqa: F401 - ensures models are registered on Base.metadata
from app.db.session import Base, engine


async def init_db() -> None:
    """Create tables and apply idempotent additive column migrations."""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        if engine.dialect.name == "postgresql":
            statements = [
                "ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS judge_decision_json JSON;",
                "ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS debate_status VARCHAR(32) DEFAULT 'not_run';",
                "ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS previous_run_id UUID;",
                "ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS shock_context_json JSON;",
                "ALTER TABLE forecasts ADD COLUMN IF NOT EXISTS target_range_json JSON;",
                "ALTER TABLE paper_transactions ADD COLUMN IF NOT EXISTS quote_citation_json JSON;",
                "ALTER TABLE paper_transactions ADD COLUMN IF NOT EXISTS post_trade_snapshot_json JSON;",
                "CREATE INDEX IF NOT EXISTS ix_research_runs_created_at ON research_runs (created_at DESC);",
                "CREATE INDEX IF NOT EXISTS ix_forecasts_outcome_eval ON forecasts (outcome_status, evaluation_date);",
                "CREATE INDEX IF NOT EXISTS ix_paper_tx_created_at ON paper_transactions (portfolio_id, created_at DESC);",
                "CREATE INDEX IF NOT EXISTS ix_audit_logs_created_at ON audit_logs (created_at DESC);",
            ]
            for stmt in statements:
                await conn.execute(text(stmt))
