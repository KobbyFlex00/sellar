"""Accounts for people without a crypto wallet. TEST NETWORKS ONLY.

Someone signs up with an email address, and Sellar keeps a wallet for them. The
"payment partner" stands in for a licensed company: real test dollars move on the
network, but the mobile money, bank and card side is only pretend.

Before real people use this: codes must be emailed instead of shown on screen, keys
must move to a proper custody or passkey service, and a licensed partner must take
over the payments.
"""

import json
import os
import threading
from pathlib import Path

from nacl.secret import SecretBox
from nacl.utils import random
from stellar_sdk import Address, Keypair, TransactionEnvelope, scval
from stellar_sdk.client.requests_client import RequestsClient
from stellar_sdk.contract import ContractClient
from stellar_sdk.contract.exceptions import SimulationFailedError, TransactionFailedError
from stellar_sdk.operation import InvokeHostFunction

from .validate import ApiError

FRIENDBOTS = {
    "testnet": "https://friendbot.stellar.org",
    "local": "http://localhost:8000/friendbot",
}
# Everything a buyer, a supplier or either one can do with an order.
ALLOWED = {
    "create_order", "accept", "cancel", "ship", "confirm_delivery", "refund_expired", "claim", "dispute",
}


class NothingMoved(Exception):
    """The network refused the transfer, so it is certain that no money moved."""


def check_transaction(xdr, passphrase, address, escrow_id):
    """Only sign one call, by this person, to our escrow contract."""
    refused = ApiError("Sellar can't sign that.", 400)
    try:
        envelope = TransactionEnvelope.from_xdr(xdr, passphrase)
        tx = envelope.transaction
        (operation,) = tx.operations
        call = operation.host_function.invoke_contract if isinstance(operation, InvokeHostFunction) else None
        contract = Address.from_xdr_sc_address(call.contract_address).address
        name = call.function_name.sc_symbol.decode()
    except Exception:
        raise refused from None
    if tx.source.account_id != address or (operation.source and operation.source.account_id != address):
        raise refused
    if contract != escrow_id or name not in ALLOWED:
        raise refused
    return envelope


class Easy:
    def __init__(self, network, rpc_url, passphrase, escrow_id, token_id, key, partner):
        if network not in FRIENDBOTS:
            raise RuntimeError("Email accounts and test payments only run on a test network")
        self.friendbot = FRIENDBOTS[network]
        self.web = RequestsClient()
        self.passphrase = passphrase
        self.escrow_id = escrow_id
        self.box = SecretBox(bytes.fromhex(key))
        self.partner = Keypair.from_secret(partner)
        self.token = ContractClient(token_id, rpc_url, passphrase)
        self.lock = threading.Lock()  # the partner sends one payment at a time
        self.ready = False

    @classmethod
    def from_env(cls):
        """Off unless EASY_FILE is set, which only `python wsgi.py` does. Never on Vercel."""
        path = os.environ.get("EASY_FILE")
        if not path or os.environ.get("VERCEL"):
            return None
        path = Path(path)
        if not path.exists():
            made = {"key": random(SecretBox.KEY_SIZE).hex(), "partner": Keypair.random().secret}
            path.write_text(json.dumps(made), encoding="utf-8")
        keys = json.loads(path.read_text(encoding="utf-8"))
        env = os.environ
        return cls(
            env["STELLAR_NETWORK"], env["STELLAR_RPC_URL"], env["STELLAR_PASSPHRASE"],
            env["ESCROW_CONTRACT_ID"], env["TOKEN_CONTRACT_ID"], keys["key"], keys["partner"],
        )

    # --- wallets kept for people ---

    def new_wallet(self):
        """(address, locked secret) of a new wallet that can pay its own network fees."""
        pair = Keypair.random()
        self._activate(pair.public_key)
        return pair.public_key, self.box.encrypt(pair.secret.encode()).hex()

    def _open(self, locked):
        return Keypair.from_secret(self.box.decrypt(bytes.fromhex(locked)).decode())

    def _activate(self, address):
        reply = self.web.get(self.friendbot, params={"addr": address})
        if reply.status_code not in (200, 400):  # 400 means it is active already
            raise RuntimeError(f"Friendbot returned {reply.status_code}")

    def sign(self, xdr, address, locked):
        envelope = check_transaction(xdr, self.passphrase, address, self.escrow_id)
        envelope.sign(self._open(locked))
        return envelope.to_xdr()

    # --- the pretend payment partner ---

    def _call(self, pair, name, *args):
        try:
            tx = self.token.invoke(name, list(args), source=pair.public_key, signer=pair)
            tx.sign_and_submit()
        except (SimulationFailedError, TransactionFailedError) as error:
            raise NothingMoved(str(error)) from error
        return tx.send_transaction_response.hash

    def _transfer(self, pair, to, stroops):
        return self._call(
            pair, "transfer",
            scval.to_address(pair.public_key), scval.to_address(to), scval.to_int128(stroops),
        )

    def _balance(self, address):
        tx = self.token.invoke("balance", [scval.to_address(address)], parse_result_xdr_fn=scval.to_native)
        return tx.result()

    def pay_in(self, address, stroops):
        """The partner "received" local money, so it sends the same value in test dollars."""
        with self.lock:
            me = self.partner.public_key
            try:
                if not self.ready:
                    self._activate(me)
                    self.ready = True
                while self._balance(me) < stroops:
                    self._call(self.partner, "faucet", scval.to_address(me))
            except Exception as error:
                raise NothingMoved(str(error)) from error  # nothing has been sent to the buyer yet
            return self._transfer(self.partner, address, stroops)

    def pay_out(self, locked, stroops):
        """The person's dollars go to the partner, which would then pay them local money."""
        return self._transfer(self._open(locked), self.partner.public_key, stroops)
