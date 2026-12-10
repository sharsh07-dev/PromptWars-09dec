import { useState } from "react";
import { HelpCircle, Square, Volume2 } from "lucide-react";
import { SUPPORTED_LANGUAGES, useTranslation } from "../../i18n";
import type { BeginnerExplanation } from "../../types/research";

interface BeginnerSummaryCardProps {
  beginner: BeginnerExplanation;
}

export function BeginnerSummaryCard({ beginner }: BeginnerSummaryCardProps) {
  const { t, language, setLanguage } = useTranslation();
  const [isSpeaking, setIsSpeaking] = useState(false);

  const loc =
    language !== "en" && beginner.translations?.[language]
      ? beginner.translations[language]
      : beginner;

  const stopSpeech = () => {
    if (isSpeaking && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
      setIsSpeaking(false);
    }
  };

  const handleSpeak = () => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    if (isSpeaking) {
      stopSpeech();
      return;
    }
    const textToRead = [
      loc.headline,
      ...loc.what_happened,
      ...loc.why_it_matters,
      ...loc.what_the_risks_are,
      ...loc.what_remains_uncertain,
    ].join(". ");
    const utter = new SpeechSynthesisUtterance(textToRead);
    utter.lang = language === "hi" ? "hi-IN" : language === "mr" ? "mr-IN" : "en-IN";
    utter.onend = () => setIsSpeaking(false);
    utter.onerror = () => setIsSpeaking(false);
    window.speechSynthesis.cancel();
    setIsSpeaking(true);
    window.speechSynthesis.speak(utter);
  };

  return (
    <div className="rounded-2xl border-2 border-[#C4EB2B] bg-[#FFFFFF] p-5 shadow-xs space-y-4">
      <div className="rounded-xl bg-[#C4EB2B] p-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 className="text-base font-extrabold text-[#111111]">{loc.headline}</h3>
          <p className="mt-1 text-xs font-semibold text-[#5D6E1E]">{loc.educational_disclosure}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {SUPPORTED_LANGUAGES.map((opt) => (
            <button
              key={opt.code}
              type="button"
              onClick={() => {
                stopSpeech();
                setLanguage(opt.code);
              }}
              className={`rounded-full px-3 py-1 text-[11px] font-extrabold transition ${
                language === opt.code
                  ? "bg-[#111111] text-[#FFFFFF]"
                  : "bg-[#FFFFFF]/80 text-[#111111] hover:bg-[#FFFFFF]"
              }`}
            >
              {opt.nativeLabel}
            </button>
          ))}
          <button
            type="button"
            onClick={handleSpeak}
            className="inline-flex items-center gap-1 rounded-full border border-[#111111] bg-[#FFFFFF] px-3 py-1 text-[11px] font-extrabold text-[#111111] hover:bg-[#111111] hover:text-[#FFFFFF]"
          >
            {isSpeaking ? <Square className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
            {isSpeaking ? t("research.stopAudio") : t("research.readAloud")}
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 text-xs">
        <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#111111]">{t("research.whatHappened")}</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#111111]">
            {loc.what_happened.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#5D6E1E]">{t("research.whyMatters")}</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#111111]">
            {loc.why_it_matters.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#B91C1C]">{t("research.whatRisks")}</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#991B1B]">
            {loc.what_the_risks_are.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#92400E]">{t("research.whatUncertain")}</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#92400E]">
            {loc.what_remains_uncertain.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
      </div>

      {((beginner.verified_facts && beginner.verified_facts.length > 0) ||
        (beginner.assumptions_and_opinions && beginner.assumptions_and_opinions.length > 0)) && (
          <div className="grid gap-4 md:grid-cols-2 text-xs">
            <div className="rounded-xl border border-[#849C28]/45 bg-[#C4EB2B]/15 p-4 space-y-1.5">
              <h4 className="font-extrabold text-[#5D6E1E]">{t("research.verifiedFacts")}</h4>
              <ul className="list-disc pl-4 space-y-1 text-[#111111]">
                {(beginner.verified_facts ?? []).map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 space-y-1.5">
              <h4 className="font-extrabold text-[#111111]">{t("research.modelAssumptions")}</h4>
              <ul className="list-disc pl-4 space-y-1 text-[#595959]">
                {(beginner.assumptions_and_opinions ?? []).map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

      <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 text-xs space-y-2.5">
        <h4 className="flex items-center gap-1.5 font-extrabold text-[#111111]">
          <HelpCircle className="h-3.5 w-3.5 text-[#5D6E1E]" />
          {t("research.glossaryTitle")}
        </h4>
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {beginner.glossary.map((g) => (
            <div key={g.term} className="rounded-xl border border-[#E5E5E5] bg-[#FFFFFF] p-3">
              <p className="font-extrabold text-[#5D6E1E]">{g.term}</p>
              <p className="mt-0.5 text-[11px] text-[#595959]">{g.plain_meaning}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
