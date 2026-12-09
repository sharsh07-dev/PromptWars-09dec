from datetime import datetime, time, timezone
from email.utils import parsedate_to_datetime
from zoneinfo import ZoneInfo

from app.providers.base import DataStatus, HistoricalCandle

IST = ZoneInfo("Asia/Kolkata")
NSE_OPEN = time(9, 15)
NSE_CLOSE = time(15, 30)


def parse_rss_datetime(raw: str | None, *, default_ist: bool = False) -> datetime | None:
    """Parse RFC-2822, GDELT, or NSE RSS timestamps into timezone-aware UTC datetimes."""
    if not raw:
        return None
    text = raw.strip()
    try:
        dt = parsedate_to_datetime(text)
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    tz = IST if default_ist else timezone.utc
    for fmt in (
        "%Y%m%dT%H%M%SZ",
        "%Y-%m-%dT%H:%M:%SZ",
        "%d-%b-%Y %H:%M:%S",
        "%d-%b-%Y %H:%M",
        "%Y-%m-%d %H:%M:%S",
    ):
        try:
            return datetime.strptime(text, fmt).replace(tzinfo=tz).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def parse_nse_timestamp(raw: str | None) -> datetime | None:
    """Parse NSE MCP timestamps (ISO-8601 UTC or IST local strings) into timezone-aware UTC datetimes."""
    if not raw or not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None

    # Handle nanosecond ISO strings like "2026-12-09T13:43:26.988908127Z"
    if "T" in text:
        normalized = text
        if normalized.endswith("Z"):
            normalized = normalized[:-1] + "+00:00"
        if "." in normalized:
            head, tail = normalized.split(".", 1)
            tz_idx = max(tail.find("+"), tail.find("-"))
            if tz_idx != -1:
                frac = tail[:tz_idx][:6]
                tz_part = tail[tz_idx:]
                normalized = f"{head}.{frac}{tz_part}"
            else:
                normalized = f"{head}.{tail[:6]}"
        try:
            dt = datetime.fromisoformat(normalized)
            return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
        except ValueError:
            pass

    for fmt in ("%Y-%m-%d %H:%M:%S", "%d-%b-%Y %H:%M:%S", "%d-%b-%Y %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(text, fmt)
            return dt.replace(tzinfo=IST).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def is_nse_market_open(now_utc: datetime | None = None) -> bool:
    """Return True when `now_utc` falls inside NSE cash market IST trading hours."""
    current_ist = (now_utc or datetime.now(timezone.utc)).astimezone(IST)
    if current_ist.weekday() >= 5:
        return False
    return NSE_OPEN <= current_ist.time() <= NSE_CLOSE


def evaluate_quote_freshness(
    *,
    event_timestamp: datetime | None,
    provider_updated_at: datetime | None,
    fetched_at: datetime,
    stale_after_seconds: int = 900,
    expected_delay_label: str = "Near real-time — approximately 1–3 minutes delayed",
) -> tuple[int | None, DataStatus, str]:
    """Compute delay_seconds, data_status, and human freshness label without masking stale feeds."""
    ref_ts = event_timestamp or provider_updated_at
    if ref_ts is None:
        return None, "stale", "Timestamp unavailable from provider"

    delay_seconds = max(0, int((fetched_at - ref_ts).total_seconds()))

    # Check if the provider feed itself stopped updating recently
    feed_age = max(0, int((fetched_at - provider_updated_at).total_seconds())) if provider_updated_at else delay_seconds

    if is_nse_market_open(fetched_at):
        if feed_age > stale_after_seconds:
            return delay_seconds, "stale", f"Stale feed — last updated {feed_age // 60}m ago"
        if delay_seconds <= 60:
            return delay_seconds, "available", expected_delay_label
        return delay_seconds, "delayed", expected_delay_label

    # Outside NSE trading hours: exchange snapshot reflects last session close
    if provider_updated_at and feed_age > max(stale_after_seconds, 3600):
        return delay_seconds, "stale", f"Stale feed — provider snapshot {feed_age // 60}m old"
    return delay_seconds, "delayed", "Market closed — latest NSE session snapshot (1–3m feed cadence)"


def clean_historical_candles(candles: list[HistoricalCandle]) -> tuple[list[HistoricalCandle], int, bool]:
    """Deduplicate by trade_date and enforce ascending chronological order (PRD Section 12)."""
    if not candles:
        return [], 0, False

    original_dates = [c.trade_date for c in candles]
    by_date: dict = {}
    duplicates = 0
    for c in candles:
        if c.trade_date in by_date:
            duplicates += 1
        by_date[c.trade_date] = c

    sorted_candles = [by_date[d] for d in sorted(by_date.keys())]
    deduped_original_order = []
    seen = set()
    for d in original_dates:
        if d not in seen:
            seen.add(d)
            deduped_original_order.append(d)
    out_of_order = deduped_original_order != [c.trade_date for c in sorted_candles]
    return sorted_candles, duplicates, out_of_order

