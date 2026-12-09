import crypto from "node:crypto";
import fs from "node:fs";

const STORE_FILE = "/tmp/signaldesk-store.json";
const RATE_LIMIT_READ_PER_MIN = 180;
const RATE_LIMIT_WRITE_PER_MIN = 45;
const MAX_RATE_BUCKETS = 10000;
const MAX_JSON_BODY_BYTES = 1024 * 1024;
const rateBuckets = new Map();

export class HttpPayloadError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function defaultStore() {
  return {
    runs: {},
    debates: {},
    forecasts: [],
    shocks: [],
    auditLogs: [],
    portfolio: {
      portfolio_id: crypto.randomUUID(),
      name: "SignalDesk Paper Portfolio",
      initial_capital: 100000,
      cash_balance: 100000,
      peak_equity: 100000,
      benchmark: "NIFTY 50",
      benchmark_start_level: null,
      risk_rules: {
        starting_capital: 100000,
        max_single_stock_pct: 10,
        max_sector_pct: 25,
        min_cash_reserve_pct: 10,
        max_portfolio_exposure_pct: 90,
        drawdown_review_threshold_pct: 10,
      },
      positions: [],
      transactions: [],
    },
  };
}

let memoryStore = null;

export function loadStore() {
  if (memoryStore) return memoryStore;
  try {
    if (fs.existsSync(STORE_FILE)) {
      memoryStore = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
      return memoryStore;
    }
  } catch (err) {
    console.warn("SignalDesk store load failed; resetting store:", err?.message || err);
  }
  memoryStore = defaultStore();
  return memoryStore;
}

export function saveStore(store) {
  memoryStore = store;
  try {
    fs.writeFileSync(STORE_FILE, JSON.stringify(store), "utf8");
  } catch (err) {
    console.warn("SignalDesk store persistence skipped:", err?.message || err);
  }
}

export async function readJsonBody(req) {
  if (req.body && typeof req.body === "object") return req.body;
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) throw new HttpPayloadError(413, "Request JSON payload exceeds 1 MB limit.");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpPayloadError(400, "Malformed JSON request body.");
  }
}

export function resetRateLimiter() {
  rateBuckets.clear();
}

export function checkRateLimit(req) {
  const fwd = String(req.headers?.["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || req.socket?.remoteAddress || "unknown";
  const method = String(req.method || "GET").toUpperCase();
  const isWrite = method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE";
  const limit = isWrite ? RATE_LIMIT_WRITE_PER_MIN : RATE_LIMIT_READ_PER_MIN;
  const bucketKey = `${ip}:${isWrite ? "w" : "r"}`;
  const now = Date.now();
  if (!rateBuckets.has(bucketKey) && rateBuckets.size >= MAX_RATE_BUCKETS) {
    for (const [k, arr] of rateBuckets.entries()) {
      if (arr.length === 0 || now - arr[arr.length - 1] >= 60_000) rateBuckets.delete(k);
    }
    while (rateBuckets.size >= MAX_RATE_BUCKETS) {
      const oldestKey = rateBuckets.keys().next().value;
      rateBuckets.delete(oldestKey);
    }
  }
  const prev = (rateBuckets.get(bucketKey) || []).filter((t) => now - t < 60_000);
  if (prev.length >= limit) {
    rateBuckets.set(bucketKey, prev);
    return { allowed: false, limit };
  }
  prev.push(now);
  rateBuckets.set(bucketKey, prev);
  return { allowed: true, limit };
}

export function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(data));
}
