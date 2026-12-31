"""Security events, one line of JSON each, for the host's logs.

Never pass in sign-in codes, tokens, emails, keys, signatures or network addresses.
"""

import hashlib
import hmac
import json
import logging
import os
import time

from flask import current_app, has_request_context, request

log = logging.getLogger("sellar.security")

BLOCKED = frozenset({
    "token", "authorization", "secret", "password", "code", "test_code", "otp", "email",
    "device", "signature", "xdr", "receipt_key", "key", "easy_key", "ip",
})


def start_logging():
    """Hosts only show warnings unless a logger has its own output."""
    if not log.handlers:
        log.addHandler(logging.StreamHandler())
    log.setLevel(logging.INFO)
    log.propagate = False


def visitor_ip():
    """The visitor's network address when hosted. Vercel sets these headers itself, so they can't be faked."""
    if not os.environ.get("VERCEL"):
        return None
    forwarded = request.headers.get("X-Forwarded-For", "").split(",")[0]
    return (request.headers.get("X-Real-IP") or forwarded).strip() or "unknown"


def scramble_ip(ip):
    """The same visitor always gets the same code. Without the server's secret it can't be turned back."""
    if current_app.easy:
        return current_app.easy.scramble("visitor", ip)
    secret = os.environ.get("DATABASE_URL", "").encode()
    return hmac.new(secret, f"visitor:{ip}".encode(), hashlib.sha256).hexdigest()


def log_security_event(event, outcome="ok", actor=None, **details):
    entry = {"ts": round(time.time(), 3), "event": event, "outcome": outcome}
    if actor:
        entry["actor"] = actor[:16]
    if has_request_context():
        entry["method"] = request.method
        # The route's pattern, never the real path: receipt links have a secret in them.
        entry["route"] = request.url_rule.rule if request.url_rule else None
        ip = visitor_ip()
        if ip:
            entry["visitor"] = scramble_ip(ip)[:16]
    safe = {k: v if isinstance(v, (int, float)) else str(v)[:160]
            for k, v in details.items() if v is not None and k.lower() not in BLOCKED}
    if safe:
        entry["details"] = safe
    level = logging.INFO if outcome == "ok" else logging.WARNING
    log.log(level, json.dumps(entry, sort_keys=True, separators=(",", ":")))
