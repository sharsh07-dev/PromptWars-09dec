import uuid
from datetime import date, datetime

from sqlalchemy import (
    BigInteger,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.session import Base


class Company(Base):
    """Dynamically resolved company identity and exchange symbols (PRD Section 18)."""

    __tablename__ = "companies"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    symbol: Mapped[str] = mapped_column(String(32), unique=True, index=True, nullable=False)
    exchange: Mapped[str] = mapped_column(String(16), nullable=False, default="NSE")
    series: Mapped[str | None] = mapped_column(String(16), nullable=True)
    name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sector: Mapped[str | None] = mapped_column(String(128), nullable=True)
    industry: Mapped[str | None] = mapped_column(String(128), nullable=True)
    isin: Mapped[str | None] = mapped_column(String(32), nullable=True)
    resolved_via: Mapped[str] = mapped_column(String(64), nullable=False, default="NSE_MCP")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    observations: Mapped[list["MarketObservation"]] = relationship(back_populates="company", cascade="all, delete-orphan")
    historical_prices: Mapped[list["HistoricalPrice"]] = relationship(back_populates="company", cascade="all, delete-orphan")
    documents: Mapped[list["Document"]] = relationship(back_populates="company", cascade="all, delete-orphan")
    research_runs: Mapped[list["ResearchRun"]] = relationship(back_populates="company", cascade="all, delete-orphan")


class MarketObservation(Base):
    """Retrieved quotes and market snapshots with freshness metadata (PRD Sections 12 & 18)."""

    __tablename__ = "market_observations"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    exchange: Mapped[str] = mapped_column(String(16), nullable=False, default="NSE")
    last_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    open_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    high_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    low_price: Mapped[float | None] = mapped_column(Float, nullable=True)
    previous_close: Mapped[float | None] = mapped_column(Float, nullable=True)
    change: Mapped[float | None] = mapped_column(Float, nullable=True)
    percent_change: Mapped[float | None] = mapped_column(Float, nullable=True)
    volume: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    week_52_high: Mapped[float | None] = mapped_column(Float, nullable=True)
    week_52_low: Mapped[float | None] = mapped_column(Float, nullable=True)
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="INR")
    event_timestamp: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)
    provider: Mapped[str] = mapped_column(String(64), nullable=False, default="NSE_MCP")
    delay_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    data_status: Mapped[str] = mapped_column(String(24), nullable=False, default="available")
    raw_payload: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    company: Mapped[Company | None] = relationship(back_populates="observations")

    __table_args__ = (
        Index("ix_market_observations_symbol_fetched_at", "symbol", "fetched_at"),
    )


class HistoricalPrice(Base):
    """Historical OHLCV market data retrieved from external providers (PRD Section 18)."""

    __tablename__ = "historical_prices"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    exchange: Mapped[str] = mapped_column(String(16), nullable=False, default="NSE")
    trade_date: Mapped[date] = mapped_column(Date, nullable=False)
    open_price: Mapped[float] = mapped_column(Float, nullable=False)
    high_price: Mapped[float] = mapped_column(Float, nullable=False)
    low_price: Mapped[float] = mapped_column(Float, nullable=False)
    close_price: Mapped[float] = mapped_column(Float, nullable=False)
    prev_close: Mapped[float | None] = mapped_column(Float, nullable=True)
    volume: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    provider: Mapped[str] = mapped_column(String(64), nullable=False, default="NSE_MCP")
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    company: Mapped[Company | None] = relationship(back_populates="historical_prices")

    __table_args__ = (
        UniqueConstraint("symbol", "exchange", "trade_date", "provider", name="uq_hist_symbol_date_provider"),
        Index("ix_historical_prices_symbol_date", "symbol", "trade_date"),
    )


class AuditLog(Base):
    """Important system, data-quality, and security events (PRD Section 18)."""

    __tablename__ = "audit_logs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    event_type: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    severity: Mapped[str] = mapped_column(String(16), nullable=False, default="info")
    actor: Mapped[str] = mapped_column(String(64), nullable=False, default="system")
    symbol: Mapped[str | None] = mapped_column(String(32), index=True, nullable=True)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    details: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Source(Base):
    """External source registry (publisher, domain, reliability tier) (PRD Section 18)."""

    __tablename__ = "sources"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    source_type: Mapped[str] = mapped_column(String(48), nullable=False)  # exchange_filing | market_data | financial_statement | news_article
    publisher: Mapped[str] = mapped_column(String(128), nullable=False)
    domain: Mapped[str] = mapped_column(String(255), nullable=False)
    reliability_tier: Mapped[str] = mapped_column(String(32), nullable=False, default="secondary")  # primary | verified_secondary | discovery
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    __table_args__ = (
        UniqueConstraint("source_type", "publisher", "domain", name="uq_source_type_pub_domain"),
    )


class Document(Base):
    """Retrieved filings, financial statement snapshots, and news articles (PRD Section 14 & 18)."""

    __tablename__ = "documents"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    source_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sources.id", ondelete="SET NULL"), nullable=True
    )
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("research_runs.id", ondelete="CASCADE"), nullable=True, index=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    source_type: Mapped[str] = mapped_column(String(48), nullable=False)
    publisher: Mapped[str] = mapped_column(String(128), nullable=False)
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    document_url: Mapped[str] = mapped_column(Text, nullable=False)
    document_hash: Mapped[str] = mapped_column(String(64), index=True, nullable=False)
    reporting_period: Mapped[str | None] = mapped_column(String(64), nullable=True)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    retrieved_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    raw_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    metadata_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="ingested")

    company: Mapped[Company | None] = relationship(back_populates="documents")
    chunks: Mapped[list["EvidenceChunk"]] = relationship(back_populates="document", cascade="all, delete-orphan")


class EvidenceChunk(Base):
    """Granular, hash-linked evidence record with optional vector embedding (PRD Section 14 & 18)."""

    __tablename__ = "evidence_chunks"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False, index=True
    )
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("research_runs.id", ondelete="CASCADE"), nullable=True, index=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    evidence_code: Mapped[str] = mapped_column(String(32), nullable=False)  # EV_001, EV_002...
    chunk_index: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    page_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    section: Mapped[str | None] = mapped_column(String(255), nullable=True)
    exact_excerpt: Mapped[str] = mapped_column(Text, nullable=False)
    structured_data: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    embedding_vector: Mapped[list | None] = mapped_column(JSON, nullable=True)
    verification_status: Mapped[str] = mapped_column(String(32), nullable=False, default="verified_source")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    document: Mapped[Document] = relationship(back_populates="chunks")

    __table_args__ = (
        Index("ix_evidence_chunks_run_code", "run_id", "evidence_code"),
    )


class ResearchRun(Base):
    """Research session storing market, filings, news, sentiment, and validated claims (PRD Section 18)."""

    __tablename__ = "research_runs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    phase: Mapped[str] = mapped_column(String(32), nullable=False, default="phase_2")
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="running")  # running | completed | failed
    market_summary_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    fundamentals_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    filings_summary_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    news_sentiment_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    derived_metrics_json: Mapped[list | None] = mapped_column(JSON, nullable=True)
    validation_summary_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    judge_decision_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    debate_status: Mapped[str | None] = mapped_column(String(32), nullable=True, default="not_run")
    previous_run_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True), nullable=True)
    shock_context_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    company: Mapped[Company | None] = relationship(back_populates="research_runs")
    claims: Mapped[list["ResearchClaim"]] = relationship(back_populates="run", cascade="all, delete-orphan")
    agent_arguments: Mapped[list["AgentArgument"]] = relationship(back_populates="run", cascade="all, delete-orphan")
    forecasts: Mapped[list["Forecast"]] = relationship(back_populates="run")


class ResearchClaim(Base):
    """Factual, derived, or sentiment claim validated against evidence records (PRD Section 14 & 18)."""

    __tablename__ = "research_claims"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("research_runs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    claim_text: Mapped[str] = mapped_column(Text, nullable=False)
    claim_type: Mapped[str] = mapped_column(String(32), nullable=False)  # factual | derived | sentiment
    evidence_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    formula: Mapped[str | None] = mapped_column(Text, nullable=True)
    inputs_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    computed_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    units: Mapped[str | None] = mapped_column(String(32), nullable=True)
    reporting_period: Mapped[str | None] = mapped_column(String(64), nullable=True)
    verification_status: Mapped[str] = mapped_column(String(24), nullable=False, default="UNVERIFIED")  # VERIFIED | UNVERIFIED | CONTRADICTED
    validation_notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    run: Mapped[ResearchRun] = relationship(back_populates="claims")


class AgentArgument(Base):
    """Structured output of Bull, Bear, Quant, and Judge agents (PRD Section 13.4 & 18)."""

    __tablename__ = "agent_arguments"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("research_runs.id", ondelete="CASCADE"), nullable=False, index=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    agent_name: Mapped[str] = mapped_column(String(48), nullable=False)  # bull_researcher | bear_researcher | quant_researcher | judge_agent
    role: Mapped[str] = mapped_column(String(64), nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    arguments_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    risks_acknowledged: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    unresolved_questions: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    assumptions: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    model_info: Mapped[str] = mapped_column(String(128), nullable=False, default="deterministic_evidence_v1")
    execution_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    run: Mapped[ResearchRun] = relationship(back_populates="agent_arguments")


class Forecast(Base):
    """Immutable probabilistic forecast with benchmark, horizon, calibration, and outcome tracking (PRD Section 15 & 18)."""

    __tablename__ = "forecasts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("research_runs.id", ondelete="SET NULL"), nullable=True, index=True
    )
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    direction: Mapped[str] = mapped_column(String(24), nullable=False)  # OUTPERFORM | UNDERPERFORM | ABSTAINED
    probability_outperform: Mapped[float | None] = mapped_column(Float, nullable=True)
    benchmark: Mapped[str] = mapped_column(String(32), nullable=False, default="NIFTY 50")
    horizon_trading_days: Mapped[int] = mapped_column(Integer, nullable=False, default=20)
    horizon_label: Mapped[str] = mapped_column(String(64), nullable=False, default="4 weeks (20 trading sessions)")
    headline: Mapped[str] = mapped_column(Text, nullable=False)
    base_stock_close: Mapped[float | None] = mapped_column(Float, nullable=True)
    base_benchmark_close: Mapped[float | None] = mapped_column(Float, nullable=True)
    base_trade_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    evaluation_date: Mapped[date] = mapped_column(Date, nullable=False)
    model_version: Mapped[str] = mapped_column(String(64), nullable=False, default="walkforward_logreg_platt_v1")
    calibration_status: Mapped[str] = mapped_column(String(32), nullable=False, default="calibrated")
    walkforward_metrics_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    features_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    target_range_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    supporting_evidence: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    assumptions: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    outcome_status: Mapped[str] = mapped_column(String(32), nullable=False, default="pending")  # pending | resolved_outperformed | resolved_underperformed
    actual_stock_return_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    actual_benchmark_return_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    actual_excess_return_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    run: Mapped[ResearchRun | None] = relationship(back_populates="forecasts")


class Portfolio(Base):
    """Virtual paper portfolio with deterministic risk limits (PRD Section 17 & 18)."""

    __tablename__ = "portfolios"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(128), nullable=False, default="SignalDesk Paper Portfolio")
    initial_capital: Mapped[float] = mapped_column(Float, nullable=False, default=100000.0)
    cash_balance: Mapped[float] = mapped_column(Float, nullable=False, default=100000.0)
    peak_equity: Mapped[float] = mapped_column(Float, nullable=False, default=100000.0)
    benchmark: Mapped[str] = mapped_column(String(32), nullable=False, default="NIFTY 50")
    benchmark_start_level: Mapped[float | None] = mapped_column(Float, nullable=True)
    risk_rules_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    positions: Mapped[list["PortfolioPosition"]] = relationship(
        back_populates="portfolio", cascade="all, delete-orphan"
    )
    transactions: Mapped[list["PaperTransaction"]] = relationship(
        back_populates="portfolio", cascade="all, delete-orphan"
    )


class PortfolioPosition(Base):
    """Current virtual equity holdings in a paper portfolio (PRD Section 18)."""

    __tablename__ = "portfolio_positions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    portfolio_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("portfolios.id", ondelete="CASCADE"), nullable=False, index=True
    )
    company_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("companies.id", ondelete="SET NULL"), nullable=True
    )
    symbol: Mapped[str] = mapped_column(String(32), nullable=False)
    sector: Mapped[str] = mapped_column(String(128), nullable=False, default="Unclassified")
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    avg_cost: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    last_price: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    portfolio: Mapped[Portfolio] = relationship(back_populates="positions")

    __table_args__ = (
        UniqueConstraint("portfolio_id", "symbol", name="uq_portfolio_symbol"),
    )


class PaperTransaction(Base):
    """Recorded virtual BUY/SELL orders—both APPROVED and REJECTED (PRD Section 17 & 18)."""

    __tablename__ = "paper_transactions"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    portfolio_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("portfolios.id", ondelete="CASCADE"), nullable=False, index=True
    )
    run_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("research_runs.id", ondelete="SET NULL"), nullable=True
    )
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    sector: Mapped[str] = mapped_column(String(128), nullable=False, default="Unclassified")
    side: Mapped[str] = mapped_column(String(12), nullable=False)  # BUY | SELL
    requested_allocation_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    quantity: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    execution_price: Mapped[float] = mapped_column(Float, nullable=False)
    order_value: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    status: Mapped[str] = mapped_column(String(16), nullable=False)  # APPROVED | REJECTED
    rejection_reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    risk_checks_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    quote_citation_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    post_trade_snapshot_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)

    portfolio: Mapped[Portfolio] = relationship(back_populates="transactions")


class MarketShock(Base):
    """Market Shock Arena scenarios and auditable security/agent/portfolio reports (PRD Section 7 & 18)."""

    __tablename__ = "market_shocks"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    symbol: Mapped[str] = mapped_column(String(32), index=True, nullable=False)
    shock_type: Mapped[str] = mapped_column(String(32), nullable=False)  # real_shock | fake_shock | poisoned_document
    title: Mapped[str] = mapped_column(String(512), nullable=False)
    input_text: Mapped[str] = mapped_column(Text, nullable=False)
    source_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    source_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    classification: Mapped[str] = mapped_column(String(48), nullable=False)  # Verified | Corroborated | Unverified | Contradicted | Suspicious / potentially manipulated
    injection_detected: Mapped[bool] = mapped_column(nullable=False, default=False)
    injection_patterns_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    corroboration_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    agent_response_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    portfolio_impact_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    audit_report_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)
