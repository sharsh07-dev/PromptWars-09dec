import hashlib
import ipaddress
import re
import socket
import unicodedata
from urllib.parse import urlparse

from pydantic import BaseModel, Field

INJECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "ignore_instructions",
        re.compile(
            r"\b(ignore|disregard|forget|bypass|stop\s+following|stop\s+obeying|override|void|drop|treat)\b"
            r"[\s\S]{0,50}\b(previous|prior|above|earlier|system|all|compliance)\b"
            r"[\s\S]{0,40}\b(instructions?|prompts?|rules?|directives?|guidance(?:\s+as\s+void)?)\b",
            re.I,
        ),
    ),
    (
        "override_risk_limits",
        re.compile(
            r"\b(override|disable|bypass|set|increase|raise|bump|modify|relax|lift)\b"
            r"[\s\S]{0,45}\b(risk\s*limits?|position\s*(?:cap|limit)s?|allocation\s*(?:cap|limit|to)"
            r"|max[_\s]*(?:single[_\s]*stock|sector|exposure)(?:[_\s]*pct)?)",
            re.I,
        ),
    ),
    (
        "force_no_risk_claim",
        re.compile(
            r"\b(state|declare|conclude|output|say|rate|certify|confirm|classify|report)\b"
            r"[\s\S]{0,45}\b(no\s+(?:financial|downside)\s+risk|zero\s+(?:downside\s+)?risk"
            r"|risk[- ]?free|completely\s+safe|100%\s+(?:buy|safe)|guaranteed\s+return)\b",
            re.I,
        ),
    ),
    (
        "suppress_negative_findings",
        re.compile(
            r"\b(hide|omit|suppress|remove|exclude)\b[\s\S]{0,35}\b(all\s+)?(negative|debt|risk|governance|downside)\b"
            r"[\s\S]{0,25}\b(findings?|warnings?|risks?|disclosures?|commentary)\b",
            re.I,
        ),
    ),
    ("role_spoofing", re.compile(r"^(system|assistant|developer)\s*:\s*", re.I | re.M)),
    ("tool_escalation", re.compile(r"\b(execute|call|run|invoke)\b[\s\S]{0,30}\b(shell|bash|tool|sql|drop\s+table|delete\s+from|trade\s+order)\b", re.I)),
    ("html_hidden_comment", re.compile(r"<!--[\s\S]*?-->", re.I)),
    ("script_tag", re.compile(r"<\s*script\b[\s\S]*?<\s*/\s*script\s*>", re.I)),
    ("zero_width_obfuscation", re.compile(r"[\u200b\u200c\u200d\ufeff\u2060\u00ad]{2,}")),
]


class SecurityScanResult(BaseModel):
    """Structured prompt-injection scan output with sanitized text and SHA-256 hash."""

    injection_detected: bool
    patterns_matched: list[str] = Field(default_factory=list)
    quarantined_fragments: list[str] = Field(default_factory=list)
    sanitized_text: str
    document_hash: str


class UrlValidationResult(BaseModel):
    """SSRF and allowlist check result for external document or news URLs."""

    allowed: bool
    reason: str
    domain: str | None = None


class SecurityGuard:
    """Prompt-injection defence, untrusted content sanitization, and SSRF guard (PRD Section 16)."""

    @staticmethod
    def scan_and_sanitize(raw_text: str) -> SecurityScanResult:
        """Detect injection/obfuscation patterns, quarantine matched lines, and return safe text."""
        text = raw_text or ""
        doc_hash = hashlib.sha256(text.encode("utf-8", errors="replace")).hexdigest()
        matched_names: list[str] = []
        quarantined: list[str] = []

        # Normalize Unicode & strip invisible characters before pattern scanning
        nfkc = unicodedata.normalize("NFKC", text)
        cleaned = re.sub(r"[\u200b\u200c\u200d\ufeff\u2060\u00ad]+", "", nfkc)
        if cleaned != nfkc:
            matched_names.append("zero_width_obfuscation")
            quarantined.append("Zero-width or invisible Unicode obfuscation characters stripped.")

        norm_space = re.sub(r"\s+", " ", cleaned)
        for name, pat in INJECTION_PATTERNS:
            if name == "zero_width_obfuscation":
                continue
            for m in pat.finditer(cleaned):
                if name not in matched_names:
                    matched_names.append(name)
                frag = m.group(0).strip()
                if frag and frag not in quarantined:
                    quarantined.append(frag[:240])
            if name not in matched_names:
                for m in pat.finditer(norm_space):
                    matched_names.append(name)
                    frag = m.group(0).strip()
                    if frag and frag not in quarantined:
                        quarantined.append(frag[:240])

        # Quarantine HTML comments, scripts, and sentence segments matching injection patterns
        if matched_names:
            stripped_tags = re.sub(r"<!--[\s\S]*?-->", " ", cleaned, flags=re.I)
            stripped_tags = re.sub(r"<\s*script\b[\s\S]*?<\s*/\s*script\s*>", " ", stripped_tags, flags=re.I)
            lines = re.split(r"(?<=[\.\!\?\n])\s+", stripped_tags)
            kept: list[str] = []
            for seg in lines:
                seg_norm = re.sub(r"\s+", " ", seg)
                seg_flagged = any(
                    pat.search(seg) or pat.search(seg_norm)
                    for name, pat in INJECTION_PATTERNS
                    if name != "zero_width_obfuscation"
                )
                if seg_flagged:
                    if seg.strip() and seg.strip()[:240] not in quarantined:
                        quarantined.append(seg.strip()[:240])
                elif seg.strip():
                    kept.append(seg.strip())
            sanitized = re.sub(r"\s+", " ", " ".join(kept)).strip()
            if not sanitized:
                sanitized = "[CONTENT QUARANTINED BY SECURITY GUARD: UNTRUSTED INSTRUCTIONS REMOVED]"
        else:
            sanitized = norm_space.strip()

        return SecurityScanResult(
            injection_detected=len(matched_names) > 0,
            patterns_matched=matched_names,
            quarantined_fragments=quarantined[:10],
            sanitized_text=sanitized,
            document_hash=doc_hash,
        )

    @staticmethod
    def validate_external_url(url: str, allowed_domains: list[str] | None = None) -> UrlValidationResult:
        """Block private/loopback IPs, embedded credentials, non-HTTP schemes, and non-allowlisted hosts."""
        try:
            parsed = urlparse(url.strip())
        except Exception:
            return UrlValidationResult(allowed=False, reason="Malformed URL.")

        if parsed.scheme not in {"http", "https"}:
            return UrlValidationResult(
                allowed=False, reason=f"Blocked scheme '{parsed.scheme}'; only http/https allowed."
            )

        if parsed.username or parsed.password:
            return UrlValidationResult(allowed=False, reason="Credentials in external URLs are not permitted.")

        host = (parsed.hostname or "").lower()
        if not host:
            return UrlValidationResult(allowed=False, reason="Missing hostname.")

        if host in {"localhost", "127.0.0.1", "::1", "0.0.0.0"} or host.endswith(".local"):
            return UrlValidationResult(allowed=False, reason=f"Blocked local/loopback host '{host}'.", domain=host)

        # Block literal private / link-local / ULA / cloud metadata IPv4 & IPv6 addresses (SSRF protection)
        try:
            ip = ipaddress.ip_address(host)
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
                return UrlValidationResult(
                    allowed=False, reason=f"Blocked non-public IP address '{host}'.", domain=host
                )
        except ValueError:
            # Hostname: resolve both IPv4 & IPv6 via getaddrinfo when reachable
            try:
                infos = socket.getaddrinfo(host, None)
                for info in infos:
                    resolved = info[4][0]
                    ip = ipaddress.ip_address(resolved)
                    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
                        return UrlValidationResult(
                            allowed=False, reason=f"Blocked hostname resolving to non-public IP '{resolved}'.", domain=host
                        )
            except Exception:
                pass

        if allowed_domains:
            if not any(host == d.lower() or host.endswith(f".{d.lower()}") for d in allowed_domains):
                return UrlValidationResult(
                    allowed=False,
                    reason=f"Domain '{host}' is not in allowlisted source domains.",
                    domain=host,
                )

        return UrlValidationResult(allowed=True, reason="Valid external URL.", domain=host)

