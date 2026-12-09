from datetime import datetime, timezone

import pymupdf
import pytest

from app.providers.filings_provider import FilingsProvider, _extract_pdf_chunks
from app.providers.news_provider import NewsArticleRecord
from app.services.evidence_engine import (
    ClaimCandidate,
    ClaimValidator,
    EvidenceRecordDTO,
    compute_text_embedding,
    cosine_similarity,
)
from app.services.sentiment import (
    analyze_filing_sentiment,
    analyze_news_sentiment,
    combine_multi_source_sentiment,
    score_text_sentiment,
)


def _sample_evidence() -> dict[str, EvidenceRecordDTO]:
    now = datetime.now(timezone.utc).isoformat()
    return {
        "EV_001": EvidenceRecordDTO(
            evidence_code="EV_001",
            source_type="financial_statement",
            publisher="Yahoo Finance / NSE Filings",
            document_title="INFY Quarterly Financials",
            document_url="https://finance.yahoo.com/quote/INFY.NS/financials",
            document_hash="a" * 64,
            reporting_period="2026-09-30",
            retrieved_at=now,
            page_number=1,
            section="Q2 FY27",
            exact_excerpt="Revenue=11000, OperatingIncome=2200",
            structured_data={"revenue": 11000.0, "operating_income": 2200.0},
        ),
        "EV_002": EvidenceRecordDTO(
            evidence_code="EV_002",
            source_type="financial_statement",
            publisher="Yahoo Finance / NSE Filings",
            document_title="INFY Quarterly Financials",
            document_url="https://finance.yahoo.com/quote/INFY.NS/financials",
            document_hash="b" * 64,
            reporting_period="2025-09-30",
            retrieved_at=now,
            page_number=1,
            section="Q2 FY26",
            exact_excerpt="Revenue=10000",
            structured_data={"revenue": 10000.0},
        ),
    }


def test_claim_validator_verifies_accurate_derived_and_factual_claims():
    ev_map = _sample_evidence()
    candidates = [
        ClaimCandidate(
            claim_text="Q2 revenue was 11000 INR.",
            claim_type="factual",
            evidence_ids=["EV_001"],
            expected_assertions={"revenue": 11000.0},
        ),
        ClaimCandidate(
            claim_text="YoY revenue growth was +10.00%.",
            claim_type="derived",
            evidence_ids=["EV_001", "EV_002"],
            formula="(current - previous) / previous * 100",
            formula_op="pct_change",
            inputs_json={"current": 11000.0, "previous": 10000.0},
            computed_value=10.0,
            units="%",
        ),
        ClaimCandidate(
            claim_text="Operating margin was 20.00%.",
            claim_type="derived",
            evidence_ids=["EV_001"],
            formula="(operating_income / revenue) * 100",
            formula_op="ratio_pct",
            inputs_json={"numerator": 2200.0, "denominator": 11000.0},
            computed_value=20.0,
            units="%",
        ),
    ]
    validated, summary = ClaimValidator.validate_all(candidates, ev_map)
    assert summary.total_claims == 3
    assert summary.verified_count == 3
    assert summary.contradicted_count == 0
    assert summary.all_derived_reproducible is True
    assert all(c.verification_status == "VERIFIED" for c in validated)
    assert all(len(c.citations) > 0 and c.citations[0].document_title and c.citations[0].passage for c in validated)


def test_claim_validator_catches_missing_evidence_and_fabricated_numbers():
    ev_map = _sample_evidence()
    candidates = [
        ClaimCandidate(
            claim_text="Claim without citation.",
            claim_type="factual",
            evidence_ids=[],
        ),
        ClaimCandidate(
            claim_text="Fabricated revenue input.",
            claim_type="derived",
            evidence_ids=["EV_001", "EV_002"],
            formula="(current - previous) / previous * 100",
            formula_op="pct_change",
            inputs_json={"current": 99999.0, "previous": 10000.0},
            computed_value=899.99,
            units="%",
        ),
        ClaimCandidate(
            claim_text="Wrong arithmetic despite real inputs.",
            claim_type="derived",
            evidence_ids=["EV_001", "EV_002"],
            formula="(current - previous) / previous * 100",
            formula_op="pct_change",
            inputs_json={"current": 11000.0, "previous": 10000.0},
            computed_value=42.0,
            units="%",
        ),
        ClaimCandidate(
            claim_text="Contradicted factual number.",
            claim_type="factual",
            evidence_ids=["EV_001"],
            expected_assertions={"revenue": 15000.0},
        ),
    ]
    validated, summary = ClaimValidator.validate_all(candidates, ev_map)
    assert validated[0].verification_status == "HALLUCINATION"
    assert validated[0].is_hallucination is True
    assert validated[1].verification_status == "CONTRADICTED"
    assert validated[2].verification_status == "CONTRADICTED"
    assert validated[3].verification_status == "CONTRADICTED"
    assert summary.hallucination_count == 1
    assert summary.all_derived_reproducible is False


def test_sentiment_analyzer_scores_drivers_negations_and_conflicts():
    score_pos, label_pos, _ = score_text_sentiment("Infosys beats profit estimates with strong deal growth")
    assert label_pos == "positive" and score_pos > 0.3

    score_neg, label_neg, _ = score_text_sentiment("Company faces regulatory probe and downgrade amid margin slump")
    assert label_neg == "negative" and score_neg < -0.3

    score_negated, _, drivers = score_text_sentiment("Management denies fraud allegations")
    assert any(d.startswith("negated:fraud") for d in drivers)
    assert score_negated > 0

    now = datetime.now(timezone.utc)
    articles = [
        NewsArticleRecord(
            title="Infosys wins record deal and beats guidance",
            url="https://example.com/1",
            publisher="Mint",
            domain="livemint.com",
            source_feed="GOOGLE_NEWS_RSS",
            retrieved_at=now,
            snippet="Strong growth.",
            document_hash="h1",
        ),
        NewsArticleRecord(
            title="Infosys faces slowdown and downgrade warning",
            url="https://example.com/2",
            publisher="ET",
            domain="economictimes.com",
            source_feed="GOOGLE_NEWS_RSS",
            retrieved_at=now,
            snippet="Margin concern.",
            document_hash="h2",
        ),
    ]
    summary = analyze_news_sentiment(articles, {"h1": "EV_010", "h2": "EV_011"})
    assert summary.article_count == 2
    assert summary.positive_count == 1
    assert summary.negative_count == 1
    assert summary.conflict_detected is True

    filing_score, filing_items = analyze_filing_sentiment(
        [{"title": "Dividend", "source_type": "corporate_action", "text": "Dividend Rs 10 Per Share", "evidence_id": "EV_012"}]
    )
    assert filing_score is not None and filing_score > 0
    combined = combine_multi_source_sentiment(summary, filing_score, filing_items)
    assert len(combined.item_scores) == 3
    assert combined.filing_score == filing_score


def test_pymupdf_pdf_extraction_and_domain_allowlist():
    provider = FilingsProvider()
    assert provider._is_allowed_filing_url("https://nsearchives.nseindia.in/corporate/INFY.pdf") is True
    assert provider._is_allowed_filing_url("http://169.254.169.254/latest/meta-data") is False
    assert provider._is_allowed_filing_url("file:///etc/passwd") is False

    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), "Infosys Limited Financial Results Q2 FY2027 Revenue INR 40986 Crore.")
    pdf_bytes = doc.tobytes()
    doc.close()

    pages, chunks = _extract_pdf_chunks(pdf_bytes, max_pages=5)
    assert pages == 1
    assert len(chunks) == 1
    assert "Infosys Limited Financial Results" in chunks[0].excerpt


def test_embedding_cosine_similarity_ranks_matching_text_higher():
    q = compute_text_embedding("Infosys quarterly revenue operating margin")
    relevant = compute_text_embedding("Infosys reported quarterly revenue growth and operating margin expansion")
    unrelated = compute_text_embedding("Weather forecast monsoon rainfall agriculture")
    assert cosine_similarity(q, relevant) > cosine_similarity(q, unrelated)
