from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Environment-backed runtime settings for SignalDesk API providers and security guardrails."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "SignalDesk API"
    app_version: str = "1.0.0"
    api_prefix: str = "/api/v1"
    current_phase: str = "Phase 6 — PWA and Final Polish"

    # Optional provider-independent LLM settings (cascades Gemini <-> Groq/Grok -> OpenAI -> deterministic fallback)
    llm_provider: str = "auto"  # auto | gemini | groq | grok | openai | deterministic
    llm_model: str = "gpt-4o-mini"
    gemini_model: str = "gemini-2.5-flash"
    groq_model: str = "openai/gpt-oss-120b"
    grok_model: str = "grok-3-mini"
    openai_api_key: str | None = None
    gemini_api_key: str | None = None
    groq_api_key: str | None = None
    grok_api_key: str | None = None
    xai_api_key: str | None = None

    # PostgreSQL (matches local Postgres 14 default on macOS)
    database_url: str = "postgresql+asyncpg://harshshinde@localhost:5432/signaldesk"

    # Official NSE MCP endpoints (PRD Section 11.2)
    nse_cmmkt_mcp_url: str = "https://mcp.nseindia.in/cmmkt/mcp"
    nse_bhavcopy_mcp_url: str = "https://mcp.nseindia.in/bhavcopy/cm/mcp"

    # Phase 2: Filings & News Discovery endpoints
    nse_announcements_rss_url: str = "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml"
    nse_financial_results_rss_url: str = "https://nsearchives.nseindia.com/content/RSS/Financial_Results.xml"
    rbi_press_rss_url: str = "https://www.rbi.org.in/pressreleases_rss.xml"
    sebi_rss_url: str = "https://www.sebi.gov.in/sebirss.xml"
    sec_company_tickers_url: str = "https://www.sec.gov/files/company_tickers.json"
    sec_user_agent: str = "SignalDesk/1.0 (educational-research@signaldesk.local)"
    gdelt_doc_api_url: str = "https://api.gdeltproject.org/api/v2/doc/doc"
    google_news_rss_url: str = "https://news.google.com/rss/search"
    yahoo_rss_url: str = "https://feeds.finance.yahoo.com/rss/2.0/headline"

    # Document extraction & safety bounds (PRD Section 16 & 22)
    max_pdf_bytes: int = 8 * 1024 * 1024
    max_pdf_pages_per_filing: int = 12
    allowed_filing_domains: list[str] = [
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
    ]

    # Freshness & reliability policy (PRD Section 12)
    quote_stale_after_seconds: int = 900  # 15 minutes
    expected_delay_label: str = "Near real-time — approximately 1–3 minutes delayed"
    http_timeout_seconds: float = 12.0

    # CORS for local React Vite dev server & Vercel preview
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:4173",
    ]


@lru_cache
def get_settings() -> Settings:
    """Return a cached singleton `Settings` instance."""
    return Settings()

