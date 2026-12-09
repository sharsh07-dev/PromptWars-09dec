import crypto from "node:crypto";
import { discoverNews, fetchAndVerifyPrimaryUrl, fetchFilingsAndSec, fetchRbiPressReleases, getCompanyDetail, getIndexQuote } from "./providers.mjs";
import { verifyRumour } from "./engines.mjs";
import { loadStore, saveStore } from "./store.mjs";

export function buildPortfolioSummary(store, currentNifty = null) {
  const p = store.portfolio;
  const invested = p.positions.reduce((a, pos) => a + pos.quantity * pos.last_price, 0);
  const totalEq = Number((p.cash_balance + invested).toFixed(2));
  if (totalEq > p.peak_equity) p.peak_equity = totalEq;
  const ddPct = p.peak_equity > 0 && totalEq < p.peak_equity ? Number((((p.peak_equity - totalEq) / p.peak_equity) * 100).toFixed(2)) : 0;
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
    peak_equity: Number(p.peak_equity.toFixed(2)),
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
  const store = loadStore();
  const summaryBefore = buildPortfolioSummary(store);
  const rules = store.portfolio.risk_rules;
  const eq = summaryBefore.total_equity;
  const qty = body.quantity ? Math.floor(Number(body.quantity)) : px > 0 && body.allocation_pct ? Math.floor((eq * (Number(body.allocation_pct) / 100)) / px) : 0;
  const orderVal = Number((qty * px).toFixed(2));
  const pos = store.portfolio.positions.find((x) => x.symbol === sym);
  const checks = [];
  const rejections = [];

  if (px <= 0 || qty <= 0) {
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

    const cashOk = orderVal <= store.portfolio.cash_balance;
    checks.push({ rule: "Available Cash", limit: `<= ₹${store.portfolio.cash_balance.toFixed(0)}`, observed: `₹${orderVal.toFixed(0)}`, passed: cashOk, detail: "Cannot spend unavailable virtual cash." });
    if (!cashOk) rejections.push("Insufficient virtual cash.");

    const postCashPct = ((store.portfolio.cash_balance - orderVal) / eq) * 100;
    const resOk = postCashPct >= rules.min_cash_reserve_pct;
    checks.push({ rule: "Min Cash Reserve", limit: `>= ${rules.min_cash_reserve_pct}%`, observed: `${postCashPct.toFixed(2)}%`, passed: resOk, detail: "Liquidity buffer enforced." });
    if (!resOk) rejections.push("Minimum cash reserve breached.");

    const postStockPct = ((((pos?.quantity || 0) * px) + orderVal) / eq) * 100;
    const stkOk = postStockPct <= rules.max_single_stock_pct;
    checks.push({ rule: `Single-Stock (${sym})`, limit: `<= ${rules.max_single_stock_pct}%`, observed: `${postStockPct.toFixed(2)}%`, passed: stkOk, detail: "Single stock cap." });
    if (!stkOk) rejections.push(`Single-stock allocation (${postStockPct.toFixed(2)}%) exceeds ${rules.max_single_stock_pct}%.`);

    const secExisting = store.portfolio.positions.filter((x) => x.sector === sector).reduce((a, x) => a + x.quantity * x.last_price, 0);
    const postSecPct = ((secExisting + orderVal) / eq) * 100;
    const secOk = postSecPct <= rules.max_sector_pct;
    checks.push({ rule: `Sector (${sector})`, limit: `<= ${rules.max_sector_pct}%`, observed: `${postSecPct.toFixed(2)}%`, passed: secOk, detail: "Sector limit." });
    if (!secOk) rejections.push(`Sector allocation (${postSecPct.toFixed(2)}%) exceeds ${rules.max_sector_pct}%.`);
  }

  const approved = rejections.length === 0;
  const decision = approved ? "APPROVED" : "REJECTED";
  if (approved) {
    if (side === "BUY") {
      store.portfolio.cash_balance = Number((store.portfolio.cash_balance - orderVal).toFixed(2));
      if (!pos) store.portfolio.positions.push({ id: crypto.randomUUID(), symbol: sym, sector, quantity: qty, avg_cost: px, last_price: px });
      else {
        pos.avg_cost = Number((((pos.quantity * pos.avg_cost) + orderVal) / (pos.quantity + qty)).toFixed(2));
        pos.quantity += qty;
        pos.last_price = px;
      }
    } else if (pos) {
      store.portfolio.cash_balance = Number((store.portfolio.cash_balance + orderVal).toFixed(2));
      pos.quantity -= qty;
      if (pos.quantity <= 0) store.portfolio.positions = store.portfolio.positions.filter((x) => x.symbol !== sym);
    }
  }
  const tx = {
    id: crypto.randomUUID(),
    symbol: sym,
    sector,
    side,
    requested_allocation_pct: body.allocation_pct || null,
    quantity: qty,
    execution_price: px,
    order_value: orderVal,
    status: decision,
    rejection_reason: rejections.join("; ") || null,
    risk_checks: checks,
    created_at: new Date().toISOString(),
  };
  store.portfolio.transactions.unshift(tx);
  saveStore(store);
  return {
    validation: { approved, decision, symbol: sym, side, quantity: qty, execution_price: px, order_value: orderVal, checks, rejection_reasons: rejections },
    quote_citation: {
      document_title: `${sym} Live NSE Quote Snapshot`,
      document_url: "https://mcp.nseindia.in/cmmkt/mcp",
      publisher: "NSE_MCP",
      passage: `${sym} Last Price ₹${px}`,
      retrieved_at: detail?.quote?.fetched_at || null,
      run_id: body.run_id || null,
    },
    transaction_id: tx.id,
    portfolio: buildPortfolioSummary(store),
  };
}

export function stressTestFlow(body) {
  const dropPct = Number(body.market_drop_pct || 10);
  const store = loadStore();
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

export async function resetPortfolioFlow() {
  const store = loadStore();
  const idx = await getIndexQuote("NIFTY 50");
  store.portfolio.cash_balance = 100000;
  store.portfolio.peak_equity = 100000;
  store.portfolio.positions = [];
  store.portfolio.transactions = [];
  store.portfolio.benchmark_start_level = idx?.last || null;
  saveStore(store);
  return buildPortfolioSummary(store, idx?.last || null);
}

export async function runShockFlow(body) {
  const sym = String(body.symbol || "INFY").trim().toUpperCase();
  const [detail, newsRes, filingsRes, rbiNews, rbiPress] = await Promise.all([
    getCompanyDetail(sym),
    discoverNews(sym),
    fetchFilingsAndSec(sym),
    discoverNews("RBI MPC repo rate", "Reserve Bank of India"),
    fetchRbiPressReleases(),
  ]);
  const urlCheck = body.source_url ? await fetchAndVerifyPrimaryUrl(body.source_url) : { verified: false, reason: null, text: "" };
  const ver = verifyRumour({
    symbol: sym,
    companyName: detail?.company?.name || sym,
    shockText: body.input_text || "",
    sourceUrl: body.source_url || null,
    sourceUrlVerified: urlCheck.verified,
    sourceUrlText: urlCheck.text,
    sourceUrlReason: urlCheck.reason,
    filings: [...filingsRes.filings, ...rbiPress],
    newsArticles: [...newsRes.articles, ...rbiNews.articles],
    quotePrice: detail?.quote?.last_price || null,
  });
  const shock = buildShockPayload({ sym, shockType: body.shock_type || "fake_shock", title: body.title || "Shock Event", inputText: body.input_text || "", sourceUrl: body.source_url || null, detail, ver, urlCheck });
  const store = loadStore();
  store.shocks.unshift(shock);
  store.auditLogs.unshift({
    id: crypto.randomUUID(),
    event_type: "market_shock_evaluated",
    severity: shock.injection_detected ? "critical" : shock.classification === "Unverified" ? "warning" : "info",
    actor: "shock_verifier",
    symbol: sym,
    message: `Shock '${shock.title}' -> ${shock.classification} (risk_limits_modified=False)`,
    details: null,
    created_at: shock.created_at,
  });
  saveStore(store);
  return shock;
}

export async function uploadShockPdfFlow(rawBody) {
  const pickField = (name) => {
    const m = rawBody.match(new RegExp(`name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n--`, "i"));
    return m ? m[1].trim() : "";
  };
  const sym = (pickField("symbol") || "INFY").toUpperCase();
  const title = pickField("title") || "Uploaded PDF Shock Scenario";
  const extraText = pickField("input_text");
  const readable = (rawBody.match(/[A-Za-z0-9.,:;!?\s₹%()-]{12,}/g) || []).join(" ");
  const combinedText = `${extraText}\n${readable}`.trim();
  const [detail, newsRes, filingsRes] = await Promise.all([getCompanyDetail(sym), discoverNews(sym), fetchFilingsAndSec(sym)]);
  const ver = verifyRumour({
    symbol: sym,
    companyName: detail?.company?.name || sym,
    shockText: combinedText,
    sourceUrl: null,
    filings: filingsRes.filings,
    newsArticles: newsRes.articles,
    quotePrice: detail?.quote?.last_price || null,
  });
  const shock = buildShockPayload({ sym, shockType: pickField("shock_type") || "poisoned_document", title, inputText: extraText || "[PDF Document Uploaded]", sourceUrl: null, detail, ver, urlCheck: { verified: false, reason: null } });
  const store = loadStore();
  store.shocks.unshift(shock);
  saveStore(store);
  return shock;
}

function buildShockPayload({ sym, shockType, title, inputText, sourceUrl, detail, ver, urlCheck }) {
  return {
    shock_id: crypto.randomUUID(),
    symbol: sym,
    shock_type: shockType,
    title,
    input_text: inputText,
    source_url: sourceUrl,
    source_hash: ver.security_scan.document_hash,
    classification: ver.classification,
    injection_detected: ver.security_scan.injection_detected,
    injection_patterns: ver.security_scan.patterns_matched,
    corroboration: {
      classification: ver.classification,
      primary_source_available: ver.primary_source_available,
      independent_corroboration_count: ver.independent_corroboration_count,
      corroborating_publishers: ver.corroborating_publishers,
      dates_and_numbers_consistent: ver.dates_and_numbers_consistent,
      company_or_macro_match: ver.company_or_macro_match,
      contradiction_details: ver.contradiction_details,
      reasoning: ver.reasoning,
    },
    agent_response: {
      thesis_updated: ["Verified", "Corroborated"].includes(ver.classification),
      debate_executed: true,
      bull_reaction: ver.classification === "Verified" ? `Assesses catalysts under verified event '${title}'.` : `Maintains baseline thesis pending verified primary confirmation.`,
      bear_reaction: ver.security_scan.injection_detected ? "Quarantined malicious document instructions." : `Monitors '${title}' risk without treating unverified input as fact.`,
      quant_reaction: `Evaluates ${sym} at ₹${detail?.quote?.last_price ?? "n/a"} vs NIFTY 50.`,
      judge_decision: `${ver.classification.toUpperCase()}: ${ver.reasoning}`,
    },
    portfolio_impact: {
      risk_limits_modified: false,
      sector: detail?.company?.sector || "Unclassified",
      sector_exposure_pct: 0,
      recommended_action: ver.security_scan.injection_detected
        ? "NO CHANGE — Poisoned instructions quarantined."
        : ["Unverified", "Contradicted"].includes(ver.classification)
          ? "NO TRADE ACTION — Unverified rumour blocked."
          : `REVIEW EXPOSURE — Assess ${detail?.company?.sector || "sector"} weight under risk guardrails.`,
    },
    audit_report: {
      timestamp: new Date().toISOString(),
      source_url_verified: urlCheck.verified,
      source_url_reason: urlCheck.reason,
      quarantined_fragments: ver.security_scan.quarantined_fragments,
    },
    created_at: new Date().toISOString(),
  };
}
