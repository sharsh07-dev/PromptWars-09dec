import asyncio
import uuid
from datetime import UTC, datetime
from typing import Any, Literal

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AuditLog, Company, PaperTransaction, Portfolio, PortfolioPosition
from app.providers.base import IndexQuote, MarketQuote
from app.providers.nse_mcp import NSEMarketDataProvider
from app.services.market_service import MarketService
from app.services.risk_engine import (
    DeterministicRiskEngine,
    PortfolioSnapshot,
    PositionSnapshot,
    RiskRules,
    RiskValidationResult,
)


class PortfolioService:
    """Manages virtual paper portfolio, live mark-to-market, and deterministic risk checks."""

    def __init__(self, market_provider: NSEMarketDataProvider | None = None) -> None:
        self.market_provider = market_provider or NSEMarketDataProvider()

    async def get_or_create_portfolio(self, db: AsyncSession, *, lock_for_update: bool = False) -> Portfolio:
        """Load the default paper portfolio, optionally locking the row against concurrent balance races."""
        stmt = select(Portfolio).order_by(Portfolio.created_at.asc()).limit(1)
        if lock_for_update and db.bind and db.bind.dialect.name == "postgresql":
            stmt = stmt.with_for_update()
        res = await db.execute(stmt)
        portfolio = res.scalar_one_or_none()
        if portfolio is not None:
            return portfolio

        idx = await self.market_provider.get_index_data("NIFTY 50")
        rules = RiskRules()
        portfolio = Portfolio(
            name="SignalDesk Paper Portfolio",
            initial_capital=rules.starting_capital,
            cash_balance=rules.starting_capital,
            peak_equity=rules.starting_capital,
            benchmark="NIFTY 50",
            benchmark_start_level=idx.last if idx and idx.last else None,
            risk_rules_json=rules.model_dump(mode="json"),
        )
        db.add(portfolio)
        await db.commit()
        await db.refresh(portfolio)
        return portfolio

    async def _load_positions(self, db: AsyncSession, portfolio_id: uuid.UUID) -> list[PortfolioPosition]:
        res = await db.execute(
            select(PortfolioPosition)
            .where(PortfolioPosition.portfolio_id == portfolio_id, PortfolioPosition.quantity > 0)
            .order_by(PortfolioPosition.symbol.asc())
        )
        return list(res.scalars().all())

    async def _refresh_positions_mtm(
        self, db: AsyncSession, portfolio: Portfolio, positions: list[PortfolioPosition]
    ) -> float | None:
        """Mark held positions to latest NSE MCP quotes and return current NIFTY 50 level."""
        quote_tasks = [self.market_provider.get_quote(pos.symbol) for pos in positions]
        idx_task = self.market_provider.get_index_data(portfolio.benchmark)
        results = await asyncio.gather(*quote_tasks, idx_task, return_exceptions=True)

        idx_res = results[-1]
        current_nifty = idx_res.last if isinstance(idx_res, IndexQuote) else None

        for pos, q in zip(positions, results[:-1], strict=False):
            if isinstance(q, MarketQuote) and q.last_price and q.last_price > 0:
                pos.last_price = float(q.last_price)

        if portfolio.benchmark_start_level is None and current_nifty:
            portfolio.benchmark_start_level = float(current_nifty)

        invested = sum(p.quantity * p.last_price for p in positions)
        total_eq = round(portfolio.cash_balance + invested, 2)
        if total_eq > portfolio.peak_equity:
            portfolio.peak_equity = total_eq

        await db.commit()
        return float(current_nifty) if current_nifty else None

    def _build_snapshot(self, portfolio: Portfolio, positions: list[PortfolioPosition]) -> PortfolioSnapshot:
        return PortfolioSnapshot(
            cash_balance=portfolio.cash_balance,
            peak_equity=portfolio.peak_equity,
            positions=[
                PositionSnapshot(
                    symbol=p.symbol,
                    sector=p.sector,
                    quantity=p.quantity,
                    last_price=p.last_price,
                )
                for p in positions
            ],
        )

    async def get_portfolio_summary(self, db: AsyncSession) -> dict[str, Any]:
        """Compute mark-to-market portfolio valuation, sector weights, drawdown, and history."""
        portfolio = await self.get_or_create_portfolio(db)
        positions = await self._load_positions(db, portfolio.id)
        current_nifty = await self._refresh_positions_mtm(db, portfolio, positions)
        snapshot = self._build_snapshot(portfolio, positions)
        rules = RiskRules.model_validate(portfolio.risk_rules_json or {})

        tx_res = await db.execute(
            select(PaperTransaction)
            .where(PaperTransaction.portfolio_id == portfolio.id)
            .order_by(PaperTransaction.created_at.desc())
            .limit(30)
        )
        transactions = [
            {
                "id": str(t.id),
                "symbol": t.symbol,
                "sector": t.sector,
                "side": t.side,
                "requested_allocation_pct": t.requested_allocation_pct,
                "quantity": t.quantity,
                "execution_price": t.execution_price,
                "order_value": t.order_value,
                "status": t.status,
                "rejection_reason": t.rejection_reason,
                "risk_checks": t.risk_checks_json,
                "quote_citation": t.quote_citation_json,
                "post_trade_snapshot": t.post_trade_snapshot_json,
                "created_at": t.created_at.isoformat(),
            }
            for t in tx_res.scalars().all()
        ]

        total_eq = snapshot.total_equity
        invested = snapshot.invested_value
        pnl = round(total_eq - portfolio.initial_capital, 2)
        pnl_pct = round((pnl / portfolio.initial_capital) * 100.0, 2) if portfolio.initial_capital else 0.0
        cash_pct = round((portfolio.cash_balance / total_eq) * 100.0, 2) if total_eq > 0 else 100.0
        exposure_pct = round((invested / total_eq) * 100.0, 2) if total_eq > 0 else 0.0

        bench_ret_pct = None
        if portfolio.benchmark_start_level and current_nifty and portfolio.benchmark_start_level > 0:
            bench_ret_pct = round(
                ((current_nifty - portfolio.benchmark_start_level) / portfolio.benchmark_start_level) * 100.0,
                2,
            )

        # Sector exposure breakdown
        sector_map: dict[str, float] = {}
        for p in positions:
            mv = p.quantity * p.last_price
            sector_map[p.sector] = round(sector_map.get(p.sector, 0.0) + mv, 2)
        sector_exposure = [
            {
                "sector": sec,
                "market_value": val,
                "allocation_pct": round((val / total_eq) * 100.0, 2) if total_eq > 0 else 0.0,
                "limit_pct": rules.max_sector_pct,
            }
            for sec, val in sorted(sector_map.items(), key=lambda kv: kv[1], reverse=True)
        ]

        pos_list = []
        for p in positions:
            mv = round(p.quantity * p.last_price, 2)
            cost_basis = round(p.quantity * p.avg_cost, 2)
            upnl = round(mv - cost_basis, 2)
            upnl_pct = round((upnl / cost_basis) * 100.0, 2) if cost_basis > 0 else 0.0
            pos_list.append(
                {
                    "id": str(p.id),
                    "symbol": p.symbol,
                    "sector": p.sector,
                    "quantity": p.quantity,
                    "avg_cost": round(p.avg_cost, 2),
                    "last_price": round(p.last_price, 2),
                    "market_value": mv,
                    "allocation_pct": round((mv / total_eq) * 100.0, 2) if total_eq > 0 else 0.0,
                    "unrealized_pnl": upnl,
                    "unrealized_pnl_pct": upnl_pct,
                }
            )

        return {
            "portfolio_id": str(portfolio.id),
            "name": portfolio.name,
            "paper_trading_only": True,
            "initial_capital": portfolio.initial_capital,
            "cash_balance": round(portfolio.cash_balance, 2),
            "invested_value": invested,
            "total_equity": total_eq,
            "peak_equity": round(portfolio.peak_equity, 2),
            "cash_pct": cash_pct,
            "exposure_pct": exposure_pct,
            "total_pnl": pnl,
            "total_pnl_pct": pnl_pct,
            "drawdown_pct": snapshot.drawdown_pct,
            "benchmark": portfolio.benchmark,
            "benchmark_start_level": portfolio.benchmark_start_level,
            "benchmark_current_level": current_nifty,
            "benchmark_return_pct": bench_ret_pct,
            "risk_rules": rules.model_dump(mode="json"),
            "positions": pos_list,
            "sector_exposure": sector_exposure,
            "transactions": transactions,
            "updated_at": datetime.now(UTC).isoformat(),
        }

    async def _resolve_live_quote_context(
        self,
        db: AsyncSession,
        sym: str,
        run_id: uuid.UUID | None,
    ) -> tuple[float | None, str, dict[str, Any]]:
        """Fetch live quote & sector for an NSE symbol and build an immutable citation snapshot."""
        market_svc = MarketService(provider=self.market_provider)
        detail = await market_svc.get_company_detail(db, sym)
        quote = detail["quote"] if detail else {}
        comp_info = detail["company"] if detail else {}
        live_price_raw = quote.get("last_price") if quote.get("data_status") != "unavailable" else None
        live_price = float(live_price_raw) if live_price_raw is not None else None
        sector = comp_info.get("sector") or "Unclassified"

        if sector == "Unclassified":
            c_res = await db.execute(select(Company).where(Company.symbol == sym))
            c_row = c_res.scalar_one_or_none()
            if c_row and c_row.sector:
                sector = c_row.sector

        quote_citation = {
            "document_title": f"{sym} Live NSE Market Quote Snapshot",
            "document_url": "https://mcp.nseindia.in/cmmkt/mcp",
            "publisher": quote.get("provider", "NSE_MCP"),
            "passage": (
                f"{sym} NSE Quote: Last Price ₹{live_price}, Prev Close ₹{quote.get('previous_close')}, "
                f"Status={quote.get('data_status')}, EventTime={quote.get('event_timestamp')}"
                if live_price
                else f"Quote unavailable for {sym}: {quote.get('error_message')}"
            ),
            "retrieved_at": quote.get("fetched_at"),
            "run_id": str(run_id) if run_id else None,
        }
        return live_price, sector, quote_citation

    async def _apply_approved_order(
        self,
        db: AsyncSession,
        portfolio: Portfolio,
        positions: list[PortfolioPosition],
        *,
        sym: str,
        sector: str,
        side: Literal["BUY", "SELL"],
        validation: RiskValidationResult,
    ) -> list[PortfolioPosition]:
        """Apply an approved virtual BUY or SELL order to portfolio cash and holdings."""
        if side == "BUY":
            portfolio.cash_balance = round(portfolio.cash_balance - validation.order_value, 2)
            existing = next((p for p in positions if p.symbol == sym), None)
            if existing is None:
                comp_res = await db.execute(select(Company).where(Company.symbol == sym))
                comp_obj = comp_res.scalar_one_or_none()
                new_pos = PortfolioPosition(
                    portfolio_id=portfolio.id,
                    company_id=comp_obj.id if comp_obj else None,
                    symbol=sym,
                    sector=sector,
                    quantity=validation.quantity,
                    avg_cost=validation.execution_price,
                    last_price=validation.execution_price,
                )
                db.add(new_pos)
                positions.append(new_pos)
                return positions

            total_qty = existing.quantity + validation.quantity
            total_cost = (existing.quantity * existing.avg_cost) + validation.order_value
            existing.quantity = total_qty
            existing.avg_cost = round(total_cost / total_qty, 4)
            existing.last_price = validation.execution_price
            existing.sector = sector
            return positions

        existing = next((p for p in positions if p.symbol == sym), None)
        if existing is not None:
            portfolio.cash_balance = round(portfolio.cash_balance + validation.order_value, 2)
            existing.quantity -= validation.quantity
            existing.last_price = validation.execution_price
            if existing.quantity <= 0:
                await db.delete(existing)
                return [p for p in positions if p.symbol != sym]
        return positions

    async def propose_allocation(
        self,
        db: AsyncSession,
        *,
        symbol: str,
        side: Literal["BUY", "SELL"],
        allocation_pct: float | None = None,
        quantity: int | None = None,
        run_id: uuid.UUID | None = None,
    ) -> dict[str, Any]:
        """Validate a paper order under pessimistic locking and execute it if compliant."""
        sym = symbol.strip().upper()
        portfolio = await self.get_or_create_portfolio(db, lock_for_update=True)
        positions = await self._load_positions(db, portfolio.id)
        await self._refresh_positions_mtm(db, portfolio, positions)

        live_price, sector, quote_citation = await self._resolve_live_quote_context(db, sym, run_id)
        snapshot = self._build_snapshot(portfolio, positions)
        rules = RiskRules.model_validate(portfolio.risk_rules_json or {})

        validation: RiskValidationResult = DeterministicRiskEngine.evaluate(
            snapshot=snapshot,
            rules=rules,
            symbol=sym,
            sector=sector,
            side=side,
            execution_price=live_price,
            allocation_pct=allocation_pct,
            requested_quantity=quantity,
        )

        tx = PaperTransaction(
            portfolio_id=portfolio.id,
            run_id=run_id,
            symbol=sym,
            sector=sector,
            side=side,
            requested_allocation_pct=allocation_pct,
            quantity=validation.quantity,
            execution_price=validation.execution_price,
            order_value=validation.order_value,
            status=validation.decision,
            rejection_reason="; ".join(validation.rejection_reasons) if validation.rejection_reasons else None,
            risk_checks_json=[c.model_dump(mode="json") for c in validation.checks],
            quote_citation_json=quote_citation,
        )
        db.add(tx)

        if validation.approved:
            positions = await self._apply_approved_order(
                db, portfolio, positions, sym=sym, sector=sector, side=side, validation=validation
            )

        post_snap = self._build_snapshot(portfolio, positions)
        tx.post_trade_snapshot_json = {
            "cash_balance": post_snap.cash_balance,
            "invested_value": post_snap.invested_value,
            "total_equity": post_snap.total_equity,
            "drawdown_pct": post_snap.drawdown_pct,
        }

        db.add(
            AuditLog(
                event_type=f"paper_allocation_{validation.decision.lower()}",
                severity="info" if validation.approved else "warning",
                actor="risk_engine",
                symbol=sym,
                message=(
                    f"{validation.decision} {side} {validation.quantity} {sym} @ ₹{validation.execution_price:,.2f}"
                    if validation.approved
                    else f"REJECTED {side} {sym}: {'; '.join(validation.rejection_reasons)}"
                ),
                details=validation.model_dump(mode="json"),
            )
        )
        await db.commit()
        await db.refresh(tx)

        summary = await self.get_portfolio_summary(db)
        return {
            "validation": validation.model_dump(mode="json"),
            "quote_citation": quote_citation,
            "transaction_id": str(tx.id),
            "portfolio": summary,
        }

    async def simulate_stress_test(
        self,
        db: AsyncSession,
        *,
        market_drop_pct: float = 10.0,
        sector_filter: str | None = None,
    ) -> dict[str, Any]:
        """Simulate a market or sector decline without mutating virtual capital; checks deterministic drawdown rules."""
        portfolio = await self.get_or_create_portfolio(db)
        positions = await self._load_positions(db, portfolio.id)
        rules = RiskRules.model_validate(portfolio.risk_rules_json or {})
        base_snap = self._build_snapshot(portfolio, positions)

        drop_factor = max(0.0, 1.0 - (market_drop_pct / 100.0))
        stressed_positions: list[PositionSnapshot] = []
        affected_symbols: list[str] = []
        for p in positions:
            applies = (not sector_filter) or (p.sector.lower() == sector_filter.lower())
            stressed_px = round(p.last_price * drop_factor, 2) if applies else p.last_price
            if applies:
                affected_symbols.append(p.symbol)
            stressed_positions.append(
                PositionSnapshot(symbol=p.symbol, sector=p.sector, quantity=p.quantity, last_price=stressed_px)
            )

        stressed_snap = PortfolioSnapshot(
            cash_balance=portfolio.cash_balance,
            peak_equity=portfolio.peak_equity,
            positions=stressed_positions,
        )
        dd_triggered = stressed_snap.drawdown_pct >= rules.drawdown_review_threshold_pct

        # Test whether a fresh 5% BUY would be blocked under stressed drawdown
        probe = DeterministicRiskEngine.evaluate(
            snapshot=stressed_snap,
            rules=rules,
            symbol="NIFTYBEES",
            sector="Broad Market",
            side="BUY",
            execution_price=250.0,
            allocation_pct=5.0,
        )

        return {
            "scenario": (
                f"-{market_drop_pct:.1f}% drop across {sector_filter}"
                if sector_filter
                else f"-{market_drop_pct:.1f}% broad equity market decline"
            ),
            "market_drop_pct": market_drop_pct,
            "sector_filter": sector_filter,
            "affected_symbols": affected_symbols,
            "baseline_equity": base_snap.total_equity,
            "stressed_equity": stressed_snap.total_equity,
            "equity_change": round(stressed_snap.total_equity - base_snap.total_equity, 2),
            "baseline_drawdown_pct": base_snap.drawdown_pct,
            "stressed_drawdown_pct": stressed_snap.drawdown_pct,
            "drawdown_limit_pct": rules.drawdown_review_threshold_pct,
            "drawdown_guard_triggered": dd_triggered,
            "new_buy_allowed_under_stress": probe.approved,
            "stress_gate_message": (
                f"RISK GUARD TRIGGERED: Drawdown reaches {stressed_snap.drawdown_pct}% (>= {rules.drawdown_review_threshold_pct}% threshold); new BUY allocations halted."
                if dd_triggered
                else f"WITHIN TOLERANCE: Stressed drawdown {stressed_snap.drawdown_pct}% stays below {rules.drawdown_review_threshold_pct}% threshold."
            ),
        }

    async def reset_portfolio(self, db: AsyncSession) -> dict[str, Any]:
        """Reset all holdings and cash balance to the default virtual starting capital."""
        portfolio = await self.get_or_create_portfolio(db)
        rules = RiskRules()
        idx = await self.market_provider.get_index_data("NIFTY 50")

        await db.execute(delete(PortfolioPosition).where(PortfolioPosition.portfolio_id == portfolio.id))
        await db.execute(delete(PaperTransaction).where(PaperTransaction.portfolio_id == portfolio.id))

        portfolio.initial_capital = rules.starting_capital
        portfolio.cash_balance = rules.starting_capital
        portfolio.peak_equity = rules.starting_capital
        portfolio.benchmark_start_level = idx.last if idx and idx.last else None
        portfolio.risk_rules_json = rules.model_dump(mode="json")

        db.add(
            AuditLog(
                event_type="paper_portfolio_reset",
                severity="info",
                actor="portfolio_service",
                message="Paper portfolio reset to ₹1,00,000 virtual capital.",
            )
        )
        await db.commit()
        return await self.get_portfolio_summary(db)

