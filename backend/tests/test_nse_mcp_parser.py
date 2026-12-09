import json

import httpx
import pytest
import respx

from app.config import Settings
from app.providers.nse_mcp import NSEMarketDataProvider


@pytest.mark.asyncio
async def test_get_quote_normalizes_nse_mcp_payload():
    settings = Settings()
    provider = NSEMarketDataProvider(settings=settings)

    mcp_payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "content": [
                {
                    "type": "text",
                    "text": json.dumps(
                        {
                            "updatedAt": "2026-12-09T13:43:26.988908127Z",
                            "stock": {
                                "symbol": "RELIANCE",
                                "series": "EQ",
                                "openPrice": 1322.1,
                                "highPrice": 1326.4,
                                "lowPrice": 1298.1,
                                "preClosePrice": 1327.1,
                                "lastTradedPrice": 1324.9,
                                "change": -2.2,
                                "perChange": -0.17,
                                "volume": 22520783,
                                "fiftyTwoWeekHigh": 1611.8,
                                "fiftyTwoWeekLow": 1152.2,
                                "perChange30d": 0.04,
                                "latestTimestamp": "2026-12-09 16:00:28",
                            },
                        }
                    ),
                }
            ]
        },
    }

    with respx.mock(assert_all_called=True) as mock:
        mock.post(settings.nse_cmmkt_mcp_url).mock(return_value=httpx.Response(200, json=mcp_payload))
        quote = await provider.get_quote("reliance")

    assert quote.symbol == "RELIANCE"
    assert quote.last_price == 1324.9
    assert quote.provider == "NSE_MCP"
    assert quote.currency == "INR"
    assert quote.data_status in {"available", "delayed", "stale"}
    assert quote.event_timestamp is not None


@pytest.mark.asyncio
async def test_get_quote_returns_unavailable_on_provider_error():
    settings = Settings()
    provider = NSEMarketDataProvider(settings=settings)

    with respx.mock() as mock:
        mock.post(settings.nse_cmmkt_mcp_url).mock(return_value=httpx.Response(503, text="Service Unavailable"))
        quote = await provider.get_quote("INVALIDSYM")

    assert quote.data_status == "unavailable"
    assert quote.last_price is None
    assert quote.error_message is not None

