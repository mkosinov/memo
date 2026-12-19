"""Durable Telegram outbox read polling for confirmed private messages (#591)."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select
from telethon import errors as telethon_errors
from telethon import utils as telethon_utils
from telethon.tl.functions.messages import GetPeerDialogsRequest
from telethon.tl.types import InputDialogPeer, InputPeerUser, PeerUser

from src.core.config import settings
from src.util.utc import utc_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

    from src.notification.queue import NotificationQueue, WorkerQueue

logger = logging.getLogger("memo.notification.receipt_checks")
READ_WINDOW = timedelta(days=30)
READ_INTERVAL = timedelta(minutes=2)
MAX_PEERS_PER_CHECK = 100


def _secret() -> bytes:
    value = settings.TELEGRAM_API_HASH
    if value is None or not value.get_secret_value():
        raise ValueError("Telegram API hash is required to authenticate receipt checks")
    return value.get_secret_value().encode()


def _canonical(payload: dict[str, Any]) -> bytes:
    return json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()


def signed_check(payload: dict[str, Any]) -> dict[str, Any]:
    body = dict(payload)
    body["signature"] = hmac.new(_secret(), _canonical(payload), hashlib.sha256).hexdigest()
    return body


def validate_check(item: dict[str, Any]) -> None:
    if (
        not isinstance(item, dict)
        or item.get("version") != 2
        or item.get("kind") != "receipt_check"
    ):
        raise ValueError("invalid receipt check version or kind")
    signature = item.get("signature")
    payload = {key: value for key, value in item.items() if key not in ("signature", "_qid")}
    if not isinstance(signature, str) or not hmac.compare_digest(
        signature, hmac.new(_secret(), _canonical(payload), hashlib.sha256).hexdigest()
    ):
        raise ValueError("receipt check signature mismatch")
    if not isinstance(item.get("check_id"), str):
        raise ValueError("invalid receipt check ID")
    try:
        uuid.UUID(item["check_id"])
    except ValueError as exc:
        raise ValueError("invalid receipt check ID") from exc
    if not isinstance(item.get("account"), str) or not item["account"].isdecimal():
        raise ValueError("invalid receipt account")
    peers = item.get("peers")
    if not isinstance(peers, list) or not 1 <= len(peers) <= MAX_PEERS_PER_CHECK:
        raise ValueError("receipt check peer batch exceeds limit")
    ids: set[str] = set()
    for peer in peers:
        if (
            not isinstance(peer, dict)
            or peer.get("type") != "private"
            or not isinstance(peer.get("id"), str)
            or not peer["id"].isdecimal()
            or not isinstance(peer.get("access_hash"), str)
            or not peer["access_hash"].lstrip("-").isdecimal()
            or peer["id"] in ids
        ):
            raise ValueError("receipt check contains invalid private peer")
        ids.add(peer["id"])


async def schedule_receipt_checks(
    session_factory: async_sessionmaker[AsyncSession], queue: NotificationQueue
) -> int:
    from src.notification.models import NotificationProviderMessage

    if not settings.NOTIFICATION_READ_POLL_ENABLED:
        return 0
    now = utc_now()
    async with session_factory() as session:
        rows = (
            (
                await session.execute(
                    select(NotificationProviderMessage)
                    .where(
                        NotificationProviderMessage.channel == "telegram",
                        NotificationProviderMessage.next_check_at.is_not(None),
                        NotificationProviderMessage.next_check_at <= now,
                    )
                    .order_by(NotificationProviderMessage.next_check_at)
                    .limit(500)
                )
            )
            .scalars()
            .all()
        )
        groups: dict[str, dict[str, dict[str, str]]] = {}
        for row in rows:
            if row.sent_at + READ_WINDOW <= now or row.recipient_status == "read":
                row.next_check_at = None
                continue
            if (
                not row.account.isdecimal()
                or not row.peer.isdecimal()
                or not (row.peer_access_hash and row.peer_access_hash.lstrip("-").isdecimal())
            ):
                row.next_check_at = None
                row.check_error = "invalid stored private peer identity"
                continue
            groups.setdefault(row.account, {})[row.peer] = {
                "type": "private",
                "id": row.peer,
                "access_hash": row.peer_access_hash,
            }
            # Commit the next eligible time before enqueue. A lost Redis
            # entry will be reconstructed from this row after two minutes.
            row.next_check_at = now + READ_INTERVAL
        await session.commit()
    count = 0
    for account, peers_by_id in groups.items():
        peers = list(peers_by_id.values())
        for start in range(0, len(peers), MAX_PEERS_PER_CHECK):
            payload = signed_check(
                {
                    "version": 2,
                    "kind": "receipt_check",
                    "check_id": str(uuid.uuid4()),
                    "account": account,
                    "peers": peers[start : start + MAX_PEERS_PER_CHECK],
                }
            )
            await asyncio.to_thread(queue.enqueue_receipt_check, payload)
            count += 1
    return count


async def run_receipt_check(
    item: dict[str, Any], telegram_channel: Any, queue: WorkerQueue
) -> None:
    validate_check(item)
    actual = getattr(telegram_channel, "_inner", telegram_channel)
    client = actual._ensure_client()
    if not client.is_connected():
        await client.connect()
    me = await client.get_me()
    if str(getattr(me, "id", "")) != item["account"]:
        raise ValueError("receipt check account is not this Telegram session")
    peers = item["peers"]
    request = GetPeerDialogsRequest(
        peers=[
            InputDialogPeer(InputPeerUser(int(peer["id"]), int(peer["access_hash"])))
            for peer in peers
        ]
    )
    observed_at = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    try:
        response = await client(request)
    except Exception as exc:
        retry_after = int(exc.seconds) if isinstance(exc, telethon_errors.FloodWaitError) else 120
        for peer in peers:
            refreshed_hash: str | None = None
            if isinstance(exc, telethon_errors.PeerIdInvalidError):
                try:
                    resolved = await client.get_entity(int(peer["id"]))
                    refreshed = telethon_utils.get_input_peer(resolved)
                    if getattr(refreshed, "user_id", None) == int(peer["id"]):
                        refreshed_hash = str(refreshed.access_hash)
                except Exception:
                    logger.warning("notification receipt check: peer re-resolve failed")
            await asyncio.to_thread(
                queue.publish_status,
                {
                    "version": 2,
                    "kind": "receipt_check_failed",
                    "check_id": item["check_id"],
                    "account": item["account"],
                    "peer": peer["id"],
                    "observed_at": observed_at,
                    "reason": type(exc).__name__,
                    "retry_after": retry_after,
                    "new_access_hash": refreshed_hash,
                },
            )
        return
    requested = {peer["id"] for peer in peers}
    for dialog in getattr(response, "dialogs", ()):
        peer = getattr(dialog, "peer", None)
        if not isinstance(peer, PeerUser) or str(peer.user_id) not in requested:
            continue
        watermark = getattr(dialog, "read_outbox_max_id", None)
        if not isinstance(watermark, int) or watermark < 0:
            continue
        await asyncio.to_thread(
            queue.publish_status,
            {
                "version": 2,
                "kind": "outbox_read_watermark",
                "check_id": item["check_id"],
                "account": item["account"],
                "peer": str(peer.user_id),
                "max_id": watermark,
                "observed_at": observed_at,
            },
        )
