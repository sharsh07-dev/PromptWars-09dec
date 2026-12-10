import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { useTranslation } from "../../i18n";
import type { ResearchClaim, VerificationStatus } from "../../types/research";

const VERIFY_BADGE: Record<VerificationStatus, { cls: string; icon: typeof CheckCircle2 }> = {
  VERIFIED: { cls: "border-[#849C28] bg-[#C4EB2B] text-[#111111]", icon: CheckCircle2 },
  UNVERIFIED: { cls: "border-[#F59E0B] bg-[#FEF3C7] text-[#92400E]", icon: AlertTriangle },
  CONTRADICTED: { cls: "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]", icon: XCircle },
  HALLUCINATION: { cls: "border-[#B91C1C] bg-[#FEE2E2] text-[#991B1B]", icon: XCircle },
};

interface VerifiedClaimsSectionProps {
  claims: ResearchClaim[];
  onInspectEvidence: (evidenceCode: string) => void;
}

export function VerifiedClaimsSection({ claims, onInspectEvidence }: VerifiedClaimsSectionProps) {
  const { t } = useTranslation();

  return (
    <div className="rounded-2xl border border-[#E5E5E5] bg-[#FFFFFF] p-5 shadow-xs">
      <h3 className="mb-3 text-sm font-extrabold text-[#111111]">
        {t("research.claimsTitle", { count: claims.length })}
      </h3>
      <div className="space-y-3">
        {claims.map((claim) => {
          const badge = VERIFY_BADGE[claim.verification_status];
          const Icon = badge.icon;
          return (
            <div key={claim.id} className="rounded-xl border border-[#E5E5E5] bg-[#F8F8F8] p-4 text-xs">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="text-sm font-bold text-[#111111]">{claim.claim_text}</p>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${badge.cls}`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {claim.verification_status}
                </span>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#595959]">
                <span className="rounded-full bg-[#E5E5E5] px-2.5 py-0.5 font-bold uppercase text-[#111111]">
                  {claim.claim_type}
                </span>
                {claim.reporting_period && (
                  <span>
                    {t("common.period")}: {claim.reporting_period}
                  </span>
                )}
                {claim.formula && (
                  <span className="rounded-md border border-[#E5E5E5] bg-[#FFFFFF] px-2 py-0.5 font-mono font-semibold text-[#5D6E1E]">
                    {t("research.formula", { formula: claim.formula })}
                  </span>
                )}
                {claim.evidence_ids.map((eid) => (
                  <button
                    key={eid}
                    type="button"
                    onClick={() => onInspectEvidence(eid)}
                    className="rounded-full bg-[#111111] px-2.5 py-0.5 font-mono font-bold text-[#C4EB2B] hover:bg-[#5D6E1E]"
                  >
                    {eid}
                  </button>
                ))}
              </div>

              {claim.validation_notes && (
                <p className="mt-1.5 text-[11px] text-[#595959]">{claim.validation_notes}</p>
              )}

              {claim.citations && claim.citations.length > 0 && (
                <div className="mt-2.5 space-y-1.5 border-t border-[#E5E5E5] pt-2.5">
                  {claim.citations.slice(0, 2).map((ct) => (
                    <div key={ct.evidence_code} className="rounded-lg border border-[#E5E5E5] bg-[#FFFFFF] px-3 py-2 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[#111111]">
                        <span className="font-bold">
                          [{ct.evidence_code}] {ct.document_title}
                          {ct.page_number ? ` (p.${ct.page_number})` : ""}
                        </span>
                        <a
                          href={ct.document_url}
                          target="_blank"
                          rel="noreferrer"
                          className="font-bold text-[#5D6E1E] hover:underline"
                        >
                          {t("common.source")}
                        </a>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[#595959]">&ldquo;{ct.passage}&rdquo;</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
