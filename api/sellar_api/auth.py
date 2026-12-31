"""Sign in by signing a one-time message with a Stellar wallet (SEP-53)."""

import base64
import binascii
import hashlib
import os
import secrets
import time
from functools import wraps

from flask import current_app, g, request
from stellar_sdk import Keypair
from stellar_sdk.exceptions import BadSignatureError

from .security_log import log_security_event
from .validate import ApiError, address, iso

CHALLENGE_SECS = 300
SESSION_SECS = 12 * 3600


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _domain_line():
    domain = (
        os.environ.get("APP_DOMAIN")
        or os.environ.get("VERCEL_PROJECT_PRODUCTION_URL")
        or os.environ.get("VERCEL_URL")
    )
    if domain:
        return f"Domain: {domain.strip()}\n"
    return ""


def new_challenge(db, raw_address):
    addr = address(raw_address)
    nonce = secrets.token_hex(16)
    now = time.time()
    expires = now + CHALLENGE_SECS
    message = (
        "Sign in to Sellar\n"
        f"{_domain_line()}"
        f"Address: {addr}\n"
        f"Nonce: {nonce}\n"
        f"Issued: {iso(now)}\n"
        f"Expires: {iso(expires)}\n"
        "This does not move any money."
    )
    # Tidy up as we go, so old sign-ins never fill the database.
    db.run("delete from challenges where expires < %s", now)
    db.run("delete from sessions where expires < %s", now)
    db.insert(
        "challenges",
        {"nonce": nonce, "address": addr, "message": message, "expires": expires},
    )
    log_security_event("auth.challenge", "ok", actor=addr)
    return {"nonce": nonce, "message": message}


def start_session(db, address):
    token = secrets.token_urlsafe(32)
    # Only a hash is stored, so a database leak does not leak sessions.
    db.insert(
        "sessions",
        {"token_hash": digest(token), "address": address, "expires": time.time() + SESSION_SECS},
    )
    return {"token": token, "address": address}


def end_session(db, token):
    if not token:
        return 0
    return db.run("delete from sessions where token_hash = %s", digest(token))


def verify_challenge(db, nonce, signature):
    if not isinstance(nonce, str) or not isinstance(signature, str):
        raise ApiError("nonce and signature are required")
    # Removing it first makes each challenge usable once, even in a race.
    found = db.one("delete from challenges where nonce = %s returning *", nonce)
    if not found or found["expires"] < time.time():
        log_security_event("auth.verify", "failed", reason="expired_or_missing")
        raise ApiError("Sign-in request expired. Please try again.", 401)
    try:
        raw = base64.b64decode(signature, validate=True)
        Keypair.from_public_key(found["address"]).verify_message(found["message"], raw)
    except (BadSignatureError, binascii.Error, ValueError):
        log_security_event("auth.verify", "denied", actor=found["address"], reason="bad_signature")
        raise ApiError("That signature does not match the wallet.", 401) from None
    log_security_event("auth.verify", "ok", actor=found["address"])
    return start_session(db, found["address"])


def bearer_token():
    header = request.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return None
    return header[7:]


def current_address():
    token = bearer_token()
    if not token:
        return None
    found = current_app.db.one("select * from sessions where token_hash = %s", digest(token))
    if not found or found["expires"] < time.time():
        return None
    return found["address"]


def signed_in(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        g.address = current_address()
        if not g.address:
            raise ApiError("Please sign in.", 401)
        return view(*args, **kwargs)

    return wrapper
