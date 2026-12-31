import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from decimal import Decimal

from flask import Blueprint, Response, current_app, g, jsonify, request
from psycopg import sql

from .auth import bearer_token, current_address, end_session, new_challenge, signed_in, verify_challenge
from .countries import COUNTRIES
from .limits import limit
from .security_log import log_security_event
from .sync import terms_match
from .validate import (
    STROOPS, ApiError, address, choice, clean_jpeg, hashes, integer, iso, money, plain, text,
)

SHA256_HEX = re.compile(r"[0-9a-f]{64}")

bp = Blueprint("api", __name__)

CATEGORIES = ("Food & Agro", "Textiles", "Beauty", "Building", "Electronics", "Home")
UNITS = ("bag", "carton", "piece", "kg", "tonne", "yard", "litre")
MAX_PHOTOS = 4  # on a listing, or added at one time
MAX_EVIDENCE = 12  # from each side of an order
MAX_PHOTO_BYTES = 1_000_000
DAILY_PHOTOS = 60  # for each wallet
# Free storage is 1 GB, and going over it switches every photo off for a month.
MAX_STORED_BYTES = 800_000_000


def body():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        raise ApiError("Expected a JSON object")
    return data


def sha256(value):
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def canonical(data):
    return json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(",", ":"))


def public_profiles(addrs):
    """Profiles by address, in one query. Unknown wallets get empty fields."""
    addrs = list(set(addrs))
    blank = {"name": None, "country": None, "city": None, "about": None, "role": None}
    out = {addr: {"address": addr, **blank} for addr in addrs}
    for row in current_app.db.all("select * from profiles where address = any(%s)", addrs):
        out[row["address"]] = row
    return out


def public_profile(addr):
    return public_profiles([addr])[addr]


def reputation(addr):
    try:
        return current_app.chain.reputation(addr)
    except Exception:
        current_app.logger.exception("Could not read reputation")
        return None  # the UI shows "unavailable", never a made-up zero


# --- network and sign-in ---------------------------------------------------


@bp.get("/health")
def health():
    return jsonify(ok=True)


@bp.get("/config")
def config():
    return jsonify(
        **current_app.chain.public_config(),
        countries=list(COUNTRIES.values()),
        easy=bool(current_app.easy),
        categories=CATEGORIES,
        units=UNITS,
    )


@bp.post("/auth/challenge")
def challenge():
    limit("auth_challenge")
    return jsonify(new_challenge(current_app.db, body().get("address")))


@bp.post("/auth/verify")
def verify():
    limit("auth_verify")
    data = body()
    result = verify_challenge(current_app.db, data.get("nonce"), data.get("signature"))
    return jsonify(**result, profile=public_profile(result["address"]))


@bp.post("/auth/logout")
@signed_in
def logout():
    end_session(current_app.db, bearer_token())
    log_security_event("auth.logout", "ok", actor=g.address)
    return "", 204


# --- profiles --------------------------------------------------------------


@bp.get("/me")
@signed_in
def me():
    return jsonify(public_profile(g.address))


@bp.put("/me")
@signed_in
def update_me():
    data = body()
    profile = {
        "name": text(data, "name", 80),
        "country": choice(data, "country", COUNTRIES),
        "city": text(data, "city", 60),
        "about": text(data, "about", 400, required=False),
        "role": choice(data, "role", ("buyer", "supplier")),
    }
    current_app.db.upsert("profiles", "address", {"address": g.address, **profile})
    log_security_event("profile.update", "ok", actor=g.address, role=profile["role"])
    return jsonify(public_profile(g.address))


@bp.get("/suppliers/<addr>")
def supplier(addr):
    addr = address(addr)
    items = current_app.db.all(
        "select * from listings where supplier = %s and active order by created_at desc", addr
    )
    return jsonify(
        **public_profile(addr),
        reputation=reputation(addr),
        listings=show_listings(items),
    )


# --- photos ----------------------------------------------------------------


def own_photos(data, low, high):
    """Photo hashes from a request, all uploaded by the person asking."""
    wanted = hashes(data, "photos", low, high)
    found = current_app.db.all(
        "select hash from photos where owner = %s and hash = any(%s)", g.address, wanted
    )
    if len(found) != len(wanted):
        raise ApiError("One of those photos wasn't uploaded. Please add it again.")
    return wanted


def send_photo(digest, cache):
    return Response(
        current_app.photos.get(digest),
        mimetype="image/jpeg",
        headers={
            "Cache-Control": cache,
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'",
        },
    )


@bp.post("/photos")
@signed_in
def upload_photo():
    """Takes the JPEG itself as the request body. Nobody else sees it until it is used."""
    request.max_content_length = MAX_PHOTO_BYTES
    db = current_app.db
    recent = db.one(
        "select count(*) as n from photos where owner = %s and created_at > %s",
        g.address, time.time() - 86_400,
    )
    if recent["n"] >= DAILY_PHOTOS:
        log_security_event("rate_limit", "rate_limited", actor=g.address, kind="photos")
        raise ApiError("You've added a lot of photos today. Try again tomorrow.", 429)
    data = clean_jpeg(request.get_data())
    digest = hashlib.sha256(data).hexdigest()
    already_stored = db.one("select 1 from photos where hash = %s limit 1", digest)
    if not already_stored:
        stored = db.one("select coalesce(sum(size), 0) as n from (select distinct on (hash) size from photos) p")["n"]
        if stored >= MAX_STORED_BYTES:
            log_security_event("photo.upload", "denied", actor=g.address, reason="storage_full")
            raise ApiError("Photo storage is full, so new photos can't be added right now.", 507)
        current_app.photos.put(digest, data)
    db.insert(
        "photos",
        {"hash": digest, "owner": g.address, "size": len(data), "created_at": time.time()},
        sql.SQL("on conflict do nothing"),
    )
    log_security_event("photo.upload", "ok", actor=g.address, size=len(data))
    return jsonify(hash=digest), 201


@bp.get("/photos/<digest>")
def listing_photo(digest):
    """Product photos are public. Evidence is not, and is served per order below."""
    if not SHA256_HEX.fullmatch(digest):
        raise ApiError("Photo not found.", 404)
    if not current_app.db.one("select 1 from listings where photos @> array[%s] limit 1", digest):
        raise ApiError("Photo not found.", 404)
    return send_photo(digest, "public, max-age=31536000, s-maxage=31536000, immutable")


# --- listings --------------------------------------------------------------


LISTING_FIELDS = (
    "id", "title", "description", "category", "unit", "unit_price", "min_quantity", "lead_days", "photos",
)


def show_listings(items):
    people = public_profiles(x["supplier"] for x in items)
    return [
        {**{k: x[k] for k in LISTING_FIELDS}, "supplier": people[x["supplier"]]} for x in items
    ]


def show_listing(item):
    return show_listings([item])[0]


def find_listing(listing_id):
    if not isinstance(listing_id, str):
        raise ApiError("listing_id is required")
    item = current_app.db.one("select * from listings where id = %s and active", listing_id)
    if not item:
        raise ApiError("That listing is no longer available.", 404)
    return item


@bp.get("/listings")
def listings():
    where, args = "active", []
    category = request.args.get("category")
    if category in CATEGORIES:
        where += " and category = %s"
        args.append(category)
    words = request.args.get("q", "").strip()[:80].lower()
    if words:
        # strpos, not like: a "%" typed in the search box is just a character.
        where += " and (strpos(lower(title), %s) > 0 or strpos(lower(description), %s) > 0)"
        args += [words, words]
    items = current_app.db.all(
        f"select * from listings where {where} order by created_at desc limit 100", *args  # nosec B608 - only fixed text is joined
    )
    return jsonify(show_listings(items))


@bp.get("/listings/<listing_id>")
def listing(listing_id):
    item = find_listing(listing_id)
    return jsonify(**show_listing(item), reputation=reputation(item["supplier"]))


@bp.post("/listings")
@signed_in
def create_listing():
    limit("listing")
    if public_profile(g.address)["role"] != "supplier":
        raise ApiError("Set up a supplier profile before listing products.", 403)
    data = body()
    item = {
        "id": secrets.token_hex(6),
        "supplier": g.address,
        "title": text(data, "title", 100),
        "description": text(data, "description", 1000),
        "category": choice(data, "category", CATEGORIES),
        "unit": choice(data, "unit", UNITS),
        "unit_price": plain(money(data, "unit_price")),
        "min_quantity": integer(data, "min_quantity", 1, 1_000_000),
        "lead_days": integer(data, "lead_days", 1, 60),
        "photos": own_photos(data, 1, MAX_PHOTOS),
        "active": True,
        "created_at": time.time(),
    }
    current_app.db.insert("listings", item)
    log_security_event("listing.create", "ok", actor=g.address, listing_id=item["id"])
    return jsonify(show_listing(item)), 201


@bp.put("/listings/<listing_id>/photos")
@signed_in
def update_listing_photos(listing_id):
    """Orders already placed keep the photos in their agreement."""
    limit("listing")
    item = find_listing(listing_id)
    if item["supplier"] != g.address:
        log_security_event("access.denied", "denied", actor=g.address, listing_id=listing_id)
        raise ApiError("Listing not found.", 404)
    photos = own_photos(body(), 1, MAX_PHOTOS)
    current_app.db.run("update listings set photos = %s where id = %s", photos, listing_id)
    log_security_event("listing.photos_update", "ok", actor=g.address, listing_id=listing_id)
    return jsonify(show_listing({**item, "photos": photos}))


@bp.delete("/listings/<listing_id>")
@signed_in
def remove_listing(listing_id):
    limit("listing")
    done = current_app.db.run(
        "update listings set active = false where id = %s and supplier = %s", listing_id, g.address
    )
    if not done:
        raise ApiError("Listing not found.", 404)
    log_security_event("listing.delete", "ok", actor=g.address, listing_id=listing_id)
    return "", 204


# --- orders ----------------------------------------------------------------


def dispute_rule():
    config = current_app.chain.public_config()
    needed, total = config["approvals_needed"], len(config["arbiters"])
    if needed > 1:
        return f"Disputes are decided by Sellar's arbiters, who may split the payment. {needed} of {total} must agree."
    return "Disputes are decided by the Sellar arbiter, who may split the payment."


@bp.post("/terms")
@signed_in
def create_terms():
    """Write up the agreement. The buyer's wallet then locks its hash on-chain."""
    limit("terms")
    data = body()
    item = find_listing(data.get("listing_id"))
    buyer = public_profile(g.address)
    if not buyer["name"]:
        raise ApiError("Complete your profile before ordering.", 403)
    if item["supplier"] == g.address:
        raise ApiError("You cannot order from yourself.")
    # The contract only blocks the shared account, not the people behind it.
    if is_arbiter(g.address) or is_arbiter(item["supplier"]):
        raise ApiError("Arbiters can't buy or sell on Sellar.", 403)
    quantity = integer(data, "quantity", item["min_quantity"], 1_000_000)
    days = integer(data, "delivery_days", item["lead_days"], 90)
    inspection_days = integer(data, "inspection_days", 1, 14)
    total = Decimal(item["unit_price"]) * quantity
    # A little under the contract's 90-day ceiling, whose clock may differ from ours.
    deliver_by = int(time.time()) + days * 86_400 - 600
    seller = public_profile(item["supplier"])
    document = canonical(
        {
            "version": 2,
            "product": item["title"],
            "description": item["description"],
            # Hashes of the photos the buyer saw, so they can't be swapped later.
            "photos": item["photos"],
            "unit": item["unit"],
            "unit_price": item["unit_price"],
            "quantity": quantity,
            "total": plain(total),
            "currency": "tUSD (test token, no value)",
            "buyer": {k: buyer[k] for k in ("address", "name", "city", "country")},
            "supplier": {k: seller[k] for k in ("address", "name", "city", "country")},
            "deliver_to": text(data, "deliver_to", 200),
            "deliver_by": iso(deliver_by),
            "inspection_days": inspection_days,
            "notes": text(data, "notes", 500, required=False),
            "rules": [
                "Before acceptance, either party may cancel for a full refund.",
                "If goods are not shipped by the deadline, the buyer may take a full refund.",
                "After shipment, either party may open a dispute until payment is released.",
                "If the buyer does nothing, the supplier may claim payment once the deadline "
                "and inspection period have both passed.",
                dispute_rule(),
            ],
            # Makes the hash unguessable, so the public chain reveals nothing.
            "nonce": secrets.token_hex(16),
        }
    )
    terms = {
        "terms_hash": sha256(document),
        "document": document,
        "listing_id": item["id"],
        "title": item["title"],
        "buyer": g.address,
        "supplier": item["supplier"],
        "amount": str(int(total * STROOPS)),
        "deliver_by": deliver_by,
        "inspection_secs": inspection_days * 86_400,
        "receipt_key": secrets.token_urlsafe(18),
        "created_at": time.time(),
    }
    current_app.db.insert("terms", terms)
    log_security_event("terms.create", "ok", actor=g.address, listing_id=item["id"], amount=terms["amount"])
    return (
        jsonify(
            document=document,
            terms_hash=terms["terms_hash"],
            supplier=terms["supplier"],
            amount=terms["amount"],
            deliver_by=deliver_by,
            inspection_secs=terms["inspection_secs"],
        ),
        201,
    )


def orders_terms(orders):
    """The agreement behind each order, by order number, in one query."""
    hashes = [o["terms_hash"] for o in orders]
    rows = current_app.db.all("select * from terms where terms_hash = any(%s)", hashes)
    saved = {t["terms_hash"]: t for t in rows}
    return {
        o["id"]: saved[o["terms_hash"]]
        for o in orders
        if o["terms_hash"] in saved and terms_match(saved[o["terms_hash"]], o)
    }


def is_arbiter(addr):
    return bool(addr) and addr in current_app.chain.public_config()["arbiters"]


def show_orders(orders):
    terms = orders_terms(orders)
    people = public_profiles(a for o in orders for a in (o["buyer"], o["supplier"]))
    return [
        {
            **o,
            "title": terms[o["id"]]["title"] if o["id"] in terms else None,
            "buyer_profile": people[o["buyer"]],
            "supplier_profile": people[o["supplier"]],
        }
        for o in orders
    ]


def show_full_order(order):
    db = current_app.db
    terms = orders_terms([order]).get(order["id"])
    shipment = db.one(
        "select document from shipments where order_id = %s and shipment_hash = %s",
        order["id"],
        order["shipment_hash"],
    )
    return {
        **show_orders([order])[0],
        "document": terms["document"] if terms else None,
        "receipt_key": terms["receipt_key"] if terms else None,
        "events": db.all("select * from events where order_id = %s order by id", order["id"]),
        "shipment": shipment["document"] if shipment else None,
    }


def find_order(order_id):
    fresh = current_app.syncer.run()
    order = current_app.db.one("select * from orders where id = %s", order_id)
    if not order:
        raise ApiError("Order not found.", 404)
    return order, fresh


def in_status(order, *allowed):
    """Our copy can be a couple of seconds old, so ask the network before refusing."""
    if order["status"] in allowed:
        return True
    try:
        latest = current_app.syncer.refresh(order["id"])
    except Exception:
        raise ApiError("Can't reach the Stellar network. Try again in a moment.", 503)
    return bool(latest) and latest["status"] in allowed


def party_order(order_id):
    order, fresh = find_order(order_id)
    allowed = g.address in (order["buyer"], order["supplier"])
    # The arbiter sees an order's paperwork only once it has been disputed.
    if not allowed and is_arbiter(g.address):
        allowed = order["status"] in ("Disputed", "Resolved")
    if not allowed:
        log_security_event("access.denied", "denied", actor=g.address, order_id=order_id)
        raise ApiError("Order not found.", 404)
    return order, fresh


@bp.post("/sync")
def sync():
    limit("sync")
    return jsonify(fresh=current_app.syncer.run(force=bool(current_address())))


@bp.get("/orders")
@signed_in
def orders():
    fresh = current_app.syncer.run()
    where = "buyer = %s or supplier = %s"
    if is_arbiter(g.address):
        where += " or status = 'Disputed'"
    found = current_app.db.all(
        f"select * from orders where {where} order by created_at desc limit 200", g.address, g.address  # nosec B608 - only fixed text is joined
    )
    return jsonify(orders=show_orders(found), fresh=fresh)


@bp.get("/orders/<int:order_id>")
@signed_in
def order(order_id):
    found, fresh = party_order(order_id)
    statements = current_app.db.all(
        "select author, body as text, created_at as at from statements"
        " where order_id = %s order by created_at",
        order_id,
    )
    evidence = current_app.db.all(
        "select author, photo, caption, created_at as at from evidence where order_id = %s order by id",
        order_id,
    )
    extra = {}
    if judges(found):
        extra["decisions"] = current_app.db.all(
            "select author, to_buyer, nonce, expires_ledger, signature, created_at as at"
            " from decisions where order_id = %s order by created_at",
            order_id,
        )
    return jsonify(**show_full_order(found), fresh=fresh, statements=statements, evidence=evidence, **extra)


@bp.post("/orders/<int:order_id>/shipment")
@signed_in
def add_shipment(order_id):
    """Save shipment details and return the hash the supplier will sign."""
    limit("order_write")
    found, _ = find_order(order_id)
    if g.address != found["supplier"]:
        log_security_event("access.denied", "denied", actor=g.address, order_id=order_id, action="shipment")
        raise ApiError("Only the supplier can add shipment details.", 403)
    if not in_status(found, "Accepted"):
        raise ApiError("This order is not waiting for shipment.", 409)
    data = body()
    document = canonical(
        {
            "order_id": order_id,
            "carrier": text(data, "carrier", 80),
            "tracking": text(data, "tracking", 80),
            "note": text(data, "note", 300, required=False),
            "photos": own_photos(data, 0, MAX_PHOTOS),
            "nonce": secrets.token_hex(16),
        }
    )
    digest = sha256(document)
    # Keyed by hash: only the version the supplier signs is ever shown.
    current_app.db.insert(
        "shipments", {"order_id": order_id, "shipment_hash": digest, "document": document}
    )
    log_security_event("order.shipment", "ok", actor=g.address, order_id=order_id)
    return jsonify(document=document, shipment_hash=digest), 201


@bp.post("/orders/<int:order_id>/statements")
@signed_in
def add_statement(order_id):
    """Each side's account of a dispute, for the arbiter to read."""
    limit("order_write")
    found, _ = party_order(order_id)
    if not in_status(found, "Shipped", "Disputed"):
        raise ApiError("Statements can only be added while a dispute is possible.", 409)
    said = current_app.db.one(
        "select count(*) as n from statements where order_id = %s and author = %s", order_id, g.address
    )
    if said["n"] >= 20:
        raise ApiError("Statement limit reached for this order.", 429)
    current_app.db.insert(
        "statements",
        {
            "order_id": order_id,
            "author": g.address,
            "body": text(body(), "text", 1000),
            "created_at": time.time(),
        },
    )
    log_security_event("order.statement", "ok", actor=g.address, order_id=order_id)
    return "", 201


def judges(order):
    """Nobody judges their own trade."""
    return is_arbiter(g.address) and g.address not in (order["buyer"], order["supplier"])


@bp.post("/orders/<int:order_id>/decisions")
@signed_in
def add_decision(order_id):
    """Pass one arbiter's signed split to the others. Stellar checks it, not us."""
    limit("order_write")
    found, _ = party_order(order_id)
    if not judges(found):
        log_security_event("access.denied", "denied", actor=g.address, order_id=order_id, action="decision")
        raise ApiError("Only arbiters can decide a dispute.", 403)
    if not in_status(found, "Disputed"):
        raise ApiError("This dispute has already been settled.", 409)
    data = body()
    try:
        to_buyer, nonce = int(str(data["to_buyer"])), int(str(data["nonce"]))
        signature = base64.b64decode(data["signature"], validate=True)
    except (KeyError, TypeError, ValueError):
        raise ApiError("That approval isn't complete.")
    if not 0 <= to_buyer <= int(found["amount"]) or not -(2**63) <= nonce < 2**63 or len(signature) != 64:
        raise ApiError("That approval isn't valid.")
    current_app.db.insert(
        "decisions",
        {
            "order_id": order_id,
            "author": g.address,
            "to_buyer": str(to_buyer),
            "nonce": str(nonce),
            "expires_ledger": integer(data, "expires_ledger", 1, 2**32 - 1),
            "signature": base64.b64encode(signature).decode(),
            "created_at": time.time(),
        },
        sql.SQL(
            "on conflict (order_id, author) do update set to_buyer = excluded.to_buyer, nonce = excluded.nonce,"
            " expires_ledger = excluded.expires_ledger, signature = excluded.signature, created_at = excluded.created_at"
        ),
    )
    return "", 201


@bp.post("/orders/<int:order_id>/evidence")
@signed_in
def add_evidence(order_id):
    """Photos from either side: what arrived, a waybill, a delivery receipt."""
    limit("order_write")
    found, _ = party_order(order_id)
    if g.address not in (found["buyer"], found["supplier"]):
        log_security_event("access.denied", "denied", actor=g.address, order_id=order_id, action="evidence")
        raise ApiError("Only the buyer and supplier can add evidence.", 403)
    if not in_status(found, "Shipped", "Disputed"):
        raise ApiError("Evidence can only be added after shipping and before the payment is settled.", 409)
    data = body()
    photos = own_photos(data, 1, MAX_PHOTOS)
    caption = text(data, "caption", 200, required=False)
    added = current_app.db.one(
        "select count(*) as n from evidence where order_id = %s and author = %s", order_id, g.address
    )
    if added["n"] + len(photos) > MAX_EVIDENCE:
        raise ApiError(f"Each side can add up to {MAX_EVIDENCE} photos to an order.", 429)
    for photo in photos:
        current_app.db.insert(
            "evidence",
            {
                "order_id": order_id,
                "author": g.address,
                "photo": photo,
                "caption": caption,
                "created_at": time.time(),
            },
            sql.SQL("on conflict do nothing"),
        )
    log_security_event("order.evidence", "ok", actor=g.address, order_id=order_id, count=len(photos))
    return "", 201


@bp.get("/orders/<int:order_id>/photos/<digest>")
@signed_in
def order_photo(order_id, digest):
    """Evidence, for the people on the order and, in a dispute, the arbiter."""
    if not SHA256_HEX.fullmatch(digest):
        raise ApiError("Photo not found.", 404)
    found, _ = party_order(order_id)
    shipment = None
    if found["shipment_hash"]:
        row = current_app.db.one(
            "select document from shipments where order_id = %s and shipment_hash = %s",
            order_id,
            found["shipment_hash"],
        )
        shipment = row["document"] if row else None
    shown = digest in json.loads(shipment).get("photos", []) if shipment else False
    if not shown and not current_app.db.one(
        "select 1 from evidence where order_id = %s and photo = %s", order_id, digest
    ):
        raise ApiError("Photo not found.", 404)
    return send_photo(digest, "private, max-age=3600")


@bp.get("/receipts/<int:order_id>/<key>")
def receipt(order_id, key):
    """Anyone holding the private link can check a trade, without signing in."""
    found, fresh = find_order(order_id)
    terms = orders_terms([found]).get(order_id)
    if not terms or not hmac.compare_digest(terms["receipt_key"].encode(), key.encode()):
        log_security_event("access.denied", "denied", order_id=order_id, reason="bad_receipt_key")
        raise ApiError("Receipt not found.", 404)
    return jsonify(**show_full_order(found), fresh=fresh)
