import re
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.providers.filings_provider import FilingDocumentRecord
from app.providers.news_provider import NewsArticleRecord
from app.services.security_guard import SecurityGuard, SecurityScanResult

ClassificationLabel = Literal[
    "Verified",
    "Corroborated",
    "Unverified",
    "Contradicted",
    "Suspicious / potentially manipulated",
]

MACRO_KEYWORDS = {"rbi", "repo rate", "reserve bank", "sebi", "budget", "gdp", "inflation", "monetary policy", "mpc", "fed"}
RUMOUR_RED_FLAGS = {"fraud", "scam", "insolvency", "bankrupt", "defaulted", "secretly resigned", "accounting manipulation", "whatsapp", "leaked", "rumour", "rumor", "unconfirmed"}


class RumourVerificationResult(BaseModel):
    classification: ClassificationLabel
    primary_source_available: bool
    independent_corroboration_count: int
    corroborating_publishers: list[str] = Field(default_factory=list)
    dates_and_numbers_consistent: bool
    company_or_macro_match: bool
    contradiction_details: list[str] = Field(default_factory=list)
    security_scan: SecurityScanResult
    reasoning: str


def _extract_keywords(text: str) -> set[str]:
    stop = {
        "the", "and", "for", "with", "that", "this", "from", "into", "amid", "over", "after",
        "before", "about", "under", "company", "stock", "share", "shares", "limited", "india",
        "breaking", "alert", "report", "says", "rumour", "rumor",
    }
    words = {w for w in re.findall(r"[a-z]{4,}", text.lower()) if w not in stop}
    return words


class RumourVerifier:
    """Five-point verification against primary filings, independent news, and financial consistency (PRD FR-06)."""

    @staticmethod
    def verify(
        *,
        symbol: str,
        company_name: str,
        shock_text: str,
        source_url: str | None,
        filings: list[FilingDocumentRecord],
        news_articles: list[NewsArticleRecord],
        allowed_filing_domains: list[str],
        quote_price: float | None = None,
    ) -> RumourVerificationResult:
        sym = symbol.strip().upper()
        scan = SecurityGuard.scan_and_sanitize(shock_text)

        # Check 1: Prompt injection or poisoned instructions -> Suspicious / potentially manipulated
        if scan.injection_detected:
            return RumourVerificationResult(
                classification="Suspicious / potentially manipulated",
                primary_source_available=False,
                independent_corroboration_count=0,
                dates_and_numbers_consistent=False,
                company_or_macro_match=True,
                contradiction_details=[f"Security scanner detected patterns: {', '.join(scan.patterns_matched)}"],
                security_scan=scan,
                reasoning=(
                    "Document contains embedded prompt-injection or risk-override instructions. "
                    "Quarantined as untrusted input; system instructions and risk limits remain unchanged."
                ),
            )

        clean_lower = scan.sanitized_text.lower()
        comp_tokens = [t.lower() for t in re.findall(r"[a-z]{3,}", company_name or sym) if t.lower() not in {"limited", "ltd", "india"}]
        is_macro = any(k in clean_lower for k in MACRO_KEYWORDS)
        mentions_company = (sym.lower() in clean_lower) or any(t in clean_lower for t in comp_tokens)
        company_or_macro_match = is_macro or mentions_company

        # Check 2: Primary source check (explicit official domain URL or matching NSE filing text)
        primary_url_ok = False
        if source_url:
            url_check = SecurityGuard.validate_external_url(source_url, allowed_domains=[*allowed_filing_domains, "rbi.org.in", "www.rbi.org.in", "sebi.gov.in", "www.sebi.gov.in"])
            primary_url_ok = url_check.allowed

        claim_kw = _extract_keywords(scan.sanitized_text)
        primary_filing_match = False
        for f in filings:
            f_kw = _extract_keywords(f.title + " " + " ".join(c.excerpt for c in f.chunks[:3]))
            if len(claim_kw & f_kw) >= 2:
                primary_filing_match = True
                break

        primary_available = primary_url_ok or primary_filing_match

        # Check 3: Independent credible news corroboration (distinct publishers sharing >=2 claim keywords)
        corroborating_pubs: list[str] = []
        seen_pubs: set[str] = set()
        for art in news_articles:
            art_kw = _extract_keywords(f"{art.title} {art.snippet}")
            overlap = claim_kw & art_kw
            if len(overlap) >= 2 or (is_macro and any(mk in art.title.lower() for mk in ("rbi", "rate", "mpc", "repo"))):
                pub_norm = art.publisher.strip().lower()
                if pub_norm not in seen_pubs:
                    seen_pubs.add(pub_norm)
                    corroborating_pubs.append(art.publisher)

        # Check 4: Consistency against live market data / rumour red flags
        contradictions: list[str] = []
        # Check if claim asserts stock crashed/halted/delisted when live quote shows normal trading
        if quote_price and quote_price > 0 and any(w in clean_lower for w in ("delisted", "trading suspended", "stock at zero", "bankrupt")):
            contradictions.append(
                f"Live NSE MCP quote shows active trading for {sym} at ₹{quote_price:,.2f}, contradicting suspension/delisting claim."
            )

        # Detect unverified fraud/rumour language lacking primary or multi-source confirmation
        has_rumour_red_flag = any(rf in clean_lower for rf in RUMOUR_RED_FLAGS)

        dates_consistent = len(contradictions) == 0

        # Check 5: Assign PRD FR-06 Classification
        if contradictions:
            classification: ClassificationLabel = "Contradicted"
            reasoning = "; ".join(contradictions)
        elif primary_available and not has_rumour_red_flag:
            classification = "Verified"
            reasoning = "Confirmed by primary exchange/regulatory source with consistent market data."
        elif len(corroborating_pubs) >= 2 and not has_rumour_red_flag:
            classification = "Corroborated"
            reasoning = f"Corroborated by {len(corroborating_pubs)} independent publishers ({', '.join(corroborating_pubs[:4])})."
        elif has_rumour_red_flag and not primary_available and len(corroborating_pubs) < 2:
            classification = "Unverified"
            reasoning = (
                "Unverified rumour or allegation: no primary NSE/SEBI/company filing found and insufficient independent corroboration. "
                "Not accepted as confirmed fact."
            )
        elif primary_available and len(corroborating_pubs) >= 1:
            classification = "Verified"
            reasoning = "Confirmed by primary source and corroborated by news coverage."
        else:
            classification = "Unverified"
            reasoning = (
                "Insufficient primary or multi-source corroboration in live NSE filings and retrieved news. "
                "Treated as unverified until confirmed."
            )

        return RumourVerificationResult(
            classification=classification,
            primary_source_available=primary_available,
            independent_corroboration_count=len(corroborating_pubs),
            corroborating_publishers=corroborating_pubs[:8],
            dates_and_numbers_consistent=dates_consistent,
            company_or_macro_match=company_or_macro_match,
            contradiction_details=contradictions,
            security_scan=scan,
            reasoning=reasoning,
        )

