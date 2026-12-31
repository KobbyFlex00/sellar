"""Email accounts, local prices and test payments."""

import time
import uuid
from decimal import Decimal
from types import SimpleNamespace

import pytest
from stellar_sdk.exceptions import SorobanRpcErrorResponse
from stellar_sdk import Account, Asset, Keypair, Network, TransactionBuilder, scval
from test_api import BUYER, FakeChain, database  # noqa: F401

from sellar_api import create_app
from sellar_api import limits, money_routes
from sellar_api.auth import digest
from sellar_api.countries import COUNTRIES, decimals
from sellar_api.easy import Easy, NothingMoved, check_transaction, patiently
from sellar_api.photos import Folder
from sellar_api.rates import MAX_AGE, Rates
from sellar_api.validate import ApiError

DOLLAR = 10_000_000
HERE, ELSEWHERE = "a1" * 32, "b2" * 32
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
    scramble = staticmethod(lambda kind, value: digest(kind + value))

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
    database.run("truncate email_accounts, email_sign_ins, uses, payments, challenges, sessions, profiles cascade")
    return create_app(database, FakeChain(), Folder(tmp_path), FakeEasy(), Rates(world_rates))


class Person:
    def __init__(self, app, email, country=None, device=HERE):
        self.http, self.email = app.test_client(), email
        code = self.http.post("/api/auth/email", json={"email": email, "device": device}).json["test_code"]
        r = self.http.post("/api/auth/email/verify", json={"email": email, "device": device, "code": code})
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


def test_an_account_opens_again_only_in_the_browser_that_made_it(app):
    first, again = Person(app, "Ama@Example.com ", "Ghana"), Person(app, "ama@example.com")
    assert first.address == again.address
    http = app.test_client()
    ask = lambda **more: http.post("/api/auth/email", json={"email": "ama@example.com", **more})
    assert ask(device=ELSEWHERE).status_code == 403
    code = ask(device=HERE).json["test_code"]
    stolen = http.post("/api/auth/email/verify", json={"email": "ama@example.com", "device": ELSEWHERE, "code": code})
    assert stolen.status_code == 401 and "token" not in stolen.json
    for junk in (None, 5, "", "a1", "z" * 64):
        assert ask(device=junk).status_code == 400
    assert Person(app, "kofi@example.com", device=ELSEWHERE).address != first.address


def test_two_browsers_racing_for_one_address_never_share_an_account(app):
    http = app.test_client()
    codes = {d: http.post("/api/auth/email", json={"email": "a@b.co", "device": d}).json["test_code"] for d in (HERE, ELSEWHERE)}
    results = [http.post("/api/auth/email/verify", json={"email": "a@b.co", "device": d, "code": c}).status_code
               for d, c in codes.items()]
    assert results == [200, 403]


def test_the_email_address_is_never_stored_or_shown(app):
    ama = Person(app, "ama@example.com")
    assert ama.call("PUT", "/me", json={"name": "Shop", "role": "buyer", "country": "Ghana", "city": "X", "about": ""}).status_code == 200
    app.test_client().post("/api/auth/email", json={"email": "ama@example.com", "device": HERE})
    for table in ("email_accounts", "email_sign_ins", "profiles", "sessions", "uses"):
        stored = str(app.db.all(f"select * from {table}"))
        assert "ama@" not in stored and HERE not in stored
    assert "ama@" not in ama.call("GET", "/me").text


def test_each_visitor_and_the_whole_site_have_daily_limits(app, monkeypatch):
    monkeypatch.setitem(limits.LIMITS, "account", (2, 3, 86_400))
    for n in range(4):
        Person(app, f"home{n}@b.co")  # no limits on your own computer
    monkeypatch.setenv("VERCEL", "1")

    def join(email, ip):
        http, headers = app.test_client(), {"X-Forwarded-For": ip}
        code = http.post("/api/auth/email", json={"email": email, "device": HERE}, headers=headers).json["test_code"]
        return http.post("/api/auth/email/verify", json={"email": email, "device": HERE, "code": code}, headers=headers).status_code

    assert [join(f"{n}@b.co", "1.1.1.1") for n in range(3)] == [200, 200, 429]
    assert join("0@b.co", "1.1.1.1") == 200  # an account you already have still opens
    assert [join(f"x{n}@b.co", f"2.2.2.{n}") for n in range(2)] == [200, 429]
    assert "1.1.1.1" not in str(app.db.all("select * from uses"))
    app.db.run("update uses set at = at - 86401")
    assert join("later@b.co", "1.1.1.1") == 200
    monkeypatch.setitem(limits.LIMITS, "payment", (1, 9, 86_400))
    who = Person(app, "pay@b.co", "Ghana")
    assert [who.pay("in", 5, "Mobile money")[1].status_code for _ in range(2)] == [201, 429]
    assert len(app.easy.moved) == 1


def test_hosted_key_and_partner_turns(database, monkeypatch):  # noqa: F811
    for name, value in {"EASY_KEY": "ab" * 32 + "\n", "VERCEL": "1", "STELLAR_NETWORK": "testnet", "STELLAR_RPC_URL": "http://localhost:1",
                        "STELLAR_PASSPHRASE": PASSPHRASE, "ESCROW_CONTRACT_ID": ESCROW, "TOKEN_CONTRACT_ID": TOKEN}.items():
        monkeypatch.setenv(name, value)
    easy, same = Easy.from_env(database.turn), Easy.from_env(database.turn)
    assert [p.secret for p in easy.partners] == [p.secret for p in same.partners]
    assert len({p.secret for p in easy.partners}) == len(easy.partners)
    assert easy.scramble("email", "a") == same.scramble("email", "a") != easy.scramble("device", "a")
    with database.turn(2) as a, database.turn(2) as b:
        assert {a, b} == {0, 1}
    with database.turn(2) as a:
        assert a == 0  # given back afterwards


def test_codes_work_once_and_cannot_be_guessed(app):
    http = app.test_client()
    ask = lambda: http.post("/api/auth/email", json={"email": "a@b.co", "device": HERE}).json["test_code"]
    check = lambda code: http.post("/api/auth/email/verify", json={"email": "a@b.co", "device": HERE, "code": code}).status_code
    code = ask()
    wrong = "000000" if code != "000000" else "111111"
    assert check(wrong) == 401 and check(code) == 200 and check(code) == 401
    code = ask()
    wrong = "000000" if code != "000000" else "111111"
    assert [check(wrong) for _ in range(5)] == [401] * 5
    assert check(code) == 401  # the right code is no use after five wrong ones
    code = ask()
    app.db.run("update email_sign_ins set expires = 0")
    assert check(code) == 401
    code = ask()
    assert http.post("/api/auth/email/verify", json={"email": "x@b.co", "device": HERE, "code": code}).status_code == 401
    for junk in (None, 5, "", "nope", "a b@c.d", "a@b"):
        assert http.post("/api/auth/email", json={"email": junk, "device": HERE}).status_code == 400


def test_everything_is_off_unless_switched_on(database, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.delenv("EASY_FILE", raising=False)
    monkeypatch.delenv("EASY_KEY", raising=False)
    app = create_app(database, FakeChain(), Folder(tmp_path), rates=Rates(world_rates))
    http = app.test_client()
    assert app.easy is None and http.get("/api/config").json["easy"] is False
    assert http.post("/api/auth/email", json={"email": "a@b.co"}).status_code == 404
    assert http.post("/api/payments", json={}).status_code == 404
    assert http.get("/api/rates").json["rates"]["GHS"] == "10.55"
    monkeypatch.setenv("EASY_FILE", str(tmp_path / "keys.json"))
    monkeypatch.setenv("VERCEL", "1")
    assert Easy.from_env(None) is None and not (tmp_path / "keys.json").exists()
    with pytest.raises(RuntimeError):
        Easy("mainnet", "", "", "", "", "", None)


# --- signing ---


def transaction(pair, contract=ESCROW, name="accept", extra=False, source=None):
    args = [scval.to_uint64(1)]
    if name in ("create_order", "cancel", "dispute"):
        args.insert(0, scval.to_address(pair.public_key))  # these say who is asking
    b = TransactionBuilder(Account(pair.public_key, 1), PASSPHRASE).set_timeout(60)
    b.append_invoke_contract_function_op(contract, name, args, source=source)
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
    app.db.run("delete from email_accounts where address = %s", kofi.address)  # now like a wallet user
    assert kofi.call("POST", "/account/sign", json={"xdr": xdr}).status_code == 403


# --- payments ---


def test_a_busy_network_is_retried_and_never_reported_as_uncertain():
    busy = SorobanRpcErrorResponse(-32603, "preflight queue full; retry later")
    pair, sent = Keypair.random(), []

    class Token:
        def __init__(self, failures, submit=None):
            self.failures, self.submit = failures, submit

        def invoke(self, *args, **kw):
            if self.failures:
                self.failures -= 1
                raise busy
            return self

        def sign_and_submit(self):
            sent.append(1)
            if self.submit:
                raise self.submit

        send_transaction_response = SimpleNamespace(hash="cd" * 32)

    easy = Easy.__new__(Easy)
    easy.token = Token(1)
    assert easy._transfer(pair, BUYER.public_key, 5) == "cd" * 32 and sent == [1]
    easy.token = Token(99)
    with pytest.raises(NothingMoved):
        easy._transfer(pair, BUYER.public_key, 5)
    assert sent == [1]
    easy.token = Token(0, submit=busy)  # once sent, it is never sent again and stays uncertain
    with pytest.raises(SorobanRpcErrorResponse):
        easy._transfer(pair, BUYER.public_key, 5)
    assert sent == [1, 1]
    with pytest.raises(SorobanRpcErrorResponse):
        patiently(lambda: (_ for _ in ()).throw(busy), waits=())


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


def test_check_transaction_rejects_fee_drain_presigned_timebounds_and_spoofed_caller():
    me, other = Keypair.random(), Keypair.random()
    check = lambda xdr: check_transaction(xdr, PASSPHRASE, me.public_key, ESCROW)

    high_fee = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE, base_fee=21_000_000).set_timeout(60)
    high_fee.append_invoke_contract_function_op(ESCROW, "accept", [scval.to_uint64(1)])
    with pytest.raises(ApiError):
        check(high_fee.build().to_xdr())

    presigned = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE).set_timeout(60)
    presigned.append_invoke_contract_function_op(ESCROW, "accept", [scval.to_uint64(1)])
    env = presigned.build()
    env.sign(me)
    with pytest.raises(ApiError):
        check(env.to_xdr())

    no_timeout = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE)
    no_timeout.append_invoke_contract_function_op(ESCROW, "accept", [scval.to_uint64(1)])
    with pytest.raises(ApiError):
        check(no_timeout.build().to_xdr())

    slow = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE).set_timeout(3600)
    slow.append_invoke_contract_function_op(ESCROW, "accept", [scval.to_uint64(1)])
    with pytest.raises(ApiError):
        check(slow.build().to_xdr())

    normal = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE, base_fee=2_800_000).set_timeout(300)
    normal.append_invoke_contract_function_op(ESCROW, "cancel", [scval.to_address(me.public_key), scval.to_uint64(1)])
    check(normal.build().to_xdr())  # what the website really sends

    spoofed = TransactionBuilder(Account(me.public_key, 1), PASSPHRASE).set_timeout(60)
    spoofed.append_invoke_contract_function_op(ESCROW, "cancel", [scval.to_address(other.public_key), scval.to_uint64(1)])
    with pytest.raises(ApiError):
        check(spoofed.build().to_xdr())


def test_rates_rejects_extreme_rate_jumps():
    now = time.time()
    bad_world = dict(WORLD, GHS=Decimal("9999"))
    calls = iter([(WORLD, now, now), (bad_world, now, now)])
    rates = Rates(lambda: next(calls))
    assert rates.all()[0]["GHS"] == Decimal("10.55")
    rates.next_try = 0
    assert rates.all()[0]["GHS"] == Decimal("10.55")

