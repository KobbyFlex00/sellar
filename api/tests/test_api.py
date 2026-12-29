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

BUYER, SUPPLIER, ARBITER, STRANGER = (Keypair.random() for _ in range(4))


class FakeChain:
    """Stands in for the contract. Tests set its state directly."""

    def __init__(self):
        self.orders = {}
        self.log = []
        self.down = False

    def public_config(self):
        return {"arbiter": ARBITER.public_key, "network": "local", "fee_bps": 100}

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
def ctx(database):
    database.run(
        "truncate challenges, sessions, profiles, listings, terms, orders,"
        " events, shipments, statements, sync_state"
    )
    chain = FakeChain()
    app = create_app(db=database, chain=chain)
    app.syncer.min_interval = 0
    c = Client(app)
    for pair, role, country in ((BUYER, "buyer", "Ghana"), (SUPPLIER, "supplier", "Nigeria")):
        c.sign_in(pair)
        profile = {"name": role, "role": role, "country": country, "city": "X", "about": ""}
        assert c.call("PUT", "/me", pair, json=profile).status_code == 200
    c.sign_in(ARBITER)
    c.sign_in(STRANGER)
    return c, chain, app


LISTING = {"title": "Ankara", "description": "Cotton", "category": "Textiles", "unit": "yard",
           "unit_price": "3.10", "min_quantity": 10, "lead_days": 3}
ORDER = {"quantity": 30, "delivery_days": 7, "inspection_days": 2, "deliver_to": "Makola, Accra"}


def make_draft(c):
    listing = c.call("POST", "/listings", SUPPLIER, json=LISTING)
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
    assert c.call("POST", "/listings", BUYER, json=LISTING).status_code == 403
    item = c.call("POST", "/listings", SUPPLIER, json=LISTING).json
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
    assert c.call("POST", "/listings", SUPPLIER, json={**LISTING, field: value}).status_code == 400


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
    c.call("POST", "/listings", SUPPLIER, json={**LISTING, "title": "100% Cotton"})
    find = lambda q: len(c.http.get("/api/listings", query_string={"q": q}).json)
    assert (find("100% cot"), find("%"), find("_"), find("COTTON")) == (1, 1, 0, 1)


def test_text_the_database_cannot_hold_is_refused_politely(ctx):
    c, _, _ = ctx
    for bad in ("a\x00b", "\ud800"):
        r = c.call("POST", "/listings", SUPPLIER, json={**LISTING, "title": bad})
        assert r.status_code == 400, r.json
    assert c.call("GET", "/orders/" + "9" * 30, BUYER).status_code == 404
    assert c.call("POST", "/terms", BUYER, json={"listing_id": {"a": 1}}).status_code == 400


def test_order_number_matches_the_contract():
    assert order_number("65" * 32) == 0x656565656565  # same case as the contract test
    assert order_number("ff" * 32) < 2**53  # exact in JavaScript


def test_cursor_ledger():
    assert cursor_ledger(f"{(1234 << 32) + 5}-0000000001") == 1234
