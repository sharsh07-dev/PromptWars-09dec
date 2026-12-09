from datetime import date, datetime, timezone

from app.providers.base import HistoricalCandle
from app.services.freshness import (
    clean_historical_candles,
    evaluate_quote_freshness,
    parse_nse_timestamp,
)


def test_parse_nse_timestamp_variants():
    dt_ist = parse_nse_timestamp("2026-12-09 15:25:00")
    assert dt_ist is not None
    assert dt_ist.tzinfo == timezone.utc
    assert dt_ist.hour == 9 and dt_ist.minute == 55

    dt_iso = parse_nse_timestamp("2026-12-09T13:43:26.988908127Z")
    assert dt_iso is not None
    assert dt_iso.year == 2026 and dt_iso.hour == 13 and dt_iso.minute == 43


def test_evaluate_quote_freshness_marks_stale_during_market_hours():
    # 10:30 IST = 05:00 UTC (market open on Wednesday 2026-12-09)
    fetched_at = datetime(2026, 12, 9, 5, 30, tzinfo=timezone.utc)
    stale_ts = datetime(2026, 12, 9, 4, 45, tzinfo=timezone.utc)  # 45 mins old
    delay, status, label = evaluate_quote_freshness(
        event_timestamp=stale_ts,
        provider_updated_at=stale_ts,
        fetched_at=fetched_at,
        stale_after_seconds=900,
    )
    assert delay == 2700
    assert status == "stale"
    assert "Stale feed" in label


def test_evaluate_quote_freshness_available_within_window():
    fetched_at = datetime(2026, 12, 9, 5, 30, tzinfo=timezone.utc)
    fresh_ts = datetime(2026, 12, 9, 5, 29, 30, tzinfo=timezone.utc)
    delay, status, label = evaluate_quote_freshness(
        event_timestamp=fresh_ts,
        provider_updated_at=fresh_ts,
        fetched_at=fetched_at,
        stale_after_seconds=900,
    )
    assert delay == 30
    assert status == "available"
    assert "1–3 minutes delayed" in label


def test_clean_historical_candles_deduplicates_and_sorts():
    candles = [
        HistoricalCandle(trade_date=date(2026, 12, 8), open=10, high=12, low=9, close=11, volume=100),
        HistoricalCandle(trade_date=date(2026, 12, 7), open=9, high=11, low=8, close=10, volume=90),
        HistoricalCandle(trade_date=date(2026, 12, 8), open=10, high=12, low=9, close=11.5, volume=120),
    ]
    cleaned, dups, out_of_order = clean_historical_candles(candles)
    assert dups == 1
    assert out_of_order is True
    assert [c.trade_date for c in cleaned] == [date(2026, 12, 7), date(2026, 12, 8)]
    assert cleaned[1].close == 11.5

