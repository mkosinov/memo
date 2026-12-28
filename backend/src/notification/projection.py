"""Internal administrator-facing notification projection for future #486 API."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING

from sqlalchemy import select

from src.notification.models import (
    NotificationProviderFact,
    NotificationProviderMessage,
    NotificationTask,
    NotificationTaskAttempt,
)

if TYPE_CHECKING:
    from collections.abc import Sequence
    from datetime import datetime

    from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class AttemptView:
    channel: str
    stage: str
    outcome: str | None
    error: str | None
    text: str | None
    occurred_at: datetime


@dataclass(frozen=True)
class MessageView:
    channel: str
    source: str
    sent_at: datetime
    recipient_status: str | None
    recipient_status_supported: bool
    supported_receipts: tuple[str, ...]
    status_observed_at: datetime | None
    status_source: str | None


@dataclass(frozen=True)
class NotificationView:
    send_outcome: str | None
    recipient_status: str | None
    recipient_status_supported: bool
    status_observed_at: datetime | None
    status_source: str | None
    is_legacy: bool
    text: str | None
    attempts: tuple[AttemptView, ...]
    messages: tuple[MessageView, ...]


def project_loaded_chain(
    root: NotificationTask,
    attempts: Sequence[NotificationTaskAttempt],
    messages: Sequence[NotificationProviderMessage],
    facts_by_message: dict[str, list[NotificationProviderFact]],
) -> NotificationView:
    """Pure receipt/text projection shared by one-row and batched readers."""
    message_views: list[MessageView] = []
    for message in messages:
        negative = next(
            (fact for fact in facts_by_message.get(message.id, ()) if fact.kind == "delivery_failed"),
            None,
        )
        status = message.recipient_status or ("delivery_failed" if negative else None)
        message_views.append(MessageView(
            channel=message.channel,
            source={"telegram": "Telegram", "max": "MAX"}.get(message.channel, message.channel),
            sent_at=message.sent_at,
            recipient_status=status,
            recipient_status_supported=bool(message.supported_receipts),
            supported_receipts=tuple(message.supported_receipts),
            status_observed_at=(message.status_observed_at if message.recipient_status else negative.observed_at if negative else None),
            status_source=(message.status_source if message.recipient_status else negative.source if negative else None),
        ))
    rank = {"delivery_failed": 0, None: 1, "delivered": 2, "read": 3}
    best = max(message_views, key=lambda message: rank[message.recipient_status], default=None)
    return NotificationView(
        send_outcome=root.send_outcome,
        recipient_status=best.recipient_status if best else None,
        recipient_status_supported=any(message.recipient_status_supported for message in message_views),
        status_observed_at=best.status_observed_at if best else None,
        status_source=best.status_source if best else None,
        is_legacy=root.is_legacy,
        text=next((attempt.sent_text for attempt in attempts if attempt.sent_text), None),
        attempts=tuple(AttemptView(
            channel=attempt.channel,
            stage=attempt.stage,
            outcome=attempt.outcome,
            error=attempt.error,
            text=attempt.sent_text,
            occurred_at=attempt.occurred_at,
        ) for attempt in attempts),
        messages=tuple(message_views),
    )


async def notification_projection(session: AsyncSession, root_task_id: str) -> NotificationView:
    root = await session.get(NotificationTask, root_task_id)
    if root is None:
        raise ValueError("notification root does not exist")
    tasks = (
        (
            await session.execute(
                select(NotificationTask)
                .where(NotificationTask.root_task_id == root_task_id)
                .order_by(NotificationTask.created_at)
            )
        )
        .scalars()
        .all()
    )
    task_ids = [task.id for task in tasks]
    attempts = (
        (
            await session.execute(
                select(NotificationTaskAttempt)
                .where(NotificationTaskAttempt.task_id.in_(task_ids))
                .order_by(NotificationTaskAttempt.occurred_at)
            )
        )
        .scalars()
        .all()
    )
    messages = (
        (
            await session.execute(
                select(NotificationProviderMessage)
                .where(NotificationProviderMessage.task_id.in_(task_ids))
                .order_by(NotificationProviderMessage.sent_at)
            )
        )
        .scalars()
        .all()
    )
    message_ids = [message.id for message in messages]
    facts = (await session.execute(
        select(NotificationProviderFact)
        .where(NotificationProviderFact.message_id.in_(message_ids))
        .order_by(NotificationProviderFact.observed_at.desc(), NotificationProviderFact.id.desc())
    )).scalars().all() if message_ids else []
    from collections import defaultdict
    facts_by_message: dict[str, list[NotificationProviderFact]] = defaultdict(list)
    for fact in facts:
        facts_by_message[fact.message_id].append(fact)
    return project_loaded_chain(root, attempts, messages, facts_by_message)
