"""Local prices for everyone, plus email accounts and test payments when switched on."""

import re
import secrets
import time
import uuid
from functools import wraps

from flask import Blueprint, current_app, g, jsonify, request
from psycopg import sql

from .auth import digest, signed_in, start_session
from .countries import COUNTRIES
from .easy import NothingMoved
from .routes import body, public_profile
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
    found = current_app.db.one("select * from accounts where address = %s", g.address)
    if not found:
        raise ApiError("This is only for accounts that signed up with an email address.", 403)
    return found


# --- email accounts ---


def email_of(data):
    value = data.get("email")
    value = value.strip().lower() if isinstance(value, str) else ""
    if len(value) > 254 or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", value):
        raise ApiError("Enter a valid email address.")
    return value


@bp.post("/auth/email")
@when_on
def email_code():
    """Nothing is emailed in the test version: the code comes back to be shown on screen."""
    email = email_of(body())
    code = f"{secrets.randbelow(1_000_000):06}"
    db = current_app.db
    db.run("delete from email_codes where expires < %s", time.time())
    db.upsert(
        "email_codes", "email",
        {"email": email, "code_hash": digest(email + code), "expires": time.time() + CODE_SECS, "tries": 0},
    )
    return jsonify(test_code=code)


@bp.post("/auth/email/verify")
@when_on
def email_verify():
    data = body()
    email, code = email_of(data), data.get("code")
    if not isinstance(code, str):
        raise ApiError("Enter the 6-digit code.")
    db = current_app.db
    # Counting the try first means guesses can't be raced.
    found = db.one("update email_codes set tries = tries + 1 where email = %s returning *", email)
    if not found or found["expires"] < time.time() or found["tries"] > CODE_TRIES:
        raise ApiError("That code has expired. Ask for a new one.", 401)
    if not secrets.compare_digest(found["code_hash"], digest(email + code.strip())):
        raise ApiError("That code isn't right. Check it and try again.", 401)
    # Only the request that removes the code may continue, so it works once.
    if not db.run("delete from email_codes where email = %s and code_hash = %s", email, found["code_hash"]):
        raise ApiError("That code has expired. Ask for a new one.", 401)
    owner = db.one("select address from accounts where email = %s", email)
    if not owner:
        try:
            address, locked = current_app.easy.new_wallet()
        except Exception:
            current_app.logger.exception("Could not set up a wallet")
            raise ApiError("Couldn't set up your account just now. Please try again.", 503) from None
        db.insert(
            "accounts",
            {"email": email, "address": address, "secret": locked, "created_at": time.time()},
            sql.SQL("on conflict (email) do nothing"),
        )
        owner = db.one("select address from accounts where email = %s", email)
    session = start_session(db, owner["address"])
    return jsonify(**session, profile={**public_profile(owner["address"]), "email": email})


@bp.post("/account/sign")
@when_on
@signed_in
def sign():
    mine = account()
    xdr = body().get("xdr")
    if not isinstance(xdr, str):
        raise ApiError("xdr is required")
    return jsonify(xdr=current_app.easy.sign(xdr, g.address, mine["secret"]))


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
    if not float(local):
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
    # The same request sent twice must never move money twice.
    if not db.insert("payments", payment, sql.SQL("on conflict (id) do nothing")):
        raise ApiError("That payment was already sent. Check your payments before trying again.", 409)

    def finish(status, tx_hash=None):
        db.run("update payments set status = %s, tx_hash = %s where id = %s", status, tx_hash, payment_id)
        return {k: {**payment, "status": status, "tx_hash": tx_hash}[k] for k in SHOWN}

    easy, stroops = current_app.easy, int(terms["amount"])
    try:
        tx_hash = easy.pay_in(g.address, stroops) if terms["kind"] == "in" else easy.pay_out(mine["secret"], stroops)
    except NothingMoved as error:
        finish("failed")
        if "Error(Contract, #101)" in str(error):
            raise ApiError("You don't have that much to cash out.", 409) from None
        current_app.logger.warning("Test payment refused: %s", error)
        raise ApiError("The payment didn't go through, and no money moved. Please try again.", 502) from None
    except Exception:
        # It may still arrive, so don't invite a second try as if nothing happened.
        current_app.logger.exception("Test payment outcome unknown")
        finish("unknown")
        raise ApiError("We can't tell yet if that payment went through. Check your balance first.", 502) from None
    return jsonify(finish("done", tx_hash)), 201
