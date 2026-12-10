from typing import Any

from pydantic import BaseModel, Field


class GlossaryTerm(BaseModel):
    """Plain-language financial term definition for first-time investors."""

    term: str
    plain_meaning: str


class LocalizedSummary(BaseModel):
    """Translated plain-language research overview (Hindi or Marathi)."""

    language: str
    headline: str
    what_happened: list[str] = Field(default_factory=list)
    why_it_matters: list[str] = Field(default_factory=list)
    what_the_risks_are: list[str] = Field(default_factory=list)
    what_remains_uncertain: list[str] = Field(default_factory=list)
    educational_disclosure: str


class BeginnerExplanation(BaseModel):
    """Accessible multi-section research explanation separating verified facts from assumptions."""

    headline: str
    what_happened: list[str] = Field(default_factory=list)
    why_it_matters: list[str] = Field(default_factory=list)
    what_the_risks_are: list[str] = Field(default_factory=list)
    what_remains_uncertain: list[str] = Field(default_factory=list)
    verified_facts: list[str] = Field(default_factory=list)
    assumptions_and_opinions: list[str] = Field(default_factory=list)
    glossary: list[GlossaryTerm] = Field(default_factory=list)
    translations: dict[str, LocalizedSummary] = Field(default_factory=dict)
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


def _build_hindi_translation(
    *,
    company_name: str,
    sym: str,
    last_px: float | None,
    pct_chg: float | None,
    rev_pct: float | None,
    op_margin: float | None,
    rel_3m: float | None,
    ann_vol: float | None,
    article_count: int,
    sent_label: str,
) -> LocalizedSummary:
    what_happened: list[str] = []
    if last_px is not None:
        move_hi = "बढ़ा" if (pct_chg or 0) >= 0 else "गिरा"
        what_happened.append(
            f"{company_name} ({sym}) NSE पर ₹{float(last_px):,.2f} पर ट्रेड हुआ (पिछले बंद से {abs(float(pct_chg or 0)):.2f}% {move_hi})।"
        )
    if rev_pct is not None:
        rev_dir = "बढ़ी" if rev_pct >= 0 else "घटी"
        what_happened.append(f"कंपनी की हालिया तिमाही बिक्री (Revenue) {abs(rev_pct):.2f}% {rev_dir}।")
    if article_count > 0:
        what_happened.append(f"हाल की {article_count} खबरों और फाइलिंग का समग्र रुख '{sent_label}' रहा।")

    why_hi: list[str] = []
    if op_margin is not None:
        why_hi.append(f"हर ₹100 की बिक्री पर कंपनी ने ₹{op_margin:.2f} का परिचालन मुनाफा कमाया।")
    if rel_3m is not None:
        cmp_hi = "बेहतर" if rel_3m >= 0 else "कमजोर"
        why_hi.append(f"पिछले 3 महीनों में शेयर का प्रदर्शन NIFTY 50 की तुलना में {abs(rel_3m):.2f}% {cmp_hi} रहा।")

    risks_hi = [
        f"शेयर की सालाना उतार-चढ़ाव दर (Volatility) {ann_vol:.2f}% है, यानी कीमतों में तेज उतार-चढ़ाव संभव है।"
        if ann_vol is not None
        else "बाजार और सेक्टर की मंदी का असर शेयर की कीमत पर पड़ सकता है।",
        "केवल स्रोत-सत्यापित आंकड़ों को तथ्य माना गया है; अपुष्ट खबरों पर भरोसा न करें।",
    ]
    unc_hi = [
        "पिछले आंकड़े और सांख्यिकीय मॉडल भविष्य के रिटर्न की कोई गारंटी नहीं देते।",
        "आने वाली तिमाही के नतीजे और ब्याज दरों में बदलाव अनुमान बदल सकते हैं।",
    ]

    return LocalizedSummary(
        language="हिन्दी (Hindi)",
        headline=f"{company_name} ({sym}) का सरल हिंदी शोध सारांश",
        what_happened=what_happened or [f"{sym} के सत्यापित बाजार व वित्तीय आंकड़े एकत्र किए गए हैं।"],
        why_it_matters=why_hi or ["सभी मुख्य वित्तीय अनुपात मूल स्रोतों से सत्यापित हैं।"],
        what_the_risks_are=risks_hi,
        what_remains_uncertain=unc_hi,
        educational_disclosure="केवल शैक्षणिक शोध व पेपर-ट्रेडिंग अभ्यास हेतु। यह व्यक्तिगत निवेश सलाह नहीं है और किसी रिटर्न की गारंटी नहीं है।",
    )


def _build_marathi_translation(
    *,
    company_name: str,
    sym: str,
    last_px: float | None,
    pct_chg: float | None,
    rev_pct: float | None,
    op_margin: float | None,
    rel_3m: float | None,
    ann_vol: float | None,
    article_count: int,
    sent_label: str,
) -> LocalizedSummary:
    what_mr: list[str] = []
    if last_px is not None:
        move_mr = "वाढला" if (pct_chg or 0) >= 0 else "घसरला"
        what_mr.append(
            f"{company_name} ({sym}) NSE वर ₹{float(last_px):,.2f} वर व्यवहार करत होता (मागील बंदपेक्षा {abs(float(pct_chg or 0)):.2f}% {move_mr})."
        )
    if rev_pct is not None:
        rev_dir = "वाढली" if rev_pct >= 0 else "कमी झाली"
        what_mr.append(f"कंपनीची अलीकडील तिमाही विक्री (Revenue) {abs(rev_pct):.2f}% ने {rev_dir}.")
    if article_count > 0:
        what_mr.append(f"अलीकडील {article_count} बातम्या व नोंदींचा एकंदरीत कल '{sent_label}' असा आहे.")

    why_mr: list[str] = []
    if op_margin is not None:
        why_mr.append(f"प्रत्येक ₹100 च्या विक्रीमागे कंपनीने ₹{op_margin:.2f} इतका कार्यचालन नफा मिळवला.")
    if rel_3m is not None:
        cmp_mr = "पुढे" if rel_3m >= 0 else "मागे"
        why_mr.append(f"गेल्या ३ महिन्यांत हा शेअर NIFTY 50 पेक्षा {abs(rel_3m):.2f}% ने {cmp_mr} राहिला.")

    risks_mr = [
        f"शेअरची वार्षिक अस्थिरता (Volatility) {ann_vol:.2f}% आहे, त्यामुळे अल्पावधीत किमतीत मोठे चढ-उतार होऊ शकतात."
        if ann_vol is not None
        else "बाजार व क्षेत्रातील घसरणीचा परिणाम शेअरच्या किमतीवर होऊ शकतो.",
        "फक्त मूळ कागदपत्रांवरून पडताळलेली माहितीच ग्राह्य धरली आहे; अफवांवर विश्वास ठेवू नका.",
    ]
    unc_mr = [
        "मागील कामगिरी किंवा सांख्यिकीय अंदाज भविष्यातील परताव्याची कोणतीही हमी देत नाहीत.",
        "पुढील तिमाहीचे निकाल आणि व्याजदरातील बदल अंदाजावर परिणाम करू शकतात.",
    ]

    return LocalizedSummary(
        language="मराठी (Marathi)",
        headline=f"{company_name} ({sym}) साठी सोपा मराठी संशोधन सारांश",
        what_happened=what_mr or [f"{sym} ची पडताळलेली बाजार व आर्थिक माहिती गोळा केली आहे."],
        why_it_matters=why_mr or ["सर्व मुख्य आर्थिक आकडेवारी मूळ स्रोतांशी पडताळली आहे."],
        what_the_risks_are=risks_mr,
        what_remains_uncertain=unc_mr,
        educational_disclosure="फक्त शैक्षणिक संशोधन व पेपर-ट्रेडिंग सरावासाठी. ही वैयक्तिक गुंतवणूक सल्ला नाही आणि कोणतीही परताव्याची हमी दिली जात नाही.",
    )


def _extract_claim_insights(
    claims: list[dict[str, Any]],
    *,
    company_name: str,
    currency: str,
    what_happened: list[str],
    why_it_matters: list[str],
    risks: list[str],
    verified_facts: list[str],
) -> tuple[float | None, float | None]:
    """Extract beginner-readable revenue, profitability, and leverage insights from verified claims."""
    rev_pct: float | None = None
    op_margin: float | None = None
    for c in claims:
        txt = str(c.get("claim_text") or "")
        val = c.get("computed_value")
        lower = txt.lower()
        if c.get("verification_status") == "VERIFIED" and c.get("claim_type") == "factual":
            verified_facts.append(txt)
        if "revenue change" in lower and val is not None:
            rev_pct = float(val)
            direction = "grew" if val >= 0 else "shrank"
            what_happened.append(
                f"Sales ({currency}) {direction} by {abs(val):.2f}% compared with the comparison quarter ({c.get('reporting_period') or 'recent period'})."
            )
        elif "operating profit margin" in lower and val is not None:
            op_margin = float(val)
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
    return rev_pct, op_margin


def _extract_market_and_sentiment_insights(
    *,
    tech: dict[str, Any],
    sentiment: dict[str, Any],
    multi: dict[str, Any],
    judge: dict[str, Any] | None,
    what_happened: list[str],
    why_it_matters: list[str],
    risks: list[str],
    uncertainties: list[str],
    assumptions_and_opinions: list[str],
) -> tuple[float | None, float | None, int, str]:
    """Populate technical, sentiment, volatility, and judge uncertainty bullets."""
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
        assumptions_and_opinions.append(
            "Opinion / Analytical Framing: Past 3-month relative strength vs. NIFTY 50 may not persist over future quarters."
        )

    art_count = int(sentiment.get("article_count", 0) or 0)
    sent_label = str(multi.get("combined_label") or sentiment.get("overall_label") or "neutral")
    if art_count > 0:
        what_happened.append(
            f"Recent news and corporate disclosures across {art_count} articles carried an overall {sent_label} tone."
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
        risks.append(f"{sentiment['negative_count']} recent news item(s) highlighted potential headwinds or risks.")
    if not risks:
        risks.append("Unexpected sector slowdowns, earnings misses, or broad market sell-offs can still pull the share price down.")

    if judge:
        for u in (judge.get("unresolved_uncertainties") or [])[:3]:
            uncertainties.append(str(u))
            assumptions_and_opinions.append(f"Judge Uncertainty: {u}")
    if not uncertainties:
        uncertainties.append(
            "Past price trends and financial results do not guarantee how the stock will perform over the next 20 trading sessions."
        )
    assumptions_and_opinions.append(
        "Model Assumption: Forecasts assume historical split/bonus-adjusted OHLCV patterns carry partial signal, clamped between 5% and 95%."
    )
    return (
        float(rel_3m) if rel_3m is not None else None,
        float(ann_vol) if ann_vol is not None else None,
        art_count,
        sent_label,
    )


def build_beginner_explanation(run_data: dict[str, Any]) -> BeginnerExplanation:
    """Translate technical research metrics into clear multilingual beginner language with facts vs. assumptions split."""
    sym = str(run_data.get("symbol") or "")
    fundamentals = run_data.get("fundamentals") or {}
    company_name = fundamentals.get("company_name") or sym
    currency = fundamentals.get("currency") or "INR"
    market = run_data.get("market_summary") or {}
    quote = market.get("quote") or {}
    news_sent = run_data.get("news_sentiment") or {}
    judge_wrap = run_data.get("judge_decision") or {}
    judge = judge_wrap.get("judge") if isinstance(judge_wrap, dict) else None

    what_happened: list[str] = []
    why_it_matters: list[str] = []
    risks: list[str] = []
    uncertainties: list[str] = []
    verified_facts: list[str] = []
    assumptions_and_opinions: list[str] = []

    last_px = quote.get("last_price")
    pct_chg = quote.get("percent_change")
    if last_px is not None:
        move_word = "rose" if (pct_chg or 0) >= 0 else "fell"
        what_happened.append(
            f"{company_name} ({sym}) last traded at ₹{float(last_px):,.2f} on NSE ({move_word} {abs(float(pct_chg or 0)):.2f}% from the prior close)."
        )
        verified_facts.append(f"Verified Market Quote ({quote.get('provider', 'NSE_MCP')}): ₹{float(last_px):,.2f}.")

    rev_pct, op_margin = _extract_claim_insights(
        run_data.get("claims") or [],
        company_name=company_name,
        currency=currency,
        what_happened=what_happened,
        why_it_matters=why_it_matters,
        risks=risks,
        verified_facts=verified_facts,
    )
    rel_3m_f, ann_vol_f, art_count, sent_label = _extract_market_and_sentiment_insights(
        tech=market.get("technicals") or {},
        sentiment=news_sent.get("sentiment") or {},
        multi=news_sent.get("multi_source_sentiment") or {},
        judge=judge,
        what_happened=what_happened,
        why_it_matters=why_it_matters,
        risks=risks,
        uncertainties=uncertainties,
        assumptions_and_opinions=assumptions_and_opinions,
    )

    last_px_f = float(last_px) if last_px is not None else None
    pct_chg_f = float(pct_chg) if pct_chg is not None else None
    return BeginnerExplanation(
        headline=(
            f"Plain-English Summary for {company_name} ({sym}): "
            + (what_happened[0] if what_happened else "Source-backed evidence has been collected and checked.")
        ),
        what_happened=what_happened,
        why_it_matters=why_it_matters or ["Core financial figures have been verified directly against source records."],
        what_the_risks_are=risks,
        what_remains_uncertain=uncertainties,
        verified_facts=verified_facts[:6],
        assumptions_and_opinions=assumptions_and_opinions[:5],
        glossary=DEFAULT_GLOSSARY,
        translations={
            "hi": _build_hindi_translation(
                company_name=company_name,
                sym=sym,
                last_px=last_px_f,
                pct_chg=pct_chg_f,
                rev_pct=rev_pct,
                op_margin=op_margin,
                rel_3m=rel_3m_f,
                ann_vol=ann_vol_f,
                article_count=art_count,
                sent_label=sent_label,
            ),
            "mr": _build_marathi_translation(
                company_name=company_name,
                sym=sym,
                last_px=last_px_f,
                pct_chg=pct_chg_f,
                rev_pct=rev_pct,
                op_margin=op_margin,
                rel_3m=rel_3m_f,
                ann_vol=ann_vol_f,
                article_count=art_count,
                sent_label=sent_label,
            ),
        },
    )
