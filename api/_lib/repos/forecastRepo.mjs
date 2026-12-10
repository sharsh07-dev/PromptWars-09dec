import { isValidUuid, upsertCompany, withReadClient, withTransaction } from "./db.mjs";

export function hydrateForecastRow(r) {
  return {
    forecast_id: r.id,
    run_id: r.run_id,
    symbol: r.symbol,
    benchmark: r.benchmark,
    horizon_trading_days: r.horizon_trading_days,
    horizon_label: r.horizon_label,
    direction: r.direction,
    probability_outperform: r.probability_outperform,
    target_range: r.target_range_json,
    headline: r.headline,
    base_stock_close: r.base_stock_close,
    base_benchmark_close: r.base_benchmark_close,
    base_trade_date: r.base_trade_date ? new Date(r.base_trade_date).toISOString().slice(0, 10) : null,
    evaluation_date: r.evaluation_date ? new Date(r.evaluation_date).toISOString().slice(0, 10) : null,
    model_version: r.model_version,
    calibration_status: r.calibration_status,
    walkforward_metrics: r.walkforward_metrics_json,
    features: r.features_json || {},
    supporting_evidence: r.supporting_evidence || [],
    citations: r.citations_json || [],
    assumptions: r.assumptions || [],
    outcome_status: r.outcome_status,
    actual_stock_return_pct: r.actual_stock_return_pct,
    actual_benchmark_return_pct: r.actual_benchmark_return_pct,
    actual_excess_return_pct: r.actual_excess_return_pct,
    resolved_at: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
    created_at: new Date(r.created_at).toISOString(),
  };
}

export async function commitForecastRepo(fcRow, idempotencyKey = null) {
  return withTransaction(async (client) => {
    if (idempotencyKey) {
      const existing = await client.query(`SELECT * FROM forecasts WHERE idempotency_key = $1 LIMIT 1`, [
        idempotencyKey,
      ]);
      if (existing.rows.length > 0) return hydrateForecastRow(existing.rows[0]);
    }
    const companyId = await upsertCompany(client, { symbol: fcRow.symbol });
    const safeRunId = isValidUuid(fcRow.run_id) ? fcRow.run_id : null;
    await client.query(
      `INSERT INTO forecasts (
        id, run_id, company_id, symbol, direction, probability_outperform,
        benchmark, horizon_trading_days, horizon_label, headline,
        base_stock_close, base_benchmark_close, base_trade_date, evaluation_date,
        model_version, calibration_status, walkforward_metrics_json, features_json,
        target_range_json, supporting_evidence, citations_json, assumptions,
        outcome_status, idempotency_key, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10,
        $11, $12, $13, $14,
        $15, $16, $17::jsonb, $18::jsonb,
        $19::jsonb, $20::jsonb, $21::jsonb, $22::jsonb,
        'pending', $23, $24
      )`,
      [
        fcRow.forecast_id,
        safeRunId,
        companyId,
        fcRow.symbol,
        fcRow.direction,
        fcRow.probability_outperform,
        fcRow.benchmark || "NIFTY 50",
        fcRow.horizon_trading_days || 20,
        fcRow.horizon_label || "4 weeks (20 trading sessions)",
        fcRow.headline,
        fcRow.base_stock_close,
        fcRow.base_benchmark_close,
        fcRow.base_trade_date,
        fcRow.evaluation_date,
        fcRow.model_version,
        fcRow.calibration_status,
        JSON.stringify(fcRow.walkforward_metrics),
        JSON.stringify(fcRow.features || {}),
        JSON.stringify(fcRow.target_range),
        JSON.stringify(fcRow.supporting_evidence || []),
        JSON.stringify(fcRow.citations || []),
        JSON.stringify(fcRow.assumptions || []),
        idempotencyKey || null,
        fcRow.created_at,
      ]
    );
    return fcRow;
  });
}

export async function listForecastsRepo(limit = 100) {
  return withReadClient(async (client) => {
    const res = await client.query(`SELECT * FROM forecasts ORDER BY created_at DESC LIMIT $1`, [limit]);
    return res.rows.map(hydrateForecastRow);
  });
}

export async function evaluatePendingForecastsRepo(todayIso, resolveFn) {
  return withTransaction(async (client) => {
    const res = await client.query(
      `SELECT * FROM forecasts
       WHERE outcome_status = 'pending' AND evaluation_date <= $1
       ORDER BY evaluation_date ASC
       FOR UPDATE SKIP LOCKED`,
      [todayIso]
    );
    const resolvedIds = [];
    for (const row of res.rows) {
      const outcome = await resolveFn(hydrateForecastRow(row));
      if (!outcome) continue;
      await client.query(
        `UPDATE forecasts
         SET outcome_status = $2,
             actual_stock_return_pct = $3,
             actual_benchmark_return_pct = $4,
             actual_excess_return_pct = $5,
             resolved_at = $6
         WHERE id = $1`,
        [
          row.id,
          outcome.outcome_status,
          outcome.actual_stock_return_pct,
          outcome.actual_benchmark_return_pct,
          outcome.actual_excess_return_pct,
          outcome.resolved_at,
        ]
      );
      resolvedIds.push(row.id);
    }
    return { evaluated_count: resolvedIds.length, resolved_ids: resolvedIds };
  });
}

export async function getForecastPerformanceRepo() {
  return withReadClient(async (client) => {
    const res = await client.query(`SELECT * FROM forecasts`);
    const list = res.rows;
    const cal = list.filter((f) => f.walkforward_metrics_json);
    const resolved = list.filter((f) => f.outcome_status !== "pending");
    const scoredResolved = resolved.filter(
      (f) =>
        f.probability_outperform != null &&
        (f.outcome_status === "outperformed" || f.outcome_status === "underperformed")
    );
    const avgBrier = cal.length
      ? Number((cal.reduce((a, f) => a + Number(f.walkforward_metrics_json.brier_score || 0), 0) / cal.length).toFixed(4))
      : null;
    const avgHit = cal.length
      ? Number((cal.reduce((a, f) => a + Number(f.walkforward_metrics_json.hit_rate || 0), 0) / cal.length).toFixed(4))
      : null;

    let liveBrier = null;
    let liveHit = null;
    if (scoredResolved.length > 0) {
      let brierSum = 0;
      let hitCount = 0;
      for (const f of scoredResolved) {
        const y = f.outcome_status === "outperformed" ? 1 : 0;
        const p = Number(f.probability_outperform);
        brierSum += (p - y) ** 2;
        if ((p >= 0.5 ? 1 : 0) === y) hitCount++;
      }
      liveBrier = Number((brierSum / scoredResolved.length).toFixed(4));
      liveHit = Number((hitCount / scoredResolved.length).toFixed(4));
    }

    return {
      total_forecasts: list.length,
      pending_forecasts: list.filter((f) => f.outcome_status === "pending").length,
      resolved_forecasts: resolved.length,
      live_brier_score: liveBrier,
      live_hit_rate: liveHit,
      avg_walkforward_brier_score: avgBrier,
      avg_walkforward_hit_rate: avgHit,
      checked_at: new Date().toISOString(),
    };
  });
}
