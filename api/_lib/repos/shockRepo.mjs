import crypto from "node:crypto";
import { logWarn } from "../logger.mjs";
import { upsertCompany, withReadClient, withTransaction } from "./db.mjs";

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
      try {
        const blobResp = await fetch(`https://blob.vercel-storage.com/${encodeURIComponent(safeName)}`, {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`,
            "Content-Type": "application/pdf",
          },
          body: rawBuffer,
          signal: AbortSignal.timeout(8000),
        });
        if (blobResp.ok) {
          const blobJson = await blobResp.json();
          if (blobJson?.url) storageUri = blobJson.url;
        } else {
          logWarn("blob_upload_non_ok", `HTTP ${blobResp.status}`, { docId });
        }
      } catch (err) {
        logWarn("blob_upload_failed_fallback_pg", err, { docId });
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
