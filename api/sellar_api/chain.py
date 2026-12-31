"""Read-only view of the escrow contract. Holds no keys and signs nothing."""

import os
import time

from stellar_sdk import Keypair, StrKey, scval, xdr
from stellar_sdk.contract import ContractClient
from stellar_sdk.contract.exceptions import SimulationFailedError
from stellar_sdk.soroban_rpc import EventFilter, EventFilterType

STATUSES = ("Funded", "Accepted", "Shipped", "Disputed", "Released", "Refunded", "Resolved")
PAGE = 200
MAX_PAGES = 60


def parse_order(raw):
    """Contract struct to JSON-safe values. Money becomes strings, not floats."""
    return {
        "id": raw["id"],
        "buyer": raw["buyer"].address,
        "supplier": raw["supplier"].address,
        "amount": str(raw["amount"]),
        "fee_bps": raw["fee_bps"],
        "terms_hash": raw["terms_hash"].hex(),
        "shipment_hash": raw["shipment_hash"].hex() if raw["shipment_hash"] else None,
        "deliver_by": raw["deliver_by"],
        "inspection_secs": raw["inspection_secs"],
        "created_at": raw["created_at"],
        "updated_at": raw["updated_at"],
        "status": STATUSES[raw["status"]],
        "paid_supplier": str(raw["paid_supplier"]),
        "paid_buyer": str(raw["paid_buyer"]),
        "paid_fee": str(raw["paid_fee"]),
    }


def order_number(terms_hash):
    """Must match order_id() in the contract: the first 48 bits of the hash."""
    return int(terms_hash[:12], 16)


def cursor_ledger(cursor):
    """An event cursor starts with a 64-bit id whose top half is the ledger."""
    return int(cursor.split("-")[0]) >> 32


class Chain:
    def __init__(self, network, rpc_url, public_rpc_url, passphrase, escrow_id, token_id, start_ledger=0):
        self.network = network
        self.public_rpc_url = public_rpc_url
        self.passphrase = passphrase
        self.escrow_id = escrow_id
        self.token_id = token_id
        self.start_ledger = start_ledger
        self.client = ContractClient(escrow_id, rpc_url, passphrase)
        self._config = None
        self._reputation = {}
        self._arbiters = None

    @classmethod
    def from_env(cls):
        env = os.environ
        return cls(
            env["STELLAR_NETWORK"],
            env["STELLAR_RPC_URL"],
            env.get("STELLAR_PUBLIC_RPC_URL") or env["STELLAR_RPC_URL"],
            env["STELLAR_PASSPHRASE"],
            env["ESCROW_CONTRACT_ID"],
            env["TOKEN_CONTRACT_ID"],
            int(env.get("ESCROW_START_LEDGER", "0")),
        )

    def _read(self, name, *args):
        tx = self.client.invoke(name, list(args), parse_result_xdr_fn=scval.to_native)
        return tx.result()

    def order(self, order_id):
        """The order, or None if it was never placed."""
        try:
            return parse_order(self._read("get_order", scval.to_uint64(order_id)))
        except SimulationFailedError as error:
            if "Error(Contract, #1)" in str(error):
                return None
            raise

    def reputation(self, supplier):
        saved = self._reputation.get(supplier)
        if saved and time.time() - saved[0] < 10:
            return saved[1]
        raw = self._read("reputation", scval.to_address(supplier))
        value = {**raw, "volume": str(raw["volume"])}
        if len(self._reputation) > 1000:
            self._reputation.clear()
        self._reputation[supplier] = (time.time(), value)
        return value

    def public_config(self):
        # Fixed when the contract is deployed, so one read is enough.
        if self._config is None:
            raw = self._read("get_config")
            if raw["token"].address != self.token_id:
                raise RuntimeError("TOKEN_CONTRACT_ID does not match the escrow contract")
            self._config = {
                "network": self.network,
                "rpc_url": self.public_rpc_url,
                "passphrase": self.passphrase,
                "escrow_id": self.escrow_id,
                "token_id": self.token_id,
                "arbiter": raw["arbiter"].address,
                "fee_bps": raw["fee_bps"],
            }
        members, needed = self.arbiters(self._config["arbiter"])
        return {**self._config, "arbiters": members, "approvals_needed": needed}

    def arbiters(self, account):
        """Who can sign for the arbiter account, and how many of them it takes."""
        saved = self._arbiters
        if saved and time.time() - saved[0] < 60:
            return saved[1]
        try:
            value = self._read_signers(account)
        except Exception:
            if not saved:
                raise
            return saved[1]  # these rarely change, so an old answer beats none
        self._arbiters = (time.time(), value)
        return value

    def _read_signers(self, account):
        key = xdr.LedgerKey(
            xdr.LedgerEntryType.ACCOUNT,
            account=xdr.LedgerKeyAccount(Keypair.from_public_key(account).xdr_account_id()),
        )
        entries = self.client.server.get_ledger_entries([key]).entries
        if not entries:
            return [account], 1
        entry = xdr.LedgerEntryData.from_xdr(entries[0].xdr).account
        master, _, medium, _ = entry.thresholds.thresholds
        members = [account] if master else []
        for signer in entry.signers:
            if signer.key.ed25519 and signer.weight.uint32:
                members.append(StrKey.encode_ed25519_public_key(signer.key.ed25519.uint256))
        # Contracts ask for the medium threshold. arbiters.mjs gives everyone a
        # weight of 1, so the threshold is a number of people.
        return sorted(members), max(1, medium)

    def events(self, cursor):
        """All order events after `cursor`.

        Returns (events, new cursor, gap). `gap` means older events may be missing.
        """
        server = self.client.server
        filters = [EventFilter(event_type=EventFilterType.CONTRACT, contract_ids=[self.escrow_id])]
        oldest = server.get_health().oldest_ledger or 1
        if cursor and cursor_ledger(cursor) < oldest:
            cursor = None  # the network has forgotten that far back
        gap = cursor is None
        found = []
        for _ in range(MAX_PAGES):
            if cursor:
                page = server.get_events(filters=filters, cursor=cursor, limit=PAGE)
            else:
                # A small margin, as the oldest ledger can expire between calls.
                start = max(self.start_ledger, oldest + 5 if oldest > 2 else oldest)
                page = server.get_events(start_ledger=start, filters=filters, limit=PAGE)
            found.extend(filter(None, map(self._parse_event, page.events)))
            # Each call covers a limited ledger range, so an empty page is not the end.
            done = len(page.events) < PAGE and (
                page.cursor == cursor or cursor_ledger(page.cursor) >= page.latest_ledger
            )
            cursor = page.cursor
            if done:
                break
        return found, cursor, gap

    @staticmethod
    def _parse_event(event):
        topics = [scval.to_native(t) for t in event.topic]
        if not topics or topics[0] != "order_changed":
            return None
        data = scval.to_native(event.value)
        return {
            "id": event.id,
            "order_id": topics[1],
            "status": STATUSES[data["status"]],
            "tx_hash": event.transaction_hash,
            "ledger": event.ledger,
            "at": event.ledger_close_at.strftime("%Y-%m-%dT%H:%M:%SZ"),
        }
