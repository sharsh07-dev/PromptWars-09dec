import math
from datetime import UTC, date, datetime, timedelta

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api.v1 import forecasts as forecasts_api
from app.db.models import Forecast
from app.db.session import get_db
from app.main import app
from app.providers.base import HistoricalCandle, HistoricalSeries
from app.services.forecast_engine import _fit_platt_calibrator, compute_walkforward_forecast
from app.services.forecast_service import ForecastService


def _synthetic_series(days: int = 260):
    start = date(2025, 1, 1)
    stock_candles = []
    index_rows = []
    d = start
    px = 1000.0
    idx = 22000.0
    count = 0
    while count < days:
        if d.weekday() < 5:
            # Oscillating regime so both outperform & underperform targets exist
            wave = math.sin(count / 12.0) * 0.015
            px = px * (1.0 + 0.0005 + wave)
            idx = idx * (1.0 + 0.0003 + wave * 0.3)
            stock_candles.append(
                HistoricalCandle(
                    trade_date=d,
                    open=round(px * 0.995, 2),
                    high=round(px * 1.01, 2),
                    low=round(px * 0.99, 2),
                    close=round(px, 2),
                    volume=1_000_000 + (count % 5) * 100_000,
                )
            )
            index_rows.append({"date": d.isoformat(), "close": round(idx, 2)})
            count += 1
        d += timedelta(days=1)
    return stock_candles, index_rows


def test_walkforward_forecast_produces_calibrated_probability_and_direction():
    candles, index_rows = _synthetic_series(260)
    res = compute_walkforward_forecast(
        symbol="INFY",
        stock_candles=candles,
        index_rows=index_rows,
    )
    assert res.calibration_status == "calibrated"
    assert res.direction in {"OUTPERFORM", "UNDERPERFORM"}
    assert res.probability_outperform is not None
    assert 0.05 <= res.probability_outperform <= 0.95
    assert "4 weeks (20 trading sessions)" in res.headline
    assert res.walkforward_metrics is not None
    assert res.walkforward_metrics.sample_count >= 35
    assert 0.0 <= res.walkforward_metrics.brier_score <= 1.0
    assert res.walkforward_metrics.brier_score <= res.walkforward_metrics.baseline_brier_score
    assert isinstance(res.walkforward_metrics.brier_skill_score, float)
    assert len(res.walkforward_metrics.factor_contributions) == 7
    assert "rsi_14" in res.features and 0.0 <= res.features["rsi_14"] <= 100.0
    assert 0.0 <= res.walkforward_metrics.hit_rate <= 1.0


def test_walkforward_forecast_abstains_when_history_insufficient():
    candles, index_rows = _synthetic_series(80)
    res = compute_walkforward_forecast(
        symbol="NEWIPO",
        stock_candles=candles,
        index_rows=index_rows,
    )
    assert res.calibration_status == "abstained_insufficient_data"
    assert res.direction == "ABSTAINED"
    assert res.probability_outperform is None


def test_forecast_api_endpoints():
    sample_forecast = {
        "forecast_id": "11111111-1111-1111-1111-111111111111",
        "run_id": None,
        "symbol": "INFY",
        "direction": "OUTPERFORM",
        "probability_outperform": 0.62,
        "benchmark": "NIFTY 50",
        "horizon_trading_days": 20,
        "horizon_label": "4 weeks (20 trading sessions)",
        "headline": "62.0% estimated probability that INFY will beat NIFTY 50 over the next 4 weeks (20 trading sessions).",
        "evaluation_date": "2027-01-06",
        "model_version": "walkforward_logreg_platt_v1",
        "calibration_status": "calibrated",
        "outcome_status": "pending",
    }

    class FakeForecastService:
        async def commit_forecast(self, _db, **_kwargs):
            return sample_forecast

        async def list_forecasts(self, _db, symbol=None):
            return [sample_forecast]

        async def get_performance(self, _db):
            return {
                "total_forecasts": 1,
                "pending_forecasts": 1,
                "resolved_forecasts": 0,
                "live_brier_score": None,
                "live_hit_rate": None,
                "avg_walkforward_brier_score": 0.21,
                "avg_walkforward_hit_rate": 0.64,
                "checked_at": "2026-12-09T14:30:00Z",
            }

    async def _fake_db():
        yield object()

    app.dependency_overrides[get_db] = _fake_db
    app.dependency_overrides[forecasts_api.get_forecast_service] = lambda: FakeForecastService()
    with TestClient(app) as client:
        c_res = client.post("/api/v1/forecasts/commit", json={"symbol": "INFY"})
        assert c_res.status_code == 200
        assert c_res.json()["probability_outperform"] == 0.62

        l_res = client.get("/api/v1/forecasts")
        assert l_res.status_code == 200
        assert len(l_res.json()) == 1

        p_res = client.get("/api/v1/forecasts/performance")
        assert p_res.status_code == 200
        assert p_res.json()["avg_walkforward_brier_score"] == 0.21
    app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_evaluate_matured_forecasts_resolves_outcomes_accurately():
    import uuid

    matured = Forecast(
        id=uuid.uuid4(),
        symbol="INFY",
        direction="OUTPERFORM",
        probability_outperform=0.65,
        benchmark="NIFTY 50",
        horizon_trading_days=20,
        horizon_label="4 weeks (20 trading sessions)",
        headline="65% beat",
        base_stock_close=1000.0,
        base_benchmark_close=20000.0,
        base_trade_date=date(2026, 10, 1),
        evaluation_date=date(2026, 10, 29),
        model_version="walkforward_logreg_platt_v1",
        calibration_status="calibrated",
        outcome_status="pending",
        supporting_evidence=["EV_FCAST_001"],
        assumptions=[],
    )

    class FakeMarketProvider:
        async def get_index_history(self, _index_name: str = "NIFTY 50", months: int = 12):
            return [{"date": "2026-10-29", "close": 20400.0}]  # +2%

        async def get_history(self, symbol: str, months: int = 12):
            return HistoricalSeries(
                symbol=symbol,
                candles=[
                    HistoricalCandle(
                        trade_date=date(2026, 10, 29),
                        open=1080,
                        high=1100,
                        low=1070,
                        close=1100.0,  # +10% -> +8% excess vs NIFTY 50
                        volume=100000,
                    )
                ],
                fetched_at=datetime.now(UTC),
            )

    class FakeSession:
        async def execute(self, _stmt):
            class _Scalars:
                def all(self):
                    return [matured]

            class _Res:
                def scalars(self):
                    return _Scalars()

            return _Res()

        def add(self, _obj):
            pass

        async def commit(self):
            pass

    svc = ForecastService(market_provider=FakeMarketProvider())  # type: ignore[arg-type]
    out = await svc.evaluate_matured_forecasts(FakeSession())  # type: ignore[arg-type]
    assert out["evaluated_count"] == 1
    assert matured.outcome_status == "resolved_outperformed"
    assert matured.actual_stock_return_pct == 10.0
    assert matured.actual_benchmark_return_pct == 2.0
    assert matured.actual_excess_return_pct == 8.0


def test_platt_calibrator_blocks_negative_slope_noise_inversion():
    # Anti-correlated raw logits would invert predictions without monotonic non-negative guard
    raw_probs = [0.85, 0.80, 0.20, 0.15] * 10
    targets = [0, 0, 1, 1] * 10
    calibrator, oos_cal, metrics = _fit_platt_calibrator(raw_probs, targets)
    assert metrics.brier_score == metrics.baseline_brier_score
    assert metrics.brier_skill_score == 0.0
    assert abs(float(calibrator.predict_proba(np.array([[0.85]]))[0][1]) - 0.5) < 1e-6
    assert all(abs(float(p) - 0.5) < 1e-6 for p in oos_cal)

