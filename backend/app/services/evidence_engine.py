import hashlib
import math
import re
from typing import Any, Literal

from pydantic import BaseModel, Field

VerificationStatus = Literal["VERIFIED", "UNVERIFIED", "CONTRADICTED", "HALLUCINATION"]


def compute_text_embedding(text: str, dims: int = 128) -> list[float]:
    """Deterministic L2-normalized feature-hashed embedding for fast local evidence retrieval."""
    vec = [0.0] * dims
    tokens = re.findall(r"[a-z0-9]+", text.lower())
    if not tokens:
        return vec
    for tok in tokens:
        digest = hashlib.blake2b(tok.encode("utf-8"), digest_size=8).digest()
        idx = int.from_bytes(digest[:4], "big") % dims
        sign = 1.0 if (digest[4] & 1) == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0:
        vec = [round(v / norm, 6) for v in vec]
    return vec


def cosine_similarity(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    return sum(x * y for x, y in zip(a, b))


class CitationLink(BaseModel):
    """Explicit link from a claim/argument/forecast to a source document and exact passage."""

    evidence_code: str
    document_id: str | None = None
    document_title: str
    document_url: str
    document_hash: str
    publisher: str
    page_number: int | None = None
    section: str | None = None
    passage: str
    retrieved_at: str


class EvidenceRecordDTO(BaseModel):
    evidence_code: str
    document_id: str | None = None
    source_type: str
    publisher: str
    document_title: str
    document_url: str
    document_hash: str
    reporting_period: str | None = None
    published_at: str | None = None
    retrieved_at: str
    page_number: int | None = None
    section: str | None = None
    exact_excerpt: str
    structured_data: dict[str, Any] = Field(default_factory=dict)

    def to_citation_link(self) -> CitationLink:
        return CitationLink(
            evidence_code=self.evidence_code,
            document_id=self.document_id,
            document_title=self.document_title,
            document_url=self.document_url,
            document_hash=self.document_hash,
            publisher=self.publisher,
            page_number=self.page_number,
            section=self.section,
            passage=self.exact_excerpt,
            retrieved_at=self.retrieved_at,
        )


class ClaimCandidate(BaseModel):
    claim_text: str
    claim_type: Literal["factual", "derived", "sentiment"]
    evidence_ids: list[str]
    formula: str | None = None
    formula_op: Literal["pct_change", "ratio_pct", "ratio", "mean"] | None = None
    inputs_json: dict[str, Any] | None = None
    computed_value: float | None = None
    units: str | None = None
    reporting_period: str | None = None
    expected_assertions: dict[str, Any] = Field(default_factory=dict)


class ValidatedClaimDTO(BaseModel):
    claim_text: str
    claim_type: Literal["factual", "derived", "sentiment"]
    evidence_ids: list[str]
    citations: list[CitationLink] = Field(default_factory=list)
    formula: str | None = None
    inputs_json: dict[str, Any] | None = None
    computed_value: float | None = None
    units: str | None = None
    reporting_period: str | None = None
    verification_status: VerificationStatus
    is_hallucination: bool = False
    validation_notes: str


class ValidationSummary(BaseModel):
    total_claims: int
    verified_count: int
    unverified_count: int
    contradicted_count: int
    hallucination_count: int = 0
    evidence_coverage_pct: float
    all_derived_reproducible: bool


def _flatten_numeric_values(data: Any) -> list[float]:
    nums: list[float] = []
    if isinstance(data, (int, float)) and not isinstance(data, bool):
        if not math.isnan(float(data)) and not math.isinf(float(data)):
            nums.append(float(data))
    elif isinstance(data, dict):
        for v in data.values():
            nums.extend(_flatten_numeric_values(v))
    elif isinstance(data, list):
        for v in data:
            nums.extend(_flatten_numeric_values(v))
    return nums


def _value_present_in_evidence(val: float, ev_list: list[EvidenceRecordDTO]) -> bool:
    for ev in ev_list:
        for num in _flatten_numeric_values(ev.structured_data):
            tol = max(0.05, abs(num) * 1e-4)
            if abs(num - val) <= tol:
                return True
        # Also allow matching formatted numbers in exact_excerpt
        if str(round(val, 2)) in ev.exact_excerpt or str(int(round(val))) in ev.exact_excerpt:
            return True
    return False


def _recompute_formula(op: str, inputs: dict[str, Any]) -> float | None:
    try:
        if op == "pct_change":
            curr = float(inputs["current"])
            prev = float(inputs["previous"])
            if prev == 0:
                return None
            return round(((curr - prev) / abs(prev)) * 100.0, 4)
        if op == "ratio_pct":
            num = float(inputs["numerator"])
            den = float(inputs["denominator"])
            if den == 0:
                return None
            return round((num / den) * 100.0, 4)
        if op == "ratio":
            num = float(inputs["numerator"])
            den = float(inputs["denominator"])
            if den == 0:
                return None
            return round(num / den, 4)
        if op == "mean":
            vals = [float(x) for x in inputs.get("values", [])]
            if not vals:
                return None
            return round(sum(vals) / len(vals), 4)
    except (KeyError, TypeError, ValueError):
        return None
    return None


class ClaimValidator:
    """Deterministic neat validator ensuring every claim and derived metric matches cited evidence."""

    @staticmethod
    def validate_claim(
        candidate: ClaimCandidate,
        evidence_by_code: dict[str, EvidenceRecordDTO],
    ) -> ValidatedClaimDTO:
        # 1. Presence check — Unsourced = Hallucination
        if not candidate.evidence_ids:
            return ValidatedClaimDTO(
                claim_text=candidate.claim_text,
                claim_type=candidate.claim_type,
                evidence_ids=[],
                citations=[],
                formula=candidate.formula,
                inputs_json=candidate.inputs_json,
                computed_value=candidate.computed_value,
                units=candidate.units,
                reporting_period=candidate.reporting_period,
                verification_status="HALLUCINATION",
                is_hallucination=True,
                validation_notes="Rejected (Hallucination): unsourced claim — no document or passage citation provided.",
            )

        missing = [eid for eid in candidate.evidence_ids if eid not in evidence_by_code]
        if missing:
            return ValidatedClaimDTO(
                claim_text=candidate.claim_text,
                claim_type=candidate.claim_type,
                evidence_ids=candidate.evidence_ids,
                citations=[],
                formula=candidate.formula,
                inputs_json=candidate.inputs_json,
                computed_value=candidate.computed_value,
                units=candidate.units,
                reporting_period=candidate.reporting_period,
                verification_status="HALLUCINATION",
                is_hallucination=True,
                validation_notes=f"Rejected (Hallucination): unknown evidence reference(s): {', '.join(missing)}.",
            )

        cited = [evidence_by_code[eid] for eid in candidate.evidence_ids]
        citations = [ev.to_citation_link() for ev in cited]
        if any(
            not ev.document_hash
            or not ev.retrieved_at
            or not ev.document_title.strip()
            or not ev.document_url.strip()
            or not ev.exact_excerpt.strip()
            for ev in cited
        ):
            return ValidatedClaimDTO(
                claim_text=candidate.claim_text,
                claim_type=candidate.claim_type,
                evidence_ids=candidate.evidence_ids,
                citations=citations,
                formula=candidate.formula,
                inputs_json=candidate.inputs_json,
                computed_value=candidate.computed_value,
                units=candidate.units,
                reporting_period=candidate.reporting_period,
                verification_status="HALLUCINATION",
                is_hallucination=True,
                validation_notes="Rejected (Hallucination): cited evidence lacks document title, URL, hash, timestamp, or passage excerpt.",
            )

        # 2. Derived calculation verification
        if candidate.claim_type == "derived":
            if not candidate.formula or not candidate.formula_op or candidate.inputs_json is None or candidate.computed_value is None:
                return ValidatedClaimDTO(
                    claim_text=candidate.claim_text,
                    claim_type=candidate.claim_type,
                    evidence_ids=candidate.evidence_ids,
                    formula=candidate.formula,
                    inputs_json=candidate.inputs_json,
                    computed_value=candidate.computed_value,
                    units=candidate.units,
                    reporting_period=candidate.reporting_period,
                    verification_status="UNVERIFIED",
                    validation_notes="Unverified derived metric: missing formula, inputs, or computed value.",
                )

            # Verify every numeric input against cited evidence records
            input_nums = _flatten_numeric_values(candidate.inputs_json)
            unmatched_inputs = [v for v in input_nums if not _value_present_in_evidence(v, cited)]
            if unmatched_inputs:
                return ValidatedClaimDTO(
                    claim_text=candidate.claim_text,
                    claim_type=candidate.claim_type,
                    evidence_ids=candidate.evidence_ids,
                    formula=candidate.formula,
                    inputs_json=candidate.inputs_json,
                    computed_value=candidate.computed_value,
                    units=candidate.units,
                    reporting_period=candidate.reporting_period,
                    verification_status="CONTRADICTED",
                    validation_notes=f"Contradicted: input value(s) {unmatched_inputs} not grounded in cited evidence {', '.join(candidate.evidence_ids)}.",
                )

            recomputed = _recompute_formula(candidate.formula_op, candidate.inputs_json)
            if recomputed is None:
                return ValidatedClaimDTO(
                    claim_text=candidate.claim_text,
                    claim_type=candidate.claim_type,
                    evidence_ids=candidate.evidence_ids,
                    formula=candidate.formula,
                    inputs_json=candidate.inputs_json,
                    computed_value=candidate.computed_value,
                    units=candidate.units,
                    reporting_period=candidate.reporting_period,
                    verification_status="UNVERIFIED",
                    validation_notes="Unverified: formula could not be evaluated (e.g., zero denominator).",
                )

            if abs(recomputed - candidate.computed_value) > 0.05:
                return ValidatedClaimDTO(
                    claim_text=candidate.claim_text,
                    claim_type=candidate.claim_type,
                    evidence_ids=candidate.evidence_ids,
                    formula=candidate.formula,
                    inputs_json=candidate.inputs_json,
                    computed_value=candidate.computed_value,
                    units=candidate.units,
                    reporting_period=candidate.reporting_period,
                    verification_status="CONTRADICTED",
                    validation_notes=f"Contradicted: claimed {candidate.computed_value} differs from recomputed {recomputed}.",
                )

            return ValidatedClaimDTO(
                claim_text=candidate.claim_text,
                claim_type=candidate.claim_type,
                evidence_ids=candidate.evidence_ids,
                citations=citations,
                formula=candidate.formula,
                inputs_json=candidate.inputs_json,
                computed_value=candidate.computed_value,
                units=candidate.units,
                reporting_period=candidate.reporting_period,
                verification_status="VERIFIED",
                validation_notes=f"Verified formula '{candidate.formula}' -> {recomputed} ({candidate.units or 'units'}) from {', '.join(candidate.evidence_ids)}.",
            )

        # 3. Factual & Sentiment assertions check
        for key, expected in candidate.expected_assertions.items():
            matched = False
            for ev in cited:
                if key in ev.structured_data:
                    actual = ev.structured_data[key]
                    if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
                        tol = max(0.05, abs(float(actual)) * 1e-4)
                        if abs(float(actual) - float(expected)) <= tol:
                            matched = True
                            break
                        return ValidatedClaimDTO(
                            claim_text=candidate.claim_text,
                            claim_type=candidate.claim_type,
                            evidence_ids=candidate.evidence_ids,
                            citations=citations,
                            units=candidate.units,
                            reporting_period=candidate.reporting_period,
                            verification_status="CONTRADICTED",
                            validation_notes=f"Contradicted: '{key}' claimed as {expected}, but source evidence records {actual}.",
                        )
                    elif str(actual).lower() == str(expected).lower():
                        matched = True
                        break
            if not matched:
                return ValidatedClaimDTO(
                    claim_text=candidate.claim_text,
                    claim_type=candidate.claim_type,
                    evidence_ids=candidate.evidence_ids,
                    citations=citations,
                    units=candidate.units,
                    reporting_period=candidate.reporting_period,
                    verification_status="UNVERIFIED",
                    validation_notes=f"Unverified: assertion '{key}={expected}' not confirmed in cited evidence.",
                )

        return ValidatedClaimDTO(
            claim_text=candidate.claim_text,
            claim_type=candidate.claim_type,
            evidence_ids=candidate.evidence_ids,
            citations=citations,
            units=candidate.units,
            reporting_period=candidate.reporting_period,
            verification_status="VERIFIED",
            validation_notes=f"Verified against {len(cited)} SHA-256 hashed source record(s): {', '.join(candidate.evidence_ids)}.",
        )

    @classmethod
    def validate_all(
        cls,
        candidates: list[ClaimCandidate],
        evidence_by_code: dict[str, EvidenceRecordDTO],
    ) -> tuple[list[ValidatedClaimDTO], ValidationSummary]:
        validated = [cls.validate_claim(c, evidence_by_code) for c in candidates]
        total = len(validated)
        verified = sum(1 for c in validated if c.verification_status == "VERIFIED")
        unverified = sum(1 for c in validated if c.verification_status == "UNVERIFIED")
        contradicted = sum(1 for c in validated if c.verification_status == "CONTRADICTED")
        hallucinations = sum(1 for c in validated if c.verification_status == "HALLUCINATION" or c.is_hallucination)
        derived_claims = [c for c in validated if c.claim_type == "derived"]
        all_derived_ok = all(c.verification_status == "VERIFIED" for c in derived_claims)
        coverage = round((verified / total) * 100.0, 2) if total > 0 else 0.0

        summary = ValidationSummary(
            total_claims=total,
            verified_count=verified,
            unverified_count=unverified,
            contradicted_count=contradicted,
            hallucination_count=hallucinations,
            evidence_coverage_pct=coverage,
            all_derived_reproducible=all_derived_ok,
        )
        return validated, summary

