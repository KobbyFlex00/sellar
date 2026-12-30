"""Email accounts, local prices and test payments."""

import time
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest
from stellar_sdk import Account, Asset, Keypair, Network, TransactionBuilder, scval
from test_api import BUYER, FakeChain, database  # noqa: F401

from sellar_api import create_app
from sellar_api.countries import COUNTRIES, decimals
from sellar_api.easy import Easy, NothingMoved, check_transaction
from sellar_api.photos import Folder
from sellar_api.rates import MAX_AGE, Rates
from sellar_api.validate import ApiError

DOLLAR = 10_000_000
ESCROW = "CAOHZOCOWLD4JOUKVU6X4POYR7VBJWUS5JLIUPDV2H2W5NM7ZQDKTYSK"
TOKEN = "CBIKLVNUZTTFE6IUCQW56H6B4XGFMKECV5SY6JPIOF75IS2H673Y3R3B"
PASSPHRASE = Network.TESTNET_NETWORK_PASSPHRASE
WORLD = {c["currency"]: Decimal("2") for c in COUNTRIES.values()} | {
    "GHS": Decimal("10.55"), "NGN": Decimal("1500.5"), "XOF": Decimal("560.33"), "CNY": Decimal("7.1"),
    "GBP": Decimal("0.75"), "USD": Decimal(1), "KWD": Decimal("0.30712"),
}


def world_rates():
    return WORLD, time.time(), time.time() + 86_400


class FakeEasy:
    def __init__(self):
        self.moved, self.error = [], None

    def new_wallet(self):
        pair = Keypair.random()
        return pair.public_key, pair.secret

    def sign(self, xdr, address, locked):
        return check_transaction(xdr, PASSPHRASE, address, ESCROW).to_xdr()

    def _move(self, *what):
        if self.error:
            raise self.error
        self.moved.append(what)
        return "ab" * 32

    def pay_in(self, address, stroops):
        return self._move("in", address, stroops)

    def pay_out(self, locked, stroops):
        return self._move("out", Keypair.from_secret(locked).public_key, stroops)


@pytest.fixture
def app(database, tmp_path):  # noqa: F811
    database.run("truncate accounts, email_codes, payments, challenges, sessions, profiles cascade")
    return create_app(database, FakeChain(), Folder(tmp_path), FakeEasy(), Rates(world_rates))


class Person:
    def __init__(self, app, email, country=None):
        self.http, self.email = app.test_client(), email
        code = self.http.post("/api/auth/email", json={"email": email}).json["test_code"]
        r = self.http.post("/api/auth/email/verify", json={"email": email, "code": code})
        assert r.status_code == 200, r.json
        self.token, self.address, self.profile = r.json["token"], r.json["address"], r.json["profile"]
        if country:
            p = {"name": email, "role": "buyer", "country": country, "city": "X", "about": ""}
            assert self.call("PUT", "/me", json=p).status_code == 200

    def call(self, method, path, **kw):
        return self.http.open("/api" + path, method=method, headers={"Authorization": f"Bearer {self.token}"}, **kw)

    def pay(self, kind, dollars, method, **changes):
        q = self.call("GET", f"/payments/quote?kind={kind}&amount={dollars * DOLLAR}")
        assert q.status_code == 200, q.json
        sent = {"id": str(uuid.uuid4()), "kind": kind, "amount": str(dollars * DOLLAR),
                "method": method, "local_amount": q.json["local_amount"], **changes}
        return sent, self.call("POST", "/payments", json=sent)


# --- countries and rates ---


def test_every_country_is_complete():
    assert len(COUNTRIES) > 180
    assert len({c["code"] for c in COUNTRIES.values()}) == len(COUNTRIES)
    for name in ("Ghana", "Nigeria", "Togo", "Burkina Faso", "Ivory Coast", "China", "United States", "United Kingdom"):
        assert COUNTRIES[name]["pay_in"] and COUNTRIES[name]["pay_out"]
        assert "Card" not in COUNTRIES[name]["pay_out"]
    assert {COUNTRIES[n]["currency"] for n in ("Togo", "Burkina Faso", "Ivory Coast")} == {"XOF"}


def test_local_amounts_favour_the_money_being_covered():
    rates = Rates(world_rates)
    assert rates.local(10 * DOLLAR, "GHS", True) == ("105.50", "10.55")
    assert rates.local(DOLLAR // 3, "GHS", True)[0] == "3.52"
    assert rates.local(DOLLAR // 3, "GHS", False)[0] == "3.51"
    assert rates.local(DOLLAR, "XOF", True)[0] == "561"  # no smaller coin than one franc
    assert rates.local(DOLLAR, "XOF", False)[0] == "560"
    assert rates.local(DOLLAR, "KWD", True)[0] == "0.308"
    assert decimals("USD") == 2


def test_rates_survive_a_short_outage_but_not_a_long_one():
    now, calls = time.time(), []

    def fetch():
        calls.append(1)
        if len(calls) > 1:
            raise OSError("down")
        return WORLD, now, now

    rates = Rates(fetch)
    assert rates.all()[0] is WORLD
    rates.next_try = 0
    assert rates.all()[0] is WORLD and len(calls) == 2
    rates.all()
    assert len(calls) == 2  # does not hammer a service that is down
    rates.updated = now - MAX_AGE - 1
    with pytest.raises(ApiError):
        rates.all()

    def broken():
        raise OSError("down")

    with pytest.raises(ApiError):
        Rates(broken).all()


# --- email accounts ---


def test_signing_up_twice_opens_the_same_account_and_keeps_the_email_private(app):
    first, again = Person(app, "Ama@Example.com ", "Ghana"), Person(app, "ama@example.com")
    assert first.address == again.address
    assert again.profile["email"] == "ama@example.com"
    assert again.call("GET", "/me").json["email"] == "ama@example.com"
    public = app.test_client().get(f"/api/suppliers/{first.address}").json
    assert "email" not in public and "ama@example.com" not in str(public).replace(public["name"], "")


def test_codes_work_once_and_cannot_be_guessed(app):
    http = app.test_client()
    ask = lambda: http.post("/api/auth/email", json={"email": "a@b.co"}).json["test_code"]
    check = lambda code: http.post("/api/auth/email/verify", json={"email": "a@b.co", "code": code}).status_code
    code = ask()
    wrong = "000000" if code != "000000" else "111111"
    assert check(wrong) == 401 and check(code) == 200 and check(code) == 401
    code = ask()
    wrong = "000000" if code != "000000" else "111111"
    assert [check(wrong) for _ in range(5)] == [401] * 5
    assert check(code) == 401  # the right code is no use after five wrong ones
    code = ask()
    app.db.run("update email_codes set expires = 0")
    assert check(code) == 401
    code = ask()
    assert http.post("/api/auth/email/verify", json={"email": "x@b.co", "code": code}).status_code == 401
    for junk in (None, 5, "", "nope", "a b@c.d", "a@b"):
        assert http.post("/api/auth/email", json={"email": junk}).status_code == 400


def test_everything_is_off_unless_switched_on(database, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.delenv("EASY_FILE", raising=False)
    app = create_app(database, FakeChain(), Folder(tmp_path), rates=Rates(world_rates))
    http = app.test_client()
    assert app.easy is None and http.get("/api/config").json["easy"] is False
    assert http.post("/api/auth/email", json={"email": "a@b.co"}).status_code == 404
    assert http.post("/api/payments", json={}).status_code == 404
    assert http.get("/api/rates").json["rates"]["GHS"] == "10.55"
    monkeypatch.setenv("EASY_FILE", str(tmp_path / "keys.json"))
    monkeypatch.setenv("VERCEL", "1")
    assert Easy.from_env() is None
    with pytest.raises(RuntimeError):
        Easy("mainnet", "", "", "", "", "", "")


# --- signing ---


def transaction(pair, contract=ESCROW, name="accept", extra=False, source=None):
    b = TransactionBuilder(Account(pair.public_key, 1), PASSPHRASE).set_timeout(60)
    b.append_invoke_contract_function_op(contract, name, [scval.to_uint64(1)], source=source)
    if extra:
        b.append_payment_op(BUYER.public_key, Asset.native(), "1")
    return b.build().to_xdr()


def test_sellar_only_signs_your_own_order_actions():
    me, other = Keypair.random(), Keypair.random()
    check = lambda xdr: check_transaction(xdr, PASSPHRASE, me.public_key, ESCROW)
    for name in ("create_order", "accept", "ship", "confirm_delivery", "dispute"):
        assert check(transaction(me, name=name))
    payment = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE).set_timeout(60)
    payment.append_payment_op(other.public_key, Asset.native(), "1")
    for bad in (
        transaction(other), transaction(me, contract=TOKEN), transaction(me, name="resolve"),
        transaction(me, contract=TOKEN, name="transfer"), transaction(me, extra=True),
        transaction(me, source=other.public_key), payment.build().to_xdr(), "junk", "",
    ):
        with pytest.raises(ApiError):
            check(bad)


def test_signing_needs_an_email_account(app):
    ama = Person(app, "ama@example.com")
    xdr = transaction(SimpleNamespace(public_key=ama.address))
    assert ama.call("POST", "/account/sign", json={"xdr": xdr}).status_code == 200
    assert ama.call("POST", "/account/sign", json={"xdr": 4}).status_code == 400
    kofi = Person(app, "kofi@example.com")
    assert kofi.call("POST", "/account/sign", json={"xdr": xdr}).status_code == 400
    assert app.test_client().post("/api/account/sign", json={"xdr": xdr}).status_code == 401
    app.db.run("delete from accounts where email = 'kofi@example.com'")  # now like a wallet user
    assert kofi.call("POST", "/account/sign", json={"xdr": xdr}).status_code == 403


# --- payments ---


@pytest.mark.parametrize("country, method, currency, local", [
    ("Ghana", "Mobile money", "GHS", "1055.00"), ("Togo", "Mobile money", "XOF", "56033"),
    ("Burkina Faso", "Mobile money", "XOF", "56033"), ("China", "Mobile wallet", "CNY", "710.00"),
    ("United Kingdom", "Bank transfer", "GBP", "75.00"), ("Nigeria", "Bank transfer", "NGN", "150050.00"),
])
def test_paying_in_and_cashing_out_across_the_world(app, country, method, currency, local):
    who = Person(app, "a@b.co", country)
    for kind in ("in", "out"):
        _, r = who.pay(kind, 100, method)
        assert r.status_code == 201, r.json
        assert (r.json["currency"], r.json["local_amount"], r.json["status"]) == (currency, local, "done")
    assert app.easy.moved == [("in", who.address, 100 * DOLLAR), ("out", who.address, 100 * DOLLAR)]
    assert [p["kind"] for p in who.call("GET", "/payments").json] == ["out", "in"]
    assert Person(app, "c@d.co", country).call("GET", "/payments").json == []


def test_bad_payments_move_nothing(app):
    who = Person(app, "a@b.co", "Ghana")
    sent, r = who.pay("in", 5, "Mobile money")
    assert r.status_code == 201
    assert who.call("POST", "/payments", json=sent).status_code == 409  # sent twice
    assert who.pay("in", 5, "Mobile money", local_amount="1.00")[1].status_code == 409  # old rate
    assert who.pay("out", 5, "Card")[1].status_code == 400
    assert who.pay("in", 5, "Mobile money", id="x")[1].status_code == 400
    for amount in ("0", "-5", "1.5", "", "x", str(10_001 * DOLLAR)):
        assert who.call("GET", f"/payments/quote?kind=in&amount={amount}").status_code == 400
    assert Person(app, "new@b.co").call("GET", "/payments/quote?kind=in&amount=50000000").status_code == 403
    assert len(app.easy.moved) == 1


def test_failed_and_uncertain_payments_are_recorded_honestly(app):
    who = Person(app, "a@b.co", "Ghana")
    app.easy.error = NothingMoved("Error(Contract, #101)")
    assert "don't have that much" in who.pay("out", 5, "Mobile money")[1].json["error"]
    app.easy.error = NothingMoved("refused")
    assert "no money moved" in who.pay("in", 5, "Mobile money")[1].json["error"]
    app.easy.error = TimeoutError()
    assert "can't tell yet" in who.pay("in", 5, "Mobile money")[1].json["error"]
    assert [p["status"] for p in who.call("GET", "/payments").json] == ["unknown", "failed", "failed"]
