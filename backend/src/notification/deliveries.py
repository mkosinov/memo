"""Set-based administrator delivery journal reading (#486)."""

from __future__ import annotations

from collections import defaultdict
from typing import TYPE_CHECKING, Any

from sqlalchemy import case, exists, func, or_, select

from src.domain.dates import day_range
from src.domain_events.models import DomainEvent
from src.models.client import Client
from src.models.staff import Staff
from src.notification.models import (
    NotificationProviderFact,
    NotificationProviderMessage,
    NotificationTask,
    NotificationTaskAttempt,
)
from src.notification.projection import project_loaded_chain

if TYPE_CHECKING:
    from datetime import date

    from sqlalchemy.ext.asyncio import AsyncSession

ACTIVE = ("queued", "sending", "submitted")


def state_expression() -> Any:
    """SQL mirror of the view state precedence, used before pagination."""
    child = NotificationTask.__table__.alias("active_chain_task")
    active = exists(
        select(1).select_from(child).where(
            child.c.root_task_id == NotificationTask.id,
            child.c.status.in_(ACTIVE),
        )
    )
    return case(
        (NotificationTask.status == "skipped", "skipped"),
        (or_(NotificationTask.status.in_(ACTIVE), active), "in_flight"),
        (NotificationTask.send_outcome == "sent", "sent"),
        (NotificationTask.send_outcome == "not_sent", "not_sent"),
        else_="unknown",
    )


def state_for_chain(root: NotificationTask, tasks: list[NotificationTask]) -> str:
    if root.status == "skipped":
        return "skipped"
    if any(task.status in ACTIVE for task in tasks):
        return "in_flight"
    return root.send_outcome if root.send_outcome in {"sent", "not_sent", "unknown"} else "unknown"


def _recipient(recipient_type: str, client: Client | None, staff: Staff | None) -> dict[str, str]:
    """Journal recipient projection (#817): WHO this delivery is for.

    ``type`` is the raw ``recipient_type`` value; ``name`` is the client's
    name on client rows and the staff card's «Фамилия Имя» composite on
    master/admin rows — the SAME display composition the new_record
    snapshot builder uses (``build_new_record_snapshot``). A task without
    its card (skip tasks, or the card hard-deleted — FK SET NULL) carries
    an empty name.
    """
    if recipient_type == "client":
        name = (client.name or "") if client else ""
    else:
        name = f"{staff.last_name} {staff.first_name}" if staff else ""
    return {"type": recipient_type, "name": name}


async def _build_items(
    session: AsyncSession,
    rows: list[tuple[NotificationTask, DomainEvent, Client | None, Staff | None]],
    *,
    detail: bool,
) -> list[dict[str, Any]]:
    if not rows:
        return []
    roots = [root for root, _, _, _ in rows]
    root_ids = [root.id for root in roots]
    tasks = list((await session.scalars(
        select(NotificationTask).where(NotificationTask.root_task_id.in_(root_ids))
        .order_by(NotificationTask.created_at, NotificationTask.id)
    )).all())
    by_root: dict[str, list[NotificationTask]] = defaultdict(list)
    for task in tasks:
        if task.root_task_id is not None:
            by_root[task.root_task_id].append(task)
    # Historical roots always have their own root id after ADR 014, but
    # tolerate an older row whose root pointer was left NULL.
    for root in roots:
        if not any(task.id == root.id for task in by_root[root.id]):
            by_root[root.id].insert(0, root)
            tasks.append(root)
    task_ids = [task.id for task in tasks]
    attempts = (await session.scalars(
        select(NotificationTaskAttempt).where(NotificationTaskAttempt.task_id.in_(task_ids))
        .order_by(NotificationTaskAttempt.occurred_at, NotificationTaskAttempt.id)
    )).all()
    messages = (await session.scalars(
        select(NotificationProviderMessage).where(NotificationProviderMessage.task_id.in_(task_ids))
        .order_by(NotificationProviderMessage.sent_at, NotificationProviderMessage.id)
    )).all()
    message_ids = [message.id for message in messages]
    facts = (await session.scalars(
        select(NotificationProviderFact).where(NotificationProviderFact.message_id.in_(message_ids))
        .order_by(NotificationProviderFact.observed_at.desc(), NotificationProviderFact.id.desc())
    )).all() if message_ids else []
    attempts_by_task: dict[str, list[NotificationTaskAttempt]] = defaultdict(list)
    messages_by_task: dict[str, list[NotificationProviderMessage]] = defaultdict(list)
    facts_by_message: dict[str, list[NotificationProviderFact]] = defaultdict(list)
    for attempt in attempts:
        attempts_by_task[attempt.task_id].append(attempt)
    for message in messages:
        messages_by_task[message.task_id].append(message)
    for fact in facts:
        facts_by_message[fact.message_id].append(fact)

    result: list[dict[str, Any]] = []
    for root, event, client, staff in rows:
        chain = by_root[root.id]
        chain_attempts = sorted(
            (attempt for task in chain for attempt in attempts_by_task[task.id]),
            key=lambda attempt: (attempt.occurred_at, attempt.id),
        )
        chain_messages = sorted(
            (message for task in chain for message in messages_by_task[task.id]),
            key=lambda message: (message.sent_at, message.id),
        )
        projected = project_loaded_chain(root, chain_attempts, chain_messages, facts_by_message)
        last_error = next((attempt.error for attempt in reversed(chain_attempts) if attempt.error), None)
        item: dict[str, Any] = {
            "id": root.id,
            "created_at": root.created_at,
            "event": {"type": event.type, "occurred_at": event.occurred_at},
            "client": {"id": client.id, "name": client.name, "phone": client.phone} if client else None,
            "recipient": _recipient(root.recipient_type, client, staff),
            "address": root.address,
            "channels": list(dict.fromkeys(task.channel for task in chain if task.channel)),
            "state": state_for_chain(root, chain),
            "skip_reason": root.skip_reason,
            "last_error": last_error,
            "recipient_status": projected.recipient_status,
            "recipient_status_supported": projected.recipient_status_supported,
            "status_observed_at": projected.status_observed_at,
            "status_source": projected.status_source,
            "is_legacy": projected.is_legacy,
        }
        if detail:
            item["text"] = projected.text or ("Текст не формировался" if root.status == "skipped" else None)
            item["chain"] = [
                {
                    "id": task.id,
                    "channel": task.channel,
                    "status": task.status,
                    "created_at": task.created_at,
                    "last_error": next(
                        (a.error for a in reversed(attempts_by_task[task.id]) if a.error), None
                    ),
                    "attempts": [
                        {"channel": a.channel, "stage": a.stage, "outcome": a.outcome,
                         "error": a.error, "text": a.sent_text, "occurred_at": a.occurred_at}
                        for a in attempts_by_task[task.id]
                    ],
                }
                for task in chain
            ]
            item["messages"] = [
                {"channel": message.channel, "source": message.source,
                 "sent_at": message.sent_at, "recipient_status": message.recipient_status,
                 "recipient_status_supported": message.recipient_status_supported,
                 "supported_receipts": list(message.supported_receipts),
                 "status_observed_at": message.status_observed_at,
                 "status_source": message.status_source}
                for message in projected.messages
            ]
        result.append(item)
    return result


async def list_deliveries(
    session: AsyncSession, *, page: int, per_page: int,
    ids: list[str] | None = None, state: str | None = None,
    event_type: str | None = None, date_from: date | None = None,
    date_to: date | None = None,
) -> tuple[list[dict[str, Any]], int]:
    from_dt, to_dt = day_range(date_from, date_to)
    conditions: list[Any] = [NotificationTask.parent_task_id.is_(None)]
    if ids is not None:
        conditions.append(NotificationTask.id.in_(ids))
    if state is not None:
        conditions.append(state_expression() == state)
    if event_type is not None:
        conditions.append(DomainEvent.type == event_type)
    if from_dt is not None:
        conditions.append(NotificationTask.created_at >= from_dt)
    if to_dt is not None:
        conditions.append(NotificationTask.created_at <= to_dt)
    total = await session.scalar(
        select(func.count()).select_from(NotificationTask)
        .join(DomainEvent, DomainEvent.id == NotificationTask.event_id).where(*conditions)
    ) or 0
    rows = (await session.execute(
        select(NotificationTask, DomainEvent, Client, Staff)
        .join(DomainEvent, DomainEvent.id == NotificationTask.event_id)
        .outerjoin(Client, Client.id == NotificationTask.client_id)
        .outerjoin(Staff, Staff.id == NotificationTask.staff_id)
        .where(*conditions)
        .order_by(NotificationTask.created_at.desc(), NotificationTask.id.desc())
        .limit(per_page).offset((page - 1) * per_page)
    )).all()
    return await _build_items(session, [tuple(row) for row in rows], detail=False), total


async def get_delivery(session: AsyncSession, root_id: str) -> dict[str, Any] | None:
    row = (await session.execute(
        select(NotificationTask, DomainEvent, Client, Staff)
        .join(DomainEvent, DomainEvent.id == NotificationTask.event_id)
        .outerjoin(Client, Client.id == NotificationTask.client_id)
        .outerjoin(Staff, Staff.id == NotificationTask.staff_id)
        .where(NotificationTask.id == root_id, NotificationTask.parent_task_id.is_(None))
    )).first()
    if row is None:
        return None
    return (await _build_items(session, [tuple(row)], detail=True))[0]
