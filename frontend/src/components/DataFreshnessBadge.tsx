import { AlertTriangle, CheckCircle2, Clock, XCircle } from "lucide-react";
import { useTranslation } from "../i18n";
import type { DataStatus } from "../types/market";
import { formatTimestamp } from "../lib/format";

interface Props {
  status: DataStatus;
  provider: string;
  eventTimestamp?: string | null;
  fetchedAt?: string | null;
  delaySeconds?: number | null;
  freshnessLabel?: string;
}

const STATUS_STYLES: Record<DataStatus, { bg: string; badge: string }> = {
  available: { bg: "bg-[#FFFFFF] border-[#849C28]", badge: "bg-[#C4EB2B] text-[#111111]" },
  delayed: { bg: "bg-[#FFFFFF] border-[#E5E5E5]", badge: "bg-[#111111] text-[#FFFFFF]" },
  stale: { bg: "bg-[#FFFBEB] border-[#F59E0B]", badge: "bg-[#FEF3C7] text-[#92400E]" },
  unavailable: { bg: "bg-[#FEF2F2] border-[#FECACA]", badge: "bg-[#FEE2E2] text-[#B91C1C]" },
};

export function DataFreshnessBadge({
  status,
  provider,
  eventTimestamp,
  fetchedAt,
  delaySeconds,
  freshnessLabel,
}: Props) {
  const { t } = useTranslation();
  const style = STATUS_STYLES[status];
  const Icon =
    status === "available"
      ? CheckCircle2
      : status === "delayed"
        ? Clock
        : status === "stale"
          ? AlertTriangle
          : XCircle;

  const delayText =
    delaySeconds !== null && delaySeconds !== undefined
      ? delaySeconds < 60
        ? `${delaySeconds}s`
        : `${Math.round(delaySeconds / 60)}m`
      : null;

  return (
    <div className={`rounded-xl border px-3.5 py-2.5 text-xs shadow-xs ${style.bg}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-bold ${style.badge}`}>
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          {t(`freshness.${status}`)}
        </span>
        <span className="rounded-md border border-[#E5E5E5] bg-[#F8F8F8] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#111111]">
          {t("freshness.sourcePrefix", { provider })}
        </span>
        {delayText && (
          <span className="font-medium text-[#595959]">{t("freshness.delayPrefix", { delay: delayText })}</span>
        )}
      </div>
      {freshnessLabel && <p className="mt-1.5 font-medium text-[#111111]">{freshnessLabel}</p>}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-[#595959]">
        {eventTimestamp && <span>{t("freshness.exchangeTime", { ts: formatTimestamp(eventTimestamp) })}</span>}
        {fetchedAt && <span>{t("freshness.retrieved", { ts: formatTimestamp(fetchedAt) })}</span>}
      </div>
    </div>
  );
}
