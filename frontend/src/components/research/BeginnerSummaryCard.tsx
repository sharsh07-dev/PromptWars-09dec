import { useState } from "react";
import { HelpCircle, Square, Volume2 } from "lucide-react";
import type { BeginnerExplanation } from "../../types/research";

interface BeginnerSummaryCardProps {
  beginner: BeginnerExplanation;
}

export function BeginnerSummaryCard({ beginner }: BeginnerSummaryCardProps) {
  const [summaryLang, setSummaryLang] = useState<"en" | "hi" | "mr">("en");
  const [isSpeaking, setIsSpeaking] = useState(false);

  const loc =
    summaryLang !== "en" && beginner.translations?.[summaryLang]
      ? beginner.translations[summaryLang]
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
    utter.lang = summaryLang === "hi" ? "hi-IN" : summaryLang === "mr" ? "mr-IN" : "en-IN";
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
          {(["en", "hi", "mr"] as const).map((lng) => (
            <button
              key={lng}
              type="button"
              onClick={() => {
                stopSpeech();
                setSummaryLang(lng);
              }}
              className={`rounded-full px-3 py-1 text-[11px] font-extrabold transition ${summaryLang === lng
                ? "bg-[#111111] text-[#FFFFFF]"
                : "bg-[#FFFFFF]/80 text-[#111111] hover:bg-[#FFFFFF]"
                }`}
            >
              {lng === "en" ? "English" : lng === "hi" ? "हिन्दी" : "मराठी"}
            </button>
          ))}
          <button
            type="button"
            onClick={handleSpeak}
            className="inline-flex items-center gap-1 rounded-full border border-[#111111] bg-[#FFFFFF] px-3 py-1 text-[11px] font-extrabold text-[#111111] hover:bg-[#111111] hover:text-[#FFFFFF]"
          >
            {isSpeaking ? <Square className="h-3 w-3" /> : <Volume2 className="h-3 w-3" />}
            {isSpeaking ? "Stop Audio" : "Read Aloud"}
          </button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 text-xs">
        <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#111111]">1. What Happened</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#111111]">
            {loc.what_happened.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#5D6E1E]">2. Why It Matters</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#111111]">
            {loc.why_it_matters.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#B91C1C]">3. What the Risks Are</h4>
          <ul className="list-disc pl-4 space-y-1 text-[#991B1B]">
            {loc.what_the_risks_are.map((item, i) => (
              <li key={i}>{item}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4 space-y-1.5">
          <h4 className="font-extrabold text-[#92400E]">4. What Remains Uncertain</h4>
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
              <h4 className="font-extrabold text-[#5D6E1E]">Verified Empirical Facts</h4>
              <ul className="list-disc pl-4 space-y-1 text-[#111111]">
                {(beginner.verified_facts ?? []).map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 space-y-1.5">
              <h4 className="font-extrabold text-[#111111]">Model Assumptions &amp; Opinions</h4>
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
          Plain-English Financial Glossary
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
