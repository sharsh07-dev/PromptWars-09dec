from app.services.beginner_explainer import build_beginner_explanation


def test_beginner_explainer_translates_metrics_without_jargon():
    sample_run = {
        "symbol": "INFY",
        "fundamentals": {"company_name": "Infosys Limited", "currency": "USD"},
        "market_summary": {
            "quote": {"last_price": 1252.8, "percent_change": 1.94},
            "technicals": {"annualized_volatility_pct": 32.92, "relative_strength_3m_pct": 10.24},
        },
        "news_sentiment": {
            "sentiment": {"article_count": 15, "negative_count": 1, "conflict_detected": True},
            "multi_source_sentiment": {"combined_label": "positive"},
        },
        "claims": [
            {
                "claim_text": "YoY revenue change from 2025-09-30 to 2026-09-30 was +1.36%.",
                "computed_value": 1.36,
                "reporting_period": "2025-09-30 -> 2026-09-30",
            },
            {
                "claim_text": "Operating profit margin for 2026-09-30 was 20.97%.",
                "computed_value": 20.97,
            },
            {
                "claim_text": "Net profit margin for 2026-09-30 was 15.88%.",
                "computed_value": 15.88,
            },
            {
                "claim_text": "Debt-to-Equity ratio as of 2026-09-30 stood at 0.05x.",
                "computed_value": 0.05,
            },
        ],
        "judge_decision": {
            "judge": {
                "unresolved_uncertainties": ["Will demand sustain across North America?"]
            }
        },
    }

    exp = build_beginner_explanation(sample_run)
    assert "Infosys Limited (INFY)" in exp.headline
    assert len(exp.what_happened) >= 3
    assert any("1,252.80" in line for line in exp.what_happened)
    assert any("Sales (USD) grew by 1.36%" in line for line in exp.what_happened)
    assert any("core operating profit" in line for line in exp.why_it_matters)
    assert any("NIFTY 50" in line for line in exp.why_it_matters)
    assert any("32.92%" in line for line in exp.what_the_risks_are)
    assert len(exp.what_remains_uncertain) >= 2
    assert len(exp.glossary) >= 5
    assert "Educational research" in exp.educational_disclosure

