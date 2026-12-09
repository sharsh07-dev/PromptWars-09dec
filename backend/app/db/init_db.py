from sqlalchemy import text

from app.db import models  # noqa: F401 - ensures models are registered on Base.metadata
from app.db.session import Base, engine


async def init_db() -> None:
    """Create tables and apply additive Phase 3 column migrations idempotently."""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await conn.execute(
            text("ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS judge_decision_json JSON;")
        )
        await conn.execute(
            text("ALTER TABLE research_runs ADD COLUMN IF NOT EXISTS debate_status VARCHAR(32) DEFAULT 'not_run';")
        )
