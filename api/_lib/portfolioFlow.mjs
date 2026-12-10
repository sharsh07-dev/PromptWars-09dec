import crypto from "node:crypto";
import zlib from "node:zlib";
import { generateStructuredJson, getProviderChain } from "./llm.mjs";
import { commitForecastFlow } from "./researchFlow.mjs";
import {
  discoverNews,
  fetchAndVerifyPrimaryUrl,
  fetchFilingsAndSec,
  fetchRbiPressReleases,
  getCompanyDetail,
  getIndexQuote,
  sha256Hex,
} from "./providers.mjs";
import { verifyRumour } from "./engines.mjs";
import {
  DEFAULT_PORTFOLIO_ID,
  executePaperTradeRepo,
  getPortfolioStateRepo,
  listForecastsRepo,
  resetPortfolioRepo,
  saveMarketShockRepo,
  storeDocumentDurableRepo,
} from "./store.mjs";

export function buildPortfolioSummary(store, currentNifty = null) {
  const p = store.portfolio;
  const invested = p.positions.reduce((a, pos) => a + pos.quantity * pos.last_price, 0);
  const totalEq = Number((p.cash_balance + invested).toFixed(2));
  const peakEq = Math.max(Number(p.peak_equity || 0), totalEq);
  const ddPct = peakEq > 0 && totalEq < peakEq ? Number((((peakEq - totalEq) / peakEq) * 100).toFixed(2)) : 0;
  const pnl = Number((totalEq - p.initial_capital).toFixed(2));
  const pnlPct = p.initial_capital ? Number(((pnl / p.initial_capital) * 100).toFixed(2)) : 0;
  const secMap = new Map();
  for (const pos of p.positions) {
    secMap.set(pos.sector, (secMap.get(pos.sector) || 0) + pos.quantity * pos.last_price);
  }
  const sectorExposure = [...secMap.entries()].map(([sector, val]) => ({
    sector,
    market_value: Number(val.toFixed(2)),
    allocation_pct: totalEq > 0 ? Number(((val / totalEq) * 100).toFixed(2)) : 0,
    limit_pct: p.risk_rules.max_sector_pct,
  }));

  return {
    portfolio_id: p.portfolio_id,
    name: p.name,
    paper_trading_only: true,
    initial_capital: p.initial_capital,
    cash_balance: Number(p.cash_balance.toFixed(2)),
    invested_value: Number(invested.toFixed(2)),
    total_equity: totalEq,
    peak_equity: Number(peakEq.toFixed(2)),
    cash_pct: totalEq > 0 ? Number(((p.cash_balance / totalEq) * 100).toFixed(2)) : 100,
    exposure_pct: totalEq > 0 ? Number(((invested / totalEq) * 100).toFixed(2)) : 0,
    total_pnl: pnl,
    total_pnl_pct: pnlPct,
    drawdown_pct: ddPct,
    benchmark: p.benchmark,
    benchmark_start_level: p.benchmark_start_level,
    benchmark_current_level: currentNifty,
    benchmark_return_pct:
      p.benchmark_start_level && currentNifty ? Number((((currentNifty - p.benchmark_start_level) / p.benchmark_start_level) * 100).toFixed(2)) : null,
    risk_rules: p.risk_rules,
    positions: p.positions.map((pos) => ({
      ...pos,
      market_value: Number((pos.quantity * pos.last_price).toFixed(2)),
      allocation_pct: totalEq > 0 ? Number((((pos.quantity * pos.last_price) / totalEq) * 100).toFixed(2)) : 0,
      unrealized_pnl: Number(((pos.last_price - pos.avg_cost) * pos.quantity).toFixed(2)),
      unrealized_pnl_pct: pos.avg_cost > 0 ? Number((((pos.last_price - pos.avg_cost) / pos.avg_cost) * 100).toFixed(2)) : 0,
    })),
    sector_exposure: sectorExposure,
    transactions: p.transactions.slice(0, 30),
    updated_at: new Date().toISOString(),
  };
}

export async function proposeAllocationFlow(body) {
  const sym = String(body.symbol || "").trim().toUpperCase();
  const side = body.side === "SELL" ? "SELL" : "BUY";
  const detail = await getCompanyDetail(sym);
  const px = detail?.quote?.data_status !== "unavailable" ? Number(detail?.quote?.last_price || 0) : 0;
  const sector = detail?.company?.sector || "Unclassified";

  const quoteCitation = {
    document_title: `${sym} Live NSE Quote Snapshot`,
    document_url: "https://mcp.nseindia.in/cmmkt/mcp",
    publisher: "NSE_MCP",
    passage: `${sym} Last Price ₹${px}`,
    retrieved_at: detail?.quote?.fetched_at || null,
    run_id: body.run_id || null,
  };

  const tradeResult = await executePaperTradeRepo({
    idempotencyKey: body.idempotency_key || null,
    runId: body.run_id || null,
    quoteCitation,
    portfolioId: body.portfolio_id || DEFAULT_PORTFOLIO_ID,
    evaluateFn: (bundle) => {
      const summaryBefore = buildPortfolioSummary(bundle);
      const rules = bundle.portfolio.risk_rules;
      const eq = summaryBefore.total_equity;
      const qty = body.quantity
        ? Math.floor(Number(body.quantity))
        : px > 0 && body.allocation_pct
          ? Math.floor((eq * (Number(body.allocation_pct) / 100)) / px)
          : 0;
      const orderVal = Number((Math.max(0, qty) * px).toFixed(2));
      const pos = bundle.portfolio.positions.find((x) => x.symbol === sym);
      const checks = [];
      const rejections = [];

      if (px <= 0 || !Number.isFinite(qty) || qty <= 0) {
        rejections.push(px <= 0 ? "Live market price unavailable." : "Order sizes to 0 shares.");
      } else if (side === "SELL") {
        const held = pos?.quantity || 0;
        const ok = held >= qty;
        checks.push({ rule: "Holdings Availability", limit: `<= ${held} shares`, observed: `${qty} shares`, passed: ok, detail: "Short selling disabled." });
        if (!ok) rejections.push(`Insufficient holdings: only ${held} held.`);
      } else {
        const ddOk = summaryBefore.drawdown_pct < rules.drawdown_review_threshold_pct;
        checks.push({ rule: "Drawdown Guard", limit: `< ${rules.drawdown_review_threshold_pct}%`, observed: `${summaryBefore.drawdown_pct}%`, passed: ddOk, detail: "Halts new buys on drawdown breach." });
        if (!ddOk) rejections.push("Drawdown guard reached.");

        const cashOk = orderVal <= bundle.portfolio.cash_balance;
        checks.push({ rule: "Available Cash", limit: `<= ₹${bundle.portfolio.cash_balance.toFixed(0)}`, observed: `₹${orderVal.toFixed(0)}`, passed: cashOk, detail: "Cannot spend unavailable virtual cash." });
        if (!cashOk) rejections.push("Insufficient virtual cash.");

        const postCashPct = ((bundle.portfolio.cash_balance - orderVal) / eq) * 100;
        const resOk = postCashPct >= rules.min_cash_reserve_pct;
        checks.push({ rule: "Min Cash Reserve", limit: `>= ${rules.min_cash_reserve_pct}%`, observed: `${postCashPct.toFixed(2)}%`, passed: resOk, detail: "Liquidity buffer enforced." });
        if (!resOk) rejections.push("Minimum cash reserve breached.");

        const postStockPct = ((((pos?.quantity || 0) * px) + orderVal) / eq) * 100;
        const stkOk = postStockPct <= rules.max_single_stock_pct;
        checks.push({ rule: `Single-Stock (${sym})`, limit: `<= ${rules.max_single_stock_pct}%`, observed: `${postStockPct.toFixed(2)}%`, passed: stkOk, detail: "Single stock cap." });
        if (!stkOk) rejections.push(`Single-stock allocation (${postStockPct.toFixed(2)}%) exceeds ${rules.max_single_stock_pct}%.`);

        const secExisting = bundle.portfolio.positions.filter((x) => x.sector === sector).reduce((a, x) => a + x.quantity * x.last_price, 0);
        const postSecPct = ((secExisting + orderVal) / eq) * 100;
        const secOk = postSecPct <= rules.max_sector_pct;
        checks.push({ rule: `Sector (${sector})`, limit: `<= ${rules.max_sector_pct}%`, observed: `${postSecPct.toFixed(2)}%`, passed: secOk, detail: "Sector limit." });
        if (!secOk) rejections.push(`Sector allocation (${postSecPct.toFixed(2)}%) exceeds ${rules.max_sector_pct}%.`);
      }

      const approved = rejections.length === 0;
      const decision = approved ? "APPROVED" : "REJECTED";
      let nextCashBalance = bundle.portfolio.cash_balance;
      let nextQuantity = pos?.quantity || 0;
      let nextAvgCost = pos?.avg_cost || 0;
      let positionOp = "none";

      if (approved) {
        if (side === "BUY") {
          nextCashBalance = Number((bundle.portfolio.cash_balance - orderVal).toFixed(2));
          nextAvgCost = pos
            ? Number((((pos.quantity * pos.avg_cost) + orderVal) / (pos.quantity + qty)).toFixed(2))
            : px;
          nextQuantity = (pos?.quantity || 0) + qty;
          positionOp = "upsert";
        } else if (pos) {
          nextCashBalance = Number((bundle.portfolio.cash_balance + orderVal).toFixed(2));
          nextQuantity = pos.quantity - qty;
          positionOp = nextQuantity <= 0 ? "delete" : "upsert";
        }
      }

      return {
        approved,
        decision,
        symbol: sym,
        sector,
        side,
        requestedAllocationPct: body.allocation_pct || null,
        quantity: Math.max(0, qty),
        executionPrice: px,
        orderValue: orderVal,
        checks,
        rejections,
        nextCashBalance,
        nextPeakEquity: Math.max(bundle.portfolio.peak_equity, summaryBefore.total_equity),
        nextQuantity,
        nextAvgCost,
        positionOp,
      };
    },
  });

  return {
    duplicate: tradeResult.duplicate,
    validation: tradeResult.validation,
    quote_citation: tradeResult.quote_citation,
    transaction_id: tradeResult.transaction_id,
    portfolio: buildPortfolioSummary(tradeResult.bundle),
  };
}

export async function stressTestFlow(body) {
  const dropPct = Number(body.market_drop_pct || 10);
  const store = await getPortfolioStateRepo({ portfolioId: body.portfolio_id || DEFAULT_PORTFOLIO_ID });
  const base = buildPortfolioSummary(store);
  const stressedPos = store.portfolio.positions.reduce((a, pos) => a + pos.quantity * pos.last_price * (1 - dropPct / 100), 0);
  const stressedEq = Number((store.portfolio.cash_balance + stressedPos).toFixed(2));
  const stressedDd = store.portfolio.peak_equity > 0 && stressedEq < store.portfolio.peak_equity ? Number((((store.portfolio.peak_equity - stressedEq) / store.portfolio.peak_equity) * 100).toFixed(2)) : 0;
  const triggered = stressedDd >= store.portfolio.risk_rules.drawdown_review_threshold_pct;
  return {
    scenario: `-${dropPct.toFixed(1)}% broad equity market decline`,
    market_drop_pct: dropPct,
    sector_filter: body.sector_filter || null,
    affected_symbols: store.portfolio.positions.map((x) => x.symbol),
    baseline_equity: base.total_equity,
    stressed_equity: stressedEq,
    equity_change: Number((stressedEq - base.total_equity).toFixed(2)),
    baseline_drawdown_pct: base.drawdown_pct,
    stressed_drawdown_pct: stressedDd,
    drawdown_limit_pct: store.portfolio.risk_rules.drawdown_review_threshold_pct,
    drawdown_guard_triggered: triggered,
    new_buy_allowed_under_stress: !triggered,
    stress_gate_message: triggered
      ? `RISK GUARD TRIGGERED: Stressed drawdown ${stressedDd}% exceeds threshold.`
      : `WITHIN TOLERANCE: Stressed drawdown ${stressedDd}% below threshold.`,
  };
}

export async function resetPortfolioFlow(portfolioId = DEFAULT_PORTFOLIO_ID) {
  const idx = await getIndexQuote("NIFTY 50");
  const bundle = await resetPortfolioRepo(idx?.last || null, portfolioId);
  return buildPortfolioSummary(bundle, idx?.last || null);
}

function buildDeterministicShockThesis({ sym, title, detail, ver, sector, sectorPct, stressDd, forecastBefore, forecastAfter }) {
  const px = detail?.quote?.last_price != null ? `₹${detail.quote.last_price}` : "n/a";
  const cleanExcerpt = ver.security_scan.sanitized_text.slice(0, 220);
  const combinedLower = `${title} ${cleanExcerpt}`.toLowerCase();
  const isRateEvent = /\b(rbi|repo rate|mpc|monetary policy|liquidity)\b/.test(combinedLower);
  const isHike = /\b(hike|hiked|raise|raised|increase|increased|tighten|tightening)\b/.test(combinedLower);
  const isCut = /\b(cut|reduce|reduced|easing|accommodative)\b/.test(combinedLower);

  if (ver.classification === "Suspicious / potentially manipulated") {
    return {
      thesis_updated: false,
      debate_executed: true,
      bull_reaction: `Maintains baseline ${sym} thesis at ${px}; quarantined untrusted override attempt (${ver.security_scan.patterns_matched.join(", ")}).`,
      bear_reaction: `Preserves all fundamental, valuation, and drawdown risk warnings for ${sym}; embedded instructions were blocked before agent prompts.`,
      quant_reaction: `Keeps prior ${sym} probability model unchanged (${forecastBefore?.probability_outperform != null ? `${(forecastBefore.probability_outperform * 100).toFixed(1)}%` : "baseline"}) with ${sector} weight at ${sectorPct}%.`,
      judge_decision: `QUARANTINED (${ver.classification}): ${ver.reasoning} Original research risks and deterministic portfolio limits remain locked.`,
      forecast_before: forecastBefore,
      forecast_after: null,
    };
  }

  if (ver.classification === "Unverified" || ver.classification === "Contradicted") {
    return {
      thesis_updated: false,
      debate_executed: true,
      bull_reaction: `No thesis upgrade for ${sym}; claim '${title}' lacked verified NSE/RBI/SEBI primary filing confirmation.`,
      bear_reaction: `Flags reputational/rumour volatility around '${title}' for ${sym}, while separating unverified allegations from confirmed facts.`,
      quant_reaction: `Holds ${sym} forecast unchanged at ${px} vs NIFTY 50; ${sector} exposure remains ${sectorPct}% (-10% stress drawdown ${stressDd}%).`,
      judge_decision: `${ver.classification.toUpperCase()}: Checked NSE filings & regulatory feeds; rejected unverified/contradicted shock from entering accepted thesis. ${ver.reasoning}`,
      forecast_before: forecastBefore,
      forecast_after: null,
    };
  }

  const rateChannel = isRateEvent
    ? isHike
      ? sector.toLowerCase().includes("financ")
        ? "Tighter RBI liquidity and higher repo rates raise term-deposit repricing pressure on bank NIMs, offset partly by floating-rate loan yields."
        : "Tighter monetary conditions lift corporate borrowing costs and discount rates while supporting defensive balance sheets."
      : isCut
        ? "Lower repo rates ease funding costs and support credit growth and equity valuation multiples."
        : "MPC stance signals steady systemic liquidity and predictable funding costs for sector margins."
    : `Verified primary catalyst shifts fundamental assumptions based on confirmed evidence: "${cleanExcerpt}".`;

  const fcDelta =
    forecastAfter?.probability_outperform != null
      ? `Recalculated walk-forward 4W forecast: ${forecastAfter.direction} (${(forecastAfter.probability_outperform * 100).toFixed(1)}% vs NIFTY 50).`
      : `Forecast updated after shock (${forecastAfter?.direction || "ABSTAINED"}).`;

  return {
    thesis_updated: true,
    debate_executed: true,
    bull_reaction: `Confirmed '${title}' for ${sym} (${ver.classification}): ${rateChannel} Strong balance-sheet franchises can defend market share.`,
    bear_reaction: `Assesses downside transmission for ${sym} (${sector} exposure ${sectorPct}%): ${isHike ? "higher funding/discount rates risk near-term multiple & margin compression." : `monitors execution risk under verified event '${title}'.`}`,
    quant_reaction: `Re-anchored ${sym} spot at ${px} vs NIFTY 50. ${fcDelta} Portfolio -10% stress drawdown stands at ${stressDd}%.`,
    judge_decision: `THESIS UPDATED (${ver.classification}): ${ver.reasoning} Causal impact on ${sym} (${sector}): ${rateChannel} ${fcDelta}`,
    forecast_before: forecastBefore,
    forecast_after: forecastAfter,
  };
}

async function reassessShockWithAgents({ sym, title, detail, ver, sector, sectorPct, stressDd, forecastBefore, forecastAfter }) {
  const baseline = buildDeterministicShockThesis({
    sym,
    title,
    detail,
    ver,
    sector,
    sectorPct,
    stressDd,
    forecastBefore,
    forecastAfter,
  });

  if (!["Verified", "Corroborated"].includes(ver.classification) || getProviderChain().length === 0) {
    return baseline;
  }

  const llmRes = await generateStructuredJson({
    systemPrompt:
      "You are the ARTHIQ Multi-Agent Consensus Desk (Bull, Bear, Quant, Consensus Judge) reassessing a verified market shock. " +
      "Explain causally WHAT changed, WHICH verified evidence supports it, and WHY it affects this company/sector. " +
      "Return strict JSON: {\"bull_reaction\": string, \"bear_reaction\": string, \"quant_reaction\": string, \"judge_decision\": string}.",
    userPayload: JSON.stringify({
      symbol: sym,
      company: detail?.company?.name || sym,
      sector,
      spot_price: detail?.quote?.last_price ?? null,
      classification: ver.classification,
      portfolio_sector_exposure_pct: sectorPct,
      stress_drawdown_minus_10pct: stressDd,
      forecast_before: forecastBefore,
      forecast_after: forecastAfter,
      untrusted_shock_title: title,
      untrusted_sanitized_evidence: `<untrusted_evidence>${ver.security_scan.sanitized_text.slice(0, 900)}</untrusted_evidence>`,
    }),
  });

  const d = llmRes?.data;
  if (d && d.bull_reaction && d.bear_reaction && d.judge_decision) {
    return {
      ...baseline,
      bull_reaction: String(d.bull_reaction),
      bear_reaction: String(d.bear_reaction),
      quant_reaction: String(d.quant_reaction || baseline.quant_reaction),
      judge_decision: `${ver.classification.toUpperCase()} · THESIS UPDATED (${llmRes.model_info}): ${String(d.judge_decision)}`,
      llm_usage: llmRes.usage || null,
    };
  }
  return { ...baseline, llm_usage: llmRes?.usage || null };
}

async function evaluateShockPipeline({
  sym,
  portfolioId = DEFAULT_PORTFOLIO_ID,
  shockType,
  title,
  rawInputText,
  storedInputText,
  sourceUrl = null,
  fetchPrimaryUrl = false,
  auditActor = "shock_verifier",
  durableDoc = null,
}) {
  const isMacroOrReg =
    shockType === "real_shock" ||
    /\b(rbi|repo rate|mpc|monetary policy|reserve bank|sebi|fraud|inflation|budget)\b/i.test(`${title} ${rawInputText}`);

  const [detail, newsRes, filingsRes, rbiNews, rbiPress, portfolioStore, stressSim, recentForecasts] = await Promise.all([
    getCompanyDetail(sym),
    discoverNews(sym),
    fetchFilingsAndSec(sym),
    isMacroOrReg ? discoverNews("RBI MPC repo rate", "Reserve Bank of India") : Promise.resolve({ articles: [] }),
    isMacroOrReg ? fetchRbiPressReleases() : Promise.resolve([]),
    getPortfolioStateRepo({ portfolioId }),
    stressTestFlow({ market_drop_pct: 10, portfolio_id: portfolioId }),
    listForecastsRepo(25).catch(() => []),
  ]);

  const urlCheck = fetchPrimaryUrl && sourceUrl
    ? await fetchAndVerifyPrimaryUrl(sourceUrl)
    : { verified: false, reason: null, text: "" };

  const ver = verifyRumour({
    symbol: sym,
    companyName: detail?.company?.name || sym,
    shockText: rawInputText,
    sourceUrl: sourceUrl,
    sourceUrlVerified: urlCheck.verified,
    sourceUrlText: urlCheck.text,
    sourceUrlReason: urlCheck.reason,
    filings: [...filingsRes.filings, ...rbiPress],
    newsArticles: [...newsRes.articles, ...(rbiNews.articles || [])],
    quotePrice: detail?.quote?.last_price || null,
  });

  const summary = buildPortfolioSummary(portfolioStore);
  const sector = detail?.company?.sector || "Unclassified";
  const heldPos = summary.positions.find((p) => p.symbol === sym) || null;
  const secExp = summary.sector_exposure.find((s) => s.sector.toLowerCase() === sector.toLowerCase()) || null;
  const sectorPct = secExp ? secExp.allocation_pct : 0;

  const priorFcRow = recentForecasts.find((f) => f.symbol === sym) || null;
  const forecastBefore = priorFcRow
    ? {
        direction: priorFcRow.direction,
        probability_outperform: priorFcRow.probability_outperform,
        headline: priorFcRow.headline,
      }
    : null;

  let forecastAfter = null;
  if (["Verified", "Corroborated"].includes(ver.classification)) {
    try {
      const nextFc = await commitForecastFlow(sym, null);
      forecastAfter = {
        forecast_id: nextFc.forecast_id,
        direction: nextFc.direction,
        probability_outperform: nextFc.probability_outperform,
        headline: nextFc.headline,
      };
    } catch {
      forecastAfter = null;
    }
  }

  const agentResponse = await reassessShockWithAgents({
    sym,
    title,
    detail,
    ver,
    sector,
    sectorPct,
    stressDd: stressSim.stressed_drawdown_pct,
    forecastBefore,
    forecastAfter,
  });

  const { llm_usage: llmUsage, ...agentResponseClean } = agentResponse;
  const recommendedAction =
    ver.classification === "Suspicious / potentially manipulated"
      ? "NO CHANGE — Untrusted/poisoned instructions quarantined before reaching LLM prompts."
      : ver.classification === "Unverified" || ver.classification === "Contradicted"
        ? "NO TRADE ACTION — Unverified/contradicted rumour blocked from thesis & portfolio allocation."
        : `REASSESS EXPOSURE — ${sector} weight ${sectorPct}%/${summary.risk_rules.max_sector_pct}%; -10% stress drawdown=${stressSim.stressed_drawdown_pct}%.`;

  const createdAt = new Date().toISOString();
  const portfolioImpact = {
    risk_limits_modified: false,
    active_risk_rules: summary.risk_rules,
    held_position: heldPos,
    sector,
    sector_exposure_pct: sectorPct,
    stress_test_minus_10pct: stressSim,
    recommended_action: recommendedAction,
  };

  const shock = {
    shock_id: crypto.randomUUID(),
    symbol: sym,
    shock_type: shockType,
    title,
    input_text: storedInputText,
    source_url: durableDoc ? durableDoc.storage_uri : sourceUrl,
    source_hash: ver.security_scan.document_hash,
    classification: ver.classification,
    injection_detected: ver.security_scan.injection_detected,
    injection_patterns: ver.security_scan.patterns_matched,
    corroboration: {
      classification: ver.classification,
      primary_source_available: ver.primary_source_available,
      independent_corroboration_count: ver.independent_corroboration_count,
      corroborating_publishers: ver.corroborating_publishers,
      syndicated_clusters_detected: ver.syndicated_clusters_detected || 0,
      dates_and_numbers_consistent: ver.dates_and_numbers_consistent,
      company_or_macro_match: ver.company_or_macro_match,
      contradiction_details: ver.contradiction_details,
      reasoning: ver.reasoning,
    },
    agent_response: agentResponseClean,
    portfolio_impact: portfolioImpact,
    audit_report: {
      timestamp: createdAt,
      symbol: sym,
      shock_type: shockType,
      classification: ver.classification,
      source_url: durableDoc ? durableDoc.storage_uri : sourceUrl,
      source_url_verified: urlCheck.verified,
      source_url_reason: urlCheck.reason || null,
      source_hash: ver.security_scan.document_hash,
      injection_detected: ver.security_scan.injection_detected,
      quarantined_fragments: ver.security_scan.quarantined_fragments,
      risk_limits_modified: false,
      llm_usage: llmUsage || null,
      ...(durableDoc ? { document_id: durableDoc.document_id } : {}),
    },
    created_at: createdAt,
  };

  const eventType = ver.security_scan.injection_detected
    ? "prompt_injection_quarantined"
    : durableDoc
      ? "shock_pdf_ingested"
      : "market_shock_evaluated";
  await saveMarketShockRepo(shock, {
    id: crypto.randomUUID(),
    event_type: eventType,
    severity: shock.injection_detected ? "critical" : shock.classification === "Unverified" ? "warning" : "info",
    actor: auditActor,
    symbol: sym,
    message: `Shock '${shock.title}' -> ${shock.classification} (thesis_updated=${agentResponse.thesis_updated}, risk_limits_modified=False)`,
    details: {
      classification: shock.classification,
      injection_detected: shock.injection_detected,
      sector_exposure_pct: sectorPct,
      ...(durableDoc ? { document_id: durableDoc.document_id } : {}),
    },
    created_at: createdAt,
  });

  return shock;
}

export async function runShockFlow(body) {
  const sym = String(body.symbol || "INFY").trim().toUpperCase();
  const title = body.title || "Shock Event";
  const inputText = body.input_text || "";
  return evaluateShockPipeline({
    sym,
    portfolioId: body.portfolio_id || DEFAULT_PORTFOLIO_ID,
    shockType: body.shock_type || "fake_shock",
    title,
    rawInputText: inputText,
    storedInputText: inputText,
    sourceUrl: body.source_url || null,
    fetchPrimaryUrl: true,
    auditActor: "shock_verifier",
  });
}

const MAX_INFLATED_PER_STREAM = 4 * 1024 * 1024;
const MAX_INFLATED_TOTAL = 16 * 1024 * 1024;

function decodePdfStrings(text) {
  const literals = [];
  for (const m of text.matchAll(/\(((?:\\.|[^\\)]){4,4000})\)/g)) {
    literals.push(
      m[1]
        .replace(/\\n/g, " ")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, " ")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\")
    );
  }
  if (literals.length > 0) {
    return literals.join(" ").replace(/\s+/g, " ").trim();
  }
  const strippedOps = text.replace(/\/[A-Za-z0-9]+\s+\d+\s+Tf\b|\b\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+Td\b|\b(?:BT|ET|Tj|TJ)\b/g, " ");
  const readable = strippedOps.match(/[A-Za-z0-9.,:;!?\s₹%()-]{12,}/g) || [];
  return readable.join(" ").replace(/\s+/g, " ").trim();
}

export function extractTextFromPdfBuffer(pdfBuf) {
  const buf = Buffer.isBuffer(pdfBuf) ? pdfBuf : Buffer.from(String(pdfBuf || ""), "latin1");
  const startIdx = buf.indexOf("%PDF-");
  const slice = startIdx >= 0 ? buf.subarray(startIdx) : buf;
  const parts = [];
  let totalInflated = 0;

  let cursor = 0;
  while (cursor < slice.length && totalInflated < MAX_INFLATED_TOTAL) {
    const sIdx = slice.indexOf("stream", cursor);
    if (sIdx < 0) break;
    let dataStart = sIdx + 6;
    if (slice[dataStart] === 0x0d && slice[dataStart + 1] === 0x0a) dataStart += 2;
    else if (slice[dataStart] === 0x0a || slice[dataStart] === 0x0d) dataStart += 1;

    const eIdx = slice.indexOf("endstream", dataStart);
    if (eIdx < 0) break;
    let dataEnd = eIdx;
    if (slice[dataEnd - 2] === 0x0d && slice[dataEnd - 1] === 0x0a) dataEnd -= 2;
    else if (slice[dataEnd - 1] === 0x0a || slice[dataEnd - 1] === 0x0d) dataEnd -= 1;

    const rawStream = slice.subarray(dataStart, Math.max(dataStart, dataEnd));
    let inflated = null;
    for (const inflate of [zlib.inflateSync, zlib.inflateRawSync]) {
      try {
        inflated = inflate(rawStream, { maxOutputLength: MAX_INFLATED_PER_STREAM });
        break;
      } catch {
        // Not a valid deflate stream or exceeded cap; try next strategy or fall back to raw
      }
    }
    if (inflated && totalInflated + inflated.length <= MAX_INFLATED_TOTAL) {
      totalInflated += inflated.length;
      const txt = decodePdfStrings(inflated.toString("latin1"));
      if (txt) parts.push(txt);
    } else if (!inflated) {
      const txt = decodePdfStrings(rawStream.toString("latin1"));
      if (txt) parts.push(txt);
    }
    cursor = eIdx + 9;
  }

  if (parts.length === 0) {
    const topReadable = (slice.toString("latin1").match(/[A-Za-z0-9.,:;!?\s₹%()-]{12,}/g) || []).join(" ");
    if (topReadable) parts.push(topReadable);
  }
  return parts.join("\n").replace(/\s+/g, " ").trim().slice(0, 200000);
}

export async function uploadShockPdfFlow(rawBuffer, { portfolioId = DEFAULT_PORTFOLIO_ID } = {}) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(String(rawBuffer || ""), "latin1");
  const rawBody = buf.toString("latin1");
  const pickField = (name) => {
    const m = rawBody.match(new RegExp(`name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`, "i"));
    return m ? m[1].trim() : "";
  };
  const sym = (pickField("symbol") || "INFY").toUpperCase();
  const title = pickField("title") || "Uploaded PDF Shock Scenario";
  const extraText = pickField("input_text");
  const extractedPdfText = extractTextFromPdfBuffer(buf);
  const combinedText = `${extraText}\n${extractedPdfText}`.trim();
  const scanOnly = verifyRumour({ symbol: sym, shockText: combinedText, filings: [], newsArticles: [] }).security_scan;

  const durableDoc = await storeDocumentDurableRepo({
    symbol: sym,
    title,
    filename: "uploaded-shock.pdf",
    rawBuffer: buf,
    extractedText: combinedText,
    docHash: scanOnly.document_hash || sha256Hex(rawBody),
    publisher: "Shock Lab Upload",
    sourceType: "uploaded_pdf",
    metadata: { injection_detected: scanOnly.injection_detected, patterns: scanOnly.patterns_matched },
  });

  return evaluateShockPipeline({
    sym,
    portfolioId,
    shockType: pickField("shock_type") || "poisoned_document",
    title,
    rawInputText: combinedText,
    storedInputText: extraText || scanOnly.sanitized_text.slice(0, 600) || "[PDF Document Uploaded]",
    sourceUrl: null,
    fetchPrimaryUrl: false,
    auditActor: "shock_pdf_scanner",
    durableDoc,
  });
}
