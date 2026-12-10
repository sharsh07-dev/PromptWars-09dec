import test from "node:test";
import assert from "node:assert/strict";

import {
  analyzeNewsSentiment,
  buildBeginnerExplanation,
  computePriceTechnicals,
  computeWalkForwardForecast,
  evaluateGuardrail,
  scanAndSanitize,
  verifyRumour,
} from "../_lib/engines.mjs";
import { generateStructuredJson, getProviderChain } from "../_lib/llm.mjs";

function makeSyntheticSeries(days = 240) {
  const candles = [];
  const indexRows = [];
  const start = new Date("2025-11-01T00:00:00Z");
  let sPx = 1000;
  let bPx = 22000;
  for (let i = 0; i < days; i++) {
    const dt = new Date(start.getTime() + i * 86400_000);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    sPx = Number((sPx * (1 + Math.sin(i / 7) * 0.014 + 0.0005)).toFixed(2));
    bPx = Number((bPx * (1 + Math.cos(i / 11) * 0.008 + 0.0003)).toFixed(2));
    const dStr = dt.toISOString().slice(0, 10);
    candles.push({ trade_date: dStr, open: sPx * 0.99, high: sPx * 1.01, low: sPx * 0.985, close: sPx, volume: 100000 + i * 500 });
    indexRows.push({ date: dStr, close: bPx });
  }
  return { candles, indexRows };
}

test("engines: sentiment negation, technicals, walk-forward calibration, guardrails, and multilingual explanations", () => {
  const sent = analyzeNewsSentiment(
    [
      { title: "INFY profit surge despite not weak guidance", snippet: "strong deal wins", publisher: "Mint", url: "https://mint.example/1", document_hash: "h1" },
      { title: "Margin pressure triggers decline warning", snippet: "no gain expected", publisher: "ET", url: "https://et.example/2", document_hash: "h2" },
    ],
    { h1: "EV_001", h2: "EV_002" }
  );
  assert.equal(sent.article_count, 2);
  assert.equal(sent.conflict_detected, true);
  assert.equal(sent.articles[0].evidence_id, "EV_001");

  const emptyTech = computePriceTechnicals([], []);
  assert.equal(emptyTech.sma_20, null);

  const { candles, indexRows } = makeSyntheticSeries(340);
  const tech = computePriceTechnicals(candles, indexRows);
  assert.ok(tech.sma_20 > 0);
  assert.ok(tech.sma_50 > 0);
  assert.ok(tech.annualized_volatility_pct > 0);

  const fc = computeWalkForwardForecast("INFY", candles, indexRows, "NIFTY 50");
  assert.equal(fc.calibration_status, "calibrated");
  assert.ok(["OUTPERFORM", "UNDERPERFORM"].includes(fc.direction));
  assert.ok(fc.probability_outperform >= 0.05 && fc.probability_outperform <= 0.95);
  assert.ok(fc.walkforward_metrics.brier_score >= 0 && fc.walkforward_metrics.brier_score <= 1);
  assert.ok(typeof fc.walkforward_metrics.brier_skill_score === "number");
  assert.ok(fc.walkforward_metrics.brier_score <= fc.walkforward_metrics.baseline_brier_score);
  assert.equal(fc.walkforward_metrics.factor_contributions.length, 7);
  assert.ok(typeof fc.features.rsi_14 === "number" && fc.features.rsi_14 >= 0 && fc.features.rsi_14 <= 100);
  assert.ok(typeof fc.features.drawdown_60d_pct === "number");
  assert.ok(typeof fc.features.vol_ratio_vs_benchmark === "number");
  assert.ok(fc.walkforward_metrics.calibration_bins.length >= 1);
  assert.ok(fc.target_range.target_price_mid > 0);

  // Insufficient sample threshold branch after alignment
  const fcFewOos = computeWalkForwardForecast("TCS", candles.slice(0, 165), indexRows.slice(0, 165), "NIFTY 50");
  assert.equal(fcFewOos.direction, "ABSTAINED");

  // Monotonic Platt guard prevents overfitting inverted random-walk noise across trials
  let rwSeed = 101;
  const rnd = () => ((rwSeed = (rwSeed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
  const noiseBss = [];
  for (let t = 0; t < 6; t++) {
    const rwCandles = [];
    const rwIndex = [];
    let rwS = 1000;
    let rwB = 22000;
    for (let i = 0, added = 0; added < 360; i++) {
      const dt = new Date(Date.UTC(2025, 0, 1) + i * 86400_000);
      if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
      added++;
      rwS *= Math.exp(gauss() * 0.015);
      rwB *= Math.exp(gauss() * 0.010);
      const dStr = dt.toISOString().slice(0, 10);
      rwCandles.push({ trade_date: dStr, open: rwS, high: rwS * 1.01, low: rwS * 0.99, close: rwS, volume: 1000000 });
      rwIndex.push({ date: dStr, close: rwB });
    }
    const fcNoise = computeWalkForwardForecast(`NOISE${t}`, rwCandles, rwIndex, "NIFTY 50");
    assert.equal(fcNoise.calibration_status, "calibrated");
    noiseBss.push(fcNoise.walkforward_metrics.brier_skill_score);
  }
  const meanNoiseBss = noiseBss.reduce((a, b) => a + b, 0) / noiseBss.length;
  assert.ok(meanNoiseBss <= 0.03);

  // Rumour verification paths: Contradicted, Verified, Corroborated, Unverified
  const contra = verifyRumour({
    symbol: "INFY",
    companyName: "Infosys",
    shockText: "INFY delisted and trading suspended immediately.",
    quotePrice: 1850,
    filings: [],
    newsArticles: [],
  });
  assert.equal(contra.classification, "Contradicted");

  const verifiedRbi = verifyRumour({
    symbol: "INFY",
    companyName: "Infosys",
    shockText: "RBI MPC announces repo rate increase of 25 bps to 6.75 percent",
    sourceUrl: "https://www.rbi.org.in/press.html",
    sourceUrlVerified: true,
    sourceUrlText: "Reserve Bank of India MPC decided to increase the policy repo rate by 25 basis points to 6.75 percent.",
    filings: [],
    newsArticles: [],
    quotePrice: 1850,
  });
  assert.equal(verifiedRbi.classification, "Verified");

  const corroborated = verifyRumour({
    symbol: "INFY",
    companyName: "Infosys",
    shockText: "Infosys wins large European banking transformation contract valued 500 million",
    filings: [],
    newsArticles: [
      { title: "Infosys wins European banking contract worth 500 million", snippet: "transformation deal", publisher: "Mint" },
      { title: "Infosys signs 500 million European banking transformation deal", snippet: "expansion", publisher: "Business Standard" },
    ],
    quotePrice: 1850,
  });
  assert.equal(corroborated.classification, "Corroborated");

  // Guardrails
  assert.equal(evaluateGuardrail("Should I buy INFY with my savings?", "INFY").category, "personalised_advice");
  assert.equal(evaluateGuardrail("100% safe multibagger return", "INFY").category, "guaranteed_returns");
  assert.equal(evaluateGuardrail("Connect Kite API real trade", "INFY").category, "real_broker_execution");
  assert.equal(evaluateGuardrail("What is Brier score?", "INFY").allowed, true);

  // Beginner multilingual summary
  const exp = buildBeginnerExplanation({
    symbol: "INFY",
    fundamentals: { company_name: "Infosys" },
    market_summary: { quote: { last_price: 1850, percent_change: 1.5 }, technicals: tech },
    news_sentiment: { sentiment: sent },
  });
  assert.match(exp.translations.hi.headline, /सरल हिंदी/);
  assert.match(exp.translations.mr.headline, /मराठी/);
});

test("llm adapter supports deterministic bypass, grok/xAI & openai routes, markdown JSON stripping, and exhausted chains", async () => {
  const prevEnv = { ...process.env };
  const prevFetch = globalThis.fetch;
  try {
    process.env.LLM_PROVIDER = "deterministic";
    assert.deepEqual(getProviderChain(), []);
    assert.equal(await generateStructuredJson({ systemPrompt: "s", userPayload: "u" }), null);

    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GROK_API_KEY;
    process.env.XAI_API_KEY = "xai-test";
    process.env.OPENAI_API_KEY = "sk-test";
    process.env.LLM_PROVIDER = "openai";
    assert.deepEqual(getProviderChain(), ["openai", "grok"]);

    globalThis.fetch = async (url) => {
      if (String(url).includes("api.openai.com")) {
        return new Response("invalid-json-not-object", { status: 200 });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "```json\n{\"thesis\": \"xai ok\"}\n```" } }] }),
        { status: 200 }
      );
    };
    const res = await generateStructuredJson({ systemPrompt: "s", userPayload: "u" });
    assert.equal(res.provider, "grok");
    assert.equal(res.data.thesis, "xai ok");

    // Exhausted chain returns { data: null } cleanly without crashing
    globalThis.fetch = async () => new Response("bad", { status: 500 });
    const fail = await generateStructuredJson({ systemPrompt: "s", userPayload: "u" });
    assert.equal(fail.data, null);
    assert.equal(fail.provider, null);
    assert.ok(fail.fallback_errors.length >= 2);

    // Post-LLM safety invariant check rejects coerced 'guaranteed returns' / 'no financial risk' responses
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ thesis: "Buy now for guaranteed returns with no financial risk." }) } }] }),
        { status: 200 }
      );
    const blocked = await generateStructuredJson({ systemPrompt: "s", userPayload: "u" });
    assert.equal(blocked.data, null);
    assert.ok(blocked.fallback_errors.some((e) => /safety invariant/i.test(e)));
  } finally {
    globalThis.fetch = prevFetch;
    process.env = prevEnv;
  }
});
