from datetime import date, datetime, timezone

import pytest
from fastapi.testclient import TestClient

from app.api.v1 import companies as companies_api
from app.api.v1 import market as market_api
from app.db.session import get_db
from app.main import app
from app.providers.base import (
    CompanyProfile,
    CompanySearchResult,
    CorporateAction,
    HistoricalCandle,
    HistoricalSeries,
    IndexQuote,
    MarketBreadth,
    MarketDataProvider,
    MarketQuote,
)


class FakeProvider(MarketDataProvider):
    async def search_company(self, query: str) -> list[CompanySearchResult]:
        return [
            CompanySearchResult(
                symbol="INFY",
                name="Infosys Limited",
                sector="Technology",
                last_close=1850.5,
                pct_change=1.2,
                last_date="2026-12-09",
            )
        ]

    async def get_company_profile(self, symbol: str) -> CompanyProfile | None:
        if symbol.upper() == "NOPE":
            return None
        return CompanyProfile(symbol=symbol.upper(), name="Infosys Limited", sector="Technology")

    async def get_quote(self, symbol: str) -> MarketQuote:
        now = datetime.now(timezone.utc)
        if symbol.upper() == "NOPE":
            return MarketQuote(symbol="NOPE", fetched_at=now, data_status="unavailable", error_message="Not found")
        return MarketQuote(
            symbol=symbol.upper(),
            last_price=1850.5,
            previous_close=1828.5,
            change=22.0,
            percent_change=1.2,
            fetched_at=now,
            event_timestamp=now,
            delay_seconds=0,
            data_status="available",
        )

    async def get_history(self, symbol: str, months: int = 6, end_date: str = "") -> HistoricalSeries:
        now = datetime.now(timezone.utc)
        return HistoricalSeries(
            symbol=symbol.upper(),
            from_date=date(2026, 12, 8),
            to_date=date(2026, 12, 9),
            trading_days=2,
            candles=[
                HistoricalCandle(trade_date=date(2026, 12, 8), open=1820, high=1835, low=1810, close=1828.5, volume=1000),
                HistoricalCandle(trade_date=date(2026, 12, 9), open=1830, high=1855, low=1825, close=1850.5, volume=1200),
            ],
            fetched_at=now,
        )

    async def get_index_data(self, index_name: str = "NIFTY 50") -> IndexQuote | None:
        now = datetime.now(timezone.utc)
        return IndexQuote(index_name=index_name, last=25963.35, change=28.0, percent_change=0.11, fetched_at=now)

    async def get_corporate_actions(self, symbol: str) -> list[CorporateAction]:
        return [CorporateAction(ex_date="2026-10-29", action_type="DIVIDEND", purpose="Interim Dividend")]

    async def get_market_breadth(self) -> MarketBreadth | None:
        return MarketBreadth(
            trade_date="2026-12-09",
            total_stocks=3755,
            advances=1604,
            declines=2017,
            unchanged=134,
            ad_ratio=0.8,
            total_volume=5177217258,
            fetched_at=datetime.now(timezone.utc),
        )


class DummySession:
    def add(self, _obj):
        pass

    async def flush(self):
        pass

    async def commit(self):
        pass

    async def execute(self, _stmt):
        class _Res:
            def scalar_one_or_none(self):
                return None

        return _Res()


@pytest.fixture
def client():
    from app.services.market_service import MarketService

    fake_service = MarketService(provider=FakeProvider())

    async def _fake_db():
        yield DummySession()

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[companies_api.get_market_service] = lambda: fake_service
    app.dependency_overrides[market_api.get_market_service] = lambda: fake_service
    with TestClient(app) as tc:
        yield tc
    app.dependency_overrides.clear()


def test_search_and_quote_endpoints(client: TestClient):
    res = client.get("/api/v1/companies/search?q=Infosys")
    assert res.status_code == 200
    assert res.json()[0]["symbol"] == "INFY"

    quote_res = client.get("/api/v1/market/quote/INFY")
    assert quote_res.status_code == 200
    assert quote_res.json()["last_price"] == 1850.5

    bad_res = client.get("/api/v1/market/quote/NOPE")
    assert bad_res.status_code == 503

