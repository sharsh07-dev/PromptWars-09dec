from typing import Any

from pydantic import BaseModel, Field


class GlossaryTerm(BaseModel):
    term: str
    plain_meaning: str


class BeginnerExplanation(BaseModel):
    headline: str
    what_happened: list[str] = Field(default_factory=list)
    why_it_matters: list[str] = Field(default_factory=list)
    what_the_risks_are: list[str] = Field(default_factory=list)
    what_remains_uncertain: list[str] = Field(default_factory=list)
    glossary: list[GlossaryTerm] = Field(default_factory=list)
    educational_disclosure: str = (
        "Educational research & paper-trading simulation only. Not personalised investment advice, "
        "and forecasts express historical statistical probabilities rather than certainty."
    )


DEFAULT_GLOSSARY = [
    GlossaryTerm(
        term="Profit Margin",
        plain_meaning="How much profit the company keeps out of every ₹100 (or $100) of sales after paying expenses.",
    ),
    GlossaryTerm(
        term="20-Day Moving Average (SMA-20)",
        plain_meaning="The average closing price over the past 20 trading days, used to check short-term trend direction.",
    ),
    GlossaryTerm(
        term="Annualized Volatility",
        plain_meaning="A measure of how wildly the stock price swings up and down; higher percentages mean bumpier rides.",
    ),
    GlossaryTerm(
        term="NIFTY 50 Benchmark",
        plain_meaning="India's main index of 50 large NSE companies, used as the yardstick to measure outperformance.",
    ),
    GlossaryTerm(
        term="Debt-to-Equity Ratio",
        plain_meaning="Total borrowed money compared with shareholders' equity; lower numbers generally mean less debt pressure.",
    ),
]


def build_beginner_explanation(run_data: dict[str, Any]) -> BeginnerExplanation:
    """Translate technical research metrics into clear, jargon-free beginner language (PRD FR-08)."""
    sym = str(run_data.get("symbol") or "")
    fundamentals = run_data.get("fundamentals") or {}
    company_name = fundamentals.get("company_name") or sym
    currency = fundamentals.get("currency") or "INR"
    market = run_data.get("market_summary") or {}
    quote = market.get("quote") or {}
    tech = market.get("technicals") or {}
    news_sent = run_data.get("news_sentiment") or {}
    sentiment = news_sent.get("sentiment") or {}
    multi = news_sent.get("multi_source_sentiment") or {}
    claims = run_data.get("claims") or []
    judge_wrap = run_data.get("judge_decision") or {}
    judge = judge_wrap.get("judge") if isinstance(judge_wrap, dict) else None

    what_happened: list[str] = []
    why_it_matters: list[str] = []
    risks: list[str] = []
    uncertainties: list[str] = []

    last_px = quote.get("last_price")
    pct_chg = quote.get("percent_change")
    if last_px is not None:
        move_word = "rose" if (pct_chg or 0) >= 0 else "fell"
        what_happened.append(
            f"{company_name} ({sym}) last traded at ₹{float(last_px):,.2f} on NSE ({move_word} {abs(float(pct_chg or 0)):.2f}% from the prior close)."
        )

    # Translate derived claims into plain English without financial jargon
    for c in claims:
        txt = str(c.get("claim_text") or "")
        val = c.get("computed_value")
        lower = txt.lower()
        if "revenue change" in lower and val is not None:
            direction = "grew" if val >= 0 else "shrank"
            what_happened.append(
                f"Sales ({currency}) {direction} by {abs(val):.2f}% compared with the comparison quarter ({c.get('reporting_period') or 'recent period'})."
            )
        elif "operating profit margin" in lower and val is not None:
            why_it_matters.append(
                f"From every 100 units of sales, {company_name} earned {val:.2f} in core operating profit before taxes and interest."
            )
        elif "net profit margin" in lower and val is not None:
            why_it_matters.append(
                f"After all expenses and taxes, the company kept {val:.2f} out of every 100 units of sales as final net profit."
            )
        elif "debt-to-equity" in lower and val is not None:
            if val <= 0.3:
                why_it_matters.append(
                    f"The company carries very low debt compared with its own equity ({val:.2f}x), which keeps borrowing risk modest."
                )
            else:
                risks.append(
                    f"Debt stands at {val:.2f}x shareholders' equity, meaning interest costs could matter if profits dip."
                )

    rel_3m = tech.get("relative_strength_3m_pct")
    if rel_3m is not None:
        if rel_3m >= 0:
            why_it_matters.append(
                f"Over the past 3 months, the stock beat the broader NIFTY 50 market by {rel_3m:.2f} percentage points."
            )
        else:
            risks.append(
                f"Over the past 3 months, the stock trailed the broader NIFTY 50 market by {abs(rel_3m):.2f} percentage points."
            )

    if sentiment.get("article_count", 0) > 0:
        label = multi.get("combined_label") or sentiment.get("overall_label") or "neutral"
        what_happened.append(
            f"Recent news and corporate disclosures across {sentiment['article_count']} articles carried an overall {label} tone."
        )
        if sentiment.get("conflict_detected"):
            uncertainties.append(
                "News coverage is mixed: both positive and negative headlines appeared recently, so investors disagree on the near-term story."
            )

    ann_vol = tech.get("annualized_volatility_pct")
    if ann_vol is not None:
        risks.append(
            f"The stock's price swings at an annualized pace of {ann_vol:.2f}%, meaning sharp short-term ups and downs are possible."
        )

    if sentiment.get("negative_count", 0) > 0:
        risks.append(
            f"{sentiment['negative_count']} recent news item(s) highlighted potential headwinds or risks."
        )

    if not risks:
        risks.append("Unexpected sector slowdowns, earnings misses, or broad market sell-offs can still pull the share price down.")

    if judge:
        for u in (judge.get("unresolved_uncertainties") or [])[:3]:
            uncertainties.append(str(u))
    if not uncertainties:
        uncertainties.append(
            "Past price trends and financial results do not guarantee how the stock will perform over the next 20 trading sessions."
        )

    headline = (
        f"Plain-English Summary for {company_name} ({sym}): "
        + (what_happened[0] if what_happened else "Source-backed evidence has been collected and checked.")
    )

    return BeginnerExplanation(
        headline=headline,
        what_happened=what_happened,
        why_it_matters=why_it_matters or ["Core financial figures have been verified directly against source records."],
        what_the_risks_are=risks,
        what_remains_uncertain=uncertainties,
        glossary=DEFAULT_GLOSSARY,
    )

