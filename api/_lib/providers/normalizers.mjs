import zlib from "node:zlib";
import { sha256Hex, stripHtmlTags } from "./http.mjs";

export { stripHtmlTags as stripTags };

export function parseNseTimestamp(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || s === "-" || s === "null") return null;
  const isoTry = new Date(s);
  if (!Number.isNaN(isoTry.getTime()) && (s.includes("T") || s.includes("Z") || s.includes("+"))) {
    return isoTry.toISOString();
  }
  // Common NSE format: DD-Mon-YYYY HH:MM:SS (IST +05:30)
  const m = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const months = {
      jan: 0,
      feb: 1,
      mar: 2,
      apr: 3,
      may: 4,
      jun: 5,
      jul: 6,
      aug: 7,
      sep: 8,
      oct: 9,
      nov: 10,
      dec: 11,
    };
    const mon = months[m[2].toLowerCase()];
    if (mon !== undefined) {
      const yr = Number(m[3]);
      const dy = Number(m[1]);
      const hh = Number(m[4] || 15);
      const mm = Number(m[5] || 30);
      const ss = Number(m[6] || 0);
      const utcMs = Date.UTC(yr, mon, dy, hh, mm, ss) - 5.5 * 3600 * 1000;
      return new Date(utcMs).toISOString();
    }
  }
  return Number.isNaN(isoTry.getTime()) ? null : isoTry.toISOString();
}

export function evaluateFreshness(eventTs, providerUpdatedAt, fetchedIso) {
  const refIso = eventTs || providerUpdatedAt;
  if (!refIso) {
    return {
      delay_seconds: null,
      data_status: "delayed",
      freshness_label: "Near real-time (~1–3m delayed)",
    };
  }
  const delaySec = Math.max(0, Math.round((new Date(fetchedIso).getTime() - new Date(refIso).getTime()) / 1000));
  if (delaySec <= 300) {
    return { delay_seconds: delaySec, data_status: "available", freshness_label: "Near real-time feed" };
  }
  return {
    delay_seconds: delaySec,
    data_status: "delayed",
    freshness_label: "Market closed or delayed exchange snapshot",
  };
}

export function normalizeIndexSnapshotDto(idx, parentPayload, fetchedAt) {
  const eventTs = parseNseTimestamp(idx.timeVal || parentPayload?.nseTimestamp || parentPayload?.updatedAt);
  const provTs = parseNseTimestamp(parentPayload?.updatedAt);
  const fresh = evaluateFreshness(eventTs, provTs, fetchedAt);
  return {
    index_name: idx.indexName || "UNKNOWN",
    group: "broad",
    last: idx.last ?? null,
    previous_close: idx.previousClose ?? null,
    change: idx.change ?? null,
    percent_change: idx.percChange ?? null,
    open_price: idx.open ?? null,
    high_price: idx.high ?? null,
    low_price: idx.low ?? null,
    year_high: idx.yearHigh ?? null,
    year_low: idx.yearLow ?? null,
    event_timestamp: eventTs,
    fetched_at: fetchedAt,
    provider: "NSE_MCP",
    delay_seconds: fresh.delay_seconds,
    data_status: fresh.data_status,
  };
}

export function normalizeMoverDto(r) {
  return {
    symbol: String(r.symbol || ""),
    series: r.series || null,
    ltp: Number(r.ltp || 0),
    prev_price: r.prev_price !== undefined ? Number(r.prev_price) : null,
    percent_change: Number(r.perChange || 0),
    open_price: r.open_price !== undefined ? Number(r.open_price) : null,
    high_price: r.high_price !== undefined ? Number(r.high_price) : null,
    low_price: r.low_price !== undefined ? Number(r.low_price) : null,
    trade_quantity: r.trade_quantity ? String(r.trade_quantity) : null,
    turnover: r.turnover ? String(r.turnover) : null,
  };
}

export function normalizeQuoteDto({ sym, stock = null, payload = null, fetchedAt, errorMessage = null }) {
  if (!stock) {
    return {
      symbol: sym,
      exchange: "NSE",
      series: null,
      last_price: null,
      open_price: null,
      high_price: null,
      low_price: null,
      previous_close: null,
      change: null,
      percent_change: null,
      volume: null,
      week_52_high: null,
      week_52_low: null,
      per_change_30d: null,
      currency: "INR",
      event_timestamp: null,
      fetched_at: fetchedAt,
      provider: "NSE_MCP",
      delay_seconds: null,
      data_status: "unavailable",
      freshness_label: errorMessage && errorMessage.includes("No quote") ? "Symbol quote unavailable from NSE MCP" : "NSE MCP feed unreachable",
      error_message: errorMessage || `No quote returned for '${sym}'.`,
    };
  }
  const provUpdated = parseNseTimestamp(payload?.updatedAt);
  const eventTs = parseNseTimestamp(stock.latestTimestamp) || provUpdated;
  const fresh = evaluateFreshness(eventTs, provUpdated, fetchedAt);
  return {
    symbol: String(stock.symbol || sym).toUpperCase(),
    exchange: "NSE",
    series: stock.series || null,
    last_price: stock.lastTradedPrice ?? null,
    open_price: stock.openPrice ?? null,
    high_price: stock.highPrice ?? null,
    low_price: stock.lowPrice ?? null,
    previous_close: stock.preClosePrice ?? null,
    change: stock.change ?? null,
    percent_change: stock.perChange ?? null,
    volume: stock.volume ?? null,
    week_52_high: stock.fiftyTwoWeekHigh ?? null,
    week_52_low: stock.fiftyTwoWeekLow ?? null,
    per_change_30d: stock.perChange30d ?? null,
    currency: "INR",
    event_timestamp: eventTs,
    fetched_at: fetchedAt,
    provider: "NSE_MCP",
    delay_seconds: fresh.delay_seconds,
    data_status: fresh.data_status,
    freshness_label: fresh.freshness_label,
    error_message: null,
  };
}

export function normalizeCandleDto(r) {
  if (!r || !r.date || r.close == null || !Number.isFinite(Number(r.close))) return null;
  const close = Number(r.close);
  return {
    trade_date: String(r.date),
    open: Number.isFinite(Number(r.open)) ? Number(r.open) : close,
    high: Number.isFinite(Number(r.high)) ? Number(r.high) : close,
    low: Number.isFinite(Number(r.low)) ? Number(r.low) : close,
    close,
    prev_close: r.prevClose != null && Number.isFinite(Number(r.prevClose)) ? Number(r.prevClose) : null,
    volume: Number.isFinite(Number(r.volume)) ? Number(r.volume) : 0,
  };
}

export function parseRssItems(xml, limit = 15) {
  const items = [];
  const itemMatches = String(xml || "").match(/<item\b[\s\S]*?<\/item>/gi) || [];
  for (const block of itemMatches.slice(0, limit)) {
    const pick = (tag) => {
      const m = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
      return m ? stripHtmlTags(m[1]) : "";
    };
    const srcMatch = block.match(/<source\b[^>]*url="([^"]+)"[^>]*>([\s\S]*?)<\/source>/i);
    items.push({
      title: pick("title"),
      link: pick("link"),
      description: pick("description"),
      pubDate: pick("pubDate"),
      publisher: srcMatch ? stripHtmlTags(srcMatch[2]) : "",
      sourceUrl: srcMatch ? srcMatch[1] : "",
    });
  }
  return items;
}

export function normalizeNewsItemDto(x, feedName, defaultPub, retrievedAt) {
  const pub = x.publisher || defaultPub;
  let cleanTitle = x.title;
  if (pub && cleanTitle.endsWith(` - ${pub}`)) {
    cleanTitle = cleanTitle.slice(0, -` - ${pub}`.length).trim();
  }
  const dt = x.pubDate ? new Date(x.pubDate) : null;
  const pubIso = dt && !Number.isNaN(dt.getTime()) ? dt.toISOString() : null;
  const snip = x.description && x.description.length > cleanTitle.length ? x.description.slice(0, 500) : cleanTitle;
  let domain = "news.google.com";
  try {
    domain = new URL(x.sourceUrl || x.link).hostname.toLowerCase();
  } catch {
    domain = "unknown";
  }
  return {
    title: cleanTitle,
    url: x.link,
    publisher: pub,
    domain,
    source_feed: feedName,
    published_at: pubIso,
    retrieved_at: retrievedAt,
    snippet: snip,
    document_hash: sha256Hex(`${x.link}|${cleanTitle}`),
  };
}

const MAX_INFLATED_PER_STREAM = 4 * 1024 * 1024;
const MAX_INFLATED_TOTAL = 16 * 1024 * 1024;

function decodePdfStrings(text) {
  const literals = [];
  for (const m of text.matchAll(/\(((?:\\.|[^\\)]){4,4000})\)/g)) {
    literals.push(
      m[1]
        .replace(/\\n/g, " ")
        .replace(/\\r/g, " ")
        .replace(/\\t/g, " ")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\")
    );
  }
  if (literals.length > 0) {
    return literals.join(" ").replace(/\s+/g, " ").trim();
  }
  const strippedOps = text.replace(/\/[A-Za-z0-9]+\s+\d+\s+Tf\b|\b\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+Td\b|\b(?:BT|ET|Tj|TJ)\b/g, " ");
  const readable = strippedOps.match(/[A-Za-z0-9.,:;!?\s₹%()-]{12,}/g) || [];
  return readable.join(" ").replace(/\s+/g, " ").trim();
}

export function extractTextFromPdfBuffer(pdfBuf) {
  const buf = Buffer.isBuffer(pdfBuf) ? pdfBuf : Buffer.from(String(pdfBuf || ""), "latin1");
  const startIdx = buf.indexOf("%PDF-");
  const slice = startIdx >= 0 ? buf.subarray(startIdx) : buf;
  const parts = [];
  let totalInflated = 0;

  let cursor = 0;
  while (cursor < slice.length && totalInflated < MAX_INFLATED_TOTAL) {
    const sIdx = slice.indexOf("stream", cursor);
    if (sIdx < 0) break;
    let dataStart = sIdx + 6;
    if (slice[dataStart] === 0x0d && slice[dataStart + 1] === 0x0a) dataStart += 2;
    else if (slice[dataStart] === 0x0a || slice[dataStart] === 0x0d) dataStart += 1;

    const eIdx = slice.indexOf("endstream", dataStart);
    if (eIdx < 0) break;
    let dataEnd = eIdx;
    if (slice[dataEnd - 2] === 0x0d && slice[dataEnd - 1] === 0x0a) dataEnd -= 2;
    else if (slice[dataEnd - 1] === 0x0a || slice[dataEnd - 1] === 0x0d) dataEnd -= 1;

    const rawStream = slice.subarray(dataStart, Math.max(dataStart, dataEnd));
    let inflated = null;
    for (const inflate of [zlib.inflateSync, zlib.inflateRawSync]) {
      try {
        inflated = inflate(rawStream, { maxOutputLength: MAX_INFLATED_PER_STREAM });
        break;
      } catch {
        // Not a valid deflate stream or exceeded cap; try next strategy
      }
    }
    if (inflated && totalInflated + inflated.length <= MAX_INFLATED_TOTAL) {
      totalInflated += inflated.length;
      const txt = decodePdfStrings(inflated.toString("latin1"));
      if (txt) parts.push(txt);
    } else if (!inflated) {
      const txt = decodePdfStrings(rawStream.toString("latin1"));
      if (txt) parts.push(txt);
    }
    cursor = eIdx + 9;
  }

  if (parts.length === 0) {
    const topReadable = (slice.toString("latin1").match(/[A-Za-z0-9.,:;!?\s₹%()-]{12,}/g) || []).join(" ");
    if (topReadable) parts.push(topReadable);
  }
  return parts.join("\n").replace(/\s+/g, " ").trim().slice(0, 200000);
}

export function normalizeFilingDto({
  symbol,
  publisher,
  sourceType,
  title,
  documentUrl,
  publishedAt,
  retrievedAt,
  extractionStatus,
  excerpt,
  hashSeed = null,
}) {
  return {
    symbol,
    publisher,
    source_type: sourceType,
    title,
    document_url: documentUrl,
    document_hash: sha256Hex(hashSeed || `${documentUrl}|${title}`),
    published_at: publishedAt,
    retrieved_at: retrievedAt,
    page_count: 1,
    extraction_status: extractionStatus,
    chunk_count: 1,
    excerpt,
  };
}
