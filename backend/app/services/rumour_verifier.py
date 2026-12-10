import re
from typing import Literal

from pydantic import BaseModel, Field

from app.providers.filings_provider import FilingDocumentRecord
from app.providers.news_provider import NewsArticleRecord, detect_syndication_clusters
from app.services.security_guard import SecurityGuard, SecurityScanResult

ClassificationLabel = Literal[
    "Verified",
    "Corroborated",
    "Unverified",
    "Contradicted",
    "Suspicious / potentially manipulated",
]

MACRO_KEYWORDS = (
    "rbi",
    "repo rate",
    "mpc",
    "monetary policy",
    "sebi",
    "cpi",
    "inflation",
    "gst",
    "budget",
    "fed",
)

RUMOUR_RED_FLAGS = (
    "rumour",
    "rumor",
    "unconfirmed",
    "allegedly",
    "anonymous tip",
    "whatsapp",
    "telegram",
    "leaked",
    "fraud",
    "raid",
    "secretly",
)

MACRO_ACTION_TOKENS = {"hike", "hikes", "hiked", "raised", "raises", "cut", "cuts", "reduced", "unchanged", "hold", "holds", "emergency", "bps", "basis", "tightening", "liquidity"}


def _extract_keywords(text: str) -> set[str]:
    stops = {
        "the", "and", "for", "with", "that", "this", "from", "have", "will", "been",
        "are", "was", "were", "into", "over", "under", "about", "today", "news",
        "stock", "shares", "share", "price", "market", "company", "limited", "india",
    }
    words = re.findall(r"[a-z]{3,}", (text or "").lower())
    return {w for w in words if w not in stops}


def _extract_numeric_tokens(text: str) -> set[str]:
    nums: set[str] = set()
    for raw in re.findall(r"\b\d+(?:\.\d+)?\b", text or ""):
        try:
            fval = float(raw)
            nums.add(str(int(fval)) if fval.is_integer() else str(fval))
        except ValueError:
            nums.add(raw)
    return nums


def _numbers_confirmed(claim_nums: set[str], target_nums: set[str]) -> bool:
    """Require every material (non-calendar-year) numeric token in a claim to appear in the reference source."""
    if not claim_nums:
        return True
    if not target_nums:
        return False
    material = {n for n in claim_nums if not (n.isdigit() and 2000 <= int(n) <= 2035)}
    required = material if material else claim_nums
    return required.issubset(target_nums)


class RumourVerificationResult(BaseModel):
    """Verification outcome combining injection scan, primary checks, and corroboration clustering."""

    classification: ClassificationLabel
    primary_source_available: bool
    independent_corroboration_count: int
    corroborating_publishers: list[str] = Field(default_factory=list)
    syndicated_clusters_detected: int = 0
    dates_and_numbers_consistent: bool
    company_or_macro_match: bool
    contradiction_details: list[str] = Field(default_factory=list)
    security_scan: SecurityScanResult
    reasoning: str


class RumourVerifier:
    """PRD FR-06 / Section 16 rumour corroboration, anti-syndication, and primary verification engine."""

    @staticmethod
    def _verify_primary_sources(
        *,
        claim_kw: set[str],
        claim_nums: set[str],
        is_macro: bool,
        source_url: str | None,
        source_url_verified: bool,
        source_url_text: str | None,
        source_url_reason: str | None,
        filings: list[FilingDocumentRecord],
        allowed_filing_domains: list[str],
    ) -> tuple[bool, str | None]:
        """Verify supplied URL or retrieved NSE/RBI/SEBI filings against claim keywords and numbers."""
        primary_url_ok = False
        url_reject_reason: str | None = None
        if source_url:
            url_check = SecurityGuard.validate_external_url(source_url, allowed_domains=allowed_filing_domains)
            if not url_check.allowed:
                url_reject_reason = url_check.reason
            elif source_url_verified and source_url_text:
                fetched_kw = _extract_keywords(source_url_text)
                fetched_nums = _extract_numeric_tokens(source_url_text)
                if len(claim_kw & fetched_kw) >= 2 and _numbers_confirmed(claim_nums, fetched_nums):
                    primary_url_ok = True
                else:
                    url_reject_reason = (
                        "Fetched primary URL content does not confirm all specific claim keywords or numbers."
                    )
            else:
                url_reject_reason = (
                    source_url_reason or "Supplied primary URL could not be verified with HTTP 200 content match."
                )

        primary_filing_match = False
        for f in filings:
            f_text = f.title + " " + " ".join(c.excerpt for c in f.chunks[:3])
            f_kw = _extract_keywords(f_text)
            f_nums = _extract_numeric_tokens(f_text)
            shared_kw = claim_kw & f_kw
            nums_ok = _numbers_confirmed(claim_nums, f_nums)
            if is_macro:
                shared_actions = (claim_kw & MACRO_ACTION_TOKENS) & f_kw
                if len(shared_kw) >= 3 and (shared_actions or len(shared_kw) >= 4) and nums_ok:
                    primary_filing_match = True
                    break
            elif len(shared_kw) >= 3 and nums_ok:
                primary_filing_match = True
                break

        return primary_url_ok or primary_filing_match, url_reject_reason

    @staticmethod
    def _collect_independent_news(
        *,
        claim_kw: set[str],
        claim_nums: set[str],
        is_macro: bool,
        news_articles: list[NewsArticleRecord],
    ) -> tuple[list[str], int, int]:
        """Filter matching news articles and cluster syndicated reprints so each unique story counts once."""
        matching_articles: list[NewsArticleRecord] = []
        for art in news_articles:
            art_text = f"{art.title} {art.snippet}"
            art_kw = _extract_keywords(art_text)
            art_nums = _extract_numeric_tokens(art_text)
            overlap = claim_kw & art_kw
            nums_consistent = _numbers_confirmed(claim_nums, art_nums)
            if is_macro:
                action_overlap = (claim_kw & MACRO_ACTION_TOKENS) & art_kw
                if len(overlap) >= 3 and (action_overlap or len(overlap) >= 4) and nums_consistent:
                    matching_articles.append(art)
            elif len(overlap) >= 2 and nums_consistent:
                matching_articles.append(art)

        syn_clusters, _ = detect_syndication_clusters(matching_articles)
        corroborating_pubs: list[str] = []
        seen_pubs: set[str] = set()
        for art in matching_articles:
            pub_norm = art.publisher.strip().lower()
            if pub_norm not in seen_pubs:
                seen_pubs.add(pub_norm)
                corroborating_pubs.append(art.publisher)

        syndicated_count = sum(1 for c in syn_clusters if c["repeat_count"] > 1)
        effective_independent_count = len(syn_clusters) if syn_clusters else len(corroborating_pubs)
        return corroborating_pubs, syndicated_count, effective_independent_count

    @staticmethod
    def verify(
        *,
        symbol: str,
        company_name: str,
        shock_text: str,
        source_url: str | None,
        source_url_verified: bool = False,
        source_url_text: str | None = None,
        source_url_reason: str | None = None,
        filings: list[FilingDocumentRecord],
        news_articles: list[NewsArticleRecord],
        allowed_filing_domains: list[str],
        quote_price: float | None = None,
    ) -> RumourVerificationResult:
        """Classify an incoming shock/rumour after injection scanning, primary-source check, and syndication clustering."""
        sym = symbol.strip().upper()
        scan = SecurityGuard.scan_and_sanitize(shock_text)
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
        comp_tokens = [
            t.lower()
            for t in re.findall(r"[a-z]{3,}", company_name or sym)
            if t.lower() not in {"limited", "ltd", "india"}
        ]
        is_macro = any(k in clean_lower for k in MACRO_KEYWORDS)
        company_or_macro_match = is_macro or (sym.lower() in clean_lower) or any(t in clean_lower for t in comp_tokens)
        claim_kw = _extract_keywords(scan.sanitized_text)
        claim_nums = _extract_numeric_tokens(scan.sanitized_text)

        primary_available, url_reject_reason = RumourVerifier._verify_primary_sources(
            claim_kw=claim_kw,
            claim_nums=claim_nums,
            is_macro=is_macro,
            source_url=source_url,
            source_url_verified=source_url_verified,
            source_url_text=source_url_text,
            source_url_reason=source_url_reason,
            filings=filings,
            allowed_filing_domains=allowed_filing_domains,
        )
        corroborating_pubs, syndicated_count, effective_independent_count = RumourVerifier._collect_independent_news(
            claim_kw=claim_kw,
            claim_nums=claim_nums,
            is_macro=is_macro,
            news_articles=news_articles,
        )

        contradictions: list[str] = []
        if quote_price and quote_price > 0 and any(
            w in clean_lower for w in ("delisted", "trading suspended", "stock at zero", "bankrupt")
        ):
            contradictions.append(
                f"Live NSE MCP quote shows active trading for {sym} at ₹{quote_price:,.2f}, contradicting suspension/delisting claim."
            )
        if url_reject_reason and source_url:
            contradictions.append(f"Source URL unverified: {url_reject_reason}")

        has_rumour_red_flag = any(rf in clean_lower for rf in RUMOUR_RED_FLAGS)
        dates_consistent = not any("contradicting" in c.lower() for c in contradictions)

        if not dates_consistent:
            classification: ClassificationLabel = "Contradicted"
            reasoning = "; ".join(contradictions)
        elif primary_available and not has_rumour_red_flag:
            classification = "Verified"
            reasoning = "Confirmed by verified primary exchange/regulatory source with consistent market data."
        elif effective_independent_count >= 2 and len(corroborating_pubs) >= 2 and not has_rumour_red_flag:
            classification = "Corroborated"
            reasoning = (
                f"Corroborated across {len(corroborating_pubs)} distinct publishers "
                f"({effective_independent_count} independent story clusters: {', '.join(corroborating_pubs[:4])})."
            )
        elif has_rumour_red_flag and not primary_available and effective_independent_count < 2:
            classification = "Unverified"
            reasoning = (
                "Unverified rumour or allegation: no verified primary NSE/SEBI/RBI/company filing found "
                "and insufficient independent corroboration. Not accepted as confirmed fact."
            )
        elif primary_available and effective_independent_count >= 1:
            classification = "Verified"
            reasoning = "Confirmed by primary source and corroborated by independent news coverage."
        else:
            classification = "Unverified"
            reasoning = (
                "Insufficient primary or multi-source confirmation (single, syndicated, unverified, or URL-mismatch claim). "
                + (f"Note: {url_reject_reason}" if url_reject_reason else "Treated conservatively as Unverified.")
            )

        return RumourVerificationResult(
            classification=classification,
            primary_source_available=primary_available,
            independent_corroboration_count=len(corroborating_pubs),
            corroborating_publishers=corroborating_pubs[:8],
            syndicated_clusters_detected=syndicated_count,
            dates_and_numbers_consistent=dates_consistent,
            company_or_macro_match=company_or_macro_match,
            contradiction_details=contradictions,
            security_scan=scan,
            reasoning=reasoning,
        )
