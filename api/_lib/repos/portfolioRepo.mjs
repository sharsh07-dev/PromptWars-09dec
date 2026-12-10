import crypto from "node:crypto";
import { DEFAULT_PORTFOLIO_ID, DEFAULT_RISK_RULES, isValidUuid, upsertCompany, withTransaction } from "./db.mjs";

function hydrateTransactionRow(r) {
  return {
    id: r.id,
    symbol: r.symbol,
    sector: r.sector,
    side: r.side,
    requested_allocation_pct: r.requested_allocation_pct,
    quantity: r.quantity,
    execution_price: r.execution_price,
    order_value: r.order_value,
    status: r.status,
    rejection_reason: r.rejection_reason,
    risk_checks: r.risk_checks_json || [],
    created_at: new Date(r.created_at).toISOString(),
  };
}

function hydratePositionRow(r) {
  return {
    id: r.id,
    symbol: r.symbol,
    sector: r.sector,
    quantity: r.quantity,
    avg_cost: r.avg_cost,
    last_price: r.last_price,
  };
}

async function ensurePortfolioRow(client, { lock = false, portfolioId = DEFAULT_PORTFOLIO_ID } = {}) {
  const pid = isValidUuid(portfolioId) ? portfolioId : DEFAULT_PORTFOLIO_ID;
  const lockClause = lock ? "FOR UPDATE" : "";
  let res = await client.query(`SELECT * FROM portfolios WHERE id = $1 ${lockClause}`, [pid]);
  if (res.rows.length > 0) return res.rows[0];
  const label = pid === DEFAULT_PORTFOLIO_ID ? "ARTHIQ Paper Portfolio" : "ARTHIQ Session Paper Portfolio";
  await client.query(
    `INSERT INTO portfolios (id, name, initial_capital, cash_balance, peak_equity, benchmark, risk_rules_json)
     VALUES ($1, $2, 100000, 100000, 100000, 'NIFTY 50', $3::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [pid, label, JSON.stringify(DEFAULT_RISK_RULES)]
  );
  res = await client.query(`SELECT * FROM portfolios WHERE id = $1 ${lockClause}`, [pid]);
  return res.rows[0];
}

async function loadPortfolioBundle(client, { lock = false, portfolioId = DEFAULT_PORTFOLIO_ID } = {}) {
  const p = await ensurePortfolioRow(client, { lock, portfolioId });
  const posSql = lock
    ? `SELECT * FROM portfolio_positions WHERE portfolio_id = $1 ORDER BY symbol ASC FOR UPDATE`
    : `SELECT * FROM portfolio_positions WHERE portfolio_id = $1 ORDER BY symbol ASC`;
  const posRes = await client.query(posSql, [p.id]);
  const txRes = await client.query(
    `SELECT * FROM paper_transactions WHERE portfolio_id = $1 ORDER BY created_at DESC LIMIT 30`,
    [p.id]
  );
  const rules = { ...DEFAULT_RISK_RULES, ...(p.risk_rules_json || {}) };
  return {
    portfolio: {
      portfolio_id: p.id,
      name: p.name,
      initial_capital: Number(p.initial_capital),
      cash_balance: Number(p.cash_balance),
      peak_equity: Number(p.peak_equity),
      benchmark: p.benchmark,
      benchmark_start_level: p.benchmark_start_level != null ? Number(p.benchmark_start_level) : null,
      risk_rules: rules,
      positions: posRes.rows.map(hydratePositionRow),
      transactions: txRes.rows.map(hydrateTransactionRow),
    },
  };
}

export async function getPortfolioStateRepo({ setBenchmarkIfMissing = null, portfolioId = DEFAULT_PORTFOLIO_ID } = {}) {
  return withTransaction(async (client) => {
    const bundle = await loadPortfolioBundle(client, { lock: false, portfolioId });
    if (!bundle.portfolio.benchmark_start_level && setBenchmarkIfMissing) {
      await client.query(`UPDATE portfolios SET benchmark_start_level = $2, updated_at = NOW() WHERE id = $1`, [
        bundle.portfolio.portfolio_id,
        setBenchmarkIfMissing,
      ]);
      bundle.portfolio.benchmark_start_level = Number(setBenchmarkIfMissing);
    }
    return bundle;
  });
}

export async function executePaperTradeRepo({
  idempotencyKey = null,
  runId = null,
  quoteCitation = null,
  portfolioId = DEFAULT_PORTFOLIO_ID,
  evaluateFn,
}) {
  return withTransaction(async (client) => {
    const pid = isValidUuid(portfolioId) ? portfolioId : DEFAULT_PORTFOLIO_ID;
    if (idempotencyKey) {
      const existing = await client.query(
        `SELECT * FROM paper_transactions WHERE portfolio_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [pid, idempotencyKey]
      );
      if (existing.rows.length > 0) {
        const tx = hydrateTransactionRow(existing.rows[0]);
        const bundle = await loadPortfolioBundle(client, { lock: false, portfolioId: pid });
        return {
          duplicate: true,
          validation: {
            approved: tx.status === "APPROVED",
            decision: tx.status,
            symbol: tx.symbol,
            side: tx.side,
            quantity: tx.quantity,
            execution_price: tx.execution_price,
            order_value: tx.order_value,
            checks: tx.risk_checks,
            rejection_reasons: tx.rejection_reason ? tx.rejection_reason.split("; ") : [],
          },
          quote_citation: existing.rows[0].quote_citation_json || quoteCitation,
          transaction_id: tx.id,
          bundle,
        };
      }
    }

    const bundle = await loadPortfolioBundle(client, { lock: true, portfolioId: pid });
    const evalRes = evaluateFn(bundle);
    const activePortfolioId = bundle.portfolio.portfolio_id;
    const txId = crypto.randomUUID();

    if (evalRes.approved) {
      await client.query(
        `UPDATE portfolios
         SET cash_balance = $2, peak_equity = GREATEST(peak_equity, $3), updated_at = NOW()
         WHERE id = $1`,
        [activePortfolioId, evalRes.nextCashBalance, evalRes.nextPeakEquity]
      );

      if (evalRes.positionOp === "upsert") {
        const companyId = await upsertCompany(client, {
          symbol: evalRes.symbol,
          sector: evalRes.sector,
        });
        await client.query(
          `INSERT INTO portfolio_positions (id, portfolio_id, company_id, symbol, sector, quantity, avg_cost, last_price)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (portfolio_id, symbol) DO UPDATE SET
             sector = EXCLUDED.sector,
             quantity = EXCLUDED.quantity,
             avg_cost = EXCLUDED.avg_cost,
             last_price = EXCLUDED.last_price,
             updated_at = NOW()`,
          [
            crypto.randomUUID(),
            activePortfolioId,
            companyId,
            evalRes.symbol,
            evalRes.sector,
            evalRes.nextQuantity,
            evalRes.nextAvgCost,
            evalRes.executionPrice,
          ]
        );
      } else if (evalRes.positionOp === "delete") {
        await client.query(`DELETE FROM portfolio_positions WHERE portfolio_id = $1 AND symbol = $2`, [
          activePortfolioId,
          evalRes.symbol,
        ]);
      }
    }

    const safeRunId = isValidUuid(runId) ? runId : null;
    await client.query(
      `INSERT INTO paper_transactions (
        id, portfolio_id, run_id, symbol, sector, side, requested_allocation_pct,
        quantity, execution_price, order_value, status, rejection_reason,
        risk_checks_json, quote_citation_json, idempotency_key
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15)`,
      [
        txId,
        activePortfolioId,
        safeRunId,
        evalRes.symbol,
        evalRes.sector,
        evalRes.side,
        evalRes.requestedAllocationPct,
        evalRes.quantity,
        Math.max(0.01, evalRes.executionPrice),
        evalRes.orderValue,
        evalRes.decision,
        evalRes.rejections.join("; ") || null,
        JSON.stringify(evalRes.checks || []),
        quoteCitation ? JSON.stringify(quoteCitation) : null,
        idempotencyKey || null,
      ]
    );

    const freshBundle = await loadPortfolioBundle(client, { lock: false, portfolioId: activePortfolioId });
    return {
      duplicate: false,
      validation: {
        approved: evalRes.approved,
        decision: evalRes.decision,
        symbol: evalRes.symbol,
        side: evalRes.side,
        quantity: evalRes.quantity,
        execution_price: evalRes.executionPrice,
        order_value: evalRes.orderValue,
        checks: evalRes.checks,
        rejection_reasons: evalRes.rejections,
      },
      quote_citation: quoteCitation,
      transaction_id: txId,
      bundle: freshBundle,
    };
  });
}

export async function resetPortfolioRepo(benchmarkLevel = null, portfolioId = DEFAULT_PORTFOLIO_ID) {
  return withTransaction(async (client) => {
    const p = await ensurePortfolioRow(client, { lock: true, portfolioId });
    await client.query(`DELETE FROM portfolio_positions WHERE portfolio_id = $1`, [p.id]);
    await client.query(`DELETE FROM paper_transactions WHERE portfolio_id = $1`, [p.id]);
    await client.query(
      `UPDATE portfolios
       SET cash_balance = initial_capital,
           peak_equity = initial_capital,
           benchmark_start_level = $2,
           risk_rules_json = $3::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [p.id, benchmarkLevel, JSON.stringify(DEFAULT_RISK_RULES)]
    );
    await client.query(
      `INSERT INTO audit_logs (id, event_type, severity, actor, symbol, message, details)
       VALUES ($1, 'portfolio_reset', 'info', 'paper_portfolio', NULL, 'Paper portfolio reset to initial ₹1,00,000 capital', $2::jsonb)`,
      [crypto.randomUUID(), JSON.stringify({ portfolio_id: p.id, benchmark_start_level: benchmarkLevel })]
    );
    return loadPortfolioBundle(client, { lock: false, portfolioId: p.id });
  });
}
