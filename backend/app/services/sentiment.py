import re
from typing import Literal

from pydantic import BaseModel, Field

from app.providers.news_provider import NewsArticleRecord

SentimentLabel = Literal["positive", "neutral", "negative"]

POSITIVE_TERMS: dict[str, float] = {
    "beat": 0.45,
    "beats": 0.45,
    "surge": 0.5,
    "surges": 0.5,
    "rally": 0.45,
    "rallies": 0.45,
    "growth": 0.35,
    "profit": 0.35,
    "profits": 0.35,
    "gain": 0.3,
    "gains": 0.3,
    "upgrade": 0.45,
    "upgraded": 0.45,
    "outperform": 0.4,
    "buyback": 0.4,
    "dividend": 0.3,
    "expansion": 0.35,
    "record": 0.3,
    "strong": 0.3,
    "win": 0.35,
    "wins": 0.35,
    "deal": 0.3,
    "partnership": 0.3,
    "approval": 0.35,
    "bullish": 0.4,
    "rise": 0.25,
    "rises": 0.25,
    "higher": 0.25,
    "boost": 0.35,
    "robust": 0.35,
    "momentum": 0.25,
}

NEGATIVE_TERMS: dict[str, float] = {
    "decline": -0.4,
    "declines": -0.4,
    "drop": -0.4,
    "drops": -0.4,
    "fall": -0.35,
    "falls": -0.35,
    "slump": -0.5,
    "slumps": -0.5,
    "loss": -0.45,
    "losses": -0.45,
    "downgrade": -0.5,
    "downgraded": -0.5,
    "underperform": -0.4,
    "fraud": -0.7,
    "scam": -0.7,
    "probe": -0.45,
    "investigation": -0.45,
    "penalty": -0.45,
    "fine": -0.35,
    "lawsuit": -0.45,
    "default": -0.65,
    "layoff": -0.45,
    "layoffs": -0.45,
    "weak": -0.35,
    "miss": -0.45,
    "misses": -0.45,
    "bearish": -0.4,
    "risk": -0.25,
    "concern": -0.3,
    "concerns": -0.3,
    "plunge": -0.55,
    "plunges": -0.55,
    "slowdown": -0.4,
    "warning": -0.4,
    "resigns": -0.35,
}

NEGATIONS = {"no", "not", "never", "without", "denies", "denied", "avoids"}


class ArticleSentiment(BaseModel):
    """Deterministic lexicon sentiment score for a single deduplicated news article."""

    title: str
    url: str
    publisher: str
    published_at: str | None = None
    score: float
    label: SentimentLabel
    matched_drivers: list[str] = Field(default_factory=list)
    evidence_id: str | None = None


class SentimentSummary(BaseModel):
    """Aggregate news sentiment summary and conflict flag across articles."""

    article_count: int
    overall_score: float
    overall_label: SentimentLabel
    positive_count: int
    neutral_count: int
    negative_count: int
    conflict_detected: bool
    formula: str
    articles: list[ArticleSentiment] = Field(default_factory=list)


def score_text_sentiment(text: str) -> tuple[float, SentimentLabel, list[str]]:
    """Compute bounded [-1, 1] polarity score with local negation handling."""
    tokens = re.findall(r"[a-z]+", text.lower())
    if not tokens:
        return 0.0, "neutral", []

    total_weight = 0.0
    drivers: list[str] = []

    for idx, tok in enumerate(tokens):
        weight = POSITIVE_TERMS.get(tok) or NEGATIVE_TERMS.get(tok)
        if weight is None:
            continue
        # Check immediate negation in previous 2 tokens
        window = set(tokens[max(0, idx - 2) : idx])
        if window & NEGATIONS:
            weight = -weight * 0.75
            drivers.append(f"negated:{tok} ({weight:+.2f})")
        else:
            drivers.append(f"{tok} ({weight:+.2f})")
        total_weight += weight

    # Clamp to [-1.0, 1.0]
    score = round(max(-1.0, min(1.0, total_weight)), 4)
    if score >= 0.15:
        label: SentimentLabel = "positive"
    elif score <= -0.15:
        label = "negative"
    else:
        label = "neutral"
    return score, label, drivers[:6]


def analyze_news_sentiment(
    articles: list[NewsArticleRecord],
    evidence_map: dict[str, str] | None = None,
) -> SentimentSummary:
    """Aggregate article-level sentiment scores and link each article to its `EV_xxx` ID."""
    scored: list[ArticleSentiment] = []
    pos = neu = neg = 0

    for art in articles:
        combined_text = f"{art.title}. {art.snippet}"
        score, label, drivers = score_text_sentiment(combined_text)
        if label == "positive":
            pos += 1
        elif label == "negative":
            neg += 1
        else:
            neu += 1

        ev_id = evidence_map.get(art.document_hash) if evidence_map else None
        scored.append(
            ArticleSentiment(
                title=art.title,
                url=art.url,
                publisher=art.publisher,
                published_at=art.published_at.isoformat() if art.published_at else None,
                score=score,
                label=label,
                matched_drivers=drivers,
                evidence_id=ev_id,
            )
        )

    n = len(scored)
    avg_score = round(sum(a.score for a in scored) / n, 4) if n > 0 else 0.0
    if avg_score >= 0.12:
        overall_label: SentimentLabel = "positive"
    elif avg_score <= -0.12:
        overall_label = "negative"
    else:
        overall_label = "neutral"

    conflict_detected = pos > 0 and neg > 0
    return SentimentSummary(
        article_count=n,
        overall_score=avg_score,
        overall_label=overall_label,
        positive_count=pos,
        neutral_count=neu,
        negative_count=neg,
        conflict_detected=conflict_detected,
        formula="sum(article_sentiment_scores) / article_count",
        articles=scored,
    )


class FilingSentimentItem(BaseModel):
    """Sentiment result for an individual NSE filing or corporate disclosure."""

    title: str
    source_type: str
    score: float
    label: SentimentLabel
    matched_drivers: list[str] = Field(default_factory=list)
    evidence_id: str | None = None


class MultiSourceSentimentSummary(BaseModel):
    """Combined news and official exchange filing sentiment summary."""

    news_score: float | None = None
    filing_score: float | None = None
    combined_score: float
    combined_label: SentimentLabel
    formula: str
    item_scores: list[float] = Field(default_factory=list)
    filing_items: list[FilingSentimentItem] = Field(default_factory=list)


def analyze_filing_sentiment(
    filing_texts: list[dict[str, str]],
) -> tuple[float | None, list[FilingSentimentItem]]:
    """Score extracted NSE filing PDF excerpts and corporate actions deterministically."""
    if not filing_texts:
        return None, []
    items: list[FilingSentimentItem] = []
    for entry in filing_texts:
        score, label, drivers = score_text_sentiment(entry.get("text", ""))
        items.append(
            FilingSentimentItem(
                title=entry.get("title", "Filing"),
                source_type=entry.get("source_type", "exchange_filing"),
                score=score,
                label=label,
                matched_drivers=drivers,
                evidence_id=entry.get("evidence_id"),
            )
        )
    avg = round(sum(i.score for i in items) / len(items), 4)
    return avg, items


def combine_multi_source_sentiment(
    news_summary: SentimentSummary,
    filing_score: float | None,
    filing_items: list[FilingSentimentItem],
) -> MultiSourceSentimentSummary:
    """Combine news and filing sentiment scores using an auditable unweighted mean."""
    item_scores: list[float] = [a.score for a in news_summary.articles] + [f.score for f in filing_items]
    combined = round(sum(item_scores) / len(item_scores), 4) if item_scores else 0.0
    if combined >= 0.12:
        label: SentimentLabel = "positive"
    elif combined <= -0.12:
        label = "negative"
    else:
        label = "neutral"

    return MultiSourceSentimentSummary(
        news_score=news_summary.overall_score if news_summary.article_count > 0 else None,
        filing_score=filing_score,
        combined_score=combined,
        combined_label=label,
        formula="sum(all_news_and_filing_sentiment_scores) / total_scored_items",
        item_scores=item_scores,
        filing_items=filing_items,
    )

