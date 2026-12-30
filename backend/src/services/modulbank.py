"""Server-side adapter for the Modulbank payment gateway API 1.2."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from src.core.config import settings

_GATEWAY = "https://pay.modulbank.ru"
_AMOUNT = re.compile(r"[0-9]{1,19}(?:\.[0-9]{1,2})?")


class GatewayError(Exception):
    """The bank response cannot establish the requested outcome."""


def parse_kopecks(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        raise GatewayError("invalid_amount")
    amount = str(value)
    if not _AMOUNT.fullmatch(amount):
        raise GatewayError("invalid_amount")
    rubles, _, fraction = amount.partition(".")
    return int(rubles) * 100 + int(fraction.ljust(2, "0"))


def format_kopecks(amount: int) -> str:
    rubles, kopecks = divmod(amount, 100)
    return f"{rubles}.{kopecks:02d}"


def signature(fields: dict[str, Any], secret: str) -> str:
    parts = []
    for name, value in sorted(fields.items()):
        if name == "signature" or value is None or value == "":
            continue
        if isinstance(value, (dict, list)):
            value = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        if isinstance(value, bool):
            value = int(value)
        encoded = base64.b64encode(str(value).encode()).decode("ascii")
        parts.append(f"{name}={encoded}")
    payload = "&".join(parts)
    digest = hashlib.sha1((secret + payload).encode()).hexdigest()
    return hashlib.sha1((secret + digest).encode()).hexdigest()


def validate_payment_url(url: object) -> str:
    if not isinstance(url, str) or any(c.isspace() or c == "\\" for c in url):
        raise GatewayError("invalid_bill_url")
    try:
        parts = urlsplit(url)
        valid = (
            parts.scheme == "https"
            and parts.hostname == "pay.modulbank.ru"
            and parts.username is None and parts.password is None
            and parts.port in (None, 443)
        )
    except ValueError:
        raise GatewayError("invalid_bill_url") from None
    if not valid:
        raise GatewayError("invalid_bill_url")
    return url


def completed_at(value: object, timezone: str) -> datetime:
    if not isinstance(value, str):
        raise GatewayError("invalid_bank_date")
    try:
        parsed = datetime.fromisoformat(value)
        if parsed.tzinfo is None:
            source = ZoneInfo(timezone)
            first = parsed.replace(tzinfo=source, fold=0)
            last = parsed.replace(tzinfo=source, fold=1)
            if first.utcoffset() != last.utcoffset():
                raise GatewayError("ambiguous_bank_date")
            parsed = first
        return parsed.astimezone(UTC).replace(tzinfo=None)
    except (ValueError, ZoneInfoNotFoundError):
        raise GatewayError("invalid_bank_date") from None


@dataclass(frozen=True)
class Modulbank:
    merchant: str
    testing: bool

    @property
    def secret(self) -> str:
        value = settings.MODULBANK_TEST_SECRET if self.testing else settings.MODULBANK_SECRET
        secret = value.get_secret_value()
        if not secret or self.merchant != settings.MODULBANK_MERCHANT:
            raise GatewayError("missing_bank_profile")
        return secret

    def valid_notice(self, fields: dict[str, Any]) -> bool:
        received = fields.get("signature")
        return (
            isinstance(received, str)
            and re.fullmatch(r"[a-f0-9]{40}", received) is not None
            and hmac.compare_digest(received, signature(fields, self.secret))
        )

    async def create_bill(self, fields: dict[str, Any]) -> dict[str, Any]:
        return await self._request("POST", "bill", fields)

    async def bill(self, bill_id: str) -> dict[str, Any]:
        return await self._request("GET", "bill", {"id": bill_id})

    async def transaction(self, transaction_id: str) -> dict[str, Any]:
        return await self._request("GET", "transaction", {"transaction_id": transaction_id})

    async def _request(
        self, method: str, resource: str, fields: dict[str, Any],
    ) -> dict[str, Any]:
        request = {
            **fields,
            "merchant": self.merchant,
            "testing": int(self.testing),
            "unix_timestamp": int(time.time()),
            "salt": secrets.token_hex(16),
        }
        request["signature"] = signature(request, self.secret)
        try:
            async with httpx.AsyncClient(timeout=10, follow_redirects=False) as client:
                url = f"{_GATEWAY}/api/v1/{resource}/"
                outbound = (
                    client.build_request("GET", url, params=request) if method == "GET"
                    else client.build_request("POST", url, json=request)
                )
                # The low-level transport does not log the signed query URL.
                async with httpx.AsyncHTTPTransport() as transport:
                    response = await transport.handle_async_request(outbound)
                    try:
                        response.request = outbound
                        response.raise_for_status()
                        await response.aread()
                        result = response.json()
                    finally:
                        await response.aclose()
        except (httpx.HTTPError, ValueError):
            raise GatewayError("bank_unavailable") from None
        if not isinstance(result, dict) or result.get("status") != "ok":
            raise GatewayError("bank_rejected_request")
        data = result.get(resource)
        if not isinstance(data, dict):
            raise GatewayError("invalid_response")
        return data
