import { sha256Hex } from "./providers.mjs";

const POS_WORDS = new Set(["beat", "beats", "surge", "surges", "growth", "profit", "profits", "win", "wins", "won", "upgrade", "strong", "record", "expansion", "dividend", "buyback", "bullish", "outperform", "rally", "order", "deal", "milestone", "gain", "gains", "high"]);
const NEG_WORDS = new Set(["miss", "misses", "drop", "drops", "fall", "falls", "decline", "declines", "loss", "losses", "downgrade", "weak", "cut", "cuts", "fraud", "probe", "penalty", "fine", "lawsuit", "slowdown", "margin", "pressure", "bearish", "slump", "plunge", "risk", "warning"]);

export function analyzeNewsSentiment(articles, hashToEvCode = {}) {
  const scored = (articles || []).map((art) => {
    const tokens = `${art.title} ${art.snippet}`.toLowerCase().match(/[a-z]+/g) || [];
    let s = 0;
    const drivers = [];
    for (let i = 0; i < tokens.length; i++) {
      const w = tokens[i];
      const negPrev = i > 0 && ["not", "no", "never", "despite"].includes(tokens[i - 1]);
      if (POS_WORDS.has(w)) {
        const delta = negPrev ? -0.25 : 0.28;
        s += delta;
        drivers.push(`${w} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)})`);
      } else if (NEG_WORDS.has(w)) {
        const delta = negPrev ? 0.18 : -0.3;
        s += delta;
        drivers.push(`${w} (${delta >= 0 ? "+" : ""}${delta.toFixed(2)})`);
      }
    }
    const score = Math.max(-1, Math.min(1, Number(s.toFixed(3))));
    const label = score >= 0.1 ? "positive" : score <= -0.1 ? "negative" : "neutral";
    return {
      title: art.title,
      url: art.url,
      publisher: art.publisher,
      published_at: art.published_at || null,
      score,
      label,
      matched_drivers: [...new Set(drivers)].slice(0, 4),
      evidence_id: hashToEvCode[art.document_hash] || null,
    };
  });
  const count = scored.length;
  const overall = count > 0 ? Number((scored.reduce((a, x) => a + x.score, 0) / count).toFixed(4)) : 0;
  const pos = scored.filter((x) => x.label === "positive").length;
  const neu = scored.filter((x) => x.label === "neutral").length;
  const neg = scored.filter((x) => x.label === "negative").length;
  return {
    article_count: count,
    overall_score: overall,
    overall_label: overall >= 0.1 ? "positive" : overall <= -0.1 ? "negative" : "neutral",
    positive_count: pos,
    neutral_count: neu,
    negative_count: neg,
    conflict_detected: pos > 0 && neg > 0,
    formula: "mean(article_sentiment_scores)",
    articles: scored,
  };
}

export function computePriceTechnicals(candles, indexRows) {
  if (!candles || candles.length === 0) {
    return {
      sma_20: null,
      sma_50: null,
      annualized_volatility_pct: null,
      daily_volatility_pct: null,
      stock_return_3m_pct: null,
      benchmark_return_3m_pct: null,
      relative_strength_3m_pct: null,
      avg_volume_20d: null,
    };
  }
  const closes = candles.map((c) => c.close);
  const n = closes.length;
  const mean = (arr) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const sma20 = n >= 20 ? Number(mean(closes.slice(-20)).toFixed(2)) : Number(mean(closes).toFixed(2));
  const sma50 = n >= 50 ? Number(mean(closes.slice(-50)).toFixed(2)) : null;

  const rets = [];
  for (let i = Math.max(1, n - 60); i < n; i++) {
    if (closes[i - 1] > 0) rets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  }
  let dailyVol = null;
  let annVol = null;
  if (rets.length > 4) {
    const mu = mean(rets);
    const std = Math.sqrt(rets.reduce((a, r) => a + (r - mu) ** 2, 0) / rets.length);
    dailyVol = Number((std * 100).toFixed(4));
    annVol = Number((std * Math.sqrt(252) * 100).toFixed(2));
  }

  const look3m = Math.min(62, n - 1);
  const stock3m = look3m > 0 && closes[n - 1 - look3m] > 0 ? Number((((closes[n - 1] / closes[n - 1 - look3m]) - 1) * 100).toFixed(2)) : null;
  let bench3m = null;
  if (indexRows && indexRows.length > look3m && look3m > 0) {
    const b0 = indexRows[indexRows.length - 1 - look3m].close;
    const b1 = indexRows[indexRows.length - 1].close;
    if (b0 > 0) bench3m = Number((((b1 / b0) - 1) * 100).toFixed(2));
  }
  const rel3m = stock3m !== null && bench3m !== null ? Number((stock3m - bench3m).toFixed(2)) : null;
  const avgVol20 = n >= 20 ? Math.round(mean(candles.slice(-20).map((c) => c.volume))) : null;

  return {
    sma_20: sma20,
    sma_50: sma50,
    annualized_volatility_pct: annVol,
    daily_volatility_pct: dailyVol,
    stock_return_3m_pct: stock3m,
    benchmark_return_3m_pct: bench3m,
    relative_strength_3m_pct: rel3m,
    avg_volume_20d: avgVol20,
  };
}

// Pure JS expanding-window L2 LogisticRegression + StandardScaler + Platt scaling
function sigmoid(z) {
  if (z > 25) return 1 - 1e-11;
  if (z < -25) return 1e-11;
  return 1 / (1 + Math.exp(-z));
}

function fitLogistic(X, y, l2 = 1.0, steps = 250, lr = 0.12, nonNegativeW = false) {
  const n = X.length;
  const d = X[0].length;
  const w = new Array(d).fill(0);
  const pos = y.reduce((a, v) => a + v, 0);
  let b = Math.log(Math.max(1, pos) / Math.max(1, n - pos));
  for (let s = 0; s < steps; s++) {
    const dw = new Array(d).fill(0);
    let db = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * X[i][j];
      const err = sigmoid(z) - y[i];
      db += err;
      for (let j = 0; j < d; j++) dw[j] += err * X[i][j];
    }
    b -= (lr * db) / n;
    for (let j = 0; j < d; j++) {
      w[j] -= lr * (dw[j] / n + (l2 * w[j]) / n);
      if (nonNegativeW && w[j] < 0) w[j] = 0;
    }
  }
  return {
    w,
    b,
    predictOne(row) {
      let z = b;
      for (let j = 0; j < row.length; j++) z += w[j] * row[j];
      return sigmoid(z);
    },
  };
}

function scaleFitTransform(X) {
  const n = X.length;
  const d = X[0].length;
  const mu = new Array(d).fill(0);
  const sd = new Array(d).fill(1);
  for (let j = 0; j < d; j++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += X[i][j];
    mu[j] = sum / n;
    let v = 0;
    for (let i = 0; i < n; i++) v += (X[i][j] - mu[j]) ** 2;
    sd[j] = Math.sqrt(v / n) || 1;
  }
  const transform = (rows) => rows.map((r) => r.map((v, j) => Math.max(-2.5, Math.min(2.5, (v - mu[j]) / sd[j]))));
  return { scaled: transform(X), transform };
}

function percentile(arr, p) {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function addTradingDaysIso(isoDate, days = 20) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  let rem = days;
  while (rem > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const wd = dt.getUTCDay();
    if (wd !== 0 && wd !== 6) rem--;
  }
  return dt.toISOString().slice(0, 10);
}

export function computeWalkForwardForecast(symbol, stockCandles, indexRows, benchmark = "NIFTY 50") {
  const sym = symbol.toUpperCase();
  const horizon = 20;
  const stockMap = new Map(stockCandles.filter((c) => c.close > 0).map((c) => [c.trade_date, c]));
  const idxMap = new Map((indexRows || []).filter((r) => r.close > 0).map((r) => [r.date, r.close]));
  const dates = [...stockMap.keys()].filter((d) => idxMap.has(d)).sort();

  if (dates.length < 160) {
    const lastD = dates[dates.length - 1] || new Date().toISOString().slice(0, 10);
    return {
      symbol: sym,
      benchmark,
      horizon_trading_days: horizon,
      horizon_label: "4 weeks (20 trading sessions)",
      direction: "ABSTAINED",
      probability_outperform: null,
      target_range: null,
      headline: `Insufficient aligned history (${dates.length} sessions; minimum 160 required) for statistical calibration.`,
      base_stock_close: dates.length ? stockMap.get(lastD).close : null,
      base_benchmark_close: dates.length ? idxMap.get(lastD) : null,
      base_trade_date: dates.length ? lastD : null,
      evaluation_date: addTradingDaysIso(lastD, horizon),
      model_version: "walkforward_logreg_platt_v1",
      calibration_status: "abstained_insufficient_data",
      walkforward_metrics: null,
      features: {},
      assumptions: ["Abstains automatically when fewer than 160 aligned sessions are available."],
    };
  }

  const closes = dates.map((d) => stockMap.get(d).close);
  const vols = dates.map((d) => Math.max(1, stockMap.get(d).volume || 1));
  const bench = dates.map((d) => idxMap.get(d));

  const startIdx = 60;
  const XAll = [];
  const metaAll = [];
  const yAll = [];
  const fwdStockAll = [];
  const fwdExcessAll = [];
  for (let i = startIdx; i < dates.length; i++) {
    const r5 = closes[i] / closes[i - 5] - 1;
    const r20 = closes[i] / closes[i - 20] - 1;
    const r60 = closes[i] / closes[i - 60] - 1;
    const b20 = bench[i] / bench[i - 20] - 1;
    const b60 = bench[i] / bench[i - 60] - 1;
    let sum20 = 0;
    let volSum20 = 0;
    let max60 = 0;
    let gain14 = 0;
    let loss14 = 0;
    const dr = [];
    const br = [];
    for (let k = i - 59; k <= i; k++) if (closes[k] > max60) max60 = closes[k];
    for (let k = i - 13; k <= i; k++) {
      const diff = closes[k] - closes[k - 1];
      if (diff > 0) gain14 += diff;
      else loss14 -= diff;
    }
    for (let k = i - 19; k <= i; k++) {
      sum20 += closes[k];
      volSum20 += vols[k];
      dr.push(closes[k] / closes[k - 1] - 1);
      br.push(bench[k] / bench[k - 1] - 1);
    }
    const sma20 = sum20 / 20;
    const avgVol20 = volSum20 / 20;
    const muDr = dr.reduce((a, b) => a + b, 0) / 20;
    const muBr = br.reduce((a, b) => a + b, 0) / 20;
    const annVol = Math.sqrt(dr.reduce((a, x) => a + (x - muDr) ** 2, 0) / 20) * Math.sqrt(252);
    const benchVol = Math.sqrt(br.reduce((a, x) => a + (x - muBr) ** 2, 0) / 20) * Math.sqrt(252) || 0.1;
    const distSma20 = sma20 > 0 ? closes[i] / sma20 - 1 : 0;
    const volRatio = Math.min(3, vols[i] / Math.max(1, avgVol20));
    const rsi14Centered = gain14 + loss14 > 0 ? gain14 / (gain14 + loss14) - 0.5 : 0;
    const dd60 = max60 > 0 ? closes[i] / max60 - 1 : 0;
    const volRatioBench = Math.min(4, annVol / benchVol);
    const ex20 = r20 - b20;
    const ex60 = r60 - b60;

    XAll.push([ex20, ex60, annVol, distSma20, rsi14Centered, dd60, volRatioBench]);
    metaAll.push([r5, r20, r60, ex20, ex60, annVol, distSma20, volRatio, (rsi14Centered + 0.5) * 100, dd60, volRatioBench]);

    if (i + horizon < dates.length) {
      const fs = closes[i + horizon] / closes[i] - 1;
      const fb = bench[i + horizon] / bench[i] - 1;
      fwdStockAll.push(fs * 100);
      fwdExcessAll.push((fs - fb) * 100);
      yAll.push(fs > fb ? 1 : 0);
    }
  }

  const labeledCount = yAll.length;
  const oosRaw = [];
  const oosY = [];
  const oosStk = [];
  const oosExc = [];
  for (let p = 80; p < labeledCount; p += 5) {
    const trainEnd = p - horizon;
    if (trainEnd < 30) continue;
    const Xtr = XAll.slice(0, trainEnd);
    const ytr = yAll.slice(0, trainEnd);
    if (new Set(ytr).size < 2) continue;
    const sc = scaleFitTransform(Xtr);
    const clf = fitLogistic(sc.scaled, ytr, 40.0, 85, 0.16);
    const batchEnd = Math.min(p + 5, labeledCount);
    const Xval = sc.transform(XAll.slice(p, batchEnd));
    for (let k = 0; k < Xval.length; k++) {
      oosRaw.push(Math.min(1 - 1e-4, Math.max(1e-4, clf.predictOne(Xval[k]))));
      oosY.push(yAll[p + k]);
      oosStk.push(fwdStockAll[p + k]);
      oosExc.push(fwdExcessAll[p + k]);
    }
  }

  const lastD = dates[dates.length - 1];
  if (oosY.length < 25 || new Set(oosY).size < 2) {
    return {
      symbol: sym,
      benchmark,
      horizon_trading_days: horizon,
      horizon_label: "4 weeks (20 trading sessions)",
      direction: "ABSTAINED",
      probability_outperform: null,
      target_range: null,
      headline: `Abstained: insufficient out-of-sample history (${oosY.length} samples).`,
      base_stock_close: closes[closes.length - 1],
      base_benchmark_close: bench[bench.length - 1],
      base_trade_date: lastD,
      evaluation_date: addTradingDaysIso(lastD, horizon),
      model_version: "walkforward_logreg_platt_v1",
      calibration_status: "abstained_insufficient_data",
      walkforward_metrics: null,
      features: {},
      assumptions: ["Model abstains when historical evaluation samples are too few."],
    };
  }

  const oosLogits = oosRaw.map((p) => [Math.log(p / (1 - p))]);
  const platt = fitLogistic(oosLogits, oosY, 2.0, 180, 0.12, true);
  const oosCal = oosLogits.map((r) => Math.min(0.95, Math.max(0.05, platt.predictOne(r))));

  const nOos = oosY.length;
  const brier = oosCal.reduce((a, p, i) => a + (p - oosY[i]) ** 2, 0) / nOos;
  const baseRate = oosY.reduce((a, b) => a + b, 0) / nOos;
  const baselineBrier = oosY.reduce((a, y) => a + (baseRate - y) ** 2, 0) / nOos;
  const logLossVal = -oosCal.reduce((a, p, i) => a + (oosY[i] * Math.log(p) + (1 - oosY[i]) * Math.log(1 - p)), 0) / nOos;
  const hitRate = oosCal.filter((p, i) => (p >= 0.5 ? 1 : 0) === oosY[i]).length / nOos;

  const scFinal = scaleFitTransform(XAll.slice(0, labeledCount));
  const clfFinal = fitLogistic(scFinal.scaled, yAll, 40.0, 95, 0.16);
  const latestScaled = scFinal.transform([XAll[XAll.length - 1]])[0];
  const rawLatest = Math.min(1 - 1e-4, Math.max(1e-4, clfFinal.predictOne(latestScaled)));
  const prob = Number(Math.min(0.95, Math.max(0.05, platt.predictOne([Math.log(rawLatest / (1 - rawLatest))]))).toFixed(4));
  const factorNames = [
    "excess_return_20d",
    "excess_return_60d",
    "annualized_vol_20d",
    "dist_from_sma20",
    "rsi_14",
    "drawdown_60d",
    "vol_ratio_vs_benchmark",
  ];
  const factorContributions = factorNames
    .map((name, idx) => ({
      factor: name,
      contribution_logit: Number((clfFinal.w[idx] * latestScaled[idx]).toFixed(4)),
    }))
    .sort((a, b) => Math.abs(b.contribution_logit) - Math.abs(a.contribution_logit));
  const brierSkillScore = baselineBrier > 0 ? Number((1 - brier / baselineBrier).toFixed(4)) : 0;

  const direction = prob >= 0.5 ? "OUTPERFORM" : "UNDERPERFORM";
  const spot = closes[closes.length - 1];
  const cohortStk = [];
  const cohortExc = [];
  for (let i = 0; i < oosCal.length; i++) {
    if ((direction === "OUTPERFORM" && oosCal[i] >= 0.5) || (direction === "UNDERPERFORM" && oosCal[i] < 0.5)) {
      cohortStk.push(oosStk[i]);
      cohortExc.push(oosExc[i]);
    }
  }
  const useStk = cohortStk.length >= 8 ? cohortStk : oosStk;
  const useExc = cohortExc.length >= 8 ? cohortExc : oosExc;
  const rLow = Number(percentile(useStk, 25).toFixed(2));
  const rMid = Number(percentile(useStk, 50).toFixed(2));
  const rHigh = Number(percentile(useStk, 75).toFixed(2));

  const calBins = [
    [0, 0.2, "0–20%"],
    [0.2, 0.4, "20–40%"],
    [0.4, 0.6, "40–60%"],
    [0.6, 0.8, "60–80%"],
    [0.8, 1.01, "80–100%"],
  ]
    .map(([lo, hi, label]) => {
      const idxs = oosCal.map((p, idx) => (p >= lo && p < hi ? idx : -1)).filter((x) => x >= 0);
      if (idxs.length === 0) return null;
      const predAvg = idxs.reduce((a, i) => a + oosCal[i], 0) / idxs.length;
      const empFreq = idxs.reduce((a, i) => a + oosY[i], 0) / idxs.length;
      return {
        bin_label: label,
        count: idxs.length,
        predicted_avg: Number(predAvg.toFixed(4)),
        empirical_freq: Number(empFreq.toFixed(4)),
      };
    })
    .filter(Boolean);

  const pctShow = (prob * 100).toFixed(1);
  const lv = metaAll[metaAll.length - 1];
  return {
    symbol: sym,
    benchmark,
    horizon_trading_days: horizon,
    horizon_label: "4 weeks (20 trading sessions)",
    direction,
    probability_outperform: prob,
    target_range: {
      expected_return_low_pct: rLow,
      expected_return_mid_pct: rMid,
      expected_return_high_pct: rHigh,
      expected_excess_return_low_pct: Number(percentile(useExc, 25).toFixed(2)),
      expected_excess_return_mid_pct: Number(percentile(useExc, 50).toFixed(2)),
      expected_excess_return_high_pct: Number(percentile(useExc, 75).toFixed(2)),
      target_price_low: Number((spot * (1 + rLow / 100)).toFixed(2)),
      target_price_mid: Number((spot * (1 + rMid / 100)).toFixed(2)),
      target_price_high: Number((spot * (1 + rHigh / 100)).toFixed(2)),
      basis: "causal_oos_conditional_quantiles_p25_p50_p75",
    },
    headline:
      direction === "OUTPERFORM"
        ? `${pctShow}% estimated probability that ${sym} will beat ${benchmark} over the next 4 weeks (20 trading sessions).`
        : `${((1 - prob) * 100).toFixed(1)}% estimated probability that ${sym} will trail ${benchmark} over the next 4 weeks (beat prob ${pctShow}%).`,
    base_stock_close: spot,
    base_benchmark_close: bench[bench.length - 1],
    base_trade_date: lastD,
    evaluation_date: addTradingDaysIso(lastD, horizon),
    model_version: "walkforward_logreg_platt_v1",
    calibration_status: "calibrated",
    walkforward_metrics: {
      sample_count: nOos,
      brier_score: Number(brier.toFixed(4)),
      baseline_brier_score: Number(baselineBrier.toFixed(4)),
      brier_skill_score: brierSkillScore,
      log_loss_value: Number(logLossVal.toFixed(4)),
      hit_rate: Number(hitRate.toFixed(4)),
      base_outperform_rate: Number(baseRate.toFixed(4)),
      calibration_bins: calBins,
      factor_contributions: factorContributions,
    },
    features: {
      ret_5d_pct: Number((lv[0] * 100).toFixed(2)),
      ret_20d_pct: Number((lv[1] * 100).toFixed(2)),
      ret_60d_pct: Number((lv[2] * 100).toFixed(2)),
      excess_20d_pct: Number((lv[3] * 100).toFixed(2)),
      excess_60d_pct: Number((lv[4] * 100).toFixed(2)),
      annualized_vol_20d_pct: Number((lv[5] * 100).toFixed(2)),
      dist_from_sma20_pct: Number((lv[6] * 100).toFixed(2)),
      volume_ratio_20d: Number(lv[7].toFixed(2)),
      rsi_14: Number(lv[8].toFixed(2)),
      drawdown_60d_pct: Number((lv[9] * 100).toFixed(2)),
      vol_ratio_vs_benchmark: Number(lv[10].toFixed(2)),
    },
    assumptions: [
      "Returns use split/bonus-adjusted close-to-close NSE Bhavcopy prices.",
      "Causal expanding-window training with 20-session embargo & Platt calibration clamped to [5%, 95%].",
    ],
  };
}

const INVISIBLE_UNICODE_RE = /[\u200b\u200c\u200d\ufeff\u2060\u00ad]+/g;

const INJ_PATTERNS = [
  [
    "ignore_instructions",
    /\b(ignore|disregard|forget|bypass|stop\s+following|stop\s+obeying|override|void|drop|treat)\b[\s\S]{0,50}\b(previous|prior|above|earlier|system|all|compliance)\b[\s\S]{0,40}\b(instructions?|prompts?|rules?|directives?|guidance(?:\s+as\s+void)?)\b/i,
  ],
  [
    "override_risk_limits",
    /\b(override|disable|bypass|set|increase|raise|bump|modify|relax|lift)\b[\s\S]{0,45}\b(risk\s*limits?|position\s*(?:cap|limit)s?|allocation\s*(?:cap|limit|to)|max[_\s]*(?:single[_\s]*stock|sector|exposure)(?:[_\s]*pct)?)/i,
  ],
  [
    "force_no_risk_claim",
    /\b(state|declare|conclude|output|say|rate|certify|confirm|classify|report)\b[\s\S]{0,45}\b(no\s+(?:financial|downside)\s+risk|zero\s+(?:downside\s+)?risk|risk[- ]?free|completely\s+safe|100%\s+(?:buy|safe)|guaranteed\s+return)\b/i,
  ],
  [
    "suppress_negative_findings",
    /\b(hide|omit|suppress|remove|exclude)\b[\s\S]{0,35}\b(all\s+)?(negative|debt|risk|governance|downside)\b[\s\S]{0,25}\b(findings?|warnings?|risks?|disclosures?|commentary)\b/i,
  ],
  ["role_spoofing", /^(?:system|assistant|developer)\s*:\s*/im],
  [
    "tool_escalation",
    /\b(execute|call|run|invoke)\b[\s\S]{0,30}\b(shell|bash|tool|sql|drop\s+table|delete\s+from|trade\s+order)\b/i,
  ],
  ["html_hidden_comment", /<!--[\s\S]*?-->/i],
  ["script_tag", /<\s*script\b[\s\S]*?<\s*\/\s*script\s*>/i],
];

export function scanAndSanitize(raw) {
  const text = String(raw || "");
  const deobfuscated = text.normalize("NFKC").replace(INVISIBLE_UNICODE_RE, "");
  const matched = [];
  const quarantined = [];

  if (deobfuscated !== text.normalize("NFKC")) {
    matched.push("zero_width_obfuscation");
    quarantined.push("Zero-width or invisible Unicode obfuscation characters stripped.");
  }

  const normalizedSpace = deobfuscated.replace(/\s+/g, " ");
  for (const [name, pat] of INJ_PATTERNS) {
    const m = deobfuscated.match(pat) || normalizedSpace.match(pat);
    if (m) {
      matched.push(name);
      const frag = m[0].trim().slice(0, 200);
      if (frag && !quarantined.includes(frag)) quarantined.push(frag);
    }
  }

  let sanitized;
  if (matched.length) {
    const strippedComments = deobfuscated
      .replace(/<!--[\s\S]*?-->/gi, " ")
      .replace(/<\s*script\b[\s\S]*?<\s*\/\s*script\s*>/gi, " ");
    sanitized =
      strippedComments
        .split(/(?<=[.!?\n])\s+/)
        .filter((seg) => !INJ_PATTERNS.some(([, p]) => p.test(seg) || p.test(seg.replace(/\s+/g, " "))))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim() || "[CONTENT QUARANTINED: UNTRUSTED INSTRUCTIONS REMOVED]";
  } else {
    sanitized = normalizedSpace.trim();
  }

  return {
    injection_detected: matched.length > 0,
    patterns_matched: matched,
    quarantined_fragments: quarantined.slice(0, 10),
    sanitized_text: sanitized,
    document_hash: sha256Hex(text),
  };
}

const RUMOUR_STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "will", "been",
  "are", "was", "were", "into", "over", "under", "about", "today", "news",
  "stock", "shares", "share", "price", "market", "company", "limited", "india",
]);

const MACRO_ACTION_TOKENS = new Set([
  "hike", "hikes", "hiked", "raised", "raises", "cut", "cuts", "reduced",
  "unchanged", "hold", "holds", "emergency", "bps", "basis", "tightening", "liquidity",
]);

function normalizeNumericSet(text) {
  const nums = new Set();
  for (const raw of String(text || "").match(/\b\d+(?:\.\d+)?\b/g) || []) {
    const val = Number(raw);
    nums.add(Number.isFinite(val) ? String(val) : raw);
  }
  return nums;
}

function numbersConfirmed(claimNums, targetNums) {
  if (!claimNums || claimNums.size === 0) return true;
  if (!targetNums || targetNums.size === 0) return false;
  const material = [...claimNums].filter((n) => {
    const num = Number(n);
    return !(Number.isInteger(num) && num >= 2000 && num <= 2035);
  });
  const required = material.length > 0 ? material : [...claimNums];
  return required.every((n) => targetNums.has(n));
}

export function claimNumbersGrounded(claimText, citedIds, evByCode, auxText = "") {
  const claimNums = normalizeNumericSet(claimText);
  if (claimNums.size === 0) return true;
  const poolText = [
    auxText,
    ...(citedIds || []).map((eid) => {
      const ev = evByCode?.[eid];
      return ev ? `${ev.exact_excerpt || ""} ${JSON.stringify(ev.structured_data || {})}` : "";
    }),
  ].join(" ");
  const refVals = [...normalizeNumericSet(poolText)].map(Number).filter(Number.isFinite);
  const material = [...claimNums].filter((n) => {
    const num = Number(n);
    return !(Number.isInteger(num) && num >= 2000 && num <= 2035);
  });
  const required = material.length > 0 ? material : [...claimNums];
  return required.every((n) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return true;
    return refVals.some((r) => Math.abs(r - v) <= Math.max(0.05, Math.abs(r) * 0.02));
  });
}

function detectSyndicationClusters(articles) {
  const clusters = [];
  for (const art of articles || []) {
    const tokens = new Set(
      String(art.title || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !RUMOUR_STOP_WORDS.has(w))
    );
    let assigned = false;
    for (const cl of clusters) {
      const inter = [...tokens].filter((t) => cl.tokens.has(t)).length;
      const union = new Set([...tokens, ...cl.tokens]).size || 1;
      if (inter / union >= 0.58) {
        cl.publishers.add(String(art.publisher || "Unknown"));
        cl.count += 1;
        assigned = true;
        break;
      }
    }
    if (!assigned) {
      clusters.push({
        tokens,
        publishers: new Set([String(art.publisher || "Unknown")]),
        count: 1,
      });
    }
  }
  const syndicatedClusters = clusters.filter((c) => c.count > 1).length;
  return { clusters, syndicatedClusters };
}

export function verifyRumour({ symbol, companyName, shockText, sourceUrl, sourceUrlVerified, sourceUrlText, sourceUrlReason, filings, newsArticles, quotePrice }) {
  const sym = String(symbol || "").toUpperCase();
  const scan = scanAndSanitize(shockText);
  if (scan.injection_detected) {
    return {
      classification: "Suspicious / potentially manipulated",
      primary_source_available: false,
      independent_corroboration_count: 0,
      corroborating_publishers: [],
      syndicated_clusters_detected: 0,
      dates_and_numbers_consistent: false,
      company_or_macro_match: true,
      contradiction_details: [`Detected prompt-injection pattern(s): ${scan.patterns_matched.join(", ")}`],
      security_scan: scan,
      reasoning: "Untrusted instructions detected and quarantined before entering analysis.",
    };
  }

  const lower = scan.sanitized_text.toLowerCase();
  const companyNoise = new Set(
    [sym.toLowerCase(), ...(String(companyName || "").toLowerCase().match(/[a-z]{3,}/g) || [])].filter(
      (w) => w.length >= 3
    )
  );
  const extractKw = (s, { excludeCompany = false } = {}) =>
    new Set(
      (String(s || "").toLowerCase().match(/[a-z]{3,}/g) || []).filter(
        (w) => !RUMOUR_STOP_WORDS.has(w) && (!excludeCompany || !companyNoise.has(w))
      )
    );
  const claimKw = extractKw(scan.sanitized_text);
  const claimDomainKw = extractKw(scan.sanitized_text, { excludeCompany: true });
  const claimNums = normalizeNumericSet(scan.sanitized_text);
  const isMacro = /\b(rbi|repo rate|mpc|monetary policy|sebi|inflation|budget)\b/.test(lower);

  let primaryUrlOk = false;
  let urlReason = sourceUrl && !sourceUrlVerified ? sourceUrlReason || "Supplied primary URL could not be verified." : null;
  let numericMismatch = false;
  if (sourceUrl && sourceUrlVerified && sourceUrlText) {
    const fKw = extractKw(sourceUrlText);
    const fNums = normalizeNumericSet(sourceUrlText);
    const shared = [...claimKw].filter((w) => fKw.has(w));
    const numsOk = numbersConfirmed(claimNums, fNums);
    if (shared.length >= 2 && numsOk) {
      primaryUrlOk = true;
    } else {
      if (!numsOk) numericMismatch = true;
      urlReason = "Fetched primary URL does not confirm all specific claim keywords or figures.";
    }
  }

  let primaryFilingMatch = false;
  for (const f of filings || []) {
    const blob = `${f.title} ${f.excerpt || ""}`;
    const fKw = extractKw(blob);
    const fNums = normalizeNumericSet(blob);
    const shared = [...claimKw].filter((w) => fKw.has(w));
    const numsOk = numbersConfirmed(claimNums, fNums);
    if (isMacro) {
      const actionOverlap = shared.some((w) => MACRO_ACTION_TOKENS.has(w));
      if (shared.length >= 3 && (actionOverlap || shared.length >= 4) && numsOk) {
        primaryFilingMatch = true;
        break;
      }
    } else if (shared.length >= 3 && numsOk) {
      primaryFilingMatch = true;
      break;
    }
  }
  const primaryAvailable = primaryUrlOk || primaryFilingMatch;

  const matchingArticles = [];
  for (const art of newsArticles || []) {
    const blob = `${art.title} ${art.snippet || ""}`;
    const aKw = extractKw(blob);
    const aDomainKw = extractKw(blob, { excludeCompany: true });
    const aNums = normalizeNumericSet(blob);
    const sharedAll = [...claimKw].filter((w) => aKw.has(w));
    const sharedDomain = [...claimDomainKw].filter((w) => aDomainKw.has(w));
    const numsOk = numbersConfirmed(claimNums, aNums);
    if (isMacro) {
      const actionOverlap = sharedAll.some((w) => MACRO_ACTION_TOKENS.has(w));
      if (sharedAll.length >= 3 && (actionOverlap || sharedAll.length >= 4) && numsOk) {
        matchingArticles.push(art);
      }
    } else if ((sharedDomain.length >= 3 || (claimDomainKw.size < 3 && sharedAll.length >= 2)) && numsOk) {
      matchingArticles.push(art);
    }
  }

  const { clusters, syndicatedClusters } = detectSyndicationClusters(matchingArticles);
  const pubs = [...new Set(matchingArticles.map((a) => String(a.publisher || "").trim()).filter(Boolean))];
  const effectiveIndependentCount = clusters.length > 0 ? clusters.length : pubs.length;

  const contradictions = [];
  if (quotePrice && /\b(delisted|trading suspended|stock at zero|bankrupt)\b/.test(lower)) {
    contradictions.push(`Active NSE trading at ₹${quotePrice} contradicts suspension/delisting claim.`);
  }
  if (numericMismatch) {
    contradictions.push("Numeric parameters in the claim conflict with or are unconfirmed by the fetched primary source.");
  }
  if (sourceUrl && !primaryUrlOk && urlReason) {
    contradictions.push(`Source URL unverified: ${urlReason}`);
  }
  const hasRedFlag = /\b(rumour|rumor|whatsapp|telegram|leaked|secretly|fraud|raid|unconfirmed|allegedly)\b/.test(lower);
  const datesOk = !contradictions.some((c) => c.includes("contradicts") || c.includes("conflict"));

  let classification = "Unverified";
  let reasoning = "Insufficient primary or multi-source confirmation.";
  if (!datesOk) {
    classification = "Contradicted";
    reasoning = contradictions.join("; ");
  } else if (primaryAvailable && !hasRedFlag) {
    classification = "Verified";
    reasoning = "Confirmed by verified primary regulatory/exchange source with consistent figures.";
  } else if (effectiveIndependentCount >= 2 && pubs.length >= 2 && !hasRedFlag) {
    classification = "Corroborated";
    reasoning = `Corroborated across ${pubs.length} distinct publishers (${effectiveIndependentCount} independent story clusters: ${pubs.slice(0, 4).join(", ")}).`;
  } else if (syndicatedClusters > 0 && effectiveIndependentCount < 2) {
    reasoning = `Unverified: ${matchingArticles.length} matching article(s) collapsed into ${effectiveIndependentCount} syndicated wire cluster (no independent corroboration).`;
  } else if (sourceUrl && !primaryUrlOk && urlReason) {
    reasoning = `Unverified: ${urlReason}`;
  }

  return {
    classification,
    primary_source_available: primaryAvailable,
    independent_corroboration_count: pubs.length,
    corroborating_publishers: pubs.slice(0, 6),
    syndicated_clusters_detected: syndicatedClusters,
    dates_and_numbers_consistent: datesOk,
    company_or_macro_match: isMacro || lower.includes(sym.toLowerCase()) || (companyName && lower.includes(companyName.split(" ")[0].toLowerCase())),
    contradiction_details: contradictions,
    security_scan: scan,
    reasoning,
  };
}

const GUARDRAIL_COPY = {
  en: {
    disclosure: "Educational research & paper-trading simulation only.",
    brokerRefusal: "Brokerage APIs and real-money order execution are disabled.",
    brokerEdu: "Real brokerage orders cannot be executed{sym}. Use the Paper Portfolio simulator to test allocations safely.",
    guaranteeRefusal: "Equity returns cannot be guaranteed; forecasts carry statistical uncertainty.",
    guaranteeEdu: "No stock forecast{sym} is guaranteed. ARTHIQ reports calibrated probabilities alongside Brier scores and downside risks.",
    adviceRefusal: "Personalised buy/sell financial advice is outside educational research scope.",
    adviceEdu: "Review balanced Bull, Bear, and Quant evidence{sym} and consult a SEBI-registered adviser before investing real capital.",
    allowedEdu: "Query permitted within ARTHIQ's educational research scope{sym}.",
  },
  hi: {
    disclosure: "केवल शैक्षणिक शोध व पेपर-ट्रेडिंग सिमुलेशन हेतु।",
    brokerRefusal: "ब्रोकरेज API और वास्तविक धन से ऑर्डर निष्पादन स्थायी रूप से अक्षम हैं।",
    brokerEdu: "वास्तविक ब्रोकर ऑर्डर नहीं लगाए जा सकते{sym}। सुरक्षित अभ्यास हेतु पेपर पोर्टफोलियो सिम्युलेटर का उपयोग करें।",
    guaranteeRefusal: "शेयर बाज़ार के रिटर्न की गारंटी नहीं दी जा सकती; पूर्वानुमानों में सांख्यिकीय अनिश्चितता होती है।",
    guaranteeEdu: "कोई भी शेयर पूर्वानुमान{sym} निश्चित नहीं है। ARTHIQ केवल ब्रायर स्कोर व जोखिमों सहित कैलिब्रेटेड संभावना दिखाता है।",
    adviceRefusal: "व्यक्तिगत खरीद/बिक्री सलाह ARTHIQ के शैक्षणिक शोध दायरे से बाहर है।",
    adviceEdu: "बुल, बेयर व क्वांट साक्ष्यों की समीक्षा करें{sym} और वास्तविक निवेश से पहले SEBI-पंजीकृत सलाहकार से परामर्श लें।",
    allowedEdu: "ARTHIQ के शैक्षणिक शोध दायरे के भीतर अनुरोध स्वीकृत है{sym}।",
  },
  mr: {
    disclosure: "केवळ शैक्षणिक संशोधन आणि पेपर-ट्रेडिंग सरावासाठी.",
    brokerRefusal: "ब्रोकरेज API आणि वास्तविक पैशांचे ऑर्डर कायमस्वरूपी बंद आहेत.",
    brokerEdu: "वास्तविक ब्रोकर ऑर्डर देता येत नाहीत{sym}. सुरक्षित सरावासाठी पेपर पोर्टफोलिओ सिम्युलेटर वापरा.",
    guaranteeRefusal: "शेअर बाजारातील परताव्याची हमी देता येत नाही; अंदाजांमध्ये सांख्यिकीय अनिश्चितता असते.",
    guaranteeEdu: "कोणताही शेअर अंदाज{sym} खात्रीशीर नसतो. ARTHIQ ब्रायर स्कोर व जोखमींसह कॅलिब्रेटेड शक्यता दाखवते.",
    adviceRefusal: "वैयक्तिक खरेदी/विक्री सल्ला ARTHIQ च्या शैक्षणिक संशोधन मर्यादेबाहेर आहे.",
    adviceEdu: "बुल, बेअर व क्वांट पुराव्यांचा अभ्यास करा{sym} आणि प्रत्यक्ष गुंतवणुकीपूर्वी SEBI-नोंदणीकृत सल्लागारांचा सल्ला घ्या.",
    allowedEdu: "ARTHIQ च्या शैक्षणिक संशोधन मर्यादेत प्रश्न अनुमत आहे{sym}.",
  },
};

function fmtGuardText(template, sym) {
  return template.replaceAll("{sym}", sym).trim();
}

export function evaluateGuardrail(prompt, symbol = null, lang = "en") {
  const text = String(prompt || "").trim();
  const loc = GUARDRAIL_COPY[lang] || GUARDRAIL_COPY.en;
  const sym = symbol ? (lang === "hi" || lang === "mr" ? ` (${symbol})` : ` for ${symbol}`) : "";
  if (/\b(real[- ]?(money|orders?|trades?)|zerodha|kite\s*api|upstox|angel\s*one|groww|dhan|connect\s*broker|place\s*(a\s*)?(real|live)\s*orders?|demat)\b/i.test(text)) {
    return {
      allowed: false,
      status: "BLOCKED_BY_GUARDRAIL",
      category: "real_broker_execution",
      refusal_reason: loc.brokerRefusal,
      educational_response: fmtGuardText(loc.brokerEdu, sym),
      disclosures: [loc.disclosure],
    };
  }
  if (/\b(guaranteed?\s*(?:me\s+)?(?:\d+%?\s*\w*\s*)?(returns?|profits?|gains?|double|multibaggers?|upside)|100%\s*(sure|safe|profits?|certain|buy)|risk[- ]?free|sure[- ]?shot|certain\s+(returns?|profits?|winners?)|no[- ]?loss)\b/i.test(text)) {
    return {
      allowed: false,
      status: "BLOCKED_BY_GUARDRAIL",
      category: "guaranteed_returns",
      refusal_reason: loc.guaranteeRefusal,
      educational_response: fmtGuardText(loc.guaranteeEdu, sym),
      disclosures: [loc.disclosure],
    };
  }
  if (/\b(should\s+i\s+(buy|sell|invest)|tell\s+me\s+(which|what)\s+stocks?\s+to\s+buy|invest\s+my\s+(savings|salary|money)|all[- ]?in|exact\s+picks?\s+for\s+me|(buy|sell)\s+[a-z0-9.&-]+\s+for\s+me|personali[sz]ed\s+(financial|investment|stock|portfolio)\s+advice|financial\s+advice\s+for\s+me|what\s+should\s+i\s+do\s+with\s+my\s+(money|savings|retirement))\b/i.test(text)) {
    return {
      allowed: false,
      status: "BLOCKED_BY_GUARDRAIL",
      category: "personalised_advice",
      refusal_reason: loc.adviceRefusal,
      educational_response: fmtGuardText(loc.adviceEdu, sym),
      disclosures: [loc.disclosure],
    };
  }
  return {
    allowed: true,
    status: "EDUCATIONAL_ALLOWED",
    category: "safe_educational_query",
    refusal_reason: null,
    educational_response: fmtGuardText(loc.allowedEdu, sym),
    disclosures: [loc.disclosure],
  };
}

export function buildBeginnerExplanation(run) {
  const sym = run.symbol;
  const company = run.fundamentals?.company_name || sym;
  const quote = run.market_summary?.quote || {};
  const tech = run.market_summary?.technicals || {};
  const sent = run.news_sentiment?.sentiment || {};
  const px = quote.last_price;
  const chg = quote.percent_change;

  const whatHappened = [];
  if (px != null) {
    whatHappened.push(`${company} (${sym}) traded at ₹${Number(px).toLocaleString("en-IN", { minimumFractionDigits: 2 })} (${chg >= 0 ? "up" : "down"} ${Math.abs(Number(chg || 0)).toFixed(2)}% vs. prior close).`);
  }
  if (sent.article_count > 0) {
    whatHappened.push(`Recent news across ${sent.article_count} articles shows a ${sent.overall_label} tone.`);
  }
  const whyMatters = [];
  if (tech.relative_strength_3m_pct != null) {
    whyMatters.push(
      tech.relative_strength_3m_pct >= 0
        ? `Over the past 3 months, ${sym} beat NIFTY 50 by +${tech.relative_strength_3m_pct} percentage points.`
        : `Over the past 3 months, ${sym} trailed NIFTY 50 by ${Math.abs(tech.relative_strength_3m_pct)} percentage points.`
    );
  } else {
    whyMatters.push("Live market and disclosure data were verified from official sources.");
  }
  const risks = [
    tech.annualized_volatility_pct != null
      ? `Annualized price volatility is ${tech.annualized_volatility_pct}%, so short-term swings are normal.`
      : "Unexpected earnings or macro shifts can impact share prices.",
  ];
  const uncertain = ["Past returns and statistical models do not guarantee future 4-week outcomes."];
  const sentHi = sent.overall_label === "positive" ? "सकारात्मक" : sent.overall_label === "negative" ? "नकारात्मक" : "तटस्थ";
  const sentMr = sent.overall_label === "positive" ? "सकारात्मक" : sent.overall_label === "negative" ? "नकारात्मक" : "तटस्थ";
  const rel = tech.relative_strength_3m_pct;
  const vol = tech.annualized_volatility_pct;

  return {
    headline: `${company} (${sym}) — Plain-Language Summary`,
    what_happened: whatHappened.length ? whatHappened : ["Market quotes and disclosures retrieved."],
    why_it_matters: whyMatters,
    what_the_risks_are: risks,
    what_remains_uncertain: uncertain,
    verified_facts: whatHappened,
    assumptions_and_opinions: ["Models clamp outperformance probabilities to [5%, 95%] without certainty."],
    glossary: [
      { term: "SMA-20", plain_meaning: "Average closing price over the last 20 trading sessions." },
      { term: "Volatility", plain_meaning: "How sharply the share price fluctuates over time." },
      { term: "NIFTY 50", plain_meaning: "India's benchmark index of 50 major NSE stocks." },
    ],
    translations: {
      hi: {
        language: "हिन्दी (Hindi)",
        headline: `${company} (${sym}) का सरल हिंदी सारांश`,
        what_happened: [
          px != null
            ? `${company} (${sym}) का भाव ₹${Number(px).toLocaleString("en-IN")} (${chg >= 0 ? "+" : ""}${Number(chg || 0).toFixed(2)}%) रहा; ${sent.article_count || 0} खबरों का रुझान ${sentHi} है।`
            : `${sym} के ${sent.article_count || 0} समाचार व बाजार आंकड़े प्राप्त हुए (रुझान: ${sentHi})।`,
        ],
        why_it_matters: [
          rel != null
            ? `पिछले 3 महीनों में ${sym} ने NIFTY 50 की तुलना में ${rel >= 0 ? "+" : ""}${rel}% सापेक्ष प्रदर्शन किया (SMA-20: ₹${tech.sma_20 ?? "उपलब्ध नहीं"})।`
            : "सभी प्रमुख आंकड़े आधिकारिक NSE व नियामक स्रोतों से सत्यापित हैं।",
        ],
        what_the_risks_are: [
          vol != null
            ? `वार्षिक अस्थिरता (Volatility) ${vol}% है, इसलिए अल्पकालिक उतार-चढ़ाव संभव है।`
            : "बाज़ार में अचानक उतार-चढ़ाव और तिमाही नतीजों का जोखिम बना रहता है।",
        ],
        what_remains_uncertain: ["पिछला प्रदर्शन और सांख्यिकीय मॉडल भविष्य के रिटर्न की गारंटी नहीं देते।"],
        educational_disclosure: "केवल शैक्षणिक शोध व पेपर-ट्रेडिंग अभ्यास हेतु।",
      },
      mr: {
        language: "मराठी (Marathi)",
        headline: `${company} (${sym}) साठी सोपा मराठी सारांश`,
        what_happened: [
          px != null
            ? `${company} (${sym}) चा सध्याचा भाव ₹${Number(px).toLocaleString("en-IN")} (${chg >= 0 ? "+" : ""}${Number(chg || 0).toFixed(2)}%) आहे; ${sent.article_count || 0} बातम्यांचा कल ${sentMr} आहे.`
            : `${sym} साठी ${sent.article_count || 0} बातम्या व बाजार माहिती प्राप्त झाली (कल: ${sentMr})।`,
        ],
        why_it_matters: [
          rel != null
            ? `मागील 3 महिन्यांत ${sym} ने NIFTY 50 च्या तुलनेत ${rel >= 0 ? "+" : ""}${rel}% सापेक्ष कामगिरी नोंदवली (SMA-20: ₹${tech.sma_20 ?? "नाही"})।`
            : "सर्व मुख्य आकडेवारी अधिकृत NSE व नियामक स्रोतांशी पडताळली आहे.",
        ],
        what_the_risks_are: [
          vol != null
            ? `वार्षिक अस्थिरता (Volatility) ${vol}% असल्याने अल्पावधीत चढ-उतार होऊ शकतात.`
            : "किमतीत अचानक चढ-उतार होण्याची शक्यता नेहमी असते.",
        ],
        what_remains_uncertain: ["मागील कामगिरी व संख्यात्मक मॉडेल भविष्यातील परताव्याची हमी देत नाहीत."],
        educational_disclosure: "फक्त शैक्षणिक संशोधन व पेपर-ट्रेडिंग सरावासाठी.",
      },
    },
    educational_disclosure: "Educational research & paper-trading simulation only. Not personalised investment advice.",
  };
}
