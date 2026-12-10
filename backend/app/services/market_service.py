import asyncio
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AuditLog, Company, HistoricalPrice, MarketObservation
from app.providers.base import (
    CompanyProfile,
    CompanySearchResult,
    HistoricalSeries,
    IndexQuote,
    MarketBreadth,
    MarketDataProvider,
    MarketQuote,
)


class MarketService:
    """Orchestrates live market data retrieval and PostgreSQL persistence."""

    def __init__(self, provider: MarketDataProvider) -> None:
        self.provider = provider

    async def _upsert_company(
        self,
        db: AsyncSession,
        *,
        symbol: str,
        exchange: str = "NSE",
        series: str | None = None,
        name: str | None = None,
        sector: str | None = None,
        industry: str | None = None,
        resolved_via: str = "NSE_MCP",
    ) -> Company:
        stmt = select(Company).where(Company.symbol == symbol)
        res = await db.execute(stmt)
        company = res.scalar_one_or_none()
        if company is None:
            company = Company(
                symbol=symbol,
                exchange=exchange,
                series=series,
                name=name or symbol,
                sector=sector,
                industry=industry,
                resolved_via=resolved_via,
            )
            db.add(company)
            await db.flush()
        else:
            if series and not company.series:
                company.series = series
            if name and (not company.name or company.name == company.symbol):
                company.name = name
            if sector and not company.sector:
                company.sector = sector
            if industry and not company.industry:
                company.industry = industry
        return company

    async def search_companies(self, db: AsyncSession, query: str) -> list[CompanySearchResult]:
        """Search listed companies dynamically via provider and cache resolved company records."""
        results = await self.provider.search_company(query)
        for item in results[:10]:
            await self._upsert_company(
                db,
                symbol=item.symbol,
                exchange=item.exchange,
                name=item.name,
                sector=item.sector,
                industry=item.industry,
                resolved_via=item.provider,
            )
        await db.commit()
        return results

    async def get_quote(self, db: AsyncSession, symbol: str) -> MarketQuote:
        """Fetch latest market quote for `symbol`, persisting an observation or failure audit log."""
        sym = symbol.strip().upper()
        quote = await self.provider.get_quote(sym)

        if quote.data_status == "unavailable":
            db.add(
                AuditLog(
                    event_type="market_quote_unavailable",
                    severity="warning",
                    actor="market_service",
                    symbol=sym,
                    message=quote.error_message or f"Quote unavailable for {sym}",
                    details={"provider": quote.provider, "fetched_at": quote.fetched_at.isoformat()},
                )
            )
            await db.commit()
            return quote

        company = await self._upsert_company(
            db,
            symbol=quote.symbol,
            exchange=quote.exchange,
            series=quote.series,
            resolved_via=quote.provider,
        )
        obs = MarketObservation(
            company_id=company.id,
            symbol=quote.symbol,
            exchange=quote.exchange,
            last_price=quote.last_price,
            open_price=quote.open_price,
            high_price=quote.high_price,
            low_price=quote.low_price,
            previous_close=quote.previous_close,
            change=quote.change,
            percent_change=quote.percent_change,
            volume=quote.volume,
            week_52_high=quote.week_52_high,
            week_52_low=quote.week_52_low,
            currency=quote.currency,
            event_timestamp=quote.event_timestamp,
            fetched_at=quote.fetched_at,
            provider=quote.provider,
            delay_seconds=quote.delay_seconds,
            data_status=quote.data_status,
            raw_payload=quote.model_dump(mode="json"),
        )
        db.add(obs)
        await db.commit()
        return quote

    async def get_history(self, db: AsyncSession, symbol: str, months: int = 6) -> HistoricalSeries:
        """Fetch historical OHLCV series and upsert daily bars into PostgreSQL."""
        sym = symbol.strip().upper()
        series = await self.provider.get_history(sym, months=months)
        if series.data_status == "unavailable" or not series.candles:
            db.add(
                AuditLog(
                    event_type="historical_data_unavailable",
                    severity="warning",
                    actor="market_service",
                    symbol=sym,
                    message=series.error_message or f"Historical data unavailable for {sym}",
                    details={"provider": series.provider, "months": months},
                )
            )
            await db.commit()
            return series

        company = await self._upsert_company(
            db,
            symbol=series.symbol,
            exchange=series.exchange,
            resolved_via=series.provider,
        )

        rows = [
            {
                "company_id": company.id,
                "symbol": series.symbol,
                "exchange": series.exchange,
                "trade_date": c.trade_date,
                "open_price": c.open,
                "high_price": c.high,
                "low_price": c.low,
                "close_price": c.close,
                "prev_close": c.prev_close,
                "volume": c.volume,
                "provider": series.provider,
                "fetched_at": series.fetched_at,
            }
            for c in series.candles
        ]
        dialect_name = db.bind.dialect.name if db.bind else "postgresql"
        stmt: Any
        if dialect_name == "sqlite":
            sq_stmt = sqlite_insert(HistoricalPrice).values(rows)
            stmt = sq_stmt.on_conflict_do_update(
                index_elements=["symbol", "exchange", "trade_date", "provider"],
                set_={
                    "open_price": sq_stmt.excluded.open_price,
                    "high_price": sq_stmt.excluded.high_price,
                    "low_price": sq_stmt.excluded.low_price,
                    "close_price": sq_stmt.excluded.close_price,
                    "prev_close": sq_stmt.excluded.prev_close,
                    "volume": sq_stmt.excluded.volume,
                    "fetched_at": sq_stmt.excluded.fetched_at,
                },
            )
        else:
            pg_stmt = pg_insert(HistoricalPrice).values(rows)
            stmt = pg_stmt.on_conflict_do_update(
                constraint="uq_hist_symbol_date_provider",
                set_={
                    "open_price": pg_stmt.excluded.open_price,
                    "high_price": pg_stmt.excluded.high_price,
                    "low_price": pg_stmt.excluded.low_price,
                    "close_price": pg_stmt.excluded.close_price,
                    "prev_close": pg_stmt.excluded.prev_close,
                    "volume": pg_stmt.excluded.volume,
                    "fetched_at": pg_stmt.excluded.fetched_at,
                },
            )
        await db.execute(stmt)
        await db.commit()
        return series

    async def get_company_detail(self, db: AsyncSession, symbol: str) -> dict[str, Any] | None:
        """Fetch profile, quote, and corporate actions concurrently for `symbol`."""
        sym = symbol.strip().upper()
        # Run profile/quote and corporate actions concurrently
        profile_coro = (
            self.provider.get_company_profile(sym)
            if hasattr(self.provider, "get_company_profile")
            else asyncio.sleep(0, result=None)
        )
        quote_coro = self.get_quote(db, sym)
        actions_coro = self.provider.get_corporate_actions(sym)

        profile, quote, actions = await asyncio.gather(profile_coro, quote_coro, actions_coro)

        if quote.data_status == "unavailable" and profile is None:
            return None

        if isinstance(profile, CompanyProfile):
            company_row = await self._upsert_company(
                db,
                symbol=profile.symbol,
                exchange=profile.exchange,
                series=profile.series,
                name=profile.name,
                sector=profile.sector,
                industry=profile.industry,
                resolved_via=profile.resolved_via,
            )
            await db.commit()
            company_out = CompanyProfile(
                symbol=company_row.symbol,
                exchange=company_row.exchange,
                series=company_row.series or profile.series,
                name=company_row.name,
                sector=company_row.sector,
                industry=company_row.industry,
                isin=company_row.isin,
                resolved_via=company_row.resolved_via,
            )
        else:
            res = await db.execute(select(Company).where(Company.symbol == sym))
            c = res.scalar_one_or_none()
            company_out = CompanyProfile(
                symbol=sym,
                exchange="NSE",
                series=quote.series,
                name=c.name if c else sym,
                sector=c.sector if c else None,
                industry=c.industry if c else None,
                resolved_via=quote.provider,
            )

        return {
            "company": company_out.model_dump(mode="json"),
            "quote": quote.model_dump(mode="json"),
            "corporate_actions": [a.model_dump(mode="json") for a in actions],
        }

    async def get_indices(self) -> list[IndexQuote]:
        """Retrieve broad NSE benchmark index quotes concurrently."""
        nifty50_coro = self.provider.get_index_data("NIFTY 50")
        nifty_bank_coro = self.provider.get_index_data("NIFTY BANK")
        broad_coro = (
            self.provider.get_indices("broad")
            if hasattr(self.provider, "get_indices")
            else asyncio.sleep(0, result=[])
        )
        nifty50, nifty_bank, broad = await asyncio.gather(nifty50_coro, nifty_bank_coro, broad_coro)

        by_name: dict[str, IndexQuote] = {}
        for item in [nifty50, nifty_bank, *broad]:
            if item is not None and item.index_name not in by_name:
                by_name[item.index_name] = item
        return list(by_name.values())

    async def get_market_overview(self) -> dict[str, Any]:
        """Aggregate benchmark indices, advance/decline breadth, and top movers."""
        indices_coro = self.get_indices()
        breadth_coro = self.provider.get_market_breadth()
        movers_coro = (
            self.provider.get_top_movers()
            if hasattr(self.provider, "get_top_movers")
            else asyncio.sleep(0, result=([], [], None))
        )
        indices, breadth, movers_res = await asyncio.gather(indices_coro, breadth_coro, movers_coro)
        gainers, losers, movers_updated_at = movers_res

        return {
            "fetched_at": datetime.now(UTC).isoformat(),
            "provider": "NSE_MCP",
            "indices": [i.model_dump(mode="json") for i in indices],
            "breadth": breadth.model_dump(mode="json") if isinstance(breadth, MarketBreadth) else None,
            "gainers": [g.model_dump(mode="json") for g in gainers],
            "losers": [loser.model_dump(mode="json") for loser in losers],
            "movers_updated_at": movers_updated_at.isoformat() if movers_updated_at else None,
        }
