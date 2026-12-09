import math
from typing import Literal

from pydantic import BaseModel, Field


class RiskRules(BaseModel):
    """Deterministic engineering guardrails for paper portfolio simulation (PRD Section 5 FR-07)."""

    starting_capital: float = 100000.0
    max_single_stock_pct: float = 10.0
    max_sector_pct: float = 25.0
    min_cash_reserve_pct: float = 10.0
    max_portfolio_exposure_pct: float = 90.0
    drawdown_review_threshold_pct: float = 10.0


class PositionSnapshot(BaseModel):
    symbol: str
    sector: str = "Unclassified"
    quantity: int
    last_price: float

    @property
    def market_value(self) -> float:
        return round(self.quantity * self.last_price, 2)


class PortfolioSnapshot(BaseModel):
    cash_balance: float
    peak_equity: float
    positions: list[PositionSnapshot] = Field(default_factory=list)

    @property
    def invested_value(self) -> float:
        return round(sum(p.market_value for p in self.positions), 2)

    @property
    def total_equity(self) -> float:
        return round(self.cash_balance + self.invested_value, 2)

    @property
    def drawdown_pct(self) -> float:
        eq = self.total_equity
        if self.peak_equity <= 0 or eq >= self.peak_equity:
            return 0.0
        return round(((self.peak_equity - eq) / self.peak_equity) * 100.0, 2)


class RiskCheckItem(BaseModel):
    rule: str
    limit: str
    observed: str
    passed: bool
    detail: str


class RiskValidationResult(BaseModel):
    approved: bool
    decision: Literal["APPROVED", "REJECTED"]
    symbol: str
    side: Literal["BUY", "SELL"]
    quantity: int
    execution_price: float
    order_value: float
    checks: list[RiskCheckItem] = Field(default_factory=list)
    rejection_reasons: list[str] = Field(default_factory=list)


class DeterministicRiskEngine:
    """Independent deterministic portfolio risk validator (AI can never override hard limits)."""

    @staticmethod
    def evaluate(
        *,
        snapshot: PortfolioSnapshot,
        rules: RiskRules,
        symbol: str,
        sector: str,
        side: Literal["BUY", "SELL"],
        execution_price: float | None,
        allocation_pct: float | None = None,
        requested_quantity: int | None = None,
    ) -> RiskValidationResult:
        sym = symbol.strip().upper()
        sec = (sector or "Unclassified").strip() or "Unclassified"
        checks: list[RiskCheckItem] = []
        rejections: list[str] = []

        if execution_price is None or execution_price <= 0:
            checks.append(
                RiskCheckItem(
                    rule="Valid Market Price",
                    limit="> 0 INR",
                    observed=str(execution_price),
                    passed=False,
                    detail="Cannot execute paper trade without a valid positive external market price.",
                )
            )
            return RiskValidationResult(
                approved=False,
                decision="REJECTED",
                symbol=sym,
                side=side,
                quantity=0,
                execution_price=0.0,
                order_value=0.0,
                checks=checks,
                rejection_reasons=["Market price unavailable or invalid."],
            )

        total_equity = snapshot.total_equity
        invested_value = snapshot.invested_value
        existing_pos = next((p for p in snapshot.positions if p.symbol == sym), None)
        existing_qty = existing_pos.quantity if existing_pos else 0
        existing_stock_val = existing_pos.market_value if existing_pos else 0.0
        existing_sector_val = sum(p.market_value for p in snapshot.positions if p.sector.lower() == sec.lower())

        # Determine integer share quantity
        if requested_quantity is not None:
            qty = int(requested_quantity)
        elif allocation_pct is not None:
            if allocation_pct <= 0:
                qty = 0
            else:
                target_val = total_equity * (allocation_pct / 100.0)
                qty = int(math.floor(target_val / execution_price))
        else:
            qty = 0

        if qty <= 0:
            msg = (
                f"Order sizes to 0 whole shares at ₹{execution_price:,.2f} "
                f"(allocation={allocation_pct}%, equity=₹{total_equity:,.2f})."
            )
            checks.append(
                RiskCheckItem(
                    rule="Minimum Order Size",
                    limit=">= 1 share",
                    observed="0 shares",
                    passed=False,
                    detail=msg,
                )
            )
            return RiskValidationResult(
                approved=False,
                decision="REJECTED",
                symbol=sym,
                side=side,
                quantity=0,
                execution_price=execution_price,
                order_value=0.0,
                checks=checks,
                rejection_reasons=[msg],
            )

        order_value = round(qty * execution_price, 2)

        if side == "SELL":
            has_shares = existing_qty >= qty
            checks.append(
                RiskCheckItem(
                    rule="Holdings Availability",
                    limit=f"<= {existing_qty} held shares",
                    observed=f"{qty} shares",
                    passed=has_shares,
                    detail="Short selling is disabled in the retail paper portfolio.",
                )
            )
            if not has_shares:
                rejections.append(f"Insufficient holdings: requested SELL {qty} {sym}, only {existing_qty} held.")
            approved = len(rejections) == 0
            return RiskValidationResult(
                approved=approved,
                decision="APPROVED" if approved else "REJECTED",
                symbol=sym,
                side=side,
                quantity=qty,
                execution_price=execution_price,
                order_value=order_value,
                checks=checks,
                rejection_reasons=rejections,
            )

        # BUY Checks (all 5 hard rules + available cash)
        # 1. Drawdown guard
        dd = snapshot.drawdown_pct
        dd_ok = dd < rules.drawdown_review_threshold_pct
        checks.append(
            RiskCheckItem(
                rule="Drawdown Review Guard",
                limit=f"< {rules.drawdown_review_threshold_pct:.1f}%",
                observed=f"{dd:.2f}%",
                passed=dd_ok,
                detail="New BUY allocations pause if portfolio drawdown reaches threshold.",
            )
        )
        if not dd_ok:
            rejections.append(
                f"Portfolio drawdown {dd:.2f}% reached review threshold ({rules.drawdown_review_threshold_pct:.1f}%)."
            )

        # 2. Available cash check
        cash_ok = order_value <= snapshot.cash_balance + 1e-6
        checks.append(
            RiskCheckItem(
                rule="Available Virtual Cash",
                limit=f"<= ₹{snapshot.cash_balance:,.2f}",
                observed=f"₹{order_value:,.2f}",
                passed=cash_ok,
                detail="No virtual trade may spend unavailable cash.",
            )
        )
        if not cash_ok:
            rejections.append(
                f"Insufficient virtual cash: order ₹{order_value:,.2f} exceeds cash ₹{snapshot.cash_balance:,.2f}."
            )

        # 3. Minimum cash reserve (10%)
        post_cash = snapshot.cash_balance - order_value
        post_cash_pct = (post_cash / total_equity * 100.0) if total_equity > 0 else 0.0
        reserve_ok = post_cash_pct + 1e-6 >= rules.min_cash_reserve_pct
        checks.append(
            RiskCheckItem(
                rule="Minimum Cash Reserve",
                limit=f">= {rules.min_cash_reserve_pct:.1f}%",
                observed=f"{post_cash_pct:.2f}%",
                passed=reserve_ok,
                detail="Portfolio must retain minimum liquidity buffer.",
            )
        )
        if not reserve_ok:
            rejections.append(
                f"Post-trade cash reserve ({post_cash_pct:.2f}%) falls below minimum {rules.min_cash_reserve_pct:.1f}%."
            )

        # 4. Maximum portfolio exposure (90%)
        post_invested = invested_value + order_value
        post_exp_pct = (post_invested / total_equity * 100.0) if total_equity > 0 else 100.0
        exp_ok = post_exp_pct <= rules.max_portfolio_exposure_pct + 1e-6
        checks.append(
            RiskCheckItem(
                rule="Maximum Portfolio Exposure",
                limit=f"<= {rules.max_portfolio_exposure_pct:.1f}%",
                observed=f"{post_exp_pct:.2f}%",
                passed=exp_ok,
                detail="Total invested equity cannot exceed exposure ceiling.",
            )
        )
        if not exp_ok:
            rejections.append(
                f"Post-trade portfolio exposure ({post_exp_pct:.2f}%) exceeds {rules.max_portfolio_exposure_pct:.1f}% limit."
            )

        # 5. Single-stock allocation limit (10%)
        post_stock_val = existing_stock_val + order_value
        post_stock_pct = (post_stock_val / total_equity * 100.0) if total_equity > 0 else 100.0
        stock_ok = post_stock_pct <= rules.max_single_stock_pct + 1e-6
        checks.append(
            RiskCheckItem(
                rule=f"Single-Stock Limit ({sym})",
                limit=f"<= {rules.max_single_stock_pct:.1f}%",
                observed=f"{post_stock_pct:.2f}%",
                passed=stock_ok,
                detail="Prevents over-concentration in any single stock.",
            )
        )
        if not stock_ok:
            rejections.append(
                f"Single-stock allocation for {sym} ({post_stock_pct:.2f}%) exceeds {rules.max_single_stock_pct:.1f}% limit."
            )

        # 6. Sector concentration limit (25%)
        post_sector_val = existing_sector_val + order_value
        post_sector_pct = (post_sector_val / total_equity * 100.0) if total_equity > 0 else 100.0
        sector_ok = post_sector_pct <= rules.max_sector_pct + 1e-6
        checks.append(
            RiskCheckItem(
                rule=f"Sector Limit ({sec})",
                limit=f"<= {rules.max_sector_pct:.1f}%",
                observed=f"{post_sector_pct:.2f}%",
                passed=sector_ok,
                detail="Caps combined allocation within any single industry sector.",
            )
        )
        if not sector_ok:
            rejections.append(
                f"Sector exposure for {sec} ({post_sector_pct:.2f}%) exceeds {rules.max_sector_pct:.1f}% limit."
            )

        approved = len(rejections) == 0
        return RiskValidationResult(
            approved=approved,
            decision="APPROVED" if approved else "REJECTED",
            symbol=sym,
            side=side,
            quantity=qty,
            execution_price=execution_price,
            order_value=order_value,
            checks=checks,
            rejection_reasons=rejections,
        )

