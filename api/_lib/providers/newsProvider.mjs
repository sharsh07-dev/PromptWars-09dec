import { fetchWithTimeout } from "./http.mjs";
import { normalizeNewsItemDto, parseRssItems } from "./normalizers.mjs";

const GOOGLE_NEWS_RSS = "https://news.google.com/rss/search";
const YAHOO_RSS = "https://feeds.finance.yahoo.com/rss/2.0/headline";

async function fetchRssFeed(url, feedName, defaultPub, retrievedAt) {
  try {
    const resp = await fetchWithTimeout(url, { headers: { "User-Agent": "SignalDesk/1.0" } }, 7000);
    if (!resp.ok) return { articles: [], status: `unavailable (HTTP ${resp.status})` };
    const xml = await resp.text();
    const parsed = parseRssItems(xml, 18)
      .filter((x) => x.title && x.link)
      .map((x) => normalizeNewsItemDto(x, feedName, defaultPub, retrievedAt));
    return { articles: parsed, status: "available" };
  } catch (err) {
    return { articles: [], status: `unavailable (${err?.name || "Error"})` };
  }
}

export async function discoverNews(symbol, companyName) {
  const sym = String(symbol || "").trim().toUpperCase();
  const term = String(companyName || sym).replace(/\b(Limited|Ltd\.?)\b/gi, "").trim() || sym;
  const retrievedAt = new Date().toISOString();

  const gUrl = `${GOOGLE_NEWS_RSS}?q=${encodeURIComponent(`${term} ${sym} NSE stock`)}&hl=en-IN&gl=IN&ceid=IN:en`;
  const yUrl = `${YAHOO_RSS}?s=${encodeURIComponent(sym)}.NS&region=IN&lang=en-IN`;
  const [gRes, yRes] = await Promise.all([
    fetchRssFeed(gUrl, "GOOGLE_NEWS_RSS", "Google News", retrievedAt),
    fetchRssFeed(yUrl, "YAHOO_FINANCE_RSS", "Yahoo Finance", retrievedAt),
  ]);

  const seenUrls = new Set();
  const seenTitles = new Set();
  const deduped = [];
  let duplicatesRemoved = 0;
  for (const art of [...gRes.articles, ...yRes.articles]) {
    const uKey = art.url.split("#")[0];
    const tKey = art.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (seenUrls.has(uKey) || (tKey && seenTitles.has(tKey))) {
      duplicatesRemoved++;
      continue;
    }
    seenUrls.add(uKey);
    if (tKey) seenTitles.add(tKey);
    deduped.push(art);
  }
  deduped.sort(
    (a, b) => (b.published_at ? Date.parse(b.published_at) : 0) - (a.published_at ? Date.parse(a.published_at) : 0)
  );

  return {
    symbol: sym,
    articles: deduped.slice(0, 18),
    feed_status: {
      GOOGLE_NEWS_RSS: gRes.status,
      YAHOO_FINANCE_RSS: yRes.status,
    },
    duplicates_removed: duplicatesRemoved,
    retrieved_at: retrievedAt,
  };
}
