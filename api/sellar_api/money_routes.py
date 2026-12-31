"""Local prices for everyone, plus email accounts and test payments when switched on."""

import re
import secrets
import time
import uuid
from decimal import Decimal
from functools import wraps

from flask import Blueprint, current_app, g, jsonify, request
from psycopg import sql

from .auth import digest, signed_in, start_session
from .countries import COUNTRIES
from .easy import NothingMoved
from .limits import limit
from .routes import body, public_profile
from .security_log import log_security_event
from .validate import ApiError, choice

bp = Blueprint("money", __name__)

CODE_SECS = 600
CODE_TRIES = 5
MAX_PAYMENT = 10_000 * 10_000_000


@bp.get("/rates")
def rates():
    found, updated = current_app.rates.all()
    used = {c["currency"] for c in COUNTRIES.values()}
    return jsonify(rates={k: format(v, "f") for k, v in found.items() if k in used}, updated=updated)


def when_on(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if not current_app.easy:
            raise ApiError("Email accounts are not switched on here.", 404)
        return view(*args, **kwargs)

    return wrapper


def account():
    found = current_app.db.one("select * from email_accounts where address = %s", g.address)
    if not found:
        log_security_event("access.denied", "denied", actor=g.address, reason="not_email_account")
        raise ApiError("This is only for accounts that signed up with an email address.", 403)
    return found


# --- email accounts ---


def email_of(data):
    value = data.get("email")
    value = value.strip().lower() if isinstance(value, str) else ""
    if len(value) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        raise ApiError("Enter a valid email address.")
    return value


def caller(data):
    """Who is asking, as (scrambled email, scrambled browser). Neither is stored as it is."""
    email, device = email_of(data), data.get("device")
    if not isinstance(device, str) or not re.fullmatch(r"[0-9a-f]{64}", device):
        raise ApiError("Reload the page, then try again.")
    scramble = current_app.easy.scramble
    return scramble("email", email), scramble("device", device)


def account_of(who, device):
    found = current_app.db.one("select address, device_hash from email_accounts where who = %s", who)
    if found and not secrets.compare_digest(found["device_hash"], device):
        log_security_event("auth.email_device_mismatch", "denied")
        raise ApiError(
            "That address was used in another browser, and only that browser can open it. Make up a different one.", 403
        )
    return found


@bp.post("/auth/email")
@when_on
def email_code():
    """Nothing is emailed in the test version: the code comes back to be shown on screen."""
    who, device = caller(body())
    account_of(who, device)
    limit("code")
    code = f"{secrets.randbelow(1_000_000):06}"
    db = current_app.db
    db.run("delete from email_sign_ins where expires < %s", time.time())
    # Kept per browser, so nobody can use up or replace someone else's code.
    db.upsert(
        "email_sign_ins", "who",
        {"who": who + device, "code_hash": digest(who + device + code), "expires": time.time() + CODE_SECS, "tries": 0},
    )
    log_security_event("auth.email_code", "ok")
    return jsonify(test_code=code)


@bp.post("/auth/email/verify")
@when_on
def email_verify():
    data = body()
    (who, device), code = caller(data), data.get("code")
    if not isinstance(code, str):
        raise ApiError("Enter the 6-digit code.")
    db, key = current_app.db, who + device
    # Counting the try first means guesses can't be raced.
    found = db.one("update email_sign_ins set tries = tries + 1 where who = %s returning *", key)
    if not found or found["expires"] < time.time() or found["tries"] > CODE_TRIES:
        log_security_event("auth.email_verify", "failed", reason="expired_or_max_tries")
        raise ApiError("That code has expired. Ask for a new one.", 401)
    if not secrets.compare_digest(found["code_hash"], digest(key + code.strip())):
        log_security_event("auth.email_verify", "denied", reason="bad_code")
        raise ApiError("That code isn't right. Check it and try again.", 401)
    # Only the request that removes the code may continue, so it works once.
    if not db.run("delete from email_sign_ins where who = %s and code_hash = %s", key, found["code_hash"]):
        log_security_event("auth.email_verify", "failed", reason="already_used")
        raise ApiError("That code has expired. Ask for a new one.", 401)
    owner = account_of(who, device)
    if not owner:
        limit("account")
        try:
            address, locked = current_app.easy.new_wallet()
        except Exception:
            current_app.logger.exception("Could not set up a wallet")
            log_security_event("account.create", "error")
            raise ApiError("Couldn't set up your account just now. Please try again.", 503) from None
        db.insert(
            "email_accounts",
            {"who": who, "device_hash": device, "address": address, "secret": locked, "created_at": time.time()},
            sql.SQL("on conflict (who) do nothing"),
        )
        owner = account_of(who, device)  # checks again, in case another browser was faster
        log_security_event("account.create", "ok", actor=owner["address"])
    log_security_event("auth.email_verify", "ok", actor=owner["address"])
    return jsonify(**start_session(db, owner["address"]), profile=public_profile(owner["address"]))


@bp.post("/account/sign")
@when_on
@signed_in
def sign():
    limit("sign")
    mine = account()
    xdr = body().get("xdr")
    if not isinstance(xdr, str):
        raise ApiError("xdr is required")
    try:
        signed_xdr = current_app.easy.sign(xdr, g.address, mine["secret"])
    except ApiError:
        log_security_event("account.sign", "denied", actor=g.address)
        raise
    log_security_event("account.sign", "ok", actor=g.address)
    return jsonify(xdr=signed_xdr)


# --- test payments ---


def terms_of_payment(source):
    """What a payment would cost or pay, in the money of the person's own country."""
    kind = choice(source, "kind", ("in", "out"))
    raw = source.get("amount")
    if not isinstance(raw, str) or not re.fullmatch(r"[1-9]\d{0,17}", raw):
        raise ApiError("amount must be a whole number, as text")
    if int(raw) > MAX_PAYMENT:
        raise ApiError("The test payment partner handles up to $10,000 at a time.")
    country = COUNTRIES.get(public_profile(g.address)["country"])
    if not country:
        raise ApiError("Set your country in your profile first.", 403)
    local, rate = current_app.rates.local(int(raw), country["currency"], paying=kind == "in")
    if Decimal(local) <= 0:
        raise ApiError("That amount is too small.")
    return {
        "kind": kind, "amount": raw, "country": country["name"], "currency": country["currency"],
        "local_amount": local, "rate": rate,
    }, country["pay_in" if kind == "in" else "pay_out"]


@bp.get("/payments/quote")
@when_on
@signed_in
def quote():
    account()
    terms, methods = terms_of_payment(request.args)
    return jsonify(**terms, methods=methods)


SHOWN = ("id", "kind", "amount", "currency", "local_amount", "rate", "method", "status", "tx_hash", "created_at")


@bp.get("/payments")
@when_on
@signed_in
def payments():
    account()
    found = current_app.db.all(
        "select * from payments where address = %s order by created_at desc limit 50", g.address
    )
    return jsonify([{k: p[k] for k in SHOWN} for p in found])


@bp.post("/payments")
@when_on
@signed_in
def pay():
    mine, data, db = account(), body(), current_app.db
    try:
        payment_id = str(uuid.UUID(data.get("id")))
    except (ValueError, TypeError, AttributeError):
        raise ApiError("id must be a UUID") from None
    terms, methods = terms_of_payment(data)
    payment = {
        **terms, "id": payment_id, "address": g.address, "method": choice(data, "method", methods),
        "status": "pending", "tx_hash": None, "created_at": time.time(),
    }
    if data.get("local_amount") != terms["local_amount"]:
        raise ApiError("The exchange rate has just changed. Check the new amount and try again.", 409)
    limit("payment")
    # The same request sent twice must never move money twice.
    if not db.insert("payments", payment, sql.SQL("on conflict (id) do nothing")):
        raise ApiError("That payment was already sent. Check your payments before trying again.", 409)

    def finish(status, tx_hash=None):
        db.run("update payments set status = %s, tx_hash = %s where id = %s", status, tx_hash, payment_id)
        return {k: {**payment, "status": status, "tx_hash": tx_hash}[k] for k in SHOWN}

    easy, stroops = current_app.easy, int(terms["amount"])
    log_security_event("payment.attempt", "ok", actor=g.address, kind=terms["kind"], amount=terms["amount"])
    try:
        if terms["kind"] == "in":
            tx_hash = easy.pay_in(g.address, stroops)
        else:
            # Two at once from one wallet would get in each other's way on the network.
            with db.only_one(f"payout:{g.address}") as free:
                if not free:
                    raise NothingMoved("Another cash-out from this wallet is still going through")
                tx_hash = easy.pay_out(mine["secret"], stroops)
    except NothingMoved as error:
        finish("failed")
        log_security_event("payment.result", "failed", actor=g.address, kind=terms["kind"], status="failed")
        if "Error(Contract, #101)" in str(error):
            raise ApiError("You don't have that much to cash out.", 409) from None
        current_app.logger.warning("Test payment refused: %s", error)
        raise ApiError("The payment didn't go through, and no money moved. Please try again.", 502) from None
    except Exception:
        # It may still arrive, so don't invite a second try as if nothing happened.
        current_app.logger.exception("Test payment outcome unknown")
        log_security_event("payment.result", "error", actor=g.address, kind=terms["kind"], status="unknown")
        finish("unknown")
        raise ApiError("We can't tell yet if that payment went through. Check your balance first.", 502) from None
    log_security_event("payment.result", "ok", actor=g.address, kind=terms["kind"], status="done")
    return jsonify(finish("done", tx_hash)), 201
