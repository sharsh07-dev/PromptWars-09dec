from abc import ABC, abstractmethod
from datetime import date, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

DataStatus = Literal["available", "delayed", "stale", "unavailable"]


class CompanySearchResult(BaseModel):
    symbol: str
    exchange: str = "NSE"
    name: str | None = None
    sector: str | None = None
    industry: str | None = None
    last_close: float | None = None
    pct_change: float | None = None
    last_date: str | None = None
    provider: str = "NSE_MCP"


class CompanyProfile(BaseModel):
    symbol: str
    exchange: str = "NSE"
    series: str | None = None
    name: str | None = None
    sector: str | None = None
    industry: str | None = None
    isin: str | None = None
    resolved_via: str = "NSE_MCP"


class MarketQuote(BaseModel):
    symbol: str
    exchange: str = "NSE"
    series: str | None = None
    last_price: float | None = None
    open_price: float | None = None
    high_price: float | None = None
    low_price: float | None = None
    previous_close: float | None = None
    change: float | None = None
    percent_change: float | None = None
    volume: int | None = None
    week_52_high: float | None = None
    week_52_low: float | None = None
    per_change_30d: float | None = None
    currency: str = "INR"
    event_timestamp: datetime | None = None
    fetched_at: datetime
    provider: str = "NSE_MCP"
    delay_seconds: int | None = None
    data_status: DataStatus = "available"
    freshness_label: str = "Near real-time — approximately 1–3 minutes delayed"
    error_message: str | None = None


class HistoricalCandle(BaseModel):
    trade_date: date
    open: float
    high: float
    low: float
    close: float
    prev_close: float | None = None
    volume: int = 0


class HistoricalSeries(BaseModel):
    symbol: str
    exchange: str = "NSE"
    from_date: date | None = None
    to_date: date | None = None
    trading_days: int = 0
    summary: dict[str, Any] = Field(default_factory=dict)
    candles: list[HistoricalCandle] = Field(default_factory=list)
    duplicate_dates_removed: int = 0
    out_of_order_fixed: bool = False
    fetched_at: datetime
    provider: str = "NSE_MCP"
    data_status: DataStatus = "available"
    error_message: str | None = None


class IndexQuote(BaseModel):
    index_name: str
    group: str | None = None
    last: float | None = None
    previous_close: float | None = None
    change: float | None = None
    percent_change: float | None = None
    open_price: float | None = None
    high_price: float | None = None
    low_price: float | None = None
    year_high: float | None = None
    year_low: float | None = None
    event_timestamp: datetime | None = None
    fetched_at: datetime
    provider: str = "NSE_MCP"
    delay_seconds: int | None = None
    data_status: DataStatus = "available"


class MarketBreadth(BaseModel):
    trade_date: str | None = None
    total_stocks: int = 0
    advances: int = 0
    declines: int = 0
    unchanged: int = 0
    ad_ratio: float | None = None
    total_volume: int = 0
    fetched_at: datetime
    provider: str = "NSE_MCP"
    data_status: DataStatus = "available"


class CorporateAction(BaseModel):
    ex_date: str
    action_type: str
    purpose: str
    adjustment_factor: float | None = None


class MarketMover(BaseModel):
    symbol: str
    series: str | None = None
    ltp: float
    prev_price: float | None = None
    percent_change: float
    open_price: float | None = None
    high_price: float | None = None
    low_price: float | None = None
    trade_quantity: str | None = None
    turnover: str | None = None


class MarketDataProvider(ABC):
    """Abstract market data provider interface (PRD Section 11.1)."""

    @abstractmethod
    async def search_company(self, query: str) -> list[CompanySearchResult]:
        pass

    @abstractmethod
    async def get_quote(self, symbol: str) -> MarketQuote:
        pass

    @abstractmethod
    async def get_history(self, symbol: str, months: int = 6, end_date: str = "") -> HistoricalSeries:
        pass

    @abstractmethod
    async def get_index_data(self, index_name: str = "NIFTY 50") -> IndexQuote | None:
        pass

    @abstractmethod
    async def get_corporate_actions(self, symbol: str) -> list[CorporateAction]:
        pass

    @abstractmethod
    async def get_market_breadth(self) -> MarketBreadth | None:
        pass

