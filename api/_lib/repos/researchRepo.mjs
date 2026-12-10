import crypto from "node:crypto";
import { isValidUuid, upsertCompany, upsertSource, safeDomain, withReadClient, withTransaction } from "./db.mjs";
import { hydrateForecastRow } from "./forecastRepo.mjs";

function hydrateEvidenceRow(e) {
  return {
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
  };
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
    evidence: evidenceRows.map(hydrateEvidenceRow),
    beginner_summary: row.explanation_json,
  };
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
  const clRes = await client.query(`SELECT * FROM research_claims WHERE run_id = $1 ORDER BY created_at ASC`, [runId]);
  return hydrateResearchRunRow(row, evRes.rows, clRes.rows);
}

export async function saveResearchRunRepo(runObj, idempotencyKey = null) {
  return withTransaction(async (client) => {
    if (idempotencyKey) {
      const existing = await client.query(`SELECT * FROM research_runs WHERE idempotency_key = $1 LIMIT 1`, [
        idempotencyKey,
      ]);
      if (existing.rows.length > 0) return hydrateRunById(client, existing.rows[0].id);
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
    return evRes.rows.map(hydrateEvidenceRow);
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

    const agRes = await client.query(`SELECT * FROM agent_arguments WHERE run_id = $1 ORDER BY created_at ASC`, [
      runId.trim(),
    ]);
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
    const fcRes = await client.query(`SELECT * FROM forecasts WHERE run_id = $1 ORDER BY created_at DESC LIMIT 1`, [
      runId.trim(),
    ]);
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
