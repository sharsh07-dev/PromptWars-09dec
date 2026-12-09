import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, FileSearch, Hash, Search } from "lucide-react";
import { getResearchRun, listResearchRuns, searchRunEvidence } from "../lib/api";
import { formatTimestamp } from "../lib/format";
import { useAppStore } from "../store/useAppStore";

export function EvidenceExplorerPanel() {
  const { activeRunId, selectedEvidenceCode, inspectEvidence } = useAppStore();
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
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-100">
              <FileSearch className="h-5 w-5 text-sky-400" />
              Evidence Explorer
            </h2>
            <p className="text-xs text-slate-400">
              Inspect exact source excerpts, SHA-256 document hashes, page numbers, URLs, and retrieval timestamps.
            </p>
          </div>
          {runQuery.data && (
            <span className="rounded-lg border border-slate-800 bg-slate-950 px-3 py-1.5 text-xs text-slate-300">
              Run: <strong>{runQuery.data.symbol}</strong> ({runQuery.data.evidence.length} records)
            </span>
          )}
        </div>

        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <form onSubmit={handleSearch} className="flex flex-1 gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (!e.target.value.trim()) setSubmittedQuery("");
                }}
                placeholder="Semantic / keyword search across retrieved evidence chunks…"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-sm text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              className="rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
            >
              Search
            </button>
          </form>

          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
          >
            <option value="all">All Sources</option>
            <option value="market_data">Market Data (NSE MCP)</option>
            <option value="financial_statement">Financial Statements</option>
            <option value="exchange_filing">Exchange Filings (PDF)</option>
            <option value="news_article">News Articles</option>
          </select>
        </div>
      </div>

      {!effectiveRunId && (
        <div className="rounded-xl border border-dashed border-slate-800 bg-slate-900/40 p-10 text-center text-sm text-slate-400">
          Run research on a company first from <strong>Explore Stocks</strong> or <strong>AI Research</strong> to inspect its hashed evidence records.
        </div>
      )}

      {filteredItems.length > 0 && (
        <div className="space-y-3">
          {filteredItems.map((ev) => {
            const highlighted = selectedEvidenceCode === ev.evidence_code;
            return (
              <div
                key={ev.id}
                onClick={() => inspectEvidence(ev.evidence_code)}
                className={`rounded-xl border p-4 text-xs transition ${
                  highlighted
                    ? "border-sky-500 bg-sky-500/10"
                    : "border-slate-800 bg-slate-900/70 hover:border-slate-700"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-sky-500/15 px-2 py-0.5 font-mono font-semibold text-sky-300">
                      {ev.evidence_code}
                    </span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">
                      {ev.source_type}
                    </span>
                    <span className="font-semibold text-slate-200">{ev.publisher}</span>
                    {ev.page_number && <span className="text-slate-400">Page {ev.page_number}</span>}
                    {ev.section && <span className="text-slate-400">· {ev.section}</span>}
                    {ev.score !== undefined && (
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-emerald-300">
                        Match: {ev.score}
                      </span>
                    )}
                  </div>
                  <a
                    href={ev.document_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                  >
                    Source URL <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <p className="mt-2 font-medium text-slate-100">{ev.document_title}</p>
                <blockquote className="mt-2 rounded-lg border-l-2 border-sky-500/50 bg-slate-950/80 p-3 text-slate-300 leading-relaxed">
                  {ev.exact_excerpt}
                </blockquote>

                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
                  <span className="inline-flex items-center gap-1 font-mono">
                    <Hash className="h-3 w-3" />
                    SHA-256: {ev.document_hash.slice(0, 16)}…
                  </span>
                  {ev.reporting_period && <span>Period: {ev.reporting_period}</span>}
                  {ev.published_at && <span>Published: {formatTimestamp(ev.published_at)}</span>}
                  <span>Retrieved: {formatTimestamp(ev.retrieved_at)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

