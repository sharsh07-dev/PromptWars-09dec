import { logWarn } from "../logger.mjs";
import { ensureSchema, getPool, hasCustomPool, HttpPayloadError, isDatabaseConfigured } from "./db.mjs";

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
  if (isDatabaseConfigured() && !hasCustomPool()) {
    try {
      const pool = getPool();
      await ensureSchema(pool);
      if (ipPrefix) {
        await pool.query(`DELETE FROM api_rate_limits WHERE bucket_key LIKE $1`, [`${ipPrefix}%`]);
      } else {
        await pool.query(`DELETE FROM api_rate_limits`);
      }
    } catch (err) {
      logWarn("rate_limiter_reset_failed", err);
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

  if (isWrite && isDatabaseConfigured() && !hasCustomPool()) {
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
    } catch (err) {
      logWarn("rate_limiter_db_fail_open", err, { key });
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
