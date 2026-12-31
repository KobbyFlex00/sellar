"""Structured JSON security event logging for Sellar API.

Events go to stdout/stderr via Python's logging system so Vercel Runtime Logs
capture them automatically. Never pass tokens, OTP codes, emails, device secrets,
private keys, signatures, or raw IP addresses into this logger.
"""

import hashlib
import json
import logging
import os
import time

from flask import has_request_context, request

log = logging.getLogger("sellar.security")

_BLOCKED_KEYS = frozenset({
    "token", "authorization", "secret", "password", "code", "test_code",
    "otp", "email", "device", "signature", "xdr", "receipt_key", "key", "easy_key",
})


def visitor_ip():
    """Return the caller IP when behind Vercel or an explicitly trusted proxy."""
    if not (os.environ.get("VERCEL") or os.environ.get("TRUST_PROXY")):
        return None
    if not has_request_context():
        return None
    real_ip = request.headers.get("X-Real-IP", "").strip()
    if real_ip:
        return real_ip
    return request.headers.get("X-Forwarded-For", "").split(",")[0].strip() or "unknown"


def _scrub(value):
    if isinstance(value, str):
        return value[:160]
    if isinstance(value, (int, float, bool)) or value is None:
        return value
    return str(value)[:160]


def _hash_ip(easy=None):
    ip = visitor_ip()
    if not ip:
        return None
    if easy is not None:
        return easy.scramble("visitor", ip)[:16]
    return hashlib.sha256(ip.encode("utf-8")).hexdigest()[:16]


def log_security_event(event, outcome="ok", actor=None, easy=None, **details):
    """Emit a single structured JSON security event without sensitive values."""
    payload = {
        "ts": round(time.time(), 3),
        "event": event,
        "outcome": outcome,
    }
    if actor:
        payload["actor"] = actor[:16] if len(actor) > 20 else actor
    ip_hash = _hash_ip(easy)
    if ip_hash:
        payload["ip_hash"] = ip_hash
    if has_request_context():
        payload["method"] = request.method
        payload["path"] = request.path[:120]
    safe = {
        k: _scrub(v)
        for k, v in details.items()
        if k.lower() not in _BLOCKED_KEYS and v is not None
    }
    if safe:
        payload["details"] = safe
    level = logging.WARNING if outcome in ("denied", "failed", "rate_limited", "error") else logging.INFO
    log.log(level, json.dumps(payload, sort_keys=True, separators=(",", ":")))
