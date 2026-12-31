"""Turn untrusted JSON into checked values, or raise ApiError."""

import re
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


def hashes(data, field, low, high):
    """A list of different SHA-256 hashes."""
    value = data.get(field, [])
    if not isinstance(value, list) or not all(
        isinstance(x, str) and re.fullmatch("[0-9a-f]{64}", x) for x in value
    ):
        raise ApiError(f"{field} must be a list of photo hashes")
    if len(set(value)) != len(value):
        raise ApiError("Each photo can only be added once.")
    if len(value) < low:
        raise ApiError("Add at least one photo.")
    if len(value) > high:
        raise ApiError(f"Add {high} photos or fewer.")
    return value


# Picture data and colour settings. Everything else in a JPEG's header is
# metadata, which can include where the photo was taken.
JPEG_DROP = {0xE1, *range(0xE3, 0xEE), 0xEF, 0xFE}


def clean_jpeg(data):
    """Check that this is a JPEG and return it without its metadata."""
    bad = ApiError("That photo couldn't be read. Try a different one.")
    if data[:2] != b"\xff\xd8" or b"\xff\xd9" not in data[-64:]:
        raise bad
    out, i = bytearray(data[:2]), 2
    while i + 2 <= len(data) and data[i] == 0xFF:
        while i + 1 < len(data) and data[i + 1] == 0xFF:
            i += 1
        if i + 4 > len(data):
            break
        marker, size = data[i + 1], int.from_bytes(data[i + 2 : i + 4], "big")
        end = i + 2 + size
        if marker == 0xDA:  # the picture itself starts here
            return bytes(out) + data[i:]
        if size < 2 or end > len(data):
            break
        if marker not in JPEG_DROP:
            out += data[i:end]
        i = end
    raise bad


def address(value):
    if not isinstance(value, str) or not StrKey.is_valid_ed25519_public_key(value):
        raise ApiError("Not a valid Stellar address")
    return value


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
