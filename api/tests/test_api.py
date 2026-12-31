import base64
import hashlib
import json
import os
import time

import pytest
from stellar_sdk import Keypair

from sellar_api import create_app
from sellar_api.chain import cursor_ledger, order_number
from sellar_api.db import Database, create_database
from sellar_api.photos import Folder
from sellar_api.validate import ApiError, clean_jpeg

# A real 16 by 12 pixel photo.
JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4R"
    "DgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU"
    "FBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAAMABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAA"
    "AAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAk"
    "M2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKT"
    "lJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QA"
    "HwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdh"
    "cRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hp"
    "anN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk"
    "5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD43ooor9wP6QP/2Q=="
)

BUYER, SUPPLIER, ARBITER, ARBITER_2, STRANGER = (Keypair.random() for _ in range(5))


class FakeChain:
    """Stands in for the contract. Tests set its state directly."""

    def __init__(self):
        self.orders = {}
        self.log = []
        self.down = False

    def public_config(self):
        members = [ARBITER.public_key, ARBITER_2.public_key]
        return {"arbiter": "shared", "arbiters": members, "approvals_needed": 2, "network": "local", "fee_bps": 100}

    def reputation(self, _):
        return {"completed": 0, "disputed": 0, "missed": 0, "volume": "0"}

    def order(self, order_id):
        if self.down:
            raise ConnectionError("network down")
        found = self.orders.get(order_id)
        return dict(found) if found else None

    def events(self, cursor):
        if self.down:
            raise ConnectionError("network down")
        start = int(cursor or 0)
        return [dict(e) for e in self.log[start:]], str(len(self.log)), cursor is None

    def place(self, draft, **changes):
        order_id = order_number(draft["terms_hash"])
        self.orders[order_id] = {
            "id": order_id, "buyer": BUYER.public_key, "supplier": draft["supplier"],
            "amount": draft["amount"], "fee_bps": 100, "terms_hash": draft["terms_hash"],
            "shipment_hash": None, "deliver_by": draft["deliver_by"],
            "inspection_secs": draft["inspection_secs"], "created_at": 1, "updated_at": 1,
            "paid_supplier": "0", "paid_buyer": "0", "paid_fee": "0", **changes,
        }
        self.move(order_id, "Funded")
        return order_id

    def move(self, order_id, status, **changes):
        self.orders[order_id].update(status=status, **changes)
        n = len(self.log)
        self.log.append({"id": f"{n:05}", "order_id": order_id, "status": status,
                         "tx_hash": f"{n:064x}", "ledger": n, "at": "2026-01-01T00:00:00Z"})


class Client:
    def __init__(self, app):
        self.http = app.test_client()
        self.tokens = {}

    def sign_in(self, pair):
        c = self.http.post("/api/auth/challenge", json={"address": pair.public_key}).json
        sig = base64.b64encode(pair.sign_message(c["message"])).decode()
        r = self.http.post("/api/auth/verify", json={"nonce": c["nonce"], "signature": sig})
        self.tokens[pair.public_key] = r.json["token"]

    def call(self, method, path, pair=None, **kw):
        headers = {"Authorization": f"Bearer {self.tokens[pair.public_key]}"} if pair else {}
        return self.http.open("/api" + path, method=method, headers=headers, **kw)


def picture(n=0):
    """A valid photo, different for each n."""
    comment = b"\xff\xe2" + (4).to_bytes(2, "big") + bytes([0, n])
    return JPEG[:2] + comment + JPEG[2:]


def upload(c, pair, n=0):
    r = c.call("POST", "/photos", pair, data=picture(n), content_type="image/jpeg")
    assert r.status_code == 201, r.json
    return r.json["hash"]


def add_listing(c, pair, **changes):
    return c.call("POST", "/listings", pair, json={**LISTING, "photos": [upload(c, pair)], **changes})


TEST_URL = os.environ.get("TEST_DATABASE_URL", "postgresql://sellar:sellar@127.0.0.1:5433/sellar_test")


@pytest.fixture(scope="session")
def database():
    assert "test" in TEST_URL.rsplit("/", 1)[-1], "Tests empty the database, so its name must say test"
    create_database(TEST_URL)
    db = Database(TEST_URL)
    db.create_tables()
    db.create_tables()  # every start does this, so it must be safe to repeat
    yield db
    db.pool.close()


@pytest.fixture
def ctx(database, tmp_path):
    database.run(
        "truncate email_accounts, email_sign_ins, uses, payments, challenges, sessions, profiles, listings, terms, orders,"
        " events, shipments, statements, sync_state, photos, evidence, decisions"
    )
    chain = FakeChain()
    app = create_app(db=database, chain=chain, photos=Folder(tmp_path))
    app.syncer.min_interval = 0
    c = Client(app)
    for pair, role, country in ((BUYER, "buyer", "Ghana"), (SUPPLIER, "supplier", "Nigeria")):
        c.sign_in(pair)
        profile = {"name": role, "role": role, "country": country, "city": "X", "about": ""}
        assert c.call("PUT", "/me", pair, json=profile).status_code == 200
    c.sign_in(ARBITER)
    c.sign_in(ARBITER_2)
    c.sign_in(STRANGER)
    return c, chain, app


LISTING = {"title": "Ankara", "description": "Cotton", "category": "Textiles", "unit": "yard",
           "unit_price": "3.10", "min_quantity": 10, "lead_days": 3}
ORDER = {"quantity": 30, "delivery_days": 7, "inspection_days": 2, "deliver_to": "Makola, Accra"}


def make_draft(c):
    listing = add_listing(c, SUPPLIER)
    assert listing.status_code == 201, listing.json
    r = c.call("POST", "/terms", BUYER, json={**ORDER, "listing_id": listing.json["id"]})
    assert r.status_code == 201, r.json
    return r.json


def test_challenge_is_single_use_and_bound_to_the_wallet(ctx):
    c, _, _ = ctx
    ch = c.http.post("/api/auth/challenge", json={"address": BUYER.public_key}).json
    good = base64.b64encode(BUYER.sign_message(ch["message"])).decode()
    bad = base64.b64encode(STRANGER.sign_message(ch["message"])).decode()
    post = lambda sig: c.http.post("/api/auth/verify", json={"nonce": ch["nonce"], "signature": sig})
    assert post(bad).status_code == 401
    assert post(good).status_code == 401  # already spent by the failed try
    for junk in ("not base64!", "", "AAAA"):
        ch = c.http.post("/api/auth/challenge", json={"address": BUYER.public_key}).json
        assert post(junk).status_code == 401


def test_expired_session_is_refused(ctx):
    c, _, app = ctx
    app.db.run("update sessions set expires = %s", time.time() - 1)
    assert c.call("GET", "/me", BUYER).status_code == 401


def test_only_suppliers_can_list_and_only_owners_can_remove(ctx):
    c, _, _ = ctx
    assert add_listing(c, BUYER).status_code == 403
    item = add_listing(c, SUPPLIER).json
    assert c.call("DELETE", f"/listings/{item['id']}", BUYER).status_code == 404
    assert c.call("DELETE", f"/listings/{item['id']}", SUPPLIER).status_code == 204
    assert c.call("GET", "/listings").json == []


@pytest.mark.parametrize("field,value", [
    ("unit_price", "0"), ("unit_price", "-1"), ("unit_price", "NaN"), ("unit_price", "1e99"),
    ("unit_price", "0.00000001"), ("unit_price", 3.1), ("min_quantity", True), ("min_quantity", 0),
    ("category", "Arms"), ("title", ""), ("title", "x" * 101), ("title", {"$ne": 1}),
])
def test_bad_listing_values_are_rejected(ctx, field, value):
    c, _, _ = ctx
    assert add_listing(c, SUPPLIER).status_code == 201
    assert add_listing(c, SUPPLIER, **{field: value}).status_code == 400


def test_terms_price_is_exact_and_hash_covers_the_document(ctx):
    c, _, _ = ctx
    draft = make_draft(c)
    assert draft["amount"] == "930000000"  # 30 x 3.10 = 93.00
    assert hashlib.sha256(draft["document"].encode()).hexdigest() == draft["terms_hash"]
    doc = json.loads(draft["document"])
    assert (doc["total"], doc["quantity"]) == ("93", 30)


def test_order_appears_from_the_chain_alone(ctx):
    c, chain, _ = ctx
    draft = make_draft(c)
    assert c.call("GET", "/orders", BUYER).json["orders"] == []
    chain.place(draft)
    order = c.call("GET", "/orders", SUPPLIER).json["orders"][0]
    assert (order["title"], order["status"]) == ("Ankara", "Funded")


def test_reusing_someone_elses_terms_hash_does_not_expose_their_terms(ctx):
    c, chain, _ = ctx
    draft = make_draft(c)
    fake = chain.place(draft, buyer=STRANGER.public_key)
    r = c.call("GET", f"/orders/{fake}", STRANGER)
    assert r.status_code == 200
    assert r.json["document"] is None and r.json["receipt_key"] is None


def test_paperwork_is_private_to_the_parties(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    assert c.call("GET", f"/orders/{oid}").status_code == 401
    assert c.call("GET", f"/orders/{oid}", STRANGER).status_code == 404
    assert c.call("GET", f"/orders/{oid}", ARBITER).status_code == 404
    chain.move(oid, "Disputed")
    assert c.call("GET", f"/orders/{oid}", ARBITER).status_code == 200


def test_only_the_signed_shipment_is_shown(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    path = f"/orders/{oid}/shipment"
    info = {"carrier": "GUO", "tracking": "A1"}
    assert c.call("POST", path, SUPPLIER, json=info).status_code == 409
    chain.move(oid, "Accepted")
    assert c.call("POST", path, BUYER, json=info).status_code == 403
    signed = c.call("POST", path, SUPPLIER, json=info).json
    c.call("POST", path, SUPPLIER, json={**info, "tracking": "CHANGED"})
    chain.move(oid, "Shipped", shipment_hash=signed["shipment_hash"])
    shown = c.call("GET", f"/orders/{oid}", BUYER).json["shipment"]
    assert json.loads(shown)["tracking"] == "A1"


def test_receipt_needs_its_key(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    key = c.call("GET", f"/orders/{oid}", BUYER).json["receipt_key"]
    assert c.call("GET", f"/receipts/{oid}/wrong").status_code == 404
    r = c.call("GET", f"/receipts/{oid}/{key}")
    assert r.status_code == 200 and "statements" not in r.json


def test_network_outage_serves_saved_data_marked_stale(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    assert c.call("GET", f"/orders/{oid}", BUYER).json["fresh"] is True
    chain.down = True
    r = c.call("GET", f"/orders/{oid}", BUYER)
    assert r.status_code == 200 and r.json["fresh"] is False


def test_orders_older_than_the_event_log_are_still_found(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    make_draft(c)  # never paid for, so it must not become an order
    chain.log.clear()
    orders = c.call("GET", "/orders", BUYER).json
    assert orders["fresh"] and [o["id"] for o in orders["orders"]] == [oid]


def test_open_orders_catch_up_after_the_network_forgets_events(ctx):
    c, chain, app = ctx
    oid = chain.place(make_draft(c))
    c.call("GET", "/orders", BUYER)
    chain.move(oid, "Accepted")
    chain.log.clear()
    app.db.run("delete from sync_state")
    assert c.call("GET", f"/orders/{oid}", BUYER).json["status"] == "Accepted"


def test_shipment_is_not_refused_because_our_copy_is_old(ctx):
    c, chain, app = ctx
    oid = chain.place(make_draft(c))
    c.call("GET", "/orders", BUYER)
    app.syncer.min_interval = 60  # the saved copy now stays at "Funded"
    path, info = f"/orders/{oid}/shipment", {"carrier": "GUO", "tracking": "A1"}
    assert c.call("POST", path, SUPPLIER, json=info).status_code == 409
    chain.move(oid, "Accepted")
    assert c.call("POST", path, SUPPLIER, json=info).status_code == 201
    chain.down = True
    app.db.run("update orders set status = 'Funded' where id = %s", oid)
    assert c.call("POST", path, SUPPLIER, json=info).status_code == 503


def test_statements_are_limited_to_people_on_the_order(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    chain.move(oid, "Disputed")
    path = f"/orders/{oid}/statements"
    assert c.call("POST", path, STRANGER, json={"text": "hi"}).status_code == 404
    assert c.call("POST", path, BUYER, json={"text": "Two bolts missing"}).status_code == 201
    assert c.call("GET", f"/orders/{oid}", ARBITER).json["statements"][0]["text"] == "Two bolts missing"


def test_an_old_reading_never_replaces_a_newer_one(ctx):
    c, chain, app = ctx
    oid = chain.place(make_draft(c))
    chain.move(oid, "Accepted", updated_at=20)
    app.syncer.refresh(oid)
    chain.orders[oid].update(status="Funded", updated_at=10)  # a slower server's answer
    app.syncer.refresh(oid)
    assert app.db.one("select status from orders where id = %s", oid)["status"] == "Accepted"


def test_search_treats_symbols_as_plain_text(ctx):
    c, _, _ = ctx
    add_listing(c, SUPPLIER, title="100% Cotton")
    find = lambda q: len(c.http.get("/api/listings", query_string={"q": q}).json)
    assert (find("100% cot"), find("%"), find("_"), find("COTTON")) == (1, 1, 0, 1)


def test_text_the_database_cannot_hold_is_refused_politely(ctx):
    c, _, _ = ctx
    for bad in ("a\x00b", "\ud800"):
        r = add_listing(c, SUPPLIER, title=bad)
        assert r.status_code == 400, r.json
    assert c.call("GET", "/orders/" + "9" * 30, BUYER).status_code == 404
    assert c.call("POST", "/terms", BUYER, json={"listing_id": {"a": 1}}).status_code == 400


def test_order_number_matches_the_contract():
    assert order_number("65" * 32) == 0x656565656565  # same case as the contract test
    assert order_number("ff" * 32) < 2**53  # exact in JavaScript


def test_cursor_ledger():
    assert cursor_ledger(f"{(1234 << 32) + 5}-0000000001") == 1234


def test_photo_metadata_such_as_location_is_removed():
    secret = b"Exif\0\0 GPS 5.6037N 0.1870W"
    tagged = JPEG[:2] + b"\xff\xe1" + (len(secret) + 2).to_bytes(2, "big") + secret + JPEG[2:]
    cleaned = clean_jpeg(tagged)
    assert b"GPS" not in cleaned
    assert cleaned == clean_jpeg(JPEG)


@pytest.mark.parametrize("junk", [
    b"", b"<svg onload=alert(1)>", b"\x89PNG\r\n\x1a\n", JPEG[:40], b"\xff\xd8\xff\xe0\xff\xff\xff\xd9",
])
def test_files_that_are_not_jpegs_are_refused(junk):
    with pytest.raises(ApiError):
        clean_jpeg(junk)


def test_uploads_need_sign_in_and_have_a_size_limit(ctx):
    c, _, _ = ctx
    assert c.call("POST", "/photos", data=JPEG).status_code == 401
    assert c.call("POST", "/photos", SUPPLIER, data=b"x" * 1_000_001).status_code == 413
    # The larger allowance is for photos only.
    assert c.call("POST", "/listings", SUPPLIER, data=b"x" * 70_000).status_code in (400, 413)


def test_a_listing_needs_photos_its_supplier_uploaded(ctx):
    c, _, _ = ctx
    theirs = upload(c, BUYER, 7)
    for photos in ([], [theirs], ["../../etc"], "x", [upload(c, SUPPLIER, n) for n in range(5)]):
        assert add_listing(c, SUPPLIER, photos=photos).status_code == 400
    item = add_listing(c, SUPPLIER).json
    new = upload(c, SUPPLIER, 9)
    path = f"/listings/{item['id']}/photos"
    assert c.call("PUT", path, STRANGER, json={"photos": [upload(c, STRANGER, 3)]}).status_code == 404
    assert c.call("PUT", path, SUPPLIER, json={"photos": [new]}).json["photos"] == [new]
    shown = c.http.get(f"/api/photos/{new}")
    assert shown.status_code == 200 and hashlib.sha256(shown.data).hexdigest() == new


def test_the_agreement_keeps_the_photos_the_buyer_saw(ctx):
    c, _, _ = ctx
    item = add_listing(c, SUPPLIER).json
    doc = json.loads(c.call("POST", "/terms", BUYER, json={**ORDER, "listing_id": item["id"]}).json["document"])
    c.call("PUT", f"/listings/{item['id']}/photos", SUPPLIER, json={"photos": [upload(c, SUPPLIER, 5)]})
    assert doc["photos"] == item["photos"]


def test_evidence_is_private_to_the_order(ctx):
    c, chain, _ = ctx
    draft = make_draft(c)
    oid = chain.place(draft)
    chain.move(oid, "Accepted")
    waybill, damage = upload(c, SUPPLIER, 1), upload(c, BUYER, 2)
    ship = c.call("POST", f"/orders/{oid}/shipment", SUPPLIER,
                  json={"carrier": "GUO", "tracking": "A1", "photos": [waybill]}).json
    path = f"/orders/{oid}/evidence"
    note = {"photos": [damage], "caption": "Water damage"}
    assert c.call("POST", path, BUYER, json=note).status_code == 409  # nothing has shipped yet
    chain.move(oid, "Shipped", shipment_hash=ship["shipment_hash"])
    assert c.call("POST", path, STRANGER, json={"photos": [upload(c, STRANGER, 4)]}).status_code == 404
    assert c.call("POST", path, BUYER, json={"photos": [waybill]}).status_code == 400  # not theirs
    assert c.call("POST", path, BUYER, json=note).status_code == 201

    def sees(pair, photo):
        return c.call("GET", f"/orders/{oid}/photos/{photo}", pair).status_code

    for photo in (waybill, damage):
        assert sees(BUYER, photo) == sees(SUPPLIER, photo) == 200
        assert sees(STRANGER, photo) == sees(ARBITER, photo) == 404
        assert c.http.get(f"/api/photos/{photo}").status_code == 404
        assert c.http.get(f"/api/orders/{oid}/photos/{photo}").status_code == 401
    chain.move(oid, "Disputed")
    assert sees(ARBITER, waybill) == sees(ARBITER, damage) == 200
    assert c.call("POST", path, ARBITER, json={"photos": [upload(c, ARBITER, 6)]}).status_code == 403
    order = c.call("GET", f"/orders/{oid}", ARBITER).json
    assert [(e["photo"], e["caption"]) for e in order["evidence"]] == [(damage, "Water damage")]
    receipt = c.http.get(f"/api/receipts/{oid}/{order['receipt_key']}").json
    assert "evidence" not in receipt
    chain.move(oid, "Resolved")
    assert c.call("POST", path, BUYER, json={"photos": [upload(c, BUYER, 8)]}).status_code == 409


def test_each_side_can_only_add_so_much_evidence(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    chain.move(oid, "Disputed")
    path = f"/orders/{oid}/evidence"
    for start in (10, 14, 18):
        photos = [upload(c, BUYER, n) for n in range(start, start + 4)]
        assert c.call("POST", path, BUYER, json={"photos": photos}).status_code == 201
    assert c.call("POST", path, BUYER, json={"photos": [upload(c, BUYER, 30)]}).status_code == 429


def test_logout_revokes_session_immediately(ctx):
    c, _, _ = ctx
    assert c.call("GET", "/me", BUYER).status_code == 200
    assert c.call("POST", "/auth/logout", BUYER).status_code == 204
    assert c.call("GET", "/me", BUYER).status_code == 401
    assert c.call("POST", "/auth/logout", BUYER).status_code == 401


def test_security_headers_and_challenge_timestamps(ctx):
    c, _, _ = ctx
    r = c.http.post("/api/auth/challenge", json={"address": BUYER.public_key})
    assert r.status_code == 200
    assert "Issued:" in r.json["message"] and "Expires:" in r.json["message"]
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert r.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert r.headers["Cache-Control"] == "no-store"


def test_malformed_photo_digest_is_rejected(ctx):
    c, chain, _ = ctx
    oid = chain.place(make_draft(c))
    assert c.http.get("/api/photos/not-a-hash").status_code == 404
    assert c.call("GET", f"/orders/{oid}/photos/not-a-hash", BUYER).status_code == 404


def test_core_api_rate_limit_applies_when_hosted(ctx, monkeypatch):
    from sellar_api import limits

    c, _, _ = ctx
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setitem(limits.LIMITS, "auth_challenge", (2, 10, 60))
    headers = {"X-Real-IP": "203.0.113.10"}
    ask = lambda: c.http.post("/api/auth/challenge", json={"address": BUYER.public_key}, headers=headers).status_code
    assert [ask(), ask(), ask()] == [200, 200, 429]


def test_a_refresh_after_an_action_always_asks_the_network(ctx):
    c, chain, app = ctx
    app.syncer.min_interval = 2
    order_id = chain.place(make_draft(c))
    for status in ("Accepted", "Shipped"):
        chain.move(order_id, status, updated_at=int(time.time()))
        assert c.call("POST", "/sync", BUYER).json == {"fresh": True}
        assert c.call("GET", f"/orders/{order_id}", BUYER).json["status"] == status


def test_security_logs_never_hold_receipt_links_or_addresses(ctx, monkeypatch, caplog):
    c, chain, _ = ctx
    order_id = chain.place(make_draft(c))
    c.call("POST", "/sync", BUYER)
    monkeypatch.setenv("VERCEL", "1")
    caplog.set_level("INFO", logger="sellar.security")
    reply = c.http.get(f"/api/receipts/{order_id}/my-secret-link", headers={"X-Real-IP": "203.0.113.10"})
    assert reply.status_code == 404
    entry = json.loads(caplog.messages[-1])
    assert (entry["event"], entry["outcome"]) == ("access.denied", "denied")
    assert "my-secret-link" not in caplog.text and "203.0.113.10" not in caplog.text
    assert entry["visitor"] != hashlib.sha256(b"visitor:203.0.113.10").hexdigest()[:16]


def test_only_one_job_at_a_time_without_waiting(database):
    with database.only_one("a") as first, database.only_one("a") as second, database.only_one("b") as other:
        assert (first, second, other) == (True, False, True)
    with database.only_one("a") as again:
        assert again


def test_the_hosted_database_is_always_encrypted(monkeypatch):
    from sellar_api import db

    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.setattr(db, "ConnectionPool", type("Pool", (), {"check_connection": None, "__init__": lambda s, url, **_: setattr(s, "url", url)}))
    for given, used in (("", "require"), ("?sslmode=disable", "require"), ("?sslmode=verify-full", "verify-full")):
        assert f"sslmode={used}" in db.Database("postgresql://u:p@db.example/x" + given).pool.url


APPROVAL = {"to_buyer": "5", "nonce": "-9007199254740993", "expires_ledger": 99,
            "signature": base64.b64encode(b"s" * 64).decode()}


def disputed_order(ctx):
    c, chain, _ = ctx
    order_id = chain.place(make_draft(c))
    chain.move(order_id, "Disputed", updated_at=2)
    return f"/orders/{order_id}"


def test_only_arbiters_see_and_make_decisions(ctx):
    c, chain, _ = ctx
    path = disputed_order(ctx)
    for pair, status in ((BUYER, 403), (SUPPLIER, 403), (STRANGER, 404), (ARBITER, 201)):
        assert c.call("POST", path + "/decisions", pair, json=APPROVAL).status_code == status
    seen = c.call("GET", path, ARBITER_2).json["decisions"]
    assert [(d["author"], d["to_buyer"], d["nonce"]) for d in seen] == [
        (ARBITER.public_key, "5", "-9007199254740993")]
    assert "decisions" not in c.call("GET", path, BUYER).json


def test_an_arbiter_has_one_decision_at_a_time_until_it_is_settled(ctx):
    c, chain, _ = ctx
    path = disputed_order(ctx)
    for amount in ("5", "7"):
        c.call("POST", path + "/decisions", ARBITER, json={**APPROVAL, "to_buyer": amount})
    assert [d["to_buyer"] for d in c.call("GET", path, ARBITER).json["decisions"]] == ["7"]
    chain.move(int(path.split("/")[-1]), "Resolved", updated_at=3)
    assert c.call("POST", path + "/decisions", ARBITER, json=APPROVAL).status_code == 409


@pytest.mark.parametrize("change", [
    {"to_buyer": "-1"}, {"to_buyer": "9" * 30}, {"to_buyer": None}, {"nonce": str(2**63)},
    {"signature": "short"}, {"signature": "c2hvcnQ="}, {"signature": None}, {"expires_ledger": "9"},
])
def test_broken_decisions_are_refused(ctx, change):
    assert ctx[0].call("POST", disputed_order(ctx) + "/decisions", ARBITER,
                       json={**APPROVAL, **change}).status_code == 400


def test_arbiters_cannot_trade(ctx):
    c, _, _ = ctx
    listing = add_listing(c, SUPPLIER).json
    profile = {"name": "a", "role": "buyer", "country": "Ghana", "city": "X", "about": ""}
    assert c.call("PUT", "/me", ARBITER, json=profile).status_code == 200
    r = c.call("POST", "/terms", ARBITER, json={
        "listing_id": listing["id"], "quantity": 5, "delivery_days": 9, "inspection_days": 2, "deliver_to": "X"})
    assert r.status_code == 403


def test_the_agreement_says_how_many_arbiters_must_agree(ctx):
    rules = json.loads(make_draft(ctx[0])["document"])["rules"]
    assert any("2 of 2 must agree" in rule for rule in rules)


def account_entry(account, thresholds, signers):
    from types import SimpleNamespace as Obj
    from stellar_sdk import xdr

    entry = xdr.AccountEntry(
        account.xdr_account_id(), xdr.Int64(1), xdr.SequenceNumber(xdr.Int64(1)), xdr.Uint32(0), None,
        xdr.Uint32(0), xdr.String32(b""), xdr.Thresholds(bytes(thresholds)),
        [xdr.Signer(xdr.SignerKey(xdr.SignerKeyType.SIGNER_KEY_TYPE_ED25519, ed25519=xdr.Uint256(s.raw_public_key())),
                    xdr.Uint32(1)) for s in signers],
        xdr.AccountEntryExt(0),
    )
    data = xdr.LedgerEntryData(xdr.LedgerEntryType.ACCOUNT, account=entry).to_xdr()
    return Obj(entries=[Obj(xdr=data)])


def test_arbiters_are_read_from_the_shared_account():
    from sellar_api.chain import Chain

    chain = Chain("local", "http://127.0.0.1:1", "", "x", "CDUKRYPDXYLJOOOUP76W3YOZSDNGNDKNPHOSNXTG5RFIDZPBW3GPB66H", "t")
    people = [Keypair.random() for _ in range(3)]
    server = chain.client.server
    server.get_ledger_entries = lambda _: account_entry(ARBITER, (1, 0, 0, 0), [])
    assert chain.arbiters(ARBITER.public_key) == ([ARBITER.public_key], 1)
    chain._arbiters = None
    server.get_ledger_entries = lambda _: account_entry(ARBITER, (0, 2, 2, 2), people)
    shared = (sorted(p.public_key for p in people), 2)
    assert chain.arbiters(ARBITER.public_key) == shared

    def down(_):
        raise ConnectionError

    server.get_ledger_entries = down
    chain._arbiters = (0, shared)
    assert chain.arbiters(ARBITER.public_key) == shared
