"""Normalized provider facts and read-watermark projection (#591).

The dispatcher is the sole caller that writes these rows. Every function
works inside its caller's transaction; the stream ticket is acked later.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any

from sqlalchemy import select

from src.notification.models import (
    NotificationPendingFact,
    NotificationProviderFact,
    NotificationProviderMessage,
    NotificationTask,
)
from src.util.utc import utc_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger("memo.notification.receipts")
PENDING_TTL = timedelta(days=30)
READ_WINDOW = timedelta(days=30)
READ_INTERVAL = timedelta(minutes=2)


def _when(value: str) -> datetime:
    from datetime import UTC

    result = datetime.fromisoformat(value)
    return result.astimezone(UTC).replace(tzinfo=None) if result.tzinfo else result


def validate_fact(item: dict[str, Any]) -> None:
    required = ("channel", "account", "peer", "fact", "fact_key", "observed_at", "source")
    if any(not isinstance(item.get(key), str) or not item[key] for key in required):
        raise ValueError("provider fact requires nonempty identity, fact and timestamp")
    if item["fact"] not in ("sent", "delivered", "read", "delivery_failed"):
        raise ValueError("unsupported provider fact kind")
    if not item.get("message_id") and not item.get("operation_id"):
        raise ValueError("provider fact needs a message or operation ID")
    _when(item["observed_at"])


async def _append_fact(
    session: AsyncSession,
    message: NotificationProviderMessage,
    item: dict[str, Any],
) -> None:
    kind = item["fact"]
    if kind in ("delivered", "read") and kind not in message.supported_receipts:
        raise ValueError("receipt is outside the message capability snapshot")
    if await session.scalar(
        select(NotificationProviderFact.id).where(
            NotificationProviderFact.fact_key == item["fact_key"]
        )
    ):
        return
    observed_at = _when(item["observed_at"])
    provider_at = _when(item["provider_at"]) if item.get("provider_at") else None
    session.add(
        NotificationProviderFact(
            message_id=message.id,
            fact_key=item["fact_key"],
            kind=kind,
            source=item["source"],
            observed_at=observed_at,
            provider_at=provider_at,
            reason_code=item.get("reason_code"),
        )
    )
    rank = {None: 0, "delivered": 1, "read": 2}
    if kind in rank and rank[kind] > rank.get(message.recipient_status, 0):
        message.recipient_status = kind
        message.status_observed_at = observed_at
        message.status_source = item["source"]
    if kind == "read":
        message.next_check_at = None
        message.check_error = None
        message.check_failures = 0
    if kind == "sent":
        task = await session.get(NotificationTask, message.task_id)
        if task is not None:
            task.status = "sent"
            root = await session.get(NotificationTask, task.root_task_id)
            if root is not None:
                root.send_outcome = "sent"


async def apply_provider_fact(session: AsyncSession, item: dict[str, Any]) -> None:
    validate_fact(item)
    message = (
        await session.scalar(
            select(NotificationProviderMessage).where(
                NotificationProviderMessage.channel == item["channel"],
                NotificationProviderMessage.account == item["account"],
                NotificationProviderMessage.peer == item["peer"],
                NotificationProviderMessage.message_id == str(item.get("message_id")),
            )
        )
        if item.get("message_id")
        else None
    )
    operation_id = item.get("operation_id")
    if message is not None and operation_id and message.task_id != operation_id:
        raise ValueError("provider fact operation does not match message binding")
    if message is None and operation_id:
        task = await session.get(NotificationTask, operation_id)
        if task is None or task.channel != item["channel"]:
            raise ValueError("provider fact names an unknown operation")
        existing = await session.scalar(
            select(NotificationProviderMessage).where(
                NotificationProviderMessage.task_id == operation_id
            )
        )
        if existing is not None:
            # A known operation with a different account/peer/message is
            # foreign evidence, never a hint to relink the task.
            raise ValueError("provider fact does not match operation binding")
        if item["fact"] == "sent" and item.get("message_id"):
            observed_at = _when(item["observed_at"])
            message = NotificationProviderMessage(
                task_id=operation_id,
                channel=item["channel"],
                account=item["account"],
                peer=item["peer"],
                message_id=str(item["message_id"]),
                sent_at=_when(item["provider_at"]) if item.get("provider_at") else observed_at,
                supported_receipts=task.supported_receipts or [],
                next_check_at=(
                    observed_at + READ_INTERVAL
                    if item["channel"] == "telegram" and "read" in (task.supported_receipts or [])
                    else None
                ),
            )
            session.add(message)
            await session.flush()
            await _append_fact(session, message, item)
            await apply_pending_for_message(session, message)
            return
        if not await session.scalar(
            select(NotificationPendingFact.id).where(
                NotificationPendingFact.fact_key == item["fact_key"]
            )
        ):
            observed_at = _when(item["observed_at"])
            session.add(
                NotificationPendingFact(
                    operation_id=operation_id,
                    channel=item["channel"],
                    account=item["account"],
                    peer=item["peer"],
                    message_id=str(item["message_id"]) if item.get("message_id") else None,
                    fact_key=item["fact_key"],
                    kind=item["fact"],
                    source=item["source"],
                    observed_at=observed_at,
                    expires_at=observed_at + PENDING_TTL,
                    reason_code=item.get("reason_code"),
                )
            )
        return
    if message is None:
        raise ValueError("provider fact has no exact message binding")
    await _append_fact(session, message, item)


async def apply_pending_for_message(
    session: AsyncSession, message: NotificationProviderMessage
) -> None:
    pending = (
        (
            await session.execute(
                select(NotificationPendingFact).where(
                    NotificationPendingFact.operation_id == message.task_id
                )
            )
        )
        .scalars()
        .all()
    )
    for fact in pending:
        if (
            fact.channel == message.channel
            and fact.account == message.account
            and fact.peer == message.peer
            and (fact.message_id is None or fact.message_id == message.message_id)
        ):
            await _append_fact(
                session,
                message,
                {
                    "fact": fact.kind,
                    "fact_key": fact.fact_key,
                    "source": fact.source,
                    "observed_at": fact.observed_at.isoformat(),
                    "reason_code": fact.reason_code,
                },
            )
            await session.delete(fact)


async def apply_read_watermark(session: AsyncSession, item: dict[str, Any]) -> None:
    for field in ("account", "peer", "check_id", "observed_at"):
        if not isinstance(item.get(field), str) or not item[field]:
            raise ValueError("read watermark missing identity")
    if not isinstance(item.get("max_id"), int) or item["max_id"] < 0:
        raise ValueError("read watermark max_id invalid")
    _when(item["observed_at"])
    messages = (
        (
            await session.execute(
                select(NotificationProviderMessage).where(
                    NotificationProviderMessage.channel == "telegram",
                    NotificationProviderMessage.account == item["account"],
                    NotificationProviderMessage.peer == item["peer"],
                )
            )
        )
        .scalars()
        .all()
    )
    for message in messages:
        if (
            "read" in message.supported_receipts
            and message.message_id.isdecimal()
            and int(message.message_id) <= item["max_id"]
        ):
            await _append_fact(
                session,
                message,
                {
                    "fact": "read",
                    "fact_key": f"telegram:read:{message.id}",
                    "source": "telegram:getPeerDialogs",
                    "observed_at": item["observed_at"],
                },
            )
        elif message.next_check_at is not None:
            message.next_check_at = max(
                message.next_check_at, _when(item["observed_at"]) + READ_INTERVAL
            )
            message.check_error = None
            message.check_failures = 0


async def apply_receipt_check_failed(session: AsyncSession, item: dict[str, Any]) -> None:
    for field in ("account", "peer", "observed_at", "reason"):
        if not isinstance(item.get(field), str) or not item[field]:
            raise ValueError("receipt failure missing identity")
    requested_delay = max(120, min(int(item.get("retry_after", 120)), 86400))
    rows = (
        (
            await session.execute(
                select(NotificationProviderMessage).where(
                    NotificationProviderMessage.channel == "telegram",
                    NotificationProviderMessage.account == item["account"],
                    NotificationProviderMessage.peer == item["peer"],
                    NotificationProviderMessage.next_check_at.is_not(None),
                )
            )
        )
        .scalars()
        .all()
    )
    for row in rows:
        row.check_failures = (row.check_failures or 0) + 1
        delay = (
            requested_delay
            if item["reason"] == "FloodWaitError"
            else min(120 * (2 ** min(row.check_failures - 1, 10)), 86400)
        )
        row.next_check_at = _when(item["observed_at"]) + timedelta(seconds=delay)
        row.check_error = item["reason"][:255]
        refreshed_hash = item.get("new_access_hash")
        if isinstance(refreshed_hash, str) and refreshed_hash.lstrip("-").isdecimal():
            row.peer_access_hash = refreshed_hash


async def prune_pending_facts(session: AsyncSession) -> int:
    expired = (
        (
            await session.execute(
                select(NotificationPendingFact).where(
                    NotificationPendingFact.expires_at < utc_now()
                )
            )
        )
        .scalars()
        .all()
    )
    for fact in expired:
        logger.warning(
            "notification pending fact expired: key=%s reason=unmatched_after_30_days",
            fact.fact_key,
        )
        await session.delete(fact)
    return len(expired)
