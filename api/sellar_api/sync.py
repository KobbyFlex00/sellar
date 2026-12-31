"""Copy trade state from the contract into the database.

The contract is the only source of truth. Nothing the browser says about an
order's status is ever stored.
"""

import logging
import threading
import time

from psycopg import sql

from .chain import order_number

log = logging.getLogger(__name__)

FINAL = {"Released", "Refunded", "Resolved"}
RECENT_TERMS_SECS = 7 * 86_400
MAX_CATCH_UP = 100


def terms_match(terms, order):
    """A hash alone is not enough: anyone could reuse it in their own order."""
    return all(
        terms[field] == order[field]
        for field in ("buyer", "supplier", "amount", "deliver_by", "inspection_secs")
    )


class Syncer:
    def __init__(self, db, chain, min_interval=2.0, force_interval=5.0):
        self.db = db
        self.chain = chain
        self.min_interval = min_interval
        self.force_interval = force_interval
        self.lock = threading.Lock()
        self.last_ok = 0.0
        self.last_force = 0.0

    def run(self, force=False):
        """Returns True when the stored data is current."""
        now = time.time()
        if force and self.min_interval > 0 and now - self.last_force < self.force_interval:
            force = False
        if not force and now - self.last_ok < self.min_interval:
            return True
        with self.lock:
            now = time.time()
            if force and self.min_interval > 0 and now - self.last_force < self.force_interval:
                force = False
            if not force and now - self.last_ok < self.min_interval:
                return True
            if force:
                self.last_force = now
            try:
                self._events()
                self.last_ok = time.time()
                return True
            except Exception:  # network trouble: serve what we have, and say so
                log.exception("Could not sync with the Stellar network")
                return False

    def _events(self):
        state = self.db.one("select cursor from sync_state where name = 'events'")
        events, cursor, gap = self.chain.events(state["cursor"] if state else None)
        for order_id in {e["order_id"] for e in events}:
            self.refresh(order_id)
        for event in events:
            self.db.insert("events", event, sql.SQL("on conflict do nothing"))
        if gap:
            self._catch_up()
        # Saved last: a crash part-way repeats work instead of losing it.
        if cursor:
            self.db.upsert("sync_state", "name", {"name": "events", "cursor": cursor})

    def _catch_up(self):
        """The network forgets old events, so ask about each order directly:
        every one still open, and recent agreements not yet seen as an order."""
        known = self.db.all("select id, status from orders")
        cutoff = time.time() - RECENT_TERMS_SECS
        recent_terms = self.db.all(
            "select terms_hash from terms where created_at > %s order by created_at desc limit %s",
            cutoff, MAX_CATCH_UP,
        )
        ids = {order_number(t["terms_hash"]) for t in recent_terms}
        ids |= {o["id"] for o in known}
        pending = sorted(ids - {o["id"] for o in known if o["status"] in FINAL})
        for order_id in pending[:MAX_CATCH_UP]:
            self.refresh(order_id)

    def refresh(self, order_id):
        order = self.chain.order(order_id)
        if order is None:
            return None
        terms = self.db.one("select * from terms where terms_hash = %s", order["terms_hash"])
        order["has_terms"] = bool(terms and terms_match(terms, order))
        # Several servers may do this at once, so never replace newer with older.
        self.db.upsert(
            "orders", "id", order,
            sql.SQL("where orders.updated_at <= excluded.updated_at"),
        )
        return order
