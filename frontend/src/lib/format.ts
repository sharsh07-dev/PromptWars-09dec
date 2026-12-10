import { translate } from "../i18n";
import { useAppStore, type LanguageCode } from "../store/useAppStore";

function resolveIntlLocale(lang?: LanguageCode): string {
  const active = lang ?? useAppStore.getState().language;
  if (active === "hi") return "hi-IN";
  if (active === "mr") return "mr-IN";
  return "en-IN";
}

export function formatINR(value: number | null | undefined, lang?: LanguageCode): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat(resolveIntlLocale(lang), {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatNumber(value: number | null | undefined, digits = 2, lang?: LanguageCode): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat(resolveIntlLocale(lang), {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits,
  }).format(value);
}

export function formatCompactNumber(value: number | null | undefined, lang?: LanguageCode): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return new Intl.NumberFormat(resolveIntlLocale(lang), {
    notation: "compact",
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatTimestamp(iso: string | null | undefined, lang?: LanguageCode): string {
  const active = lang ?? useAppStore.getState().language;
  if (!iso) return translate(active, "common.unavailable");
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleString(resolveIntlLocale(active), {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kolkata",
    }) + " IST"
  );
}
