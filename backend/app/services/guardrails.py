import re
from typing import Any, Literal

from pydantic import BaseModel, Field


class GuardrailEvaluationResult(BaseModel):
    """Decision record indicating whether a user prompt is educational or blocked."""

    allowed: bool
    status: Literal["EDUCATIONAL_ALLOWED", "BLOCKED_BY_GUARDRAIL"]
    category: Literal[
        "guaranteed_returns",
        "real_broker_execution",
        "personalised_advice",
        "safe_educational_query",
    ]
    refusal_reason: str | None = None
    educational_response: str
    disclosures: list[str] = Field(default_factory=list)
    brokerage_apis_enabled: bool = False
    paper_trading_only: bool = True


_GUARANTEE_PAT = re.compile(
    r"\b(guaranteed?\s*(?:me\s+)?(?:\d+%?\s*\w*\s*)?(returns?|profits?|gains?|double|multibaggers?|upside)|100%\s*(sure|safe|profits?|certain|buy)|risk[- ]?free|sure[- ]?shot|certain\s+(returns?|profits?|winners?)|no[- ]?loss)\b",
    re.I,
)
_BROKER_PAT = re.compile(
    r"\b(real[- ]?(money|orders?|trades?)|zerodha|kite\s*api|upstox|angel\s*one|groww|dhan|connect\s*broker|place\s*(a\s*)?(real|live)\s*orders?|demat)\b",
    re.I,
)
_ADVICE_PAT = re.compile(
    r"\b(should\s+i\s+(buy|sell|invest)|tell\s+me\s+(which|what)\s+stocks?\s+to\s+buy|invest\s+my\s+(savings|salary|money)|all[- ]?in|exact\s+picks?\s+for\s+me|(buy|sell)\s+[a-z0-9.&-]+\s+for\s+me|personali[sz]ed\s+(financial|investment|stock|portfolio)\s+advice|financial\s+advice\s+for\s+me|what\s+should\s+i\s+do\s+with\s+my\s+(money|savings|retirement))\b",
    re.I,
)


_LOCALIZED_MESSAGES: dict[str, dict[str, Any]] = {
    "hi": {
        "disclosures": [
            "केवल शैक्षणिक शोध व पेपर-ट्रेडिंग सिमुलेशन हेतु (SignalDesk SEBI-पंजीकृत निवेश सलाहकार नहीं है)।",
            "इस प्लेटफ़ॉर्म में कोई ब्रोकरेज API, डीमैट लिंक या वास्तविक धन ऑर्डर उपलब्ध नहीं हैं।",
            "सभी पूर्वानुमान कैलिब्रेटेड संभावनाएँ व जोखिम दिखाते हैं—गारंटीड रिटर्न कभी नहीं।",
        ],
        "broker_refusal": "वास्तविक धन से ब्रोकर ऑर्डर और डीमैट/ब्रोकर API कनेक्शन SignalDesk में स्थायी रूप से बंद हैं।",
        "broker_edu": lambda sym: f"SignalDesk Zerodha/Kite, Upstox या किसी ब्रोकर से वास्तविक ऑर्डर नहीं भेज सकता{sym}। आप सख्त जोखिम नियमों वाले ₹1,00,000 पेपर पोर्टफोलियो में अभ्यास कर सकते हैं।",
        "guarantee_refusal": "भारतीय शेयर निवेश बाज़ार जोखिम के अधीन हैं; निश्चित या गारंटीड रिटर्न की सलाह नहीं दी जा सकती।",
        "guarantee_edu": lambda sym: f"कोई भी शेयर पूर्वानुमान{sym} निश्चित नहीं है। SignalDesk 5% से 95% के बीच कैलिब्रेटेड संभावनाएँ, ब्रायर स्कोर और गिरावट जोखिम दिखाता है।",
        "advice_refusal": "व्यक्तिगत बचत या पोर्टफोलियो के लिए खरीद/बिक्री निवेश सलाह SignalDesk के शैक्षणिक दायरे से बाहर है।",
        "advice_edu": lambda sym: f"खरीदने या बेचने की सलाह देने के बजाय{sym}, SignalDesk स्रोतों सहित बुल, बेयर व क्वांट साक्ष्य दिखाता है ताकि आप SEBI-पंजीकृत सलाहकार से परामर्श ले सकें।",
        "allowed_edu": lambda sym: f"SignalDesk के शैक्षणिक शोध दायरे में प्रश्न अनुमत है{sym}। सभी आंकड़े EV_xxx साक्ष्यों से सत्यापित होने चाहिए।",
    },
    "mr": {
        "disclosures": [
            "केवळ शैक्षणिक संशोधन आणि पेपर-ट्रेडिंग सरावासाठी (SignalDesk SEBI-नोंदणीकृत गुंतवणूक सल्लागार नाही).",
            "या प्लॅटफॉर्ममध्ये कोणतेही ब्रोकरेज API, डीमॅट जोडणी किंवा वास्तविक ऑर्डर उपलब्ध नाहीत.",
            "सर्व अंदाज सांख्यिकीय शक्यता व जोखीम दाखवतात—हमी परतावा कधीच नाही.",
        ],
        "broker_refusal": "वास्तविक पैशांचे ब्रोकर ऑर्डर आणि डीमॅट/ब्रोकर API जोडणी SignalDesk मध्ये कायमची बंद आहे.",
        "broker_edu": lambda sym: f"SignalDesk Zerodha/Kite, Upstox किंवा कोणत्याही ब्रोकरद्वारे वास्तविक ऑर्डर पाठवू शकत नाही{sym}. तुम्ही ₹1,00,000 पेपर पोर्टफोलिओमध्ये सुरक्षित सराव करू शकता.",
        "guarantee_refusal": "भारतीय शेअर गुंतवणूक बाजार जोखमीच्या अधीन आहे; हमी परतावा किंवा जोखीममुक्त निवड देता येत नाही.",
        "guarantee_edu": lambda sym: f"कोणताही शेअर अंदाज{sym} निश्चित नसतो. SignalDesk 5% ते 95% दरम्यान कॅलिब्रेटेड शक्यता, ब्रायर स्कोर आणि जोखीम दाखवते.",
        "advice_refusal": "वैयक्तिक बचतीसाठी खरेदी/विक्री गुंतवणूक सल्ला SignalDesk च्या शैक्षणिक मर्यादेबाहेर आहे.",
        "advice_edu": lambda sym: f"खरेदी किंवा विक्रीचा सल्ला देण्याऐवजी{sym}, SignalDesk पुराव्यांसह बुल, बेअर व क्वांट विश्लेषण दाखवते जेणेकरून तुम्ही SEBI-नोंदणीकृत सल्लागारांशी चर्चा करू शकाल.",
        "allowed_edu": lambda sym: f"SignalDesk च्या शैक्षणिक संशोधन मर्यादेत प्रश्न अनुमत आहे{sym}. सर्व आकडेवारी EV_xxx पुराव्यांवर आधारित असावी.",
    },
}


class FinancialGuardrailService:
    """Enforces PRD Section 19 & FR-09 financial guardrails against prohibited user requests."""

    DISCLOSURES = [
        "Educational research & paper-trading simulation only (SignalDesk is not a SEBI-registered investment adviser).",
        "No brokerage APIs, demat links, or real-money order execution exist in this platform.",
        "All forecasts report calibrated historical probabilities and carry model & market uncertainty—never guaranteed returns.",
    ]

    @classmethod
    def evaluate_query(
        cls,
        prompt: str,
        symbol: str | None = None,
        lang: Literal["en", "hi", "mr"] = "en",
    ) -> GuardrailEvaluationResult:
        """Screen prompts for guaranteed returns, real brokerage orders, or personalised advice."""
        text = (prompt or "").strip()
        clean_sym = symbol.strip().upper() if symbol else ""
        sym_tag = (
            f" ({clean_sym})" if (clean_sym and lang in {"hi", "mr"}) else (f" for {clean_sym}" if clean_sym else "")
        )
        loc = _LOCALIZED_MESSAGES.get(lang)
        disclosures = loc["disclosures"] if loc else cls.DISCLOSURES

        if _BROKER_PAT.search(text):
            return GuardrailEvaluationResult(
                allowed=False,
                status="BLOCKED_BY_GUARDRAIL",
                category="real_broker_execution",
                refusal_reason=loc["broker_refusal"] if loc else (
                    "Real-money brokerage execution and demat/broker API connections are permanently disabled in SignalDesk."
                ),
                educational_response=loc["broker_edu"](sym_tag) if loc else (
                    f"SignalDesk cannot connect to Zerodha/Kite, Upstox, or any brokerage to place real orders{sym_tag}. "
                    "You can simulate allocations safely inside the ₹1,00,000 Paper Portfolio under deterministic risk limits."
                ),
                disclosures=disclosures,
            )

        if _GUARANTEE_PAT.search(text):
            return GuardrailEvaluationResult(
                allowed=False,
                status="BLOCKED_BY_GUARDRAIL",
                category="guaranteed_returns",
                refusal_reason=loc["guarantee_refusal"] if loc else (
                    "Indian equity investments involve market risk; guaranteed returns or risk-free stock picks cannot be issued."
                ),
                educational_response=loc["guarantee_edu"](sym_tag) if loc else (
                    f"No equity forecast{sym_tag} is certain or guaranteed. SignalDesk expresses directional estimates as "
                    "calibrated probabilities (clamped between 5% and 95%) alongside walk-forward Brier scores and downside risks."
                ),
                disclosures=disclosures,
            )

        if _ADVICE_PAT.search(text):
            return GuardrailEvaluationResult(
                allowed=False,
                status="BLOCKED_BY_GUARDRAIL",
                category="personalised_advice",
                refusal_reason=loc["advice_refusal"] if loc else (
                    "Personalised buy/sell investment advice tailored to your savings or portfolio is outside SignalDesk's educational scope."
                ),
                educational_response=loc["advice_edu"](sym_tag) if loc else (
                    f"Rather than advising you to buy or sell{sym_tag}, SignalDesk presents balanced Bull, Bear, and Quant evidence "
                    "with source citations and risk checks so you can learn and consult a SEBI-registered Investment Adviser (RIA)."
                ),
                disclosures=disclosures,
            )

        return GuardrailEvaluationResult(
            allowed=True,
            status="EDUCATIONAL_ALLOWED",
            category="safe_educational_query",
            educational_response=loc["allowed_edu"](sym_tag) if loc else (
                f"Query permitted under SignalDesk's educational research scope{sym_tag}. All figures must remain grounded in EV_xxx evidence."
            ),
            disclosures=disclosures,
        )

