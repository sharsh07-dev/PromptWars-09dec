import math
from datetime import date, timedelta
from typing import Any, Literal

import numpy as np
from pydantic import BaseModel, Field
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss
from sklearn.preprocessing import StandardScaler

from app.providers.base import HistoricalCandle

MODEL_VERSION = "walkforward_logreg_platt_v1"
HORIZON_TRADING_DAYS = 20
HORIZON_LABEL = "4 weeks (20 trading sessions)"


class CalibrationBin(BaseModel):
    """Probability bin summary comparing predicted probabilities with observed hit rates."""

    bin_label: str
    mean_predicted: float
    observed_rate: float
    count: int


class WalkForwardMetrics(BaseModel):
    """Out-of-sample walk-forward calibration and accuracy metrics."""

    sample_count: int
    brier_score: float
    baseline_brier_score: float
    brier_skill_score: float = 0.0
    log_loss_value: float
    hit_rate: float
    base_outperform_rate: float
    calibration_bins: list[CalibrationBin] = Field(default_factory=list)
    factor_contributions: list[dict[str, Any]] = Field(default_factory=list)


class TargetRange(BaseModel):
    """Empirical quartile return and implied price range conditioned on forecast regime."""

    expected_return_low_pct: float
    expected_return_mid_pct: float
    expected_return_high_pct: float
    expected_excess_return_low_pct: float
    expected_excess_return_mid_pct: float
    expected_excess_return_high_pct: float
    target_price_low: float | None = None
    target_price_mid: float | None = None
    target_price_high: float | None = None
    basis: str = "causal_oos_conditional_quantiles_p25_p50_p75"


class ForecastComputationResult(BaseModel):
    """Structured output of the deterministic walk-forward forecasting engine."""

    symbol: str
    benchmark: str = "NIFTY 50"
    horizon_trading_days: int = HORIZON_TRADING_DAYS
    horizon_label: str = HORIZON_LABEL
    direction: Literal["OUTPERFORM", "UNDERPERFORM", "ABSTAINED"]
    probability_outperform: float | None = None
    target_range: TargetRange | None = None
    headline: str
    base_stock_close: float | None = None
    base_benchmark_close: float | None = None
    base_trade_date: date | None = None
    evaluation_date: date
    model_version: str = MODEL_VERSION
    calibration_status: Literal["calibrated", "abstained_insufficient_data"]
    walkforward_metrics: WalkForwardMetrics | None = None
    features: dict[str, float] = Field(default_factory=dict)
    assumptions: list[str] = Field(default_factory=list)


def _add_trading_days(start: date, trading_days: int = 20) -> date:
    """Advance `start` forward by `trading_days` Mon–Fri weekday sessions."""
    current = start
    added = 0
    while added < trading_days:
        current += timedelta(days=1)
        if current.weekday() < 5:
            added += 1
    return current


def _abstain_forecast(
    *,
    symbol: str,
    benchmark: str,
    headline: str,
    horizon: int,
    base_trade_date: date | None = None,
    base_stock_close: float | None = None,
    base_benchmark_close: float | None = None,
    assumptions: list[str] | None = None,
) -> ForecastComputationResult:
    """Construct a standardized ABSTAINED forecast when historical sample requirements are unmet."""
    ref_date = base_trade_date or date.today()
    return ForecastComputationResult(
        symbol=symbol,
        benchmark=benchmark,
        direction="ABSTAINED",
        probability_outperform=None,
        headline=headline,
        base_trade_date=base_trade_date,
        base_stock_close=base_stock_close,
        base_benchmark_close=base_benchmark_close,
        evaluation_date=_add_trading_days(ref_date, horizon),
        calibration_status="abstained_insufficient_data",
        assumptions=assumptions or [],
    )


def _build_causal_feature_matrix(
    common_dates: list[date],
    stock_by_date: dict[date, HistoricalCandle],
    index_by_date: dict[date, float],
    horizon: int,
    lookback: int = 60,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Build strictly causal rolling technical/relative-strength features and forward targets."""
    closes = np.array([stock_by_date[d].close for d in common_dates], dtype=float)
    volumes = np.array([float(stock_by_date[d].volume or 0.0) for d in common_dates], dtype=float)
    bench = np.array([index_by_date[d] for d in common_dates], dtype=float)
    daily_rets = np.zeros_like(closes)
    daily_rets[1:] = (closes[1:] - closes[:-1]) / closes[:-1]

    features_list: list[list[float]] = []
    meta_list: list[list[float]] = []
    for i in range(lookback, len(common_dates)):
        ret_5d = (closes[i] / closes[i - 5]) - 1.0
        ret_20d = (closes[i] / closes[i - 20]) - 1.0
        ret_60d = (closes[i] / closes[i - 60]) - 1.0
        excess_20d = ret_20d - ((bench[i] / bench[i - 20]) - 1.0)
        excess_60d = ret_60d - ((bench[i] / bench[i - 60]) - 1.0)
        vol_20d = float(np.std(daily_rets[i - 19 : i + 1]) * math.sqrt(252.0))
        bench_rets = (bench[i - 19 : i + 1] - bench[i - 20 : i]) / bench[i - 20 : i]
        bench_vol = max(0.1, float(np.std(bench_rets) * math.sqrt(252.0)))
        sma_20 = float(np.mean(closes[i - 19 : i + 1]))
        dist_sma20 = (closes[i] / sma_20) - 1.0 if sma_20 > 0 else 0.0
        avg_vol20 = float(np.mean(volumes[i - 19 : i + 1]))
        vol_ratio = min(3.0, (volumes[i] / avg_vol20) if avg_vol20 > 0 else 1.0)
        diffs14 = np.diff(closes[i - 14 : i + 1])
        gain14 = float(np.sum(diffs14[diffs14 > 0]))
        loss14 = float(-np.sum(diffs14[diffs14 < 0]))
        rsi_centered = (gain14 / (gain14 + loss14) - 0.5) if (gain14 + loss14) > 0 else 0.0
        max60 = float(np.max(closes[i - 59 : i + 1]))
        dd60 = (closes[i] / max60 - 1.0) if max60 > 0 else 0.0
        vol_ratio_bench = min(4.0, vol_20d / bench_vol)

        features_list.append(
            [excess_20d, excess_60d, vol_20d, dist_sma20, rsi_centered, dd60, vol_ratio_bench]
        )
        meta_list.append(
            [
                ret_5d,
                ret_20d,
                ret_60d,
                excess_20d,
                excess_60d,
                vol_20d,
                dist_sma20,
                vol_ratio,
                (rsi_centered + 0.5) * 100.0,
                dd60,
                vol_ratio_bench,
            ]
        )

    X_all = np.array(features_list, dtype=float)
    labeled_count = max(0, len(features_list) - horizon)
    y_all = np.zeros(labeled_count, dtype=int)
    fwd_stock_all = np.zeros(labeled_count, dtype=float)
    fwd_excess_all = np.zeros(labeled_count, dtype=float)
    for k in range(labeled_count):
        i = lookback + k
        fwd_stock = (closes[i + horizon] / closes[i]) - 1.0
        fwd_bench = (bench[i + horizon] / bench[i]) - 1.0
        fwd_stock_all[k] = fwd_stock * 100.0
        fwd_excess_all[k] = (fwd_stock - fwd_bench) * 100.0
        y_all[k] = 1 if fwd_stock > fwd_bench else 0

    return closes, bench, X_all, np.array(meta_list, dtype=float), y_all, fwd_stock_all, fwd_excess_all


def _run_embargoed_walkforward(
    X_all: np.ndarray,
    y_all: np.ndarray,
    fwd_stock_all: np.ndarray,
    fwd_excess_all: np.ndarray,
    labeled_count: int,
    horizon: int,
    min_train_rows: int,
    step: int = 5,
) -> tuple[list[float], list[int], list[float], list[float]]:
    """Run expanding-window walk-forward evaluation with a `horizon`-session label embargo."""
    oos_raw_probs: list[float] = []
    oos_targets: list[int] = []
    oos_fwd_stock: list[float] = []
    oos_fwd_excess: list[float] = []

    for pred_idx in range(min_train_rows + horizon, labeled_count, step):
        train_end = pred_idx - horizon
        X_train = X_all[:train_end]
        y_train = y_all[:train_end]
        if len(np.unique(y_train)) < 2:
            continue

        scaler = StandardScaler()
        X_tr_scaled = np.clip(scaler.fit_transform(X_train), -2.5, 2.5)
        clf = LogisticRegression(C=0.025, max_iter=300, random_state=42)
        clf.fit(X_tr_scaled, y_train)

        batch_end = min(pred_idx + step, labeled_count)
        X_val_scaled = np.clip(scaler.transform(X_all[pred_idx:batch_end]), -2.5, 2.5)
        probs = clf.predict_proba(X_val_scaled)[:, 1]
        oos_raw_probs.extend(probs.tolist())
        oos_targets.extend(y_all[pred_idx:batch_end].tolist())
        oos_fwd_stock.extend(fwd_stock_all[pred_idx:batch_end].tolist())
        oos_fwd_excess.extend(fwd_excess_all[pred_idx:batch_end].tolist())

    return oos_raw_probs, oos_targets, oos_fwd_stock, oos_fwd_excess


class _PriorFallbackCalibrator:
    """Monotonic fallback when unconstrained Platt slope is negative (prevents noise inversion)."""

    def __init__(self, prior_prob: float) -> None:
        self.prior_prob = float(np.clip(prior_prob, 0.05, 0.95))

    def predict_proba(self, x: np.ndarray) -> np.ndarray:
        p = np.full((x.shape[0], 1), self.prior_prob, dtype=float)
        return np.hstack([1.0 - p, p])


def _fit_platt_calibrator(
    oos_raw_probs: list[float],
    oos_targets: list[int],
) -> tuple[LogisticRegression | _PriorFallbackCalibrator, np.ndarray, WalkForwardMetrics]:
    """Fit monotonic Platt scaling on OOS log-odds and compute Brier, log loss, and reliability bins."""
    oos_raw_arr = np.clip(np.array(oos_raw_probs, dtype=float), 1e-4, 1.0 - 1e-4)
    oos_y_arr = np.array(oos_targets, dtype=int)
    oos_logits = np.log(oos_raw_arr / (1.0 - oos_raw_arr)).reshape(-1, 1)

    base_rate = float(np.mean(oos_y_arr))
    raw_cal = LogisticRegression(C=0.5, max_iter=300, random_state=42)
    raw_cal.fit(oos_logits, oos_y_arr)
    calibrator: LogisticRegression | _PriorFallbackCalibrator = (
        _PriorFallbackCalibrator(base_rate) if float(raw_cal.coef_[0][0]) < 0.0 else raw_cal
    )
    oos_cal_probs = np.clip(calibrator.predict_proba(oos_logits)[:, 1], 0.05, 0.95)

    brier = float(brier_score_loss(oos_y_arr, oos_cal_probs))
    baseline_brier = float(brier_score_loss(oos_y_arr, np.full_like(oos_cal_probs, base_rate)))
    ll = float(log_loss(oos_y_arr, oos_cal_probs))
    hit_rate = float(np.mean((oos_cal_probs >= 0.5).astype(int) == oos_y_arr))

    bins: list[CalibrationBin] = []
    for lo, hi in ((0.0, 0.4), (0.4, 0.5), (0.5, 0.6), (0.6, 1.01)):
        mask = (oos_cal_probs >= lo) & (oos_cal_probs < hi)
        if np.any(mask):
            bins.append(
                CalibrationBin(
                    bin_label=f"{int(lo * 100)}–{min(100, int(hi * 100))}%",
                    mean_predicted=round(float(np.mean(oos_cal_probs[mask])), 4),
                    observed_rate=round(float(np.mean(oos_y_arr[mask])), 4),
                    count=int(np.sum(mask)),
                )
            )

    metrics = WalkForwardMetrics(
        sample_count=len(oos_targets),
        brier_score=round(brier, 4),
        baseline_brier_score=round(baseline_brier, 4),
        brier_skill_score=round(1.0 - (brier / max(baseline_brier, 1e-6)), 4),
        log_loss_value=round(ll, 4),
        hit_rate=round(hit_rate, 4),
        base_outperform_rate=round(base_rate, 4),
        calibration_bins=bins,
    )
    return calibrator, oos_cal_probs, metrics


def _compute_target_range(
    oos_cal_probs: np.ndarray,
    oos_fwd_stock: list[float],
    oos_fwd_excess: list[float],
    direction: Literal["OUTPERFORM", "UNDERPERFORM"],
    spot: float,
) -> TargetRange:
    """Derive 25th/50th/75th percentile forward return bands from matching OOS regime samples."""
    oos_stock_arr = np.array(oos_fwd_stock, dtype=float)
    oos_excess_arr = np.array(oos_fwd_excess, dtype=float)
    regime_mask = (oos_cal_probs >= 0.50) if direction == "OUTPERFORM" else (oos_cal_probs < 0.50)
    use_regime = int(np.sum(regime_mask)) >= 8
    cohort_stock = oos_stock_arr[regime_mask] if use_regime else oos_stock_arr
    cohort_excess = oos_excess_arr[regime_mask] if use_regime else oos_excess_arr

    ret_low, ret_mid, ret_high = [round(float(x), 2) for x in np.percentile(cohort_stock, [25, 50, 75])]
    ex_low, ex_mid, ex_high = [round(float(x), 2) for x in np.percentile(cohort_excess, [25, 50, 75])]
    return TargetRange(
        expected_return_low_pct=ret_low,
        expected_return_mid_pct=ret_mid,
        expected_return_high_pct=ret_high,
        expected_excess_return_low_pct=ex_low,
        expected_excess_return_mid_pct=ex_mid,
        expected_excess_return_high_pct=ex_high,
        target_price_low=round(spot * (1.0 + ret_low / 100.0), 2),
        target_price_mid=round(spot * (1.0 + ret_mid / 100.0), 2),
        target_price_high=round(spot * (1.0 + ret_high / 100.0), 2),
    )


def _format_latest_features(latest_vec: np.ndarray) -> dict[str, float]:
    """Format the latest standardized feature observation for inspection and persistence."""
    return {
        "ret_5d_pct": round(float(latest_vec[0] * 100.0), 2),
        "ret_20d_pct": round(float(latest_vec[1] * 100.0), 2),
        "ret_60d_pct": round(float(latest_vec[2] * 100.0), 2),
        "excess_20d_pct": round(float(latest_vec[3] * 100.0), 2),
        "excess_60d_pct": round(float(latest_vec[4] * 100.0), 2),
        "annualized_vol_20d_pct": round(float(latest_vec[5] * 100.0), 2),
        "dist_from_sma20_pct": round(float(latest_vec[6] * 100.0), 2),
        "volume_ratio_20d": round(float(latest_vec[7]), 2),
        "rsi_14": round(float(latest_vec[8]), 2),
        "drawdown_60d_pct": round(float(latest_vec[9] * 100.0), 2),
        "vol_ratio_vs_benchmark": round(float(latest_vec[10]), 2),
    }


def compute_walkforward_forecast(
    *,
    symbol: str,
    stock_candles: list[HistoricalCandle],
    index_rows: list[dict[str, Any]],
    benchmark: str = "NIFTY 50",
    horizon: int = HORIZON_TRADING_DAYS,
    min_train_rows: int = 60,
    min_oos_rows: int = 35,
) -> ForecastComputationResult:
    """Train & calibrate outperformance probability strictly chronologically (zero lookahead leakage)."""
    sym = symbol.strip().upper()
    if not stock_candles or not index_rows:
        return _abstain_forecast(
            symbol=sym,
            benchmark=benchmark,
            horizon=horizon,
            headline=f"Abstained: insufficient historical price or {benchmark} data for {sym}.",
            assumptions=["Model abstains when external market history is unavailable."],
        )

    stock_by_date = {c.trade_date: c for c in stock_candles if c.close > 0}
    index_by_date = {
        date.fromisoformat(str(r["date"])): float(r["close"])
        for r in index_rows
        if r.get("date") and r.get("close") and float(r["close"]) > 0
    }
    common_dates = sorted(set(stock_by_date) & set(index_by_date))
    required_dates = 60 + min_train_rows + min_oos_rows
    if len(common_dates) < required_dates:
        last_d = common_dates[-1] if common_dates else None
        return _abstain_forecast(
            symbol=sym,
            benchmark=benchmark,
            horizon=horizon,
            base_trade_date=last_d,
            base_stock_close=stock_by_date[last_d].close if last_d else None,
            base_benchmark_close=index_by_date[last_d] if last_d else None,
            headline=(
                f"Abstained: only {len(common_dates)} aligned trading sessions available for {sym}; "
                f"at least {required_dates} required for out-of-sample calibration."
            ),
            assumptions=["Model abstains rather than emitting an uncalibrated probability."],
        )

    closes, bench, X_all, meta_all, y_all, fwd_stock_all, fwd_excess_all = _build_causal_feature_matrix(
        common_dates, stock_by_date, index_by_date, horizon
    )
    labeled_count = len(y_all)
    if labeled_count < (min_train_rows + min_oos_rows):
        return _abstain_forecast(
            symbol=sym,
            benchmark=benchmark,
            horizon=horizon,
            base_trade_date=common_dates[-1],
            base_stock_close=float(closes[-1]),
            base_benchmark_close=float(bench[-1]),
            headline=f"Abstained: insufficient labeled 20-day windows ({labeled_count}) for walk-forward calibration.",
        )

    oos_raw_probs, oos_targets, oos_fwd_stock, oos_fwd_excess = _run_embargoed_walkforward(
        X_all, y_all, fwd_stock_all, fwd_excess_all, labeled_count, horizon, min_train_rows
    )
    if len(oos_targets) < min_oos_rows or len(set(oos_targets)) < 2:
        return _abstain_forecast(
            symbol=sym,
            benchmark=benchmark,
            horizon=horizon,
            base_trade_date=common_dates[-1],
            base_stock_close=float(closes[-1]),
            base_benchmark_close=float(bench[-1]),
            headline=f"Abstained: only {len(oos_targets)} walk-forward evaluation samples available.",
        )

    calibrator, oos_cal_probs, metrics = _fit_platt_calibrator(oos_raw_probs, oos_targets)

    final_scaler = StandardScaler()
    X_resolved_scaled = np.clip(final_scaler.fit_transform(X_all[:labeled_count]), -2.5, 2.5)
    final_clf = LogisticRegression(C=0.025, max_iter=300, random_state=42)
    final_clf.fit(X_resolved_scaled, y_all)

    latest_scaled = np.clip(final_scaler.transform(X_all[-1].reshape(1, -1)), -2.5, 2.5)
    raw_latest = float(np.clip(final_clf.predict_proba(latest_scaled)[0, 1], 1e-4, 1.0 - 1e-4))
    latest_logit = np.array([[math.log(raw_latest / (1.0 - raw_latest))]])
    calibrated_prob = round(float(np.clip(calibrator.predict_proba(latest_logit)[0, 1], 0.05, 0.95)), 4)

    factor_names = (
        "excess_return_20d",
        "excess_return_60d",
        "annualized_vol_20d",
        "dist_from_sma20",
        "rsi_14",
        "drawdown_60d",
        "vol_ratio_vs_benchmark",
    )
    metrics.factor_contributions = sorted(
        [
            {"factor": name, "contribution_logit": round(float(final_clf.coef_[0][idx] * latest_scaled[0][idx]), 4)}
            for idx, name in enumerate(factor_names)
        ],
        key=lambda x: abs(float(x["contribution_logit"])),
        reverse=True,
    )

    direction: Literal["OUTPERFORM", "UNDERPERFORM"] = "OUTPERFORM" if calibrated_prob >= 0.50 else "UNDERPERFORM"
    pct_display = round(calibrated_prob * 100.0, 1)
    under_pct_display = round((1.0 - calibrated_prob) * 100.0, 1)
    last_d = common_dates[-1]
    target_range = _compute_target_range(oos_cal_probs, oos_fwd_stock, oos_fwd_excess, direction, float(closes[-1]))
    headline = (
        f"{pct_display}% estimated probability that {sym} will beat {benchmark} over the next 4 weeks ({horizon} trading sessions)."
        if direction == "OUTPERFORM"
        else f"{under_pct_display}% estimated probability that {sym} will trail {benchmark} over the next 4 weeks ({horizon} trading sessions) (beat prob {pct_display}%)."
    )

    return ForecastComputationResult(
        symbol=sym,
        benchmark=benchmark,
        horizon_trading_days=horizon,
        horizon_label=HORIZON_LABEL,
        direction=direction,
        probability_outperform=calibrated_prob,
        target_range=target_range,
        headline=headline,
        base_stock_close=float(closes[-1]),
        base_benchmark_close=float(bench[-1]),
        base_trade_date=last_d,
        evaluation_date=_add_trading_days(last_d, horizon),
        model_version=MODEL_VERSION,
        calibration_status="calibrated",
        walkforward_metrics=metrics,
        features=_format_latest_features(meta_all[-1]),
        assumptions=[
            "Returns are close-to-close split/bonus-adjusted price changes excluding dividends, matching NSE Bhavcopy MCP.",
            "Walk-forward training uses strictly causal expanding windows with a 20-session label embargo.",
            "Out-of-sample probabilities are calibrated via Platt scaling and clamped to [5%, 95%] to avoid false certainty.",
        ],
    )
