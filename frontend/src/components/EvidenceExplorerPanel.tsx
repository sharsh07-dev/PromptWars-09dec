import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileSearch, Hash, Search } from "lucide-react";
import { useTranslation } from "../i18n";
import { getResearchRun, listResearchRuns, searchRunEvidence } from "../lib/api";
import { formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export function EvidenceExplorerPanel() {
  const { activeRunId, selectedEvidenceCode, inspectEvidence } = useAppStore();
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string>("all");

  const runsQuery = useQuery({
    queryKey: ["research-runs"],
    queryFn: () => listResearchRuns(),
  });

  const effectiveRunId = activeRunId ?? runsQuery.data?.[0]?.run_id ?? null;

  const runQuery = useQuery({
    queryKey: ["research-run", effectiveRunId],
    queryFn: () => getResearchRun(effectiveRunId!),
    enabled: Boolean(effectiveRunId),
  });

  const searchQuery = useQuery({
    queryKey: ["evidence-search", effectiveRunId, submittedQuery],
    queryFn: () => searchRunEvidence(effectiveRunId!, submittedQuery),
    enabled: Boolean(effectiveRunId && submittedQuery.trim().length > 0),
  });

  const baseItems =
    submittedQuery.trim().length > 0 && searchQuery.data
      ? searchQuery.data
      : runQuery.data?.evidence ?? [];

  const filteredItems = baseItems.filter((item) =>
    sourceFilter === "all" ? true : item.source_type === sourceFilter
  );

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittedQuery(query.trim());
  };

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-extrabold text-[#111111]">
              <FileSearch className="h-5 w-5 text-[#5D6E1E]" />
              {t("evidence.title")}
            </h2>
            <p className="text-xs text-[#595959]">{t("evidence.subtitle")}</p>
          </div>
          {runQuery.data && (
            <span className="rounded-full border border-[#E5E5E5] bg-[#F8F8F8] px-3.5 py-1 text-xs font-bold text-[#111111]">
              {t("evidence.runBadge", { symbol: runQuery.data.symbol, count: runQuery.data.evidence.length })}
            </span>
          )}
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <form onSubmit={handleSearch} className="flex flex-1 gap-2">
            <div className="relative flex-1">
              <label htmlFor="evidence-search-input" className="sr-only">
                {t("evidence.searchLabel")}
              </label>
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#595959]"
                aria-hidden="true"
              />
              <input
                id="evidence-search-input"
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (!e.target.value.trim()) setSubmittedQuery("");
                }}
                placeholder={t("evidence.searchPlaceholder")}
                className="w-full rounded-full border border-[#8E8E8E] bg-[#FFFFFF] py-2 pl-10 pr-4 text-sm text-[#111111] placeholder-[#595959] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
              />
            </div>
            <button
              type="submit"
              className="rounded-full bg-[#111111] px-5 py-2 text-xs font-bold text-[#FFFFFF] hover:bg-[#5D6E1E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
            >
              {t("common.search")}
            </button>
          </form>

          <label htmlFor="evidence-source-filter" className="sr-only">
            {t("evidence.filterLabel")}
          </label>
          <select
            id="evidence-source-filter"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="rounded-full border border-[#8E8E8E] bg-[#FFFFFF] px-4 py-2 text-xs font-bold text-[#111111] focus:border-[#111111] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#111111]"
          >
            <option value="all">{t("evidence.filterAll")}</option>
            <option value="market_data">{t("evidence.filterMarket")}</option>
            <option value="financial_statement">{t("evidence.filterStatements")}</option>
            <option value="exchange_filing">{t("evidence.filterExchange")}</option>
            <option value="sec_filing">{t("evidence.filterSec")}</option>
            <option value="regulatory_release">{t("evidence.filterRegulatory")}</option>
            <option value="news_article">{t("evidence.filterNews")}</option>
          </select>
        </div>
      </div>

      {!effectiveRunId && (
        <div className="rounded-2xl border-2 border-dashed border-[#8E8E8E]/50 bg-[#FFFFFF] p-10 text-center text-sm text-[#595959]">
          {t("evidence.empty")}
        </div>
      )}

      {filteredItems.length > 0 && (
        <div className="space-y-3">
          {filteredItems.map((ev) => {
            const highlighted = selectedEvidenceCode === ev.evidence_code;
            return (
              <article
                key={ev.id}
                className={`rounded-2xl border p-4 text-xs shadow-xs transition ${
                  highlighted
                    ? "border-2 border-[#111111] bg-[#C4EB2B]/20"
                    : "border-[#E5E5E5] bg-[#FFFFFF] hover:border-[#849C28]"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => inspectEvidence(ev.evidence_code)}
                      aria-pressed={highlighted}
                      className="rounded-full bg-[#111111] px-2.5 py-0.5 font-mono font-bold text-[#C4EB2B] hover:bg-[#5D6E1E] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#111111]"
                    >
                      {ev.evidence_code}
                    </button>
                    <span className="rounded-full bg-[#E5E5E5] px-2.5 py-0.5 font-semibold text-[#111111]">
                      {ev.source_type}
                    </span>
                    <span className="font-bold text-[#111111]">{ev.publisher}</span>
                    {ev.page_number && (
                      <span className="text-[#595959]">{t("evidence.page", { num: ev.page_number })}</span>
                    )}
                    {ev.section && <span className="text-[#595959]">· {ev.section}</span>}
                    {ev.score !== undefined && (
                      <span className="rounded-full bg-[#C4EB2B] px-2 py-0.5 font-mono font-bold text-[#111111]">
                        {t("evidence.match", { score: ev.score })}
                      </span>
                    )}
                  </div>
                  <a
                    href={ev.document_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-bold text-[#5D6E1E] hover:text-[#111111] hover:underline"
                  >
                    {t("common.sourceUrl")} <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <p className="mt-2.5 text-sm font-bold text-[#111111]">{ev.document_title}</p>
                <blockquote className="mt-2 rounded-xl border-l-4 border-[#C4EB2B] bg-[#F8F8F8] p-3 text-[#111111] leading-relaxed">
                  {ev.exact_excerpt}
                </blockquote>

                <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-medium text-[#595959]">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Hash className="h-3 w-3 text-[#5D6E1E]" aria-hidden="true" />
                    SHA-256: {ev.document_hash.slice(0, 16)}…
                  </span>
                  {ev.reporting_period && (
                    <span>
                      {t("common.period")}: {ev.reporting_period}
                    </span>
                  )}
                  {ev.published_at && <span>{t("evidence.published", { ts: formatTimestamp(ev.published_at) })}</span>}
                  <span>{t("freshness.retrieved", { ts: formatTimestamp(ev.retrieved_at) })}</span>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
