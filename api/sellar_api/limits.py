"""How much one visitor, and everyone together, can ask of the hosted site."""

import os
import time

from flask import current_app

from .security_log import log_security_event, scramble_ip, visitor_ip
from .validate import ApiError

DAY = 86_400
MINUTE = 60
# (most per visitor, most for everyone, in this many seconds). Judges may share one connection.
LIMITS = {
    "code": (150, 5_000, DAY),
    "account": (30, 500, DAY),
    "payment": (100, 2_000, DAY),
    "auth_challenge": (60, 1_500, MINUTE),
    "auth_verify": (60, 1_500, MINUTE),
    "sign": (60, 1_500, MINUTE),
    "sync": (30, 600, MINUTE),
    "terms": (30, 600, MINUTE),
    "listing": (20, 400, MINUTE),
    "order_write": (40, 1_000, MINUTE),
}


def limit(kind):
    """Count one use, or refuse it. Off on your own computer."""
    if not os.environ.get("VERCEL"):
        return
    db, now, who = current_app.db, time.time(), scramble_ip(visitor_ip())
    each, everyone, window = LIMITS[kind]
    db.run("delete from uses where kind = %s and at < %s", kind, now - window)
    # Adding it before counting means a burst can't slip through together.
    use = db.one("insert into uses (kind, who, at) values (%s, %s, %s) returning id", kind, who, now)["id"]
    used = db.one("select count(*) as all, count(*) filter (where who = %s) as mine from uses where kind = %s", who, kind)
    if used["mine"] > each or used["all"] > everyone:
        db.run("delete from uses where id = %s", use)
        log_security_event("rate_limit", "rate_limited", kind=kind)
        if window == MINUTE:
            raise ApiError("Too many requests. Please wait a minute and try again.", 429)
        raise ApiError("This free test version has reached its limit for today. Please try again tomorrow.", 429)
