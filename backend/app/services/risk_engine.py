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
    """Current open position state used during deterministic risk checks."""

    symbol: str
    sector: str = "Unclassified"
    quantity: int
    last_price: float

    @property
    def market_value(self) -> float:
        """Return current position market valuation in INR."""
        return round(self.quantity * self.last_price, 2)


class PortfolioSnapshot(BaseModel):
    """Point-in-time paper portfolio state including cash, peak equity, and holdings."""

    cash_balance: float
    peak_equity: float
    positions: list[PositionSnapshot] = Field(default_factory=list)

    @property
    def invested_value(self) -> float:
        """Sum market values of all open equity positions."""
        return round(sum(p.market_value for p in self.positions), 2)

    @property
    def total_equity(self) -> float:
        """Compute cash balance plus invested holdings value."""
        return round(self.cash_balance + self.invested_value, 2)

    @property
    def drawdown_pct(self) -> float:
        """Compute percentage drawdown below peak recorded equity."""
        eq = self.total_equity
        if self.peak_equity <= 0 or eq >= self.peak_equity:
            return 0.0
        return round(((self.peak_equity - eq) / self.peak_equity) * 100.0, 2)


class RiskCheckItem(BaseModel):
    """Result of an individual deterministic pre-trade guardrail rule."""

    rule: str
    limit: str
    observed: str
    passed: bool
    detail: str


class RiskValidationResult(BaseModel):
    """Aggregate pre-trade validation decision and per-rule breakdown."""

    approved: bool
    decision: Literal["APPROVED", "REJECTED"]
    symbol: str
    side: Literal["BUY", "SELL"]
    quantity: int
    execution_price: float
    order_value: float
    checks: list[RiskCheckItem] = Field(default_factory=list)
    rejection_reasons: list[str] = Field(default_factory=list)


def _record_rule_check(
    checks: list[RiskCheckItem],
    rejections: list[str],
    *,
    rule: str,
    limit: str,
    observed: str,
    passed: bool,
    detail: str,
    rejection_msg: str,
) -> None:
    """Append a structured rule check and record its rejection message when violated."""
    checks.append(
        RiskCheckItem(
            rule=rule,
            limit=limit,
            observed=observed,
            passed=passed,
            detail=detail,
        )
    )
    if not passed:
        rejections.append(rejection_msg)


def _resolve_order_quantity(
    execution_price: float,
    total_equity: float,
    allocation_pct: float | None,
    requested_quantity: int | None,
) -> int:
    """Resolve whole-share order quantity from explicit share count or portfolio percentage."""
    if requested_quantity is not None:
        return int(requested_quantity)
    if allocation_pct is None or allocation_pct <= 0:
        return 0
    target_val = total_equity * (allocation_pct / 100.0)
    return int(math.floor(target_val / execution_price))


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
        """Evaluate a proposed paper BUY or SELL order against all deterministic risk guardrails."""
        sym = symbol.strip().upper()
        sec = (sector or "Unclassified").strip() or "Unclassified"
        checks: list[RiskCheckItem] = []
        rejections: list[str] = []

        if execution_price is None or execution_price <= 0:
            _record_rule_check(
                checks,
                rejections,
                rule="Valid Market Price",
                limit="> 0 INR",
                observed=str(execution_price),
                passed=False,
                detail="Cannot execute paper trade without a valid positive external market price.",
                rejection_msg="Market price unavailable or invalid.",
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
                rejection_reasons=rejections,
            )

        total_equity = snapshot.total_equity
        existing_pos = next((p for p in snapshot.positions if p.symbol == sym), None)
        existing_qty = existing_pos.quantity if existing_pos else 0
        qty = _resolve_order_quantity(execution_price, total_equity, allocation_pct, requested_quantity)

        if qty <= 0:
            msg = (
                f"Order sizes to 0 whole shares at ₹{execution_price:,.2f} "
                f"(allocation={allocation_pct}%, equity=₹{total_equity:,.2f})."
            )
            _record_rule_check(
                checks,
                rejections,
                rule="Minimum Order Size",
                limit=">= 1 share",
                observed="0 shares",
                passed=False,
                detail=msg,
                rejection_msg=msg,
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
                rejection_reasons=rejections,
            )

        order_value = round(qty * execution_price, 2)
        if side == "SELL":
            _record_rule_check(
                checks,
                rejections,
                rule="Holdings Availability",
                limit=f"<= {existing_qty} held shares",
                observed=f"{qty} shares",
                passed=existing_qty >= qty,
                detail="Short selling is disabled in the retail paper portfolio.",
                rejection_msg=f"Insufficient holdings: requested SELL {qty} {sym}, only {existing_qty} held.",
            )
        else:
            existing_stock_val = existing_pos.market_value if existing_pos else 0.0
            existing_sector_val = sum(
                p.market_value for p in snapshot.positions if p.sector.lower() == sec.lower()
            )
            DeterministicRiskEngine._evaluate_buy_rules(
                checks=checks,
                rejections=rejections,
                snapshot=snapshot,
                rules=rules,
                sym=sym,
                sec=sec,
                order_value=order_value,
                total_equity=total_equity,
                existing_stock_val=existing_stock_val,
                existing_sector_val=existing_sector_val,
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

    @staticmethod
    def _evaluate_buy_rules(
        *,
        checks: list[RiskCheckItem],
        rejections: list[str],
        snapshot: PortfolioSnapshot,
        rules: RiskRules,
        sym: str,
        sec: str,
        order_value: float,
        total_equity: float,
        existing_stock_val: float,
        existing_sector_val: float,
    ) -> None:
        """Apply drawdown, available cash, reserve, exposure, single-stock, and sector caps to BUY orders."""
        dd = snapshot.drawdown_pct
        post_cash = snapshot.cash_balance - order_value
        post_cash_pct = (post_cash / total_equity * 100.0) if total_equity > 0 else 0.0
        post_exp_pct = ((snapshot.invested_value + order_value) / total_equity * 100.0) if total_equity > 0 else 100.0
        post_stock_pct = ((existing_stock_val + order_value) / total_equity * 100.0) if total_equity > 0 else 100.0
        post_sector_pct = ((existing_sector_val + order_value) / total_equity * 100.0) if total_equity > 0 else 100.0

        buy_specs = [
            (
                "Drawdown Review Guard",
                f"< {rules.drawdown_review_threshold_pct:.1f}%",
                f"{dd:.2f}%",
                dd < rules.drawdown_review_threshold_pct,
                "New BUY allocations pause if portfolio drawdown reaches threshold.",
                f"Portfolio drawdown {dd:.2f}% reached review threshold ({rules.drawdown_review_threshold_pct:.1f}%).",
            ),
            (
                "Available Virtual Cash",
                f"<= ₹{snapshot.cash_balance:,.2f}",
                f"₹{order_value:,.2f}",
                order_value <= snapshot.cash_balance + 1e-6,
                "No virtual trade may spend unavailable cash.",
                f"Insufficient virtual cash: order ₹{order_value:,.2f} exceeds cash ₹{snapshot.cash_balance:,.2f}.",
            ),
            (
                "Minimum Cash Reserve",
                f">= {rules.min_cash_reserve_pct:.1f}%",
                f"{post_cash_pct:.2f}%",
                post_cash_pct + 1e-6 >= rules.min_cash_reserve_pct,
                "Portfolio must retain minimum liquidity buffer.",
                f"Post-trade cash reserve ({post_cash_pct:.2f}%) falls below minimum {rules.min_cash_reserve_pct:.1f}%.",
            ),
            (
                "Maximum Portfolio Exposure",
                f"<= {rules.max_portfolio_exposure_pct:.1f}%",
                f"{post_exp_pct:.2f}%",
                post_exp_pct <= rules.max_portfolio_exposure_pct + 1e-6,
                "Total invested equity cannot exceed exposure ceiling.",
                f"Post-trade portfolio exposure ({post_exp_pct:.2f}%) exceeds {rules.max_portfolio_exposure_pct:.1f}% limit.",
            ),
            (
                f"Single-Stock Limit ({sym})",
                f"<= {rules.max_single_stock_pct:.1f}%",
                f"{post_stock_pct:.2f}%",
                post_stock_pct <= rules.max_single_stock_pct + 1e-6,
                "Prevents over-concentration in any single stock.",
                f"Single-stock allocation for {sym} ({post_stock_pct:.2f}%) exceeds {rules.max_single_stock_pct:.1f}% limit.",
            ),
            (
                f"Sector Limit ({sec})",
                f"<= {rules.max_sector_pct:.1f}%",
                f"{post_sector_pct:.2f}%",
                post_sector_pct <= rules.max_sector_pct + 1e-6,
                "Caps combined allocation within any single industry sector.",
                f"Sector exposure for {sec} ({post_sector_pct:.2f}%) exceeds {rules.max_sector_pct:.1f}% limit.",
            ),
        ]
        for rule, limit, observed, passed, detail, rejection_msg in buy_specs:
            _record_rule_check(
                checks,
                rejections,
                rule=rule,
                limit=limit,
                observed=observed,
                passed=passed,
                detail=detail,
                rejection_msg=rejection_msg,
            )

