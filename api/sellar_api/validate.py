"""Turn untrusted JSON into checked values, or raise ApiError."""

from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

from stellar_sdk import StrKey

STROOPS = Decimal(10_000_000)
MAX_MONEY = Decimal(1_000_000_000)


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def text(data, field, max_len, required=True):
    value = data.get(field, "")
    if not isinstance(value, str):
        raise ApiError(f"{field} must be text")
    value = value.strip()
    if required and not value:
        raise ApiError(f"{field} is required")
    if len(value) > max_len:
        raise ApiError(f"{field} must be {max_len} characters or fewer")
    return value


def choice(data, field, options):
    value = data.get(field)
    if value not in options:
        raise ApiError(f"{field} must be one of: {', '.join(options)}")
    return value


def integer(data, field, low, high):
    value = data.get(field)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ApiError(f"{field} must be a whole number")
    if not low <= value <= high:
        raise ApiError(f"{field} must be between {low} and {high}")
    return value


def money(data, field):
    """A positive decimal string with at most 7 places, e.g. "12.50"."""
    raw = data.get(field)
    if not isinstance(raw, str):
        raise ApiError(f"{field} must be a decimal string")
    try:
        value = Decimal(raw.strip())
    except InvalidOperation:
        raise ApiError(f"{field} is not a valid amount") from None
    if not value.is_finite() or value <= 0 or value > MAX_MONEY:
        raise ApiError(f"{field} must be above 0 and at most {MAX_MONEY:,}")
    if value * STROOPS != (value * STROOPS).to_integral_value():
        raise ApiError(f"{field} can have at most 7 decimal places")
    return value


def plain(value):
    """Decimal to string without exponents or trailing zeros."""
    out = format(value, "f")
    return out.rstrip("0").rstrip(".") if "." in out else out


def address(value):
    if not isinstance(value, str) or not StrKey.is_valid_ed25519_public_key(value):
        raise ApiError("Not a valid Stellar address")
    return value


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
