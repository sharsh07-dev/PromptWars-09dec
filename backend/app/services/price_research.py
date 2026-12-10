import asyncio
from typing import Any

from pydantic import BaseModel

from app.providers.nse_mcp import NSEMarketDataProvider


class PriceTechnicals(BaseModel):
    """Moving averages, realized volatility, volume, and benchmark relative strength."""

    symbol: str
    sma_20: float | None = None
    sma_50: float | None = None
    annualized_volatility_pct: float | None = None
    daily_volatility_pct: float | None = None
    stock_return_3m_pct: float | None = None
    benchmark_return_3m_pct: float | None = None
    relative_strength_3m_pct: float | None = None
    avg_volume_20d: float | None = None
    latest_volume: int | None = None
    raw_sources: dict[str, Any] = {}


async def fetch_price_technicals(provider: NSEMarketDataProvider, symbol: str) -> PriceTechnicals:
    """Gather quantitative price & technical metrics from NSE Bhavcopy MCP."""
    sym = symbol.strip().upper()
    url = provider.settings.nse_bhavcopy_mcp_url

    sma20_task = provider._call_mcp_tool(url, "moving_average", {"symbol": sym, "days": 20})
    sma50_task = provider._call_mcp_tool(url, "moving_average", {"symbol": sym, "days": 50})
    vol_task = provider._call_mcp_tool(url, "get_volatility", {"symbol": sym, "days": 60})
    vs_idx_task = provider._call_mcp_tool(
        url, "get_stock_vs_index", {"symbol": sym, "indexName": "NIFTY 50", "months": 3, "date": ""}
    )
    volume_task = provider._call_mcp_tool(url, "get_volume_analysis", {"symbol": sym, "days": 20})

    gathered: list[Any] = await asyncio.gather(
        sma20_task, sma50_task, vol_task, vs_idx_task, volume_task, return_exceptions=True
    )
    sma20, sma50, vol, vs_idx, vol_an = gathered

    def _pick_scalar(val: Any, *keys: str) -> float | None:
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            return round(float(val), 4)
        if not isinstance(val, dict):
            return None
        for k in keys:
            if k in val and val[k] is not None:
                try:
                    return round(float(val[k]), 4)
                except (TypeError, ValueError):
                    pass
            for sub in val.values():
                if isinstance(sub, dict) and k in sub and sub[k] is not None:
                    try:
                        return round(float(sub[k]), 4)
                    except (TypeError, ValueError):
                        pass
        return None

    stock_ret_3m = None
    bench_ret_3m = None
    rel_strength_3m = None
    if isinstance(vs_idx, dict):
        if isinstance(vs_idx.get("stock"), dict):
            stock_ret_3m = _pick_scalar(vs_idx["stock"], "return_pct")
        if isinstance(vs_idx.get("index"), dict):
            bench_ret_3m = _pick_scalar(vs_idx["index"], "return_pct")
        rel_strength_3m = _pick_scalar(vs_idx, "outperformance_pct_points", "outperformance_pct", "alpha_pct")

    return PriceTechnicals(
        symbol=sym,
        sma_20=_pick_scalar(sma20, "sma", "moving_average", "ma", "value"),
        sma_50=_pick_scalar(sma50, "sma", "moving_average", "ma", "value"),
        annualized_volatility_pct=_pick_scalar(vol, "annualized_volatility_pct", "annualizedVolatility", "annualized_volatility"),
        daily_volatility_pct=_pick_scalar(vol, "daily_volatility_pct", "dailyVolatility", "daily_volatility"),
        stock_return_3m_pct=stock_ret_3m,
        benchmark_return_3m_pct=bench_ret_3m,
        relative_strength_3m_pct=rel_strength_3m,
        avg_volume_20d=_pick_scalar(vol_an, "avg_volume", "average_volume", "avgDailyVolume"),
        latest_volume=int(_pick_scalar(vol_an, "latest_volume", "last_volume") or 0) or None,
        raw_sources={
            "sma20": sma20 if not isinstance(sma20, Exception) else {"error": str(sma20)},
            "sma50": sma50 if not isinstance(sma50, Exception) else {"error": str(sma50)},
            "volatility": vol if isinstance(vol, dict) else {"error": str(vol)},
            "vs_nifty50": vs_idx if isinstance(vs_idx, dict) else {"error": str(vs_idx)},
            "volume": vol_an if isinstance(vol_an, dict) else {"error": str(vol_an)},
        },
    )
