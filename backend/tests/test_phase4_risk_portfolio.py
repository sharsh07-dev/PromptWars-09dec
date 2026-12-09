from fastapi.testclient import TestClient

from app.api.v1 import portfolio as portfolio_api
from app.db.session import get_db
from app.main import app
from app.services.risk_engine import (
    DeterministicRiskEngine,
    PortfolioSnapshot,
    PositionSnapshot,
    RiskRules,
)


def test_risk_engine_approves_compliant_buy():
    snapshot = PortfolioSnapshot(cash_balance=100000.0, peak_equity=100000.0, positions=[])
    rules = RiskRules()
    res = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="INFY",
        sector="Technology",
        side="BUY",
        execution_price=1250.0,
        allocation_pct=8.0,
    )
    assert res.approved is True
    assert res.decision == "APPROVED"
    assert res.quantity == 6  # floor(8000 / 1250) = 6
    assert res.order_value == 7500.0
    assert all(c.passed for c in res.checks)


def test_risk_engine_rejects_single_stock_over_10_pct():
    snapshot = PortfolioSnapshot(cash_balance=100000.0, peak_equity=100000.0, positions=[])
    rules = RiskRules()
    res = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="RELIANCE",
        sector="Energy",
        side="BUY",
        execution_price=1300.0,
        allocation_pct=15.0,
    )
    assert res.approved is False
    assert res.decision == "REJECTED"
    assert any("Single-stock allocation" in r for r in res.rejection_reasons)


def test_risk_engine_rejects_sector_over_25_pct():
    snapshot = PortfolioSnapshot(
        cash_balance=80000.0,
        peak_equity=100000.0,
        positions=[
            PositionSnapshot(symbol="INFY", sector="Technology", quantity=10, last_price=1000.0),
            PositionSnapshot(symbol="TCS", sector="Technology", quantity=10, last_price=1000.0),
        ],
    )
    rules = RiskRules()
    # Technology already at 20%; adding 8% pushes Technology to ~28% > 25%
    res = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="HCLTECH",
        sector="Technology",
        side="BUY",
        execution_price=1000.0,
        allocation_pct=8.0,
    )
    assert res.approved is False
    assert any("Sector exposure for Technology" in r for r in res.rejection_reasons)


def test_risk_engine_rejects_cash_reserve_and_exposure_violation():
    snapshot = PortfolioSnapshot(
        cash_balance=15000.0,
        peak_equity=100000.0,
        positions=[
            PositionSnapshot(symbol="A", sector="Finance", quantity=10, last_price=8500.0),
        ],
    )
    rules = RiskRules()
    # Buying 8% (₹8,000) drops cash from 15% -> 7% (< 10% min reserve) and exposure -> 93% (> 90%)
    res = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="B",
        sector="Energy",
        side="BUY",
        execution_price=1000.0,
        allocation_pct=8.0,
    )
    assert res.approved is False
    assert any("cash reserve" in r.lower() for r in res.rejection_reasons)
    assert any("portfolio exposure" in r.lower() for r in res.rejection_reasons)


def test_risk_engine_rejects_during_drawdown_breach():
    snapshot = PortfolioSnapshot(
        cash_balance=88000.0,
        peak_equity=100000.0,  # 12% drawdown >= 10% threshold
        positions=[],
    )
    rules = RiskRules()
    res = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="INFY",
        sector="Technology",
        side="BUY",
        execution_price=1250.0,
        allocation_pct=5.0,
    )
    assert res.approved is False
    assert any("drawdown" in r.lower() for r in res.rejection_reasons)


def test_risk_engine_rejects_short_sell_and_missing_price():
    snapshot = PortfolioSnapshot(cash_balance=100000.0, peak_equity=100000.0, positions=[])
    rules = RiskRules()

    sell_res = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="INFY",
        sector="Technology",
        side="SELL",
        execution_price=1250.0,
        requested_quantity=2,
    )
    assert sell_res.approved is False
    assert any("Insufficient holdings" in r for r in sell_res.rejection_reasons)

    no_px = DeterministicRiskEngine.evaluate(
        snapshot=snapshot,
        rules=rules,
        symbol="INFY",
        sector="Technology",
        side="BUY",
        execution_price=None,
        allocation_pct=5.0,
    )
    assert no_px.approved is False


def test_portfolio_api_endpoints():
    fake_portfolio = {
        "portfolio_id": "22222222-2222-2222-2222-222222222222",
        "name": "SignalDesk Paper Portfolio",
        "paper_trading_only": True,
        "initial_capital": 100000.0,
        "cash_balance": 92500.0,
        "invested_value": 7500.0,
        "total_equity": 100000.0,
        "peak_equity": 100000.0,
        "cash_pct": 92.5,
        "exposure_pct": 7.5,
        "total_pnl": 0.0,
        "total_pnl_pct": 0.0,
        "drawdown_pct": 0.0,
        "benchmark": "NIFTY 50",
        "benchmark_start_level": 25900.0,
        "benchmark_current_level": 25963.35,
        "benchmark_return_pct": 0.24,
        "risk_rules": RiskRules().model_dump(mode="json"),
        "positions": [],
        "sector_exposure": [],
        "transactions": [],
        "updated_at": "2026-12-09T14:50:00Z",
    }

    class FakePortfolioService:
        async def get_portfolio_summary(self, _db):
            return fake_portfolio

        async def propose_allocation(self, _db, **_kwargs):
            return {
                "validation": {"approved": True, "decision": "APPROVED"},
                "transaction_id": "33333333-3333-3333-3333-333333333333",
                "portfolio": fake_portfolio,
            }

        async def reset_portfolio(self, _db):
            return fake_portfolio

    async def _fake_db():
        yield object()

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[portfolio_api.get_portfolio_service] = lambda: FakePortfolioService()
    with TestClient(app) as client:
        assert client.get("/api/v1/portfolio").status_code == 200
        assert client.get("/api/v1/portfolio/positions").status_code == 200
        assert client.get("/api/v1/portfolio/performance").status_code == 200
        alloc = client.post("/api/v1/portfolio/allocations", json={"symbol": "INFY", "side": "BUY", "allocation_pct": 8})
        assert alloc.status_code == 200
        assert alloc.json()["validation"]["decision"] == "APPROVED"
        assert client.post("/api/v1/portfolio/reset").status_code == 200
    app.dependency_overrides.clear()

