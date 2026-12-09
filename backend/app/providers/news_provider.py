import asyncio
import hashlib
import logging
import re
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import quote_plus, urlparse

import httpx
import yfinance as yf
from pydantic import BaseModel, Field

from app.config import Settings, get_settings

logger = logging.getLogger(__name__)


class NewsArticleRecord(BaseModel):
    title: str
    url: str
    publisher: str
    domain: str
    source_feed: str
    published_at: datetime | None = None
    retrieved_at: datetime
    snippet: str
    document_hash: str


class NewsDiscoveryResult(BaseModel):
    symbol: str
    query_terms: list[str]
    articles: list[NewsArticleRecord] = Field(default_factory=list)
    feed_status: dict[str, str] = Field(default_factory=dict)
    duplicates_removed: int = 0
    canonical_source_count: int = 0
    syndication_clusters: list[dict[str, Any]] = Field(default_factory=list)
    coordinated_burst_detected: bool = False
    retrieved_at: datetime


def _clean_html(text: str | None) -> str:
    if not text:
        return ""
    stripped = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", stripped).strip()


def _parse_pub_date(raw: str | None) -> datetime | None:
    if not raw:
        return None
    text = raw.strip()
    try:
        dt = parsedate_to_datetime(text)
        return dt.astimezone(timezone.utc) if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    except Exception:
        pass
    for fmt in ("%Y%m%dT%H%M%SZ", "%Y-%m-%dT%H:%M:%SZ", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).replace(tzinfo=timezone.utc)
        except ValueError:
            continue
    return None


def _normalize_title_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", title.lower()).strip()


def _title_tokens(title: str) -> set[str]:
    stops = {"the", "and", "for", "with", "from", "that", "this", "stock", "share", "shares", "ltd", "limited", "india"}
    return {t for t in _normalize_title_key(title).split() if len(t) >= 3 and t not in stops}


def detect_syndication_clusters(articles: list[NewsArticleRecord]) -> tuple[list[dict[str, Any]], bool]:
    """Group wire-syndicated / near-identical headlines across publishers without losing distinct origins."""
    clusters: list[dict[str, Any]] = []
    assigned: set[int] = set()
    for i, a in enumerate(articles):
        if i in assigned:
            continue
        tok_i = _title_tokens(a.title)
        group_pubs = [a.publisher]
        group_titles = [a.title]
        assigned.add(i)
        for j in range(i + 1, len(articles)):
            if j in assigned:
                continue
            tok_j = _title_tokens(articles[j].title)
            if not tok_i or not tok_j:
                continue
            jaccard = len(tok_i & tok_j) / len(tok_i | tok_j)
            if jaccard >= 0.58:
                assigned.add(j)
                group_pubs.append(articles[j].publisher)
                group_titles.append(articles[j].title)
        clusters.append(
            {
                "canonical_title": a.title,
                "publishers": list(dict.fromkeys(group_pubs)),
                "repeat_count": len(group_titles),
            }
        )
    coordinated_burst = any(c["repeat_count"] >= 4 for c in clusters)
    return clusters, coordinated_burst


class NewsProvider:
    """Multi-feed news discovery (GDELT DOC 2.0 + Google News RSS + Yahoo Finance RSS)."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()

    async def _fetch_gdelt(self, search_term: str, retrieved_at: datetime) -> tuple[list[NewsArticleRecord], str]:
        params = {
            "query": f'"{search_term}"',
            "mode": "ArtList",
            "format": "json",
            "timespan": "14d",
            "sort": "DateDesc",
            "maxrecords": "20",
        }
        try:
            async with httpx.AsyncClient(timeout=2.5) as client:
                resp = await client.get(self.settings.gdelt_doc_api_url, params=params)
                resp.raise_for_status()
                data = resp.json()
        except Exception as exc:
            logger.debug("GDELT unavailable for %s: %s", search_term, exc)
            return [], f"unavailable ({type(exc).__name__})"

        articles: list[NewsArticleRecord] = []
        for art in data.get("articles") or []:
            url = str(art.get("url") or "").strip()
            title = _clean_html(art.get("title"))
            if not url or not title:
                continue
            domain = str(art.get("domain") or urlparse(url).netloc or "gdelt").lower()
            pub = str(art.get("sourcecountry") or domain)
            snippet = title
            digest = hashlib.sha256(f"{url}|{title}".encode("utf-8")).hexdigest()
            articles.append(
                NewsArticleRecord(
                    title=title,
                    url=url,
                    publisher=domain,
                    domain=domain,
                    source_feed="GDELT_DOC_2.0",
                    published_at=_parse_pub_date(art.get("seendate")),
                    retrieved_at=retrieved_at,
                    snippet=snippet,
                    document_hash=digest,
                )
            )
        return articles, "available"

    async def _fetch_google_news_rss(
        self, search_term: str, symbol: str, retrieved_at: datetime
    ) -> tuple[list[NewsArticleRecord], str]:
        queries = [f"{search_term} {symbol} NSE stock"]
        if search_term.upper() != symbol.upper():
            queries.append(f"{search_term} India stock")
        else:
            queries.append(f"{symbol} share price")

        for q in queries:
            url = f"{self.settings.google_news_rss_url}?q={quote_plus(q)}&hl=en-IN&gl=IN&ceid=IN:en"
            try:
                async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
                    resp = await client.get(url, headers={"User-Agent": "SignalDesk/0.2"})
                    resp.raise_for_status()
                    xml_bytes = resp.content
                root = ET.fromstring(xml_bytes)
            except Exception as exc:
                if q == queries[-1]:
                    return [], f"unavailable ({type(exc).__name__})"
                continue

            articles: list[NewsArticleRecord] = []
            for item in root.findall(".//item")[:20]:
                raw_title = _clean_html(item.findtext("title"))
                link = (item.findtext("link") or "").strip()
                if not raw_title or not link:
                    continue
                source_el = item.find("source")
                publisher = (source_el.text.strip() if source_el is not None and source_el.text else "") or "Google News"
                source_url = source_el.attrib.get("url") if source_el is not None else None
                domain = urlparse(source_url or link).netloc.lower() or "news.google.com"
                desc = _clean_html(item.findtext("description"))
                title = raw_title
                if publisher and raw_title.endswith(f" - {publisher}"):
                    title = raw_title[: -len(f" - {publisher}")].strip()
                snippet = desc if desc and len(desc) > len(title) else title
                digest = hashlib.sha256(f"{link}|{title}".encode("utf-8")).hexdigest()
                articles.append(
                    NewsArticleRecord(
                        title=title,
                        url=link,
                        publisher=publisher,
                        domain=domain,
                        source_feed="GOOGLE_NEWS_RSS",
                        published_at=_parse_pub_date(item.findtext("pubDate")),
                        retrieved_at=retrieved_at,
                        snippet=snippet[:600],
                        document_hash=digest,
                    )
                )
            if articles:
                return articles, "available"
        return [], "available"

    async def _fetch_yahoo_rss(self, symbol: str, retrieved_at: datetime) -> tuple[list[NewsArticleRecord], str]:
        url = f"{self.settings.yahoo_rss_url}?s={quote_plus(symbol)}.NS&region=IN&lang=en-IN"
        try:
            async with httpx.AsyncClient(timeout=8.0, follow_redirects=True) as client:
                resp = await client.get(url, headers={"User-Agent": "SignalDesk/0.2"})
                resp.raise_for_status()
                xml_bytes = resp.content
        except Exception as exc:
            return [], f"unavailable ({type(exc).__name__})"

        articles: list[NewsArticleRecord] = []
        try:
            root = ET.fromstring(xml_bytes)
        except ET.ParseError:
            return [], "malformed_xml"

        for item in root.findall(".//item")[:15]:
            title = _clean_html(item.findtext("title"))
            link = (item.findtext("link") or "").strip()
            if not title or not link:
                continue
            desc = _clean_html(item.findtext("description")) or title
            domain = urlparse(link).netloc.lower() or "finance.yahoo.com"
            digest = hashlib.sha256(f"{link}|{title}".encode("utf-8")).hexdigest()
            articles.append(
                NewsArticleRecord(
                    title=title,
                    url=link,
                    publisher="Yahoo Finance",
                    domain=domain,
                    source_feed="YAHOO_FINANCE_RSS",
                    published_at=_parse_pub_date(item.findtext("pubDate")),
                    retrieved_at=retrieved_at,
                    snippet=desc[:600],
                    document_hash=digest,
                )
            )
        return articles, "available"

    def _fetch_yfinance_news_sync(self, symbol: str, retrieved_at: datetime) -> tuple[list[NewsArticleRecord], str]:
        try:
            items = yf.Ticker(f"{symbol}.NS").news or []
        except Exception as exc:
            return [], f"unavailable ({type(exc).__name__})"

        articles: list[NewsArticleRecord] = []
        for item in items[:12]:
            content = item.get("content") if isinstance(item.get("content"), dict) else item
            title = _clean_html(content.get("title"))
            canon = content.get("canonicalUrl") or {}
            link = str((canon.get("url") if isinstance(canon, dict) else None) or content.get("link") or "").strip()
            if not title or not link:
                continue
            prov = content.get("provider") or {}
            publisher = str((prov.get("displayName") if isinstance(prov, dict) else None) or "Yahoo Finance")
            snippet = _clean_html(content.get("summary") or content.get("description")) or title
            pub_raw = content.get("pubDate")
            domain = urlparse(link).netloc.lower() or "finance.yahoo.com"
            digest = hashlib.sha256(f"{link}|{title}".encode("utf-8")).hexdigest()
            articles.append(
                NewsArticleRecord(
                    title=title,
                    url=link,
                    publisher=publisher,
                    domain=domain,
                    source_feed="YFINANCE_NEWS",
                    published_at=_parse_pub_date(str(pub_raw)) if pub_raw else None,
                    retrieved_at=retrieved_at,
                    snippet=snippet[:600],
                    document_hash=digest,
                )
            )
        return articles, "available"

    async def discover_company_news(self, symbol: str, company_name: str | None = None) -> NewsDiscoveryResult:
        sym = symbol.strip().upper()
        search_term = (company_name or sym).replace("Limited", "").replace("Ltd.", "").strip() or sym
        retrieved_at = datetime.now(timezone.utc)

        gdelt_res, google_res, yahoo_res, yf_res = await asyncio.gather(
            self._fetch_gdelt(search_term, retrieved_at),
            self._fetch_google_news_rss(search_term, sym, retrieved_at),
            self._fetch_yahoo_rss(sym, retrieved_at),
            asyncio.to_thread(self._fetch_yfinance_news_sync, sym, retrieved_at),
        )

        feed_status = {
            "GDELT_DOC_2.0": gdelt_res[1],
            "GOOGLE_NEWS_RSS": google_res[1],
            "YAHOO_FINANCE_RSS": yahoo_res[1],
            "YFINANCE_NEWS": yf_res[1],
        }

        combined = [*google_res[0], *yf_res[0], *yahoo_res[0], *gdelt_res[0]]
        seen_urls: set[str] = set()
        seen_titles: set[str] = set()
        deduped: list[NewsArticleRecord] = []
        duplicates_removed = 0

        for art in combined:
            url_key = art.url.split("#")[0].strip()
            title_key = _normalize_title_key(art.title)
            if url_key in seen_urls or (title_key and title_key in seen_titles):
                duplicates_removed += 1
                continue
            seen_urls.add(url_key)
            if title_key:
                seen_titles.add(title_key)
            deduped.append(art)

        # Sort newest first when published_at is present
        deduped.sort(
            key=lambda a: a.published_at.timestamp() if a.published_at else 0.0,
            reverse=True,
        )

        final_articles = deduped[:20]
        clusters, burst = detect_syndication_clusters(final_articles)

        return NewsDiscoveryResult(
            symbol=sym,
            query_terms=[sym, search_term],
            articles=final_articles,
            feed_status=feed_status,
            duplicates_removed=duplicates_removed,
            canonical_source_count=len(clusters),
            syndication_clusters=clusters,
            coordinated_burst_detected=burst,
            retrieved_at=retrieved_at,
        )

