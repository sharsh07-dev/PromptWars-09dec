import crypto from "node:crypto";
import pg from "pg";
import { runMigrations } from "../../../migrations/run.mjs";
import { logWarn } from "../logger.mjs";

const { Pool } = pg;

export const DEFAULT_PORTFOLIO_ID = "00000000-0000-4000-8000-000000000001";
export const DEFAULT_RISK_RULES = {
  max_single_stock_pct: 10,
  max_sector_pct: 25,
  max_exposure_pct: 90,
  min_cash_reserve_pct: 10,
  drawdown_review_threshold_pct: 10,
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
  const isBrowser = Boolean(
    req?.headers?.["sec-fetch-site"] || String(req?.headers?.["user-agent"] || "").includes("Mozilla")
  );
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

let activePool = null;
let customPool = null;
let schemaPromise = null;
let schemaPoolRef = null;

export function hasCustomPool() {
  return Boolean(customPool);
}

export function isDatabaseConfigured() {
  return Boolean(customPool || getDatabaseUrl());
}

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
    logWarn("db_health_check_failed", err);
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
    await client.query("ROLLBACK").catch((rbErr) => logWarn("db_rollback_failed", rbErr));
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

export async function upsertCompany(
  client,
  { symbol, exchange = "NSE", series = "EQ", name = null, sector = null, industry = null, resolvedVia = "NSE_MCP" }
) {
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

export async function upsertSource(client, { sourceType, publisher, domain }) {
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

export function safeDomain(urlStr) {
  try {
    return new URL(String(urlStr || "")).hostname.toLowerCase() || "nseindia.com";
  } catch {
    return "nseindia.com";
  }
}
