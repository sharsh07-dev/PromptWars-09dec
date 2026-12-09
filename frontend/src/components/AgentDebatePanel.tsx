import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Gavel,
  Loader2,
  Scale,
  ShieldAlert,
  Target,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { getDebateStreamUrl, getMultiAgentDebate, runMultiAgentDebate } from "../lib/api";
import { formatINR, formatNumber } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import type { AgentReport, MultiAgentDebateResult } from "../types/research";

interface Props {
  runId: string;
  symbol: string;
}

const NODE_LABELS: Record<string, string> = {
  prepare_brief: "Evidence Brief",
  bull_node: "Bull Agent",
  bear_node: "Bear Agent",
  quant_node: "Quant Agent",
  judge_node: "Consensus Judge",
  claim_validation_gate: "Claim Validation Gate",
  forecast_commit: "Committed Forecast",
};

export function AgentDebatePanel({ runId, symbol }: Props) {
  const queryClient = useQueryClient();
  const inspectEvidence = useAppStore((s) => s.inspectEvidence);
  const [streaming, setStreaming] = useState(false);
  const [completedNodes, setCompletedNodes] = useState<string[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);

  const debateQuery = useQuery({
    queryKey: ["agent-debate", runId],
    queryFn: () => getMultiAgentDebate(runId),
    retry: false,
  });

  const handleStartDebate = async () => {
    setStreamError(null);
    setCompletedNodes([]);
    setStreaming(true);

    if (typeof EventSource === "undefined") {
      try {
        const res = await runMultiAgentDebate(runId);
        queryClient.setQueryData(["agent-debate", runId], res);
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : "Debate failed");
      } finally {
        setStreaming(false);
      }
      return;
    }

    const es = new EventSource(getDebateStreamUrl(runId));
    es.addEventListener("node", (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data.node) {
          setCompletedNodes((prev) => (prev.includes(data.node) ? prev : [...prev, data.node]));
        }
      } catch {
        // ignore parse errors
      }
    });
    es.addEventListener("completed", (ev) => {
      try {
        const result = JSON.parse((ev as MessageEvent).data) as MultiAgentDebateResult;
        queryClient.setQueryData(["agent-debate", runId], result);
      } catch {
        queryClient.invalidateQueries({ queryKey: ["agent-debate", runId] });
      }
      es.close();
      setStreaming(false);
    });
    es.addEventListener("error", async () => {
      es.close();
      // Fallback to POST if SSE was interrupted
      try {
        const res = await runMultiAgentDebate(runId);
        queryClient.setQueryData(["agent-debate", runId], res);
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : "SSE stream error");
      } finally {
        setStreaming(false);
      }
    });
  };

  const debate = debateQuery.data;

  const renderAgentCard = (
    rep: AgentReport,
    accent: "emerald" | "rose" | "sky",
    Icon: typeof TrendingUp
  ) => {
    const borderCls =
      accent === "emerald"
        ? "border-emerald-500/30"
        : accent === "rose"
          ? "border-rose-500/30"
          : "border-sky-500/30";
    const titleCls =
      accent === "emerald" ? "text-emerald-300" : accent === "rose" ? "text-rose-300" : "text-sky-300";

    return (
      <div className={`rounded-xl border ${borderCls} bg-slate-900/75 p-4 flex flex-col gap-3`}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h4 className={`flex items-center gap-1.5 text-sm font-semibold ${titleCls}`}>
              <Icon className="h-4 w-4" />
              {rep.role}
            </h4>
            <p className="text-[11px] text-slate-400">
              {rep.model_info} · {rep.execution_ms} ms
            </p>
          </div>
          <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-mono text-slate-300">
            {rep.arguments.length} arg(s)
          </span>
        </div>

        <p className="text-xs leading-relaxed text-slate-200">{rep.summary}</p>

        <div className="space-y-2">
          {rep.arguments.map((arg, idx) => (
            <div key={idx} className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5 text-xs">
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium text-slate-100">{arg.claim}</p>
                <span
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                    arg.verification_status === "VERIFIED"
                      ? "bg-emerald-500/15 text-emerald-300"
                      : arg.verification_status === "CONTRADICTED"
                        ? "bg-rose-500/15 text-rose-300"
                        : "bg-amber-500/15 text-amber-300"
                  }`}
                >
                  {arg.verification_status}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-slate-400">{arg.reasoning}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                <span>Conf: {Math.round(arg.confidence * 100)}%</span>
                {arg.evidence_ids.map((eid) => (
                  <button
                    key={eid}
                    type="button"
                    onClick={() => inspectEvidence(eid)}
                    className="rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-sky-300 hover:bg-sky-500/25"
                  >
                    {eid}
                  </button>
                ))}
              </div>
              {arg.citations && arg.citations.length > 0 && (
                <div className="mt-1.5 rounded bg-slate-900/90 px-2 py-1 text-[10px] text-slate-400">
                  <span className="font-medium text-slate-300">{arg.citations[0].document_title}:</span>{" "}
                  <span className="line-clamp-2">&ldquo;{arg.citations[0].passage}&rdquo;</span>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="mt-auto space-y-2 border-t border-slate-800 pt-2.5 text-[11px] text-slate-400">
          {rep.risks_acknowledged.length > 0 && (
            <div>
              <span className="font-semibold text-slate-300">Risks acknowledged: </span>
              {rep.risks_acknowledged.join(" · ")}
            </div>
          )}
          {rep.assumptions.length > 0 && (
            <div>
              <span className="font-semibold text-slate-300">Assumptions: </span>
              {rep.assumptions.join(" · ")}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100">
            <Bot className="h-5 w-5 text-sky-400" />
            AI Research Desk — Multi-Agent Debate ({symbol})
          </h3>
          <p className="text-xs text-slate-400">
            LangGraph parallel orchestration: Bull, Bear, and Quant researchers evaluate the same evidence package concurrently, followed by Consensus Judge synthesis &amp; Claim Validation Gate.
          </p>
        </div>
        <button
          type="button"
          onClick={handleStartDebate}
          disabled={streaming}
          className="inline-flex shrink-0 items-center gap-2 rounded-lg bg-sky-500 px-4 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400 disabled:opacity-60"
        >
          {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scale className="h-4 w-4" />}
          {streaming ? "Running LangGraph Debate…" : debate ? "Re-run Multi-Agent Debate" : "Launch Multi-Agent Debate"}
        </button>
      </div>

      {/* Live SSE Node Progress */}
      {(streaming || completedNodes.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-[11px]">
          <span className="text-slate-400">Workflow stream:</span>
          {Object.entries(NODE_LABELS).map(([key, label]) => {
            const done = completedNodes.includes(key);
            return (
              <span
                key={key}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium ${
                  done
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "bg-slate-900 text-slate-500 border border-slate-800"
                }`}
              >
                {done && <CheckCircle2 className="h-3 w-3" />}
                {label}
              </span>
            );
          })}
        </div>
      )}

      {streamError && <p className="text-xs text-rose-300">{streamError}</p>}

      {!debate && !streaming && (
        <div className="rounded-lg border border-dashed border-slate-800 bg-slate-950/40 p-6 text-center text-xs text-slate-400">
          Click <strong>Launch Multi-Agent Debate</strong> above to run Bull, Bear, Quant, and Judge agents with real-time SSE streaming over this run&apos;s verified evidence.
        </div>
      )}

      {debate && (
        <div className="space-y-5">
          {/* Committed Probabilistic Forecast */}
          {debate.forecast && (
            <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-emerald-300">
                  <Target className="h-4 w-4" />
                  Committed Calibrated Forecast ({debate.forecast.horizon_label})
                </span>
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] font-semibold text-slate-200">
                  {debate.forecast.direction} ·{" "}
                  {debate.forecast.probability_outperform !== null
                    ? `${(debate.forecast.probability_outperform * 100).toFixed(1)}% vs ${debate.forecast.benchmark}`
                    : "Abstained"}
                </span>
              </div>
              <p className="text-sm font-semibold text-slate-100">{debate.forecast.headline}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
                <span>Model: {debate.forecast.model_version}</span>
                <span>Base Close: {formatINR(debate.forecast.base_stock_close)}</span>
                <span>
                  {debate.forecast.benchmark}: {formatNumber(debate.forecast.base_benchmark_close)}
                </span>
                <span>Evaluate On: {debate.forecast.evaluation_date}</span>
                {debate.forecast.walkforward_metrics && (
                  <span>
                    Walk-Forward Brier: {debate.forecast.walkforward_metrics.brier_score} · Hit Rate:{" "}
                    {(debate.forecast.walkforward_metrics.hit_rate * 100).toFixed(1)}% (n=
                    {debate.forecast.walkforward_metrics.sample_count})
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Consensus Judge Decision */}
          <div className="rounded-xl border border-sky-500/35 bg-sky-500/5 p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Gavel className="h-4 w-4 text-sky-400" />
                  Judge / Chief Research Officer Verdict
                </h4>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  Gate: {debate.gate_summary.verified_claims}/{debate.gate_summary.total_agent_claims} agent claims verified ·{" "}
                  {debate.gate_summary.disagreements_preserved} disagreement(s) preserved · {debate.judge.model_info}
                </p>
              </div>
              <span
                className={`rounded-full border px-3 py-1 text-xs font-bold tracking-wide ${
                  debate.judge.direction === "BULLISH"
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : debate.judge.direction === "BEARISH"
                      ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                      : "border-slate-600 bg-slate-800 text-slate-200"
                }`}
              >
                {debate.judge.direction}
              </span>
            </div>

            <p className="text-sm leading-relaxed text-slate-100">{debate.judge.final_thesis}</p>
            <p className="text-xs text-slate-300">
              <strong className="text-slate-200">Judge Reasoning:</strong> {debate.judge.reasoning}
            </p>

            {/* Key Disagreements Preserved */}
            {debate.judge.key_disagreements.length > 0 && (
              <div className="space-y-2">
                <h5 className="flex items-center gap-1.5 text-xs font-semibold text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Preserved Disagreements Between Agents
                </h5>
                <div className="space-y-2">
                  {debate.judge.key_disagreements.map((d, i) => (
                    <div key={i} className="rounded-lg border border-slate-800 bg-slate-950/75 p-3 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-200">{d.topic}</span>
                        <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] uppercase text-amber-300">
                          {d.status}
                        </span>
                      </div>
                      <p className="text-emerald-300/90">
                        <strong>Bull:</strong> {d.bull_view}
                      </p>
                      <p className="text-rose-300/90">
                        <strong>Bear:</strong> {d.bear_view}
                      </p>
                      {d.quant_view && (
                        <p className="text-sky-300/90">
                          <strong>Quant:</strong> {d.quant_view}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid gap-3 text-xs md:grid-cols-2">
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                <p className="font-semibold text-slate-200">Areas of Agreement</p>
                <ul className="mt-1.5 list-disc pl-4 space-y-1 text-slate-300">
                  {debate.judge.areas_of_agreement.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                <p className="font-semibold text-slate-200">Unresolved Uncertainties</p>
                <ul className="mt-1.5 list-disc pl-4 space-y-1 text-slate-300">
                  {debate.judge.unresolved_uncertainties.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>

            {debate.judge.rejected_claims.length > 0 && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                <p className="flex items-center gap-1.5 font-semibold">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Claims Rejected by Validation Gate ({debate.judge.rejected_claims.length})
                </p>
                <ul className="mt-1 list-disc pl-4 space-y-0.5 text-rose-200/90">
                  {debate.judge.rejected_claims.map((rc, i) => (
                    <li key={i}>{rc}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* 3 Independent Agent Cards */}
          <div className="grid gap-4 lg:grid-cols-3">
            {renderAgentCard(debate.bull, "emerald", TrendingUp)}
            {renderAgentCard(debate.bear, "rose", TrendingDown)}
            {renderAgentCard(debate.quant, "sky", Activity)}
          </div>
        </div>
      )}
    </div>
  );
}
