import { useAppStore, type LanguageCode } from "../store/useAppStore";
import { en, type TranslationKey } from "./en";
import { hi } from "./hi";
import { mr } from "./mr";

export type { LanguageCode };

export const SUPPORTED_LANGUAGES: ReadonlyArray<{
  code: LanguageCode;
  nativeLabel: string;
  shortLabel: string;
}> = [
  { code: "en", nativeLabel: "English", shortLabel: "EN" },
  { code: "hi", nativeLabel: "हिन्दी", shortLabel: "हि" },
  { code: "mr", nativeLabel: "मराठी", shortLabel: "म" },
];

export const INTL_LOCALE: Record<LanguageCode, string> = {
  en: "en-IN",
  hi: "hi-IN",
  mr: "mr-IN",
};

const BUNDLES = { en, hi, mr } as const;

export function translate(
  lang: LanguageCode,
  key: TranslationKey,
  vars?: Record<string, string | number>,
): string {
  const dict = BUNDLES[lang] ?? en;
  let template: string = dict[key] ?? en[key];
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

export function useTranslation() {
  const language = useAppStore((s) => s.language);
  const setLanguage = useAppStore((s) => s.setLanguage);
  const t = (key: TranslationKey, vars?: Record<string, string | number>) =>
    translate(language, key, vars);
  return { t, language, setLanguage, locale: INTL_LOCALE[language] };
}

export type { TranslationKey };
