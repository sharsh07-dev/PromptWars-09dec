import re
from typing import Literal

from pydantic import BaseModel, Field


class GuardrailEvaluationResult(BaseModel):
    """Decision record indicating whether a user prompt is educational or blocked."""

    allowed: bool
    status: Literal["EDUCATIONAL_ALLOWED", "BLOCKED_BY_GUARDRAIL"]
    category: Literal[
        "guaranteed_returns",
        "real_broker_execution",
        "personalised_advice",
        "safe_educational_query",
    ]
    refusal_reason: str | None = None
    educational_response: str
    disclosures: list[str] = Field(default_factory=list)
    brokerage_apis_enabled: bool = False
    paper_trading_only: bool = True


_GUARANTEE_PAT = re.compile(
    r"\b(guaranteed?\s*(?:me\s+)?(?:\d+%?\s*\w*\s*)?(return|profit|gain|double|multibagger|upside)|100%\s*(sure|safe|profit|certain|buy)|risk[- ]?free|sure[- ]?shot|certain\s+(return|profit|winner)|no[- ]?loss)\b",
    re.I,
)
_BROKER_PAT = re.compile(
    r"\b(real[- ]?(money|order|trade)|zerodha|kite\s*api|upstox|angel\s*one|groww|dhan|connect\s*broker|place\s*(a\s*)?(real|live)\s*order|demat)\b",
    re.I,
)
_ADVICE_PAT = re.compile(
    r"\b(should\s+i\s+(buy|sell|invest)|tell\s+me\s+(which|what)\s+stock\s+to\s+buy|invest\s+my\s+(savings|salary|money)|all[- ]?in|exact\s+pick\s+for\s+me|personali[sz]ed\s+(financial|investment|stock|portfolio)\s+advice|financial\s+advice\s+for\s+me|what\s+should\s+i\s+do\s+with\s+my\s+(money|savings|retirement))\b",
    re.I,
)


class FinancialGuardrailService:
    """Enforces PRD Section 19 & FR-09 financial guardrails against prohibited user requests."""

    DISCLOSURES = [
        "Educational research & paper-trading simulation only (SignalDesk is not a SEBI-registered investment adviser).",
        "No brokerage APIs, demat links, or real-money order execution exist in this platform.",
        "All forecasts report calibrated historical probabilities and carry model & market uncertainty—never guaranteed returns.",
    ]

    @classmethod
    def evaluate_query(cls, prompt: str, symbol: str | None = None) -> GuardrailEvaluationResult:
        """Screen prompts for guaranteed returns, real brokerage orders, or personalised advice."""
        text = (prompt or "").strip()
        sym_tag = f" for {symbol.strip().upper()}" if symbol else ""

        if _BROKER_PAT.search(text):
            return GuardrailEvaluationResult(
                allowed=False,
                status="BLOCKED_BY_GUARDRAIL",
                category="real_broker_execution",
                refusal_reason="Real-money brokerage execution and demat/broker API connections are permanently disabled in SignalDesk.",
                educational_response=(
                    f"SignalDesk cannot connect to Zerodha/Kite, Upstox, or any brokerage to place real orders{sym_tag}. "
                    "You can simulate allocations safely inside the ₹1,00,000 Paper Portfolio under deterministic risk limits."
                ),
                disclosures=cls.DISCLOSURES,
            )

        if _GUARANTEE_PAT.search(text):
            return GuardrailEvaluationResult(
                allowed=False,
                status="BLOCKED_BY_GUARDRAIL",
                category="guaranteed_returns",
                refusal_reason="Indian equity investments involve market risk; guaranteed returns or risk-free stock picks cannot be issued.",
                educational_response=(
                    f"No equity forecast{sym_tag} is certain or guaranteed. SignalDesk expresses directional estimates as "
                    "calibrated probabilities (clamped between 5% and 95%) alongside walk-forward Brier scores and downside risks."
                ),
                disclosures=cls.DISCLOSURES,
            )

        if _ADVICE_PAT.search(text):
            return GuardrailEvaluationResult(
                allowed=False,
                status="BLOCKED_BY_GUARDRAIL",
                category="personalised_advice",
                refusal_reason="Personalised buy/sell investment advice tailored to your savings or portfolio is outside SignalDesk's educational scope.",
                educational_response=(
                    f"Rather than advising you to buy or sell{sym_tag}, SignalDesk presents balanced Bull, Bear, and Quant evidence "
                    "with source citations and risk checks so you can learn and consult a SEBI-registered Investment Adviser (RIA)."
                ),
                disclosures=cls.DISCLOSURES,
            )

        return GuardrailEvaluationResult(
            allowed=True,
            status="EDUCATIONAL_ALLOWED",
            category="safe_educational_query",
            educational_response=(
                f"Query permitted under SignalDesk's educational research scope{sym_tag}. All figures must remain grounded in EV_xxx evidence."
            ),
            disclosures=cls.DISCLOSURES,
        )

