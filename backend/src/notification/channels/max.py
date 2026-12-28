"""Outbound MAX via GREEN-API."""

import asyncio
import json
from datetime import UTC, datetime
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from redis import Redis
from redis.exceptions import RedisError

from src.core.config import settings
from src.notification.assembly import EscapeMode
from src.notification.channels.base import (
    ChannelAppError,
    ChannelLimits,
    ChannelTransportError,
    ProviderReference,
    SendResult,
)
from src.notification.channels.registry import CHANNELS
from src.notification.channels.telegram import normalize_phone
from src.notification.routing_guard import real_send_allowed


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(
        self, req: Request, fp: Any, code: int, msg: str, headers: Any, newurl: str,
    ) -> None:
        return None


class MaxChannel:
    name = "max"
    escape_mode: EscapeMode = "none"
    limits = ChannelLimits(daily_cap=200, send_pause_seconds=1, display_name="MAX")
    supported_receipts: frozenset[str] = frozenset()
    supports_idempotent_retry = False

    def __init__(self) -> None:
        self.account = settings.GREEN_API_ID_INSTANCE
        self._api_url = settings.GREEN_API_URL.rstrip("/")
        self._token = settings.GREEN_API_TOKEN_INSTANCE.get_secret_value()
        self._opener = build_opener(NoRedirect())

    async def is_available(self) -> bool:
        return bool(
            self.account.isascii() and self.account.isdecimal() and self._token
            and urlsplit(self._api_url).scheme == "https"
        )

    def _request(self, method: str, payload: dict[str, str] | None) -> Any:
        url = f"{self._api_url}/waInstance{self.account}/{method}/{quote(self._token, safe='')}"
        request = Request(
            url,
            data=json.dumps(payload).encode() if payload is not None else None,
            headers={"Content-Type": "application/json"},
        )
        try:
            with self._opener.open(request, timeout=10) as response:
                return json.load(response)
        except HTTPError as exc:
            code = exc.code
            try:
                error = exc.read(2048).decode(errors="replace").lower()
            finally:
                exc.close()
            if "quota" in error or "limit" in error or code == 429:
                raise ChannelAppError("MAX: исчерпан лимит GREEN-API") from None
            if code == 401 or "not authorized" in error or "notauthorized" in error:
                raise ChannelAppError("MAX: потеряна авторизация GREEN-API") from None
            if code == 403:
                raise ChannelAppError("MAX: GREEN-API запретил отправку") from None
            if code in {400, 404, 422}:
                raise ChannelAppError("MAX: GREEN-API отклонил запрос или номер") from None
            raise ChannelTransportError(f"MAX: GREEN-API вернул HTTP {code}") from None
        except (URLError, OSError, ValueError):
            raise ChannelTransportError("MAX: ответ GREEN-API не подтверждён") from None

    async def outgoing(self) -> list[dict[str, Any]]:
        result = await asyncio.to_thread(self._request, "lastOutgoingMessages", None)
        if not isinstance(result, list):
            raise ChannelTransportError("MAX: некорректный ответ журнала GREEN-API")
        return [row for row in result if isinstance(row, dict)]

    def _submit_once(self, operation_id: str, peer: str, text: str) -> str:
        # A Redis reservation survives worker crashes and duplicate queue entries.
        # A reservation without a result must be treated as an unknown send.
        key = f"notification:max:operation:{operation_id}"
        try:
            with Redis.from_url(
                settings.REDIS_URL.get_secret_value(), decode_responses=True,
                socket_timeout=5, socket_connect_timeout=5,
            ) as redis:
                if not redis.set(key, "pending", nx=True, ex=604800):
                    stored = redis.get(key) or "pending"
                    if stored.startswith("rejected:"):
                        raise ChannelAppError(stored.removeprefix("rejected:"))
                    if stored.startswith("accepted:"):
                        return stored.removeprefix("accepted:")
                    raise ChannelTransportError("MAX: исход предыдущей попытки неизвестен")
                try:
                    result = self._request("sendMessage", {"chatId": peer, "message": text})
                except ChannelAppError as exc:
                    redis.set(key, f"rejected:{exc}", keepttl=True)
                    raise
                message_id = result.get("idMessage") if isinstance(result, dict) else None
                if not isinstance(message_id, str) or not message_id or len(message_id) > 160:
                    raise ChannelTransportError("MAX: GREEN-API не вернул ID сообщения")
                operation_ref = f"{self.account}:{message_id}"
                redis.set(key, f"accepted:{operation_ref}", keepttl=True)
                return operation_ref
        except RedisError:
            raise ChannelTransportError("MAX: не подтверждена запись состояния отправки") from None

    async def send(
        self, address: str, text: str, *, template_channel: str | None = None,
        operation_id: str,
    ) -> SendResult:
        if not real_send_allowed(address):
            raise ChannelAppError("MAX: номер вне списка приёмки stage")
        try:
            phone = normalize_phone(address)
        except ChannelAppError:
            raise ChannelAppError("MAX: некорректный номер получателя") from None
        peer = f"{phone.lstrip('+')}@c.us"
        operation_ref = await asyncio.to_thread(self._submit_once, operation_id, peer, text)
        account, _, _ = operation_ref.partition(":")
        return SendResult(
            "submitted", datetime.now(UTC).replace(tzinfo=None),
            ProviderReference(account=account, peer=peer, operation_ref=operation_ref),
        )


CHANNELS["max"] = MaxChannel
