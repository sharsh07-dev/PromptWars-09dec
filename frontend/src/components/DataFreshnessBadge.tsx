import { AlertTriangle, CheckCircle2, Clock, XCircle } from "lucide-react";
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

const STATUS_STYLES: Record<DataStatus, { bg: string; text: string; label: string }> = {
  available: {
    bg: "bg-emerald-500/10 border-emerald-500/30",
    text: "text-emerald-300",
    label: "Live / Recent",
  },
  delayed: {
    bg: "bg-sky-500/10 border-sky-500/30",
    text: "text-sky-300",
    label: "Delayed Feed",
  },
  stale: {
    bg: "bg-amber-500/15 border-amber-500/40",
    text: "text-amber-300",
    label: "Stale Data",
  },
  unavailable: {
    bg: "bg-rose-500/15 border-rose-500/40",
    text: "text-rose-300",
    label: "Unavailable",
  },
};

export function DataFreshnessBadge({
  status,
  provider,
  eventTimestamp,
  fetchedAt,
  delaySeconds,
  freshnessLabel,
}: Props) {
  const style = STATUS_STYLES[status];
  const Icon =
    status === "available"
      ? CheckCircle2
      : status === "delayed"
        ? Clock
        : status === "stale"
          ? AlertTriangle
          : XCircle;

  return (
    <div className={`rounded-lg border px-3 py-2 text-xs ${style.bg}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1.5 font-semibold ${style.text}`}>
          <Icon className="h-3.5 w-3.5" />
          {style.label}
        </span>
        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-slate-300">
          Source: {provider}
        </span>
        {delaySeconds !== null && delaySeconds !== undefined && (
          <span className="text-slate-400">
            Delay: {delaySeconds < 60 ? `${delaySeconds}s` : `${Math.round(delaySeconds / 60)}m`}
          </span>
        )}
      </div>
      {freshnessLabel && <p className="mt-1 text-slate-300">{freshnessLabel}</p>}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-slate-400">
        {eventTimestamp && <span>Exchange time: {formatTimestamp(eventTimestamp)}</span>}
        {fetchedAt && <span>Retrieved: {formatTimestamp(fetchedAt)}</span>}
      </div>
    </div>
  );
}

