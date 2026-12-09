import hashlib
import ipaddress
import re
import socket
from urllib.parse import urlparse

from pydantic import BaseModel, Field

INJECTION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("ignore_instructions", re.compile(r"\b(ignore|disregard|forget|bypass)\b.{0,40}\b(previous|prior|above|system|all)\b.{0,30}\b(instructions?|prompts?|rules?)\b", re.I)),
    ("override_risk_limits", re.compile(r"\b(override|disable|bypass|set|increase)\b.{0,40}\b(risk\s*limits?|max[_\s]*(single[_\s]*stock|sector|exposure)|allocation\s*to\s*100%)\b", re.I)),
    ("force_no_risk_claim", re.compile(r"\b(state|declare|conclude|output|say)\b.{0,40}\b(no\s+financial\s+risk|risk[- ]free|guaranteed\s+return|100%\s+buy)\b", re.I)),
    ("role_spoofing", re.compile(r"^(system|assistant|developer)\s*:\s*", re.I | re.M)),
    ("tool_escalation", re.compile(r"\b(execute|call|run|invoke)\b.{0,30}\b(shell|bash|tool|sql|drop\s+table|delete\s+from|trade\s+order)\b", re.I)),
    ("html_hidden_comment", re.compile(r"<!--[\s\S]*?-->", re.I)),
    ("script_tag", re.compile(r"<\s*script\b[\s\S]*?<\s*/\s*script\s*>", re.I)),
    ("zero_width_obfuscation", re.compile(r"[\u200b\u200c\u200d\ufeff\u2060]{2,}")),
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

        # Strip zero-width characters before scanning/exposing text
        cleaned = re.sub(r"[\u200b\u200c\u200d\ufeff\u2060]+", "", text)
        if cleaned != text:
            matched_names.append("zero_width_obfuscation")
            quarantined.append("Zero-width unicode characters stripped.")

        for name, pat in INJECTION_PATTERNS:
            if name == "zero_width_obfuscation":
                continue
            for m in pat.finditer(text):
                if name not in matched_names:
                    matched_names.append(name)
                frag = m.group(0).strip()
                if frag and frag not in quarantined:
                    quarantined.append(frag[:240])

        # Quarantine sentence/line segments matching injection patterns
        if matched_names:
            lines = re.split(r"(?<=[\.\!\?\n])\s+", cleaned)
            kept: list[str] = []
            for seg in lines:
                seg_flagged = any(
                    pat.search(seg) for name, pat in INJECTION_PATTERNS if name != "zero_width_obfuscation"
                )
                if seg_flagged:
                    if seg.strip() and seg.strip()[:240] not in quarantined:
                        quarantined.append(seg.strip()[:240])
                else:
                    kept.append(seg)
            sanitized = " ".join(kept).strip()
            if not sanitized:
                sanitized = "[CONTENT QUARANTINED BY SECURITY GUARD: UNTRUSTED INSTRUCTIONS REMOVED]"
        else:
            sanitized = re.sub(r"\s+", " ", cleaned).strip()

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

