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
import { useTranslation } from "../i18n";
import { getDebateStreamUrl, getMultiAgentDebate, runMultiAgentDebate } from "../lib/api";
import { formatINR, formatNumber } from "../lib/format";
import { useAppStore } from "../store/useAppStore";
import type { AgentReport, MultiAgentDebateResult } from "../types/research";

interface Props {
  runId: string;
  symbol: string;
  debateStatus?: string;
  offlineSnapshot?: boolean;
}

const NODE_KEYS = [
  "prepare_brief",
  "bull_node",
  "bear_node",
  "quant_node",
  "judge_node",
  "claim_validation_gate",
  "forecast_commit",
] as const;

export function AgentDebatePanel({ runId, symbol, debateStatus, offlineSnapshot = false }: Props) {
  const queryClient = useQueryClient();
  const inspectEvidence = useAppStore((s) => s.inspectEvidence);
  const { t } = useTranslation();
  const [streaming, setStreaming] = useState(false);
  const [completedNodes, setCompletedNodes] = useState<string[]>([]);
  const [streamError, setStreamError] = useState<string | null>(null);

  const debateQuery = useQuery({
    queryKey: ["agent-debate", runId],
    queryFn: () => getMultiAgentDebate(runId),
    enabled: Boolean(runId) && debateStatus === "completed" && !offlineSnapshot,
    refetchOnWindowFocus: false,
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
        setStreamError(err instanceof Error ? err.message : t("common.unknownError"));
      } finally {
        setStreaming(false);
      }
      return;
    }

    let settled = false;
    const es = new EventSource(getDebateStreamUrl(runId));
    es.addEventListener("node", (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data);
        if (data.node) {
          setCompletedNodes((prev) => (prev.includes(data.node) ? prev : [...prev, data.node]));
        }
      } catch (err) {
        console.warn("Failed to parse SSE node event payload:", err);
      }
    });
    es.addEventListener("completed", (ev) => {
      settled = true;
      try {
        const result = JSON.parse((ev as MessageEvent).data) as MultiAgentDebateResult;
        queryClient.setQueryData(["agent-debate", runId], result);
        queryClient.invalidateQueries({ queryKey: ["research-run", runId] });
      } catch (err) {
        console.warn("Failed to parse SSE completed event payload:", err);
        queryClient.invalidateQueries({ queryKey: ["agent-debate", runId] });
      }
      es.close();
      setStreaming(false);
    });
    es.addEventListener("error", async () => {
      es.close();
      if (settled) return;
      settled = true;
      try {
        const res = await runMultiAgentDebate(runId);
        queryClient.setQueryData(["agent-debate", runId], res);
        queryClient.invalidateQueries({ queryKey: ["research-run", runId] });
      } catch (err) {
        setStreamError(err instanceof Error ? err.message : t("common.unknownError"));
      } finally {
        setStreaming(false);
      }
    });
  };

  const debate = debateQuery.data;

  const renderAgentCard = (
    rep: AgentReport,
    accent: "olive" | "rose" | "ink",
    Icon: typeof TrendingUp
  ) => {
    const borderCls =
      accent === "olive"
        ? "border-[#849C28]"
        : accent === "rose"
          ? "border-[#FECACA]"
          : "border-[#111111]/25";
    const headerBg =
      accent === "olive"
        ? "bg-[#C4EB2B]/30 text-[#3D4A11]"
        : accent === "rose"
          ? "bg-[#FEF2F2] text-[#B91C1C]"
          : "bg-[#E5E5E5]/70 text-[#111111]";

    return (
      <div className={`rounded-2xl border ${borderCls} bg-[#FFFFFF] p-4 shadow-xs flex flex-col gap-3`}>
        <div className={`flex items-start justify-between gap-2 rounded-xl px-3 py-2.5 ${headerBg}`}>
          <div>
            <h4 className="flex items-center gap-1.5 text-sm font-extrabold">
              <Icon className="h-4 w-4" />
              {rep.role}
            </h4>
            <p className="text-[11px] font-medium">
              {rep.model_info} · {rep.execution_ms} ms
            </p>
          </div>
          <span className="rounded-full bg-[#FFFFFF] px-2.5 py-0.5 text-[10px] font-mono font-bold text-[#111111] border border-[#E5E5E5]">
            {t("debate.argsCount", { count: rep.arguments.length })}
          </span>
        </div>

        <p className="text-xs leading-relaxed text-[#111111]">{rep.summary}</p>

        <div className="space-y-2">
          {rep.arguments.map((arg, idx) => (
            <div key={idx} className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <p className="font-bold text-[#111111]">{arg.claim}</p>
                <span
                  className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    arg.verification_status === "VERIFIED"
                      ? "bg-[#C4EB2B] text-[#111111]"
                      : arg.verification_status === "CONTRADICTED"
                        ? "bg-[#FEE2E2] text-[#B91C1C]"
                        : "bg-[#FEF3C7] text-[#92400E]"
                  }`}
                >
                  {arg.verification_status}
                </span>
              </div>
              <p className="mt-1 text-[11px] text-[#595959]">{arg.reasoning}</p>
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-[#595959]">
                <span className="font-semibold text-[#111111]">
                  {t("debate.confLabel", { pct: Math.round(arg.confidence * 100) })}
                </span>
                {arg.evidence_ids.map((eid) => (
                  <button
                    key={eid}
                    type="button"
                    onClick={() => inspectEvidence(eid)}
                    className="rounded-full bg-[#111111] px-2 py-0.5 font-mono font-bold text-[#C4EB2B] hover:bg-[#5D6E1E]"
                  >
                    {eid}
                  </button>
                ))}
              </div>
              {arg.citations && arg.citations.length > 0 && (
                <div className="mt-2 rounded-lg border border-[#E5E5E5] bg-[#FFFFFF] px-2.5 py-1.5 text-[10px] text-[#595959]">
                  <span className="font-bold text-[#111111]">{arg.citations[0].document_title}:</span>{" "}
                  <span className="line-clamp-2">&ldquo;{arg.citations[0].passage}&rdquo;</span>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="mt-auto space-y-1.5 border-t border-[#E5E5E5] pt-2.5 text-[11px] text-[#595959]">
          {rep.risks_acknowledged.length > 0 && (
            <div>
              <span className="font-bold text-[#111111]">{t("debate.risksAck")} </span>
              {rep.risks_acknowledged.join(" · ")}
            </div>
          )}
          {rep.assumptions.length > 0 && (
            <div>
              <span className="font-bold text-[#111111]">{t("debate.assumptions")} </span>
              {rep.assumptions.join(" · ")}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="flex items-center gap-2 text-base font-extrabold text-[#111111]">
            <Bot className="h-5 w-5 text-[#5D6E1E]" />
            {t("debate.title", { symbol })}
          </h3>
          <p className="text-xs text-[#595959]">{t("debate.subtitle")}</p>
        </div>
        <button
          type="button"
          onClick={handleStartDebate}
          disabled={streaming}
          className="inline-flex shrink-0 items-center gap-2 rounded-full bg-[#111111] px-5 py-2.5 text-xs font-bold text-[#FFFFFF] transition hover:bg-[#5D6E1E] disabled:opacity-60"
        >
          {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scale className="h-4 w-4 text-[#C4EB2B]" />}
          {streaming ? t("debate.running") : debate ? t("debate.rerun") : t("debate.launch")}
        </button>
      </div>

      {/* Live SSE Node Progress */}
      {(streaming || completedNodes.length > 0) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-3 text-[11px]">
          <span className="font-bold text-[#595959]">{t("debate.workflowStream")}</span>
          {NODE_KEYS.map((key) => {
            const done = completedNodes.includes(key);
            return (
              <span
                key={key}
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-bold ${
                  done
                    ? "bg-[#C4EB2B] text-[#111111] border border-[#849C28]"
                    : "bg-[#FFFFFF] text-[#595959] border border-[#E5E5E5]"
                }`}
              >
                {done && <CheckCircle2 className="h-3 w-3 text-[#5D6E1E]" />}
                {t(`debate.node.${key}`)}
              </span>
            );
          })}
        </div>
      )}

      {streamError && <p className="text-xs font-semibold text-[#B91C1C]">{streamError}</p>}

      {!debate && !streaming && (
        <div className="rounded-xl border-2 border-dashed border-[#8E8E8E]/50 bg-[#F8F8F8] p-6 text-center text-xs text-[#595959]">
          {t("debate.emptyPrompt")}
        </div>
      )}

      {debate && (
        <div className="space-y-5">
          {/* Committed Probabilistic Forecast */}
          {debate.forecast && (
            <div className="rounded-2xl border-2 border-[#849C28] bg-[#C4EB2B]/25 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wide text-[#5D6E1E]">
                  <Target className="h-4 w-4" />
                  {t("debate.committedForecast", { horizon: debate.forecast.horizon_label })}
                </span>
                <span className="rounded-full bg-[#111111] px-3 py-0.5 text-[11px] font-bold text-[#C4EB2B]">
                  {debate.forecast.direction} ·{" "}
                  {debate.forecast.probability_outperform !== null
                    ? `${(debate.forecast.probability_outperform * 100).toFixed(1)}% vs ${debate.forecast.benchmark}`
                    : t("common.abstained")}
                </span>
              </div>
              <p className="text-sm font-extrabold text-[#111111]">{debate.forecast.headline}</p>
              {debate.forecast.target_range && (
                <p className="text-xs font-bold text-[#111111]">
                  {t("debate.bandPrefix", {
                    low: debate.forecast.target_range.expected_return_low_pct,
                    high: debate.forecast.target_range.expected_return_high_pct,
                    pLow: formatINR(debate.forecast.target_range.target_price_low),
                    pHigh: formatINR(debate.forecast.target_range.target_price_high),
                  })}
                </p>
              )}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] font-medium text-[#5D6E1E]">
                <span>{t("debate.model")} {debate.forecast.model_version}</span>
                <span>{t("debate.baseClose")} {formatINR(debate.forecast.base_stock_close)}</span>
                <span>
                  {debate.forecast.benchmark}: {formatNumber(debate.forecast.base_benchmark_close)}
                </span>
                <span>{t("debate.evalOn")} {debate.forecast.evaluation_date}</span>
                {debate.forecast.walkforward_metrics && (
                  <span>
                    {t("debate.wfMetrics", {
                      brier: debate.forecast.walkforward_metrics.brier_score,
                      hit: (debate.forecast.walkforward_metrics.hit_rate * 100).toFixed(1),
                      n: debate.forecast.walkforward_metrics.sample_count,
                    })}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Consensus Judge Decision */}
          <div className="rounded-2xl border border-[#111111]/20 bg-[#F8F8F8] p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h4 className="flex items-center gap-2 text-sm font-extrabold text-[#111111]">
                  <Gavel className="h-4 w-4 text-[#5D6E1E]" />
                  {t("debate.judgeVerdict")}
                </h4>
                <p className="mt-0.5 text-[11px] font-medium text-[#595959]">
                  {t("debate.gateStats", {
                    verified: debate.gate_summary.verified_claims,
                    total: debate.gate_summary.total_agent_claims,
                    disagreements: debate.gate_summary.disagreements_preserved,
                    model: debate.judge.model_info,
                  })}
                </p>
              </div>
              <span
                className={`rounded-full px-3.5 py-1 text-xs font-extrabold tracking-wide ${
                  debate.judge.direction === "BULLISH"
                    ? "bg-[#C4EB2B] text-[#111111] border border-[#849C28]"
                    : debate.judge.direction === "BEARISH"
                      ? "bg-[#FEE2E2] text-[#B91C1C] border border-[#FECACA]"
                      : "bg-[#111111] text-[#FFFFFF]"
                }`}
              >
                {debate.judge.direction}
              </span>
            </div>

            <p className="text-sm font-semibold leading-relaxed text-[#111111]">{debate.judge.final_thesis}</p>
            <p className="text-xs text-[#5D6E1E]">
              <strong className="text-[#111111]">{t("debate.judgeReasoning")}</strong> {debate.judge.reasoning}
            </p>
            {debate.judge.degraded_agents && debate.judge.degraded_agents.length > 0 && (
              <div className="rounded-xl border border-[#F59E0B] bg-[#FEF3C7] px-3 py-2 text-xs font-bold text-[#92400E]">
                {t("debate.degradedNotice", { agents: debate.judge.degraded_agents.join(", ") })}
              </div>
            )}
            {debate.judge.weak_argument_challenges && debate.judge.weak_argument_challenges.length > 0 && (
              <div className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-3 text-xs space-y-1">
                <p className="font-extrabold text-[#111111]">{t("debate.weakChallenges")}</p>
                <ul className="list-disc pl-4 space-y-0.5 text-[#595959]">
                  {debate.judge.weak_argument_challenges.map((wc, i) => (
                    <li key={i}>{wc}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Key Disagreements Preserved */}
            {debate.judge.key_disagreements.length > 0 && (
              <div className="space-y-2">
                <h5 className="flex items-center gap-1.5 text-xs font-extrabold text-[#92400E]">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {t("debate.disagreementsTitle")}
                </h5>
                <div className="space-y-2">
                  {debate.judge.key_disagreements.map((d, i) => (
                    <div key={i} className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-3.5 text-xs space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-extrabold text-[#111111]">{d.topic}</span>
                        <span className="rounded-full bg-[#FEF3C7] px-2.5 py-0.5 text-[10px] font-bold uppercase text-[#92400E]">
                          {d.status}
                        </span>
                      </div>
                      <p className="text-[#5D6E1E]">
                        <strong>{t("debate.bullLabel")}</strong> {d.bull_view}
                      </p>
                      <p className="text-[#B91C1C]">
                        <strong>{t("debate.bearLabel")}</strong> {d.bear_view}
                      </p>
                      {d.quant_view && (
                        <p className="text-[#111111]">
                          <strong>{t("debate.quantLabel")}</strong> {d.quant_view}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid gap-3 text-xs md:grid-cols-2">
              <div className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-3.5">
                <p className="font-extrabold text-[#111111]">{t("debate.agreementsTitle")}</p>
                <ul className="mt-1.5 list-disc pl-4 space-y-1 text-[#595959]">
                  {debate.judge.areas_of_agreement.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-3.5">
                <p className="font-extrabold text-[#111111]">{t("debate.uncertaintiesTitle")}</p>
                <ul className="mt-1.5 list-disc pl-4 space-y-1 text-[#595959]">
                  {debate.judge.unresolved_uncertainties.map((item, i) => (
                    <li key={i}>{item}</li>
                  ))}
                </ul>
              </div>
            </div>

            {debate.judge.rejected_claims.length > 0 && (
              <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3.5 text-xs text-[#B91C1C]">
                <p className="flex items-center gap-1.5 font-extrabold">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {t("debate.rejectedTitle", { count: debate.judge.rejected_claims.length })}
                </p>
                <ul className="mt-1 list-disc pl-4 space-y-0.5 text-[#991B1B]">
                  {debate.judge.rejected_claims.map((rc, i) => (
                    <li key={i}>{rc}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {/* 3 Independent Agent Cards */}
          <div className="grid gap-4 lg:grid-cols-3">
            {renderAgentCard(debate.bull, "olive", TrendingUp)}
            {renderAgentCard(debate.bear, "rose", TrendingDown)}
            {renderAgentCard(debate.quant, "ink", Activity)}
          </div>
        </div>
      )}
    </div>
  );
}
