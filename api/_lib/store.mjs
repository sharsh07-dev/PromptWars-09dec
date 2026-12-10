import crypto from "node:crypto";
import pg from "pg";
import { runMigrations } from "../../migrations/run.mjs";

const { Pool } = pg;

export const DEFAULT_PORTFOLIO_ID = "00000000-0000-4000-8000-000000000001";
export const DEFAULT_RISK_RULES = {
  max_single_stock_pct: 20,
  max_sector_pct: 35,
  max_exposure_pct: 90,
  min_cash_reserve_pct: 10,
  drawdown_review_threshold_pct: 15,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class HttpPayloadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function isValidUuid(val) {
  return typeof val === "string" && UUID_RE.test(val.trim());
}

export function sessionToPortfolioId(sessionKey) {
  if (!sessionKey || !String(sessionKey).trim()) return DEFAULT_PORTFOLIO_ID;
  const trimmed = String(sessionKey).trim();
  if (isValidUuid(trimmed)) return trimmed.toLowerCase();
  const h = crypto.createHash("sha256").update(`signaldesk-portfolio:${trimmed}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function resolvePortfolioContext(req, res = null) {
  const hdrSession = req?.headers?.["x-signaldesk-session"];
  if (hdrSession) {
    const clean = String(hdrSession).trim().slice(0, 128);
    return { portfolioId: sessionToPortfolioId(clean), sessionId: clean };
  }
  const cookieHeader = String(req?.headers?.cookie || "");
  const m = cookieHeader.match(/(?:^|;\s*)sd_session=([^;\s]+)/);
  if (m && m[1]) {
    const clean = decodeURIComponent(m[1]).trim().slice(0, 128);
    return { portfolioId: sessionToPortfolioId(clean), sessionId: clean };
  }
  const isBrowser = Boolean(req?.headers?.["sec-fetch-site"] || String(req?.headers?.["user-agent"] || "").includes("Mozilla"));
  if (isBrowser && res?.setHeader) {
    const newSession = crypto.randomUUID();
    const isHttps = String(req?.headers?.["x-forwarded-proto"] || "") === "https";
    const secureAttr = isHttps ? "; Secure" : "";
    res.setHeader("Set-Cookie", `sd_session=${newSession}; Path=/; HttpOnly; SameSite=Lax${secureAttr}`);
    return { portfolioId: sessionToPortfolioId(newSession), sessionId: newSession };
  }
  return { portfolioId: DEFAULT_PORTFOLIO_ID, sessionId: null };
}

export function getDatabaseUrl() {
  const raw = (process.env.DATABASE_URL || process.env.POSTGRES_URL || "").trim();
  if (!raw) return "";
  return raw.replace("postgresql+asyncpg://", "postgresql://").replace("postgresql+psycopg://", "postgresql://");
}

export function isDatabaseConfigured() {
  return Boolean(customPool || getDatabaseUrl());
}

let activePool = null;
let customPool = null;
let schemaPromise = null;
let schemaPoolRef = null;

export function setPoolForTesting(pool) {
  customPool = pool || null;
  schemaPromise = null;
  schemaPoolRef = null;
}

export async function closeDbPool() {
  schemaPromise = null;
  schemaPoolRef = null;
  if (activePool) {
    const p = activePool;
    activePool = null;
    await p.end();
  }
}

export function getPool() {
  if (customPool) return customPool;
  const connStr = getDatabaseUrl();
  if (!connStr) {
    throw new HttpPayloadError(
      503,
      "Durable PostgreSQL database is unconfigured. Set DATABASE_URL or POSTGRES_URL."
    );
  }
  if (!activePool) {
    const useSsl =
      connStr.includes("sslmode=require") ||
      connStr.includes("neon.tech") ||
      connStr.includes("supabase") ||
      connStr.includes("vercel-storage");
    activePool = new Pool({
      connectionString: connStr,
      max: Number(process.env.PG_POOL_MAX || 5),
      idleTimeoutMillis: 20000,
      connectionTimeoutMillis: 8000,
      ...(useSsl ? { ssl: { rejectUnauthorized: false } } : {}),
    });
  }
  return activePool;
}

export async function ensureSchema(pool = null) {
  const targetPool = pool || getPool();
  if (schemaPromise && schemaPoolRef === targetPool) {
    return schemaPromise;
  }
  schemaPoolRef = targetPool;
  schemaPromise = runMigrations({ pool: targetPool }).catch((err) => {
    schemaPromise = null;
    schemaPoolRef = null;
    throw err;
  });
  return schemaPromise;
}

export async function checkDatabaseHealth() {
  if (!isDatabaseConfigured()) {
    return { connected: false, status: "unconfigured" };
  }
  try {
    const pool = getPool();
    await ensureSchema(pool);
    await pool.query("SELECT 1");
    return { connected: true, status: "connected" };
  } catch (err) {
    return { connected: false, status: "error", error: String(err?.message || err) };
  }
}

export async function withTransaction(fn) {
  const pool = getPool();
  await ensureSchema(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function withReadClient(fn) {
  const pool = getPool();
  await ensureSchema(pool);
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

// ---------- Company, Research Runs, Evidence & Debates ----------

async function upsertCompany(client, { symbol, exchange = "NSE", series = "EQ", name = null, sector = null, industry = null, resolvedVia = "NSE_MCP" }) {
  const sym = String(symbol || "").trim().toUpperCase();
  const res = await client.query(
    `INSERT INTO companies (id, symbol, exchange, series, name, sector, industry, resolved_via)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (symbol) DO UPDATE SET
       series = COALESCE(EXCLUDED.series, companies.series),
       name = COALESCE(EXCLUDED.name, companies.name),
       sector = COALESCE(EXCLUDED.sector, companies.sector),
       industry = COALESCE(EXCLUDED.industry, companies.industry),
       updated_at = NOW()
     RETURNING id`,
    [crypto.randomUUID(), sym, exchange, series, name, sector, industry, resolvedVia]
  );
  return res.rows[0].id;
}

async function upsertSource(client, { sourceType, publisher, domain }) {
  const tier =
    publisher.includes("NSE") || publisher.includes("SEC") || publisher.includes("RBI")
      ? "primary"
      : "verified_secondary";
  const res = await client.query(
    `INSERT INTO sources (id, source_type, publisher, domain, reliability_tier)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (source_type, publisher, domain) DO UPDATE SET
       reliability_tier = EXCLUDED.reliability_tier
     RETURNING id`,
    [crypto.randomUUID(), sourceType.slice(0, 48), publisher.slice(0, 128), domain.slice(0, 255), tier]
  );
  return res.rows[0].id;
}

function safeDomain(urlStr) {
  try {
    return new URL(String(urlStr || "")).hostname.toLowerCase() || "nseindia.com";
  } catch {
    return "nseindia.com";
  }
}

function hydrateResearchRunRow(row, evidenceRows = [], claimRows = []) {
  return {
    run_id: row.id,
    symbol: row.symbol,
    phase: row.phase,
    status: row.status,
    debate_status: row.debate_status || "not_run",
    created_at: new Date(row.created_at).toISOString(),
    completed_at: row.completed_at ? new Date(row.completed_at).toISOString() : null,
    market_summary: row.market_summary_json,
    fundamentals: row.fundamentals_json,
    filings_summary: row.filings_summary_json,
    news_sentiment: row.news_sentiment_json,
    derived_metrics: row.derived_metrics_json || [],
    validation_summary: row.validation_summary_json,
    claims: claimRows.map((c) => ({
      id: c.id,
      claim_text: c.claim_text,
      claim_type: c.claim_type,
      evidence_ids: c.evidence_ids || [],
      citations: c.inputs_json?.citations || [],
      formula: c.formula,
      inputs_json: c.inputs_json?.math || null,
      computed_value: c.computed_value,
      units: c.units,
      reporting_period: c.reporting_period,
      verification_status: c.verification_status,
      validation_notes: c.validation_notes,
    })),
    evidence: evidenceRows.map((e) => ({
      id: e.id,
      evidence_code: e.evidence_code,
      source_type: e.source_type,
      publisher: e.publisher,
      document_title: e.document_title,
      document_url: e.document_url,
      document_hash: e.document_hash,
      reporting_period: e.reporting_period,
      published_at: e.published_at ? new Date(e.published_at).toISOString() : null,
      retrieved_at: new Date(e.retrieved_at).toISOString(),
      page_number: e.page_number,
      section: e.section,
      exact_excerpt: e.exact_excerpt,
      structured_data: e.structured_data || {},
    })),
    beginner_summary: row.explanation_json,
  };
}

export async function saveResearchRunRepo(runObj, idempotencyKey = null) {
  return withTransaction(async (client) => {
    if (idempotencyKey) {
      const existing = await client.query(`SELECT * FROM research_runs WHERE idempotency_key = $1 LIMIT 1`, [
        idempotencyKey,
      ]);
      if (existing.rows.length > 0) {
        const eid = existing.rows[0].id;
        return hydrateRunById(client, eid);
      }
    }

    const companyId = await upsertCompany(client, {
      symbol: runObj.symbol,
      name: runObj.fundamentals?.company_name || runObj.symbol,
      sector: runObj.fundamentals?.sector || null,
      industry: runObj.fundamentals?.industry || null,
    });

    await client.query(
      `INSERT INTO research_runs (
        id, company_id, symbol, phase, status,
        market_summary_json, fundamentals_json, filings_summary_json, news_sentiment_json,
        derived_metrics_json, validation_summary_json, explanation_json,
        debate_status, provenance_json, idempotency_key, created_at, completed_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb,
        $10::jsonb, $11::jsonb, $12::jsonb,
        $13, $14::jsonb, $15, $16, $17
      )`,
      [
        runObj.run_id,
        companyId,
        runObj.symbol,
        runObj.phase || "live",
        runObj.status || "completed",
        JSON.stringify(runObj.market_summary),
        JSON.stringify(runObj.fundamentals),
        JSON.stringify(runObj.filings_summary),
        JSON.stringify(runObj.news_sentiment),
        JSON.stringify(runObj.derived_metrics || []),
        JSON.stringify(runObj.validation_summary),
        JSON.stringify(runObj.beginner_summary),
        runObj.debate_status || "not_run",
        JSON.stringify({ provider: "NSE_MCP", evidence_count: (runObj.evidence || []).length }),
        idempotencyKey || null,
        runObj.created_at,
        runObj.completed_at,
      ]
    );

    const docCache = new Map();
    for (const ev of runObj.evidence || []) {
      const docKey = `${ev.document_url}|${ev.document_hash}`;
      let docId = docCache.get(docKey);
      if (!docId) {
        docId = crypto.randomUUID();
        const sourceId = await upsertSource(client, {
          sourceType: ev.source_type || "market_data",
          publisher: ev.publisher || "NSE",
          domain: safeDomain(ev.document_url),
        });
        const rawText = String(ev.exact_excerpt || "");
        await client.query(
          `INSERT INTO documents (
            id, company_id, source_id, run_id, symbol, source_type, publisher,
            title, document_url, document_hash, reporting_period, published_at,
            retrieved_at, raw_text, storage_uri, byte_size, metadata_json, status
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7,
            $8, $9, $10, $11, $12,
            $13, $14, $15, $16, $17::jsonb, 'ingested'
          )`,
          [
            docId,
            companyId,
            sourceId,
            runObj.run_id,
            runObj.symbol,
            ev.source_type || "market_data",
            (ev.publisher || "NSE").slice(0, 128),
            String(ev.document_title || runObj.symbol).slice(0, 512),
            String(ev.document_url || "https://mcp.nseindia.in"),
            String(ev.document_hash || "").slice(0, 64),
            ev.reporting_period || null,
            ev.published_at || null,
            ev.retrieved_at || runObj.created_at,
            rawText,
            `pg://documents/${docId}`,
            Buffer.byteLength(rawText, "utf8"),
            JSON.stringify({ section: ev.section }),
          ]
        );
        docCache.set(docKey, docId);
      }

      await client.query(
        `INSERT INTO evidence_chunks (
          id, document_id, run_id, symbol, evidence_code, chunk_index,
          page_number, section, exact_excerpt, structured_data, verification_status
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, 'verified_source')`,
        [
          ev.id || crypto.randomUUID(),
          docId,
          runObj.run_id,
          runObj.symbol,
          ev.evidence_code,
          Number(String(ev.evidence_code || "0").replace(/\D/g, "") || 0),
          ev.page_number ?? 1,
          ev.section || null,
          ev.exact_excerpt || "",
          JSON.stringify(ev.structured_data || {}),
        ]
      );
    }

    for (const c of runObj.claims || []) {
      await client.query(
        `INSERT INTO research_claims (
          id, run_id, symbol, claim_text, claim_type, evidence_ids,
          formula, inputs_json, computed_value, units, reporting_period,
          verification_status, validation_notes
        ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11, $12, $13)`,
        [
          c.id || crypto.randomUUID(),
          runObj.run_id,
          runObj.symbol,
          c.claim_text,
          c.claim_type,
          JSON.stringify(c.evidence_ids || []),
          c.formula || null,
          JSON.stringify({ math: c.inputs_json || null, citations: c.citations || [] }),
          c.computed_value ?? null,
          c.units || null,
          c.reporting_period || null,
          c.verification_status || "VERIFIED",
          c.validation_notes || null,
        ]
      );
    }

    return runObj;
  });
}

async function hydrateRunById(client, runId) {
  const rRes = await client.query(`SELECT * FROM research_runs WHERE id = $1`, [runId]);
  if (rRes.rows.length === 0) return null;
  const row = rRes.rows[0];
  const evRes = await client.query(
    `SELECT e.id, e.evidence_code, d.source_type, d.publisher, d.title AS document_title,
            d.document_url, d.document_hash, d.reporting_period, d.published_at, d.retrieved_at,
            e.page_number, e.section, e.exact_excerpt, e.structured_data
     FROM evidence_chunks e
     JOIN documents d ON d.id = e.document_id
     WHERE e.run_id = $1
     ORDER BY e.chunk_index ASC, e.evidence_code ASC`,
    [runId]
  );
  const clRes = await client.query(
    `SELECT * FROM research_claims WHERE run_id = $1 ORDER BY created_at ASC`,
    [runId]
  );
  return hydrateResearchRunRow(row, evRes.rows, clRes.rows);
}

export async function getResearchRunRepo(runId) {
  if (!isValidUuid(runId)) return null;
  return withReadClient((client) => hydrateRunById(client, runId.trim()));
}

export async function listResearchRunsRepo(limit = 50) {
  return withReadClient(async (client) => {
    const res = await client.query(
      `SELECT id AS run_id, symbol, phase, status, debate_status, created_at, completed_at, validation_summary_json AS validation_summary
       FROM research_runs
       ORDER BY created_at DESC
       LIMIT $1`,
      [limit]
    );
    return res.rows.map((r) => ({
      run_id: r.run_id,
      symbol: r.symbol,
      phase: r.phase,
      status: r.status,
      debate_status: r.debate_status || "not_run",
      created_at: new Date(r.created_at).toISOString(),
      completed_at: r.completed_at ? new Date(r.completed_at).toISOString() : null,
      validation_summary: r.validation_summary,
    }));
  });
}

export async function getEvidenceRepo(runId, query = "") {
  if (!isValidUuid(runId)) return null;
  return withReadClient(async (client) => {
    const chk = await client.query(`SELECT id FROM research_runs WHERE id = $1`, [runId.trim()]);
    if (chk.rows.length === 0) return null;
    const cleanQ = String(query || "").trim();
    const params = [runId.trim()];
    let sql = `SELECT e.id, e.evidence_code, d.source_type, d.publisher, d.title AS document_title,
                      d.document_url, d.document_hash, d.reporting_period, d.published_at, d.retrieved_at,
                      e.page_number, e.section, e.exact_excerpt, e.structured_data
               FROM evidence_chunks e
               JOIN documents d ON d.id = e.document_id
               WHERE e.run_id = $1`;
    if (cleanQ) {
      params.push(`%${cleanQ}%`);
      sql += ` AND (d.title ILIKE $2 OR e.exact_excerpt ILIKE $2 OR d.publisher ILIKE $2)`;
    }
    sql += ` ORDER BY e.chunk_index ASC, e.evidence_code ASC`;
    const evRes = await client.query(sql, params);
    return evRes.rows.map((e) => ({
      id: e.id,
      evidence_code: e.evidence_code,
      source_type: e.source_type,
      publisher: e.publisher,
      document_title: e.document_title,
      document_url: e.document_url,
      document_hash: e.document_hash,
      reporting_period: e.reporting_period,
      published_at: e.published_at ? new Date(e.published_at).toISOString() : null,
      retrieved_at: new Date(e.retrieved_at).toISOString(),
      page_number: e.page_number,
      section: e.section,
      exact_excerpt: e.exact_excerpt,
      structured_data: e.structured_data || {},
    }));
  });
}

export async function saveDebateRepo(runId, debateObj) {
  return withTransaction(async (client) => {
    const agents = [debateObj.bull, debateObj.bear, debateObj.quant];
    for (const ag of agents) {
      await client.query(
        `INSERT INTO agent_arguments (
          id, run_id, symbol, agent_name, role, summary,
          arguments_json, risks_acknowledged, unresolved_questions, assumptions,
          model_info, execution_ms
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10::jsonb, $11, $12)
        ON CONFLICT (run_id, agent_name) DO UPDATE SET
          role = EXCLUDED.role,
          summary = EXCLUDED.summary,
          arguments_json = EXCLUDED.arguments_json,
          risks_acknowledged = EXCLUDED.risks_acknowledged,
          unresolved_questions = EXCLUDED.unresolved_questions,
          assumptions = EXCLUDED.assumptions,
          model_info = EXCLUDED.model_info,
          execution_ms = EXCLUDED.execution_ms`,
        [
          crypto.randomUUID(),
          runId,
          debateObj.symbol,
          ag.agent,
          ag.role,
          ag.summary,
          JSON.stringify(ag.arguments || []),
          JSON.stringify(ag.risks_acknowledged || []),
          JSON.stringify(ag.unresolved_questions || []),
          JSON.stringify(ag.assumptions || []),
          ag.model_info || "evidence_grounded_v1",
          ag.execution_ms ?? null,
        ]
      );
    }
    await client.query(
      `UPDATE research_runs
       SET debate_status = 'completed',
           judge_decision_json = $2::jsonb
       WHERE id = $1`,
      [runId, JSON.stringify({ judge: debateObj.judge, gate_summary: debateObj.gate_summary })]
    );
    return debateObj;
  });
}

export async function getDebateRepo(runId) {
  if (!isValidUuid(runId)) return null;
  return withReadClient(async (client) => {
    const rRes = await client.query(
      `SELECT id, symbol, debate_status, judge_decision_json FROM research_runs WHERE id = $1`,
      [runId.trim()]
    );
    if (rRes.rows.length === 0) return null;
    const runRow = rRes.rows[0];
    if (runRow.debate_status !== "completed" || !runRow.judge_decision_json) return null;

    const agRes = await client.query(
      `SELECT * FROM agent_arguments WHERE run_id = $1 ORDER BY created_at ASC`,
      [runId.trim()]
    );
    const byName = new Map();
    for (const r of agRes.rows) {
      byName.set(r.agent_name, {
        agent: r.agent_name,
        role: r.role,
        summary: r.summary,
        arguments: r.arguments_json || [],
        risks_acknowledged: r.risks_acknowledged || [],
        unresolved_questions: r.unresolved_questions || [],
        assumptions: r.assumptions || [],
        model_info: r.model_info,
        execution_mode: r.model_info && r.model_info.includes(":") ? "llm" : "evidence_grounded_v1",
        execution_ms: r.execution_ms,
      });
    }
    const fcRes = await client.query(
      `SELECT * FROM forecasts WHERE run_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [runId.trim()]
    );
    return {
      run_id: runRow.id,
      symbol: runRow.symbol,
      debate_status: runRow.debate_status,
      bull: byName.get("bull_researcher") || null,
      bear: byName.get("bear_researcher") || null,
      quant: byName.get("quant_researcher") || null,
      judge: runRow.judge_decision_json.judge,
      gate_summary: runRow.judge_decision_json.gate_summary,
      forecast: fcRes.rows.length ? hydrateForecastRow(fcRes.rows[0]) : null,
    };
  });
}

// ---------- Forecasts ----------

function hydrateForecastRow(r) {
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
      (f) => f.probability_outperform != null && (f.outcome_status === "outperformed" || f.outcome_status === "underperformed")
    );
    const avgBrier = cal.length
      ? Number(
          (
            cal.reduce((a, f) => a + Number(f.walkforward_metrics_json.brier_score || 0), 0) / cal.length
          ).toFixed(4)
        )
      : null;
    const avgHit = cal.length
      ? Number(
          (
            cal.reduce((a, f) => a + Number(f.walkforward_metrics_json.hit_rate || 0), 0) / cal.length
          ).toFixed(4)
        )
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

// ---------- Paper Portfolio & Financial Integrity Transactions ----------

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
  const label = pid === DEFAULT_PORTFOLIO_ID ? "SignalDesk Paper Portfolio" : "SignalDesk Session Paper Portfolio";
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
        Math.max(0.01, evalRes.executionPrice), // Guard CHECK constraint when px unavailable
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
           updated_at = NOW()
       WHERE id = $1`,
      [p.id, benchmarkLevel]
    );
    await client.query(
      `INSERT INTO audit_logs (id, event_type, severity, actor, symbol, message, details)
       VALUES ($1, 'portfolio_reset', 'info', 'paper_portfolio', NULL, 'Paper portfolio reset to initial ₹1,00,000 capital', $2::jsonb)`,
      [crypto.randomUUID(), JSON.stringify({ portfolio_id: p.id, benchmark_start_level: benchmarkLevel })]
    );
    return loadPortfolioBundle(client, { lock: false, portfolioId: p.id });
  });
}

// ---------- Durable Documents, Market Shocks & Audit Logs ----------

export async function storeDocumentDurableRepo({
  symbol,
  title,
  filename = "uploaded.pdf",
  rawBuffer = null,
  extractedText = "",
  docHash,
  publisher = "User Upload",
  sourceType = "uploaded_document",
  metadata = {},
}) {
  return withTransaction(async (client) => {
    const docId = crypto.randomUUID();
    const byteSize = rawBuffer ? rawBuffer.length : Buffer.byteLength(extractedText, "utf8");
    let storageUri = `pg://documents/${docId}`;

    // Optional Vercel Blob durable object storage when token is configured
    if (process.env.BLOB_READ_WRITE_TOKEN && rawBuffer) {
      const safeName = `${docId}-${String(filename || "doc.pdf").replace(/[^a-zA-Z0-9._-]/g, "_")}`;
      const blobResp = await fetch(`https://blob.vercel-storage.com/${encodeURIComponent(safeName)}`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`,
          "Content-Type": "application/pdf",
        },
        body: rawBuffer,
        signal: AbortSignal.timeout(8000),
      }).catch(() => null);
      if (blobResp?.ok) {
        const blobJson = await blobResp.json().catch(() => null);
        if (blobJson?.url) storageUri = blobJson.url;
      }
    }

    const companyId = await upsertCompany(client, { symbol });
    await client.query(
      `INSERT INTO documents (
        id, company_id, symbol, source_type, publisher, title,
        document_url, document_hash, retrieved_at, raw_text,
        storage_uri, byte_size, metadata_json, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW(), $9, $10, $11, $12::jsonb, 'quarantined_or_indexed')`,
      [
        docId,
        companyId,
        String(symbol || "INFY").toUpperCase(),
        sourceType,
        publisher.slice(0, 128),
        String(title || filename).slice(0, 512),
        storageUri,
        docHash,
        extractedText.slice(0, 200000),
        storageUri,
        byteSize,
        JSON.stringify({ ...metadata, original_filename: filename }),
      ]
    );
    return { document_id: docId, storage_uri: storageUri, document_hash: docHash, byte_size: byteSize };
  });
}

function hydrateShockRow(r) {
  return {
    shock_id: r.id,
    symbol: r.symbol,
    shock_type: r.shock_type,
    title: r.title,
    input_text: r.input_text,
    source_url: r.source_url,
    source_hash: r.source_hash,
    classification: r.classification,
    injection_detected: Boolean(r.injection_detected),
    injection_patterns: r.injection_patterns_json || [],
    corroboration: r.corroboration_json || {},
    agent_response: r.agent_response_json || {},
    portfolio_impact: r.portfolio_impact_json || {},
    audit_report: r.audit_report_json || {},
    created_at: new Date(r.created_at).toISOString(),
  };
}

export async function saveMarketShockRepo(shockObj, auditEntry = null) {
  return withTransaction(async (client) => {
    await client.query(
      `INSERT INTO market_shocks (
        id, symbol, shock_type, title, input_text, source_url, source_hash,
        classification, injection_detected, injection_patterns_json,
        corroboration_json, agent_response_json, portfolio_impact_json,
        audit_report_json, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10::jsonb,
        $11::jsonb, $12::jsonb, $13::jsonb,
        $14::jsonb, $15
      )`,
      [
        shockObj.shock_id,
        shockObj.symbol,
        shockObj.shock_type,
        shockObj.title.slice(0, 512),
        shockObj.input_text,
        shockObj.source_url || null,
        shockObj.source_hash,
        shockObj.classification,
        Boolean(shockObj.injection_detected),
        JSON.stringify(shockObj.injection_patterns || []),
        JSON.stringify(shockObj.corroboration || {}),
        JSON.stringify(shockObj.agent_response || {}),
        JSON.stringify(shockObj.portfolio_impact || {}),
        JSON.stringify(shockObj.audit_report || {}),
        shockObj.created_at,
      ]
    );
    if (auditEntry) {
      await client.query(
        `INSERT INTO audit_logs (id, event_type, severity, actor, symbol, message, details, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
        [
          auditEntry.id || crypto.randomUUID(),
          auditEntry.event_type,
          auditEntry.severity || "info",
          auditEntry.actor || "shock_verifier",
          auditEntry.symbol || shockObj.symbol,
          auditEntry.message,
          auditEntry.details ? JSON.stringify(auditEntry.details) : null,
          auditEntry.created_at || shockObj.created_at,
        ]
      );
    }
    return shockObj;
  });
}

export async function listMarketShocksRepo(limit = 30) {
  return withReadClient(async (client) => {
    const res = await client.query(`SELECT * FROM market_shocks ORDER BY created_at DESC LIMIT $1`, [limit]);
    return res.rows.map(hydrateShockRow);
  });
}

export async function listAuditLogsRepo(limit = 50) {
  return withReadClient(async (client) => {
    const res = await client.query(`SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1`, [limit]);
    return res.rows.map((r) => ({
      id: r.id,
      event_type: r.event_type,
      severity: r.severity,
      actor: r.actor,
      symbol: r.symbol,
      message: r.message,
      details: r.details,
      created_at: new Date(r.created_at).toISOString(),
    }));
  });
}

// ---------- HTTP Body, Security Headers & Rate Limiting ----------

export async function readRawBuffer(req, maxBytes = 8 * 1024 * 1024) {
  if (Buffer.isBuffer(req.body)) {
    if (req.body.length > maxBytes) throw new HttpPayloadError(413, `Request payload exceeds ${maxBytes} bytes limit.`);
    return req.body;
  }
  if (typeof req.body === "string") {
    const buf = Buffer.from(req.body, "latin1");
    if (buf.length > maxBytes) throw new HttpPayloadError(413, `Request payload exceeds ${maxBytes} bytes limit.`);
    return buf;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new HttpPayloadError(413, `Request payload exceeds ${maxBytes} bytes limit.`);
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function readJsonBody(req, maxBytes = 1048576) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") {
    try {
      return req.body ? JSON.parse(req.body) : {};
    } catch {
      throw new HttpPayloadError(400, "Malformed JSON payload.");
    }
  }
  const raw = (await readRawBuffer(req, maxBytes)).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpPayloadError(400, "Malformed JSON payload.");
  }
}

const RATE_BUCKETS = new Map();
const RATE_WINDOW_MS = 60_000;
const READ_LIMIT = 180;
const WRITE_LIMIT = 45;
const MAX_BUCKETS = 10000;

export async function resetRateLimiter(ipPrefix = null) {
  if (!ipPrefix) {
    RATE_BUCKETS.clear();
  } else {
    for (const k of RATE_BUCKETS.keys()) {
      if (k.startsWith(ipPrefix)) RATE_BUCKETS.delete(k);
    }
  }
  if (isDatabaseConfigured() && !customPool) {
    try {
      const pool = getPool();
      await ensureSchema(pool);
      if (ipPrefix) {
        await pool.query(`DELETE FROM api_rate_limits WHERE bucket_key LIKE $1`, [`${ipPrefix}%`]);
      } else {
        await pool.query(`DELETE FROM api_rate_limits`);
      }
    } catch {
      // Ignore transient DB errors when resetting rate limiter in tests
    }
  }
}

export async function checkRateLimit(req) {
  const method = (req.method || "GET").toUpperCase();
  const isWrite = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
  const fwd = req.headers?.["x-forwarded-for"];
  const ip = (typeof fwd === "string" ? fwd.split(",")[0].trim() : req.socket?.remoteAddress) || "unknown";
  const key = `${ip}:${isWrite ? "w" : "r"}`.slice(0, 128);
  const limit = isWrite ? WRITE_LIMIT : READ_LIMIT;
  const now = Date.now();
  if (RATE_BUCKETS.size >= MAX_BUCKETS && !RATE_BUCKETS.has(key)) {
    for (const [k, hits] of RATE_BUCKETS.entries()) {
      if (!hits.length || now - hits[hits.length - 1] > RATE_WINDOW_MS) RATE_BUCKETS.delete(k);
    }
  }
  const bucket = (RATE_BUCKETS.get(key) || []).filter((ts) => now - ts <= RATE_WINDOW_MS);
  if (bucket.length >= limit) {
    RATE_BUCKETS.set(key, bucket);
    return { allowed: false, limit, remaining: 0 };
  }
  bucket.push(now);
  RATE_BUCKETS.set(key, bucket);

  // Enforce distributed sliding-window rate limits across serverless isolates on write traffic
  if (isWrite && isDatabaseConfigured() && !customPool) {
    try {
      const pool = getPool();
      await ensureSchema(pool);
      const res = await pool.query(
        `INSERT INTO api_rate_limits (bucket_key, hits, window_started_at)
         VALUES ($1, 1, NOW())
         ON CONFLICT (bucket_key) DO UPDATE SET
           hits = CASE
             WHEN api_rate_limits.window_started_at < NOW() - INTERVAL '60 seconds' THEN 1
             ELSE api_rate_limits.hits + 1
           END,
           window_started_at = CASE
             WHEN api_rate_limits.window_started_at < NOW() - INTERVAL '60 seconds' THEN NOW()
             ELSE api_rate_limits.window_started_at
           END
         RETURNING hits`,
        [key]
      );
      const dbHits = Number(res.rows[0]?.hits || 1);
      if (dbHits > limit) {
        return { allowed: false, limit, remaining: 0 };
      }
      return { allowed: true, limit, remaining: Math.max(0, limit - dbHits) };
    } catch {
      // Fail open to in-memory limiter if Postgres is unreachable so health/503 paths stay clear
    }
  }

  return { allowed: true, limit, remaining: Math.max(0, limit - bucket.length) };
}

export function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.end(JSON.stringify(payload));
}
