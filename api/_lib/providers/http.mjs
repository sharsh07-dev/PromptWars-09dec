import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";

export const ALLOWED_DOMAINS = [
  "nsearchives.nseindia.com",
  "nsearchives.nseindia.in",
  "www.nseindia.com",
  "www.bseindia.com",
  "www.rbi.org.in",
  "rbi.org.in",
  "www.sebi.gov.in",
  "sebi.gov.in",
  "www.sec.gov",
  "data.sec.gov",
];

export function sha256Hex(str) {
  return crypto.createHash("sha256").update(str || "", "utf8").digest("hex");
}

export function withTimeout(ms = 9000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(id) };
}

export async function fetchWithTimeout(url, options = {}, timeoutMs = 9000) {
  const t = withTimeout(timeoutMs);
  try {
    return await fetch(url, { ...options, signal: t.signal });
  } finally {
    t.clear();
  }
}

export function parseMcpResponseBody(rawBody, toolName) {
  const trimmed = String(rawBody || "").trim();
  if (!trimmed) throw new Error(`Empty HTTP body from ${toolName}`);
  let jsonText = trimmed;
  if (trimmed.startsWith("event:") || trimmed.includes("\ndata:")) {
    const dataLines = trimmed
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean);
    if (!dataLines.length) throw new Error(`Malformed SSE stream from ${toolName}`);
    jsonText = dataLines[dataLines.length - 1];
  }
  let body;
  try {
    body = JSON.parse(jsonText);
  } catch {
    throw new Error(`Non-JSON response from ${toolName}: ${trimmed.slice(0, 80)}`);
  }
  if (body.error) throw new Error(JSON.stringify(body.error));
  const res = body.result || {};
  if (res.isError) throw new Error(res.content?.[0]?.text || `MCP tool error in ${toolName}`);
  const payloadText = res.content?.[0]?.text;
  if (!payloadText) throw new Error(`Empty MCP response from ${toolName}`);
  try {
    return JSON.parse(payloadText);
  } catch {
    throw new Error(`Invalid JSON tool payload from ${toolName}`);
  }
}

export async function callMcpTool(serverUrl, toolName, args, { retries = 2, timeoutMs = 9000 } = {}) {
  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const resp = await fetchWithTimeout(
        serverUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: toolName, arguments: args },
          }),
        },
        timeoutMs
      );
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const rawText = await resp.text();
      return parseMcpResponseBody(rawText, toolName);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error(`${toolName} failed`);
}

export function isBlockedIpLiteral(rawIp) {
  const host = String(rawIp || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (
    host === "127.0.0.1" ||
    host.startsWith("127.") ||
    host === "0.0.0.0" ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host.startsWith("169.254.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  ) {
    return true;
  }
  const cleanV6 = host.startsWith("::ffff:") ? host.slice(7) : host;
  if (cleanV6 !== host && isBlockedIpLiteral(cleanV6)) return true;
  return (
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  );
}

export function validateExternalUrl(url) {
  try {
    const u = new URL(String(url || "").trim());
    if (!["http:", "https:"].includes(u.protocol)) {
      return { allowed: false, reason: `Blocked scheme '${u.protocol}'.`, domain: null };
    }
    if (u.username || u.password) {
      return { allowed: false, reason: "Blocked embedded credentials in URL.", domain: null };
    }
    const rawHost = u.hostname.toLowerCase();
    const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
    if (isBlockedIpLiteral(host)) {
      return { allowed: false, reason: `Blocked local/private host '${host}'.`, domain: host };
    }
    const ok = ALLOWED_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
    if (!ok) {
      return { allowed: false, reason: `Domain '${host}' is not in allowlisted source domains.`, domain: host };
    }
    return { allowed: true, reason: "Valid external URL.", domain: host };
  } catch {
    return { allowed: false, reason: "Malformed URL.", domain: null };
  }
}

export async function validateExternalUrlWithDns(url, lookupFn = null) {
  const base = validateExternalUrl(url);
  if (!base.allowed) return base;
  if (net.isIP(base.domain)) return base;
  const resolver = lookupFn || ((host) => dns.lookup(host, { all: true }));
  try {
    const records = await resolver(base.domain);
    const list = Array.isArray(records) ? records : [records];
    for (const rec of list) {
      if (rec?.address && isBlockedIpLiteral(rec.address)) {
        return {
          allowed: false,
          reason: `Blocked DNS resolution to private/local address '${rec.address}'.`,
          domain: base.domain,
        };
      }
    }
  } catch {
    // Allow DNS resolver offline unavailability to be handled by fetch layer or mocks
  }
  return base;
}

export function stripHtmlTags(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export async function fetchAndVerifyPrimaryUrl(url, { lookupFn = null, timeoutMs = 7500 } = {}) {
  let curUrl = url;
  const t = withTimeout(timeoutMs);
  try {
    let resp = null;
    for (let hop = 0; hop < 4; hop++) {
      const check = lookupFn
        ? await validateExternalUrlWithDns(curUrl, lookupFn)
        : validateExternalUrl(curUrl);
      if (!check.allowed) {
        t.clear();
        return { verified: false, reason: check.reason, text: "" };
      }
      resp = await fetch(curUrl, {
        headers: { "User-Agent": "Mozilla/5.0" },
        redirect: "manual",
        signal: t.signal,
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        if (!loc) {
          t.clear();
          return { verified: false, reason: `Redirect HTTP ${resp.status} missing Location header.`, text: "" };
        }
        curUrl = new URL(loc, curUrl).toString();
        continue;
      }
      break;
    }
    t.clear();
    if (!resp || (resp.status >= 300 && resp.status < 400)) {
      return { verified: false, reason: "Exceeded maximum redirect hops.", text: "" };
    }
    if (resp.status !== 200) {
      return { verified: false, reason: `Primary source URL returned HTTP ${resp.status} (not found/unverified).`, text: "" };
    }
    const raw = (await resp.text()).slice(0, 120000);
    const cleaned = stripHtmlTags(raw.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ")).slice(0, 5000);
    if (cleaned.length < 40) {
      return { verified: false, reason: "Fetched primary URL contained insufficient verifiable text.", text: "" };
    }
    return { verified: true, reason: "Primary URL fetched and verified.", text: cleaned };
  } catch (err) {
    t.clear();
    return { verified: false, reason: `Failed to fetch primary URL (${err?.name || "Error"}).`, text: "" };
  }
}
