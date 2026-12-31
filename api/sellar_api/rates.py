"""How much a dollar is worth in every currency, refreshed about once a day."""

import json
import threading
import time
import urllib.request
from decimal import ROUND_CEILING, ROUND_FLOOR, Decimal

from .countries import decimals
from .validate import STROOPS, ApiError

URL = "https://open.er-api.com/v6/latest/USD"  # free, and asks for a credit on the page
RETRY_SECS = 60
MAX_AGE = 3 * 86_400  # older than this is too wrong to show
MAX_RESPONSE_BYTES = 256 * 1024
MAX_RATE_SWING = Decimal("10")


def download():
    with urllib.request.urlopen(URL, timeout=8) as reply:  # nosec B310 - a fixed https address
        raw = reply.read(MAX_RESPONSE_BYTES + 1)
    if len(raw) > MAX_RESPONSE_BYTES:
        raise RuntimeError("The exchange rate response was unexpectedly large")
    data = json.loads(raw, parse_float=Decimal, parse_int=Decimal)
    if data.get("result") != "success":
        raise RuntimeError("The exchange rate service returned an error")
    rates = {
        code: Decimal(rate)
        for code, rate in data["rates"].items()
        if Decimal(rate).is_finite() and rate > 0
    }
    return rates, float(data["time_last_update_unix"]), float(data["time_next_update_unix"])


class Rates:
    def __init__(self, fetch=download):
        self.fetch = fetch
        self.lock = threading.Lock()
        self.rates, self.updated, self.next_try = None, 0, 0

    def _sane(self, fresh):
        if not self.rates:
            return bool(fresh)
        for code, prev in self.rates.items():
            cur = fresh.get(code)
            if cur is None or cur <= 0 or prev <= 0:
                continue
            ratio = cur / prev if cur >= prev else prev / cur
            if ratio > MAX_RATE_SWING:
                return False
        return bool(fresh)

    def all(self):
        """(rates, when they were set). Keeps the last good rates if the service is down."""
        with self.lock:
            now = time.time()
            if now >= self.next_try:
                self.next_try = now + RETRY_SECS
                try:
                    fresh, updated, due = self.fetch()
                    if not self._sane(fresh):
                        raise RuntimeError("Exchange rate jump exceeded sanity bound")
                    self.rates, self.updated = fresh, updated
                    self.next_try = max(due, now + RETRY_SECS)
                except Exception:
                    if not self.rates:
                        raise ApiError("Exchange rates aren't available right now.", 503) from None
            if not self.rates or now - self.updated > MAX_AGE:
                raise ApiError("Exchange rates aren't available right now.", 503)
            return self.rates, self.updated

    def local(self, stroops, currency, paying):
        """(local amount, rate) as strings. Rounds up when paying in and down when paying out."""
        rate = self.all()[0].get(currency)
        if rate is None:
            raise ApiError(f"There's no exchange rate for {currency} right now.", 503)
        step = Decimal(1).scaleb(-decimals(currency))
        rounding = ROUND_CEILING if paying else ROUND_FLOOR
        return format((stroops / STROOPS * rate).quantize(step, rounding), "f"), format(rate, "f")
