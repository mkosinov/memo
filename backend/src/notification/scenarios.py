"""GH #482 — scenario-reaction registry + the ``new_record`` handler (§3.4).

The registry maps event type codes to handlers; the pilot has exactly one
entry (``new_record``). The Task 9 dispatcher calls handlers GENERICALLY
through this registry — never by import — so a new event type is one new
handler plus one registry line.

Handler contract (§3.4): ``async (event, session, queue) -> None``.

- LIVE reads for the predicate go by identifiers FROM THE SNAPSHOT:
  record by ``event.record_id`` (existence only — records have no
  soft-delete flag), client by ``client.id`` (existence, ``is_active``,
  ``phone``, ``notification_enabled``). The snapshot stays the ONLY data source
  for the render — the payload is frozen verbatim (rev.5, ADR 014).
- Predicate order is FIXED and cheapest-first (§3.4): ``notify_off`` →
  ``no_recipient`` → ``no_consent`` → ``past_event``. On multiple
  failures the FIRST branch wins.
- Decision is materialized as a ``notification_tasks`` row — the root of the
  chain, whose existence IS the deduplication key after the #580
  switchover (partial unique index ``uq_notification_tasks_event_scenario_root``
  on roots, §4.2; the event's ``processed_at`` mark is gone with the
  column). Enqueue happens AFTER the commit: an enqueue failure leaves
  the ``queued`` task for the re-enqueue loop (Task 9, §3.8); a
  duplicate delivery is accepted (§4.4).
- ``RenderError`` from :mod:`src.notification.render` PROPAGATES — it is not
  a decision branch. Only the five clean branches (deleted record, four
  skips/success) produce a task (or nothing, for the deleted record);
  the attempts ledger of the subscriber (#580 ``notification_event_attempts``,
  Task 6) owns render failures.

Rev.5 (#485, ADR 014): on success the handler creates the task of the
FIRST priority channel — freezing the render payload (the §4.1
snapshot), the channel's template (:func:`find_template` — §3.7 lookup)
and the address (the live client phone). Text is NOT rendered here: the
worker assembles it per channel. The dispatcher's chain spawner (part 4
Task 5) continues the chain from this root task.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import exists, select

from src.core.config import settings
from src.domain_events.models import DomainEvent
from src.models.client import Client
from src.models.record import Record
from src.notification.channels.registry import parse_channel_priority
from src.notification.models import NotificationTask
from src.notification.queue import build_task_payload
from src.notification.render import RenderError, find_template
from src.util.business_time import business_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.notification.queue import NotificationQueue

#: Pilot scenario code — the only registry entry of part 1 (§3.4).
SCENARIO_NEW_RECORD = "new_record"
SCENARIO_MANUAL_SEND = "manual_send"


class ManualResendError(Exception):
    """A stable domain error for the administrator's manual send API."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)

SkipReason = Literal["notify_off", "no_recipient", "no_consent", "past_event"]

#: Registry: event type code → handler. The dispatcher (Task 9) resolves
#: handlers here and calls them generically.
ScenarioHandler = Callable[[DomainEvent, "AsyncSession", "NotificationQueue"], Awaitable[None]]
SCENARIOS: dict[str, ScenarioHandler] = {}


def _utc_now_iso_z() -> str:
    """UTC now → ISO 8601 with the ``Z`` suffix (payload ``created_at``,
    §4.2 — the same serialization the §4.1 snapshot uses)."""
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def _first_priority_channel() -> str:
    """The channel of the FIRST task (rev.5): head of
    ``NOTIFICATION_CHANNEL_PRIORITY``. The dispatcher start already validates
    the setting loudly; here the canonical parser raises the same
    ``ValueError`` on a corrupt setting — a scenario error for the
    attempts policy, never a silent fallback."""
    return parse_channel_priority(settings.NOTIFICATION_CHANNEL_PRIORITY)[0]


async def _client_id_for_task(
    session: AsyncSession, snapshot: dict[str, Any]
) -> str | None:
    """Task ``client_id`` — the snapshot client id IFF the live row exists.

    The column is an FK to ``clients`` (ondelete SET NULL): it must never
    dangle, so a client deleted between event and processing yields NULL
    — the task history then survives exactly as the spec's hard-delete
    story describes (§3.6).
    """
    client_id = (snapshot.get("client") or {}).get("id")
    if client_id is None:
        return None
    live = await session.get(Client, client_id)
    return client_id if live is not None else None


async def _skip(
    event: DomainEvent,
    session: AsyncSession,
    reason: SkipReason,
) -> None:
    """Decision «skipped»: a SKIPPED ROOT task row with the reason, ONE
    transaction, nothing enqueued (§3.4). The root row is the
    deduplication key after #580 (roots carry the partial unique index);
    the deleted ``processed_at`` mark used to close the event here."""
    session.add(
        NotificationTask(
            event_id=event.id,
            scenario=SCENARIO_NEW_RECORD,
            client_id=await _client_id_for_task(session, event.snapshot),
            status="skipped",
            skip_reason=reason,
        )
    )
    await session.commit()


async def _new_queued_task(
    session: AsyncSession,
    event: DomainEvent,
    *,
    scenario: str,
    client: Client,
    snapshot: dict[str, Any],
) -> NotificationTask | None:
    """Freeze first-channel values for either automatic or manual roots."""
    channel_name = _first_priority_channel()
    template = await find_template(session, SCENARIO_NEW_RECORD, channel_name)
    if template is None:
        return None
    task = NotificationTask(
        event_id=event.id,
        scenario=scenario,
        client_id=client.id,
        status="queued",
        channel=channel_name,
        address=client.phone,
        payload=snapshot,
        template_id=template.id,
        template_body=template.body,
        template_channel=template.channel,
    )
    session.add(task)
    return task


async def handle_new_record(
    event: DomainEvent,
    session: AsyncSession,
    queue: NotificationQueue,
) -> None:
    """``new_record`` scenario — the §3.4 decision flowchart, verbatim.

    Owns its commit boundaries: the task row in one transaction,
    ``enqueue_task`` after the commit.
    """
    snapshot: dict[str, Any] = event.snapshot

    # Idempotency (§4.4): (event, scenario) is unique — enforced by the
    # partial root index since #580 (§4.2). An already-existing task
    # makes reprocessing a no-op; the guard covers both a fresh fetch
    # and a stale in-memory event object (the old ``processed_at``
    # check is gone with the column).
    existing = await session.execute(
        select(NotificationTask.id).where(
            NotificationTask.event_id == event.id,
            NotificationTask.scenario == SCENARIO_NEW_RECORD,
        )
    )
    if existing.first() is not None:
        return

    # Live read #1 — record by event.record_id (existence only). A record
    # deleted before processing closes the event WITHOUT a task: there is
    # nothing to notify about (§3.4). Nothing is persisted — after #580
    # the closure is the absence of a task; re-issuing such an event is
    # naturally idempotent.
    record_id = (snapshot.get("event") or {}).get("record_id")
    record = await session.get(Record, record_id) if record_id else None
    if record is None:
        return

    # 1) notify_off — the record's own flag, LIVE (cheapest first; only
    # an authenticated actor could set it true, §3.3).
    if not record.notify:
        await _skip(event, session, "notify_off")
        return

    # Live read #2 — client by client.id: missing, soft-deleted
    # (is_active=false) or empty-phone (None / strip-empty) means there
    # is nobody to deliver to.
    client_id = (snapshot.get("client") or {}).get("id")
    client = await session.get(Client, client_id) if client_id else None
    if (
        client is None
        or not client.is_active
        or client.phone is None
        or not client.phone.strip()
    ):
        await _skip(event, session, "no_recipient")
        return

    # Live read #3 — consent never enters the snapshot: it is read at
    # processing time (§4.1 family).
    if not client.notification_enabled:
        await _skip(event, session, "no_consent")
        return

    # 4) past_event — the SNAPSHOT's activity.start. Interpretation (§3.4
    # wording: «activity.start > business_now()» with activity from the
    # snapshot): live reads are record existence, client and consent
    # ONLY; the time predicate consumes the event's own data — the same
    # frozen value the renderer prints (fmt_dt), so predicate and text
    # can never disagree. Naive local business time on both sides
    # (§3.2); a missing start cannot be in the future.
    start_raw = (snapshot.get("activity") or {}).get("start")
    if start_raw is None or datetime.fromisoformat(start_raw) <= business_now():
        await _skip(event, session, "past_event")
        return

    # Success (rev.5, ADR 014): create the task of the FIRST priority
    # channel — freeze the render payload (the snapshot verbatim), the
    # channel's template (§3.7 lookup: (event_type, channel) →
    # (event_type, NULL) → default) and the address (the live phone the
    # predicate just validated — never re-resolved). ``root_task_id``
    # defaults to the row's own id (chain root). RenderError (no
    # template) PROPAGATES — the subscriber's attempts ledger owns it
    # (#580 Task 6); the task row in ONE transaction (§4.4 idempotency).
    task = await _new_queued_task(
        session, event, scenario=SCENARIO_NEW_RECORD, client=client, snapshot=snapshot
    )
    if task is None:
        raise RenderError(
            f"no notification template for event_type={SCENARIO_NEW_RECORD!r}"
            f" channel={_first_priority_channel()!r} and no default (spec §3.7)"
        )
    await session.commit()

    # Enqueue AFTER the commit (§3.4): an enqueue failure leaves the
    # queued task without a queue message — the re-enqueue loop (Task 9)
    # picks it up; duplicates are accepted (§4.4). Payload §4.2 rev.5 —
    # the frozen task values verbatim, never re-resolved.
    queue.enqueue_task(build_task_payload(task, _utc_now_iso_z()))


SCENARIOS[SCENARIO_NEW_RECORD] = handle_new_record


async def resend_notification(
    session: AsyncSession,
    queue: NotificationQueue,
    source_delivery_id: str,
) -> NotificationTask:
    """Commit a fresh manual root and its audit row, then publish it.

    A Redis failure leaves the committed queued task for the ordinary
    re-enqueue pass. The API's 201 therefore describes durable creation.
    """
    task = await _create_manual_root(session, source_delivery_id)
    try:
        queue.enqueue_task(build_task_payload(task, _utc_now_iso_z()))
    except Exception:
        # Queue transport is recoverable: the dispatcher re-enqueues the
        # committed row. Never start a second transaction/root here.
        import logging

        logging.getLogger("memo.notification.scenarios").exception(
            "manual notification enqueue failed for task %s", task.id
        )
    return task


from src.services.decorators import transactional  # noqa: E402 — after registry setup


@transactional
async def _create_manual_root(
    session: AsyncSession,
    source_delivery_id: str,
) -> NotificationTask:
    from src.events.audit import mark_audit
    from src.usecases.record_snapshots import build_new_record_snapshot

    source = await session.get(NotificationTask, source_delivery_id)
    if source is None or source.parent_task_id is not None:
        raise ManualResendError("NOTIFICATION_DELIVERY_NOT_FOUND")
    if source.status == "skipped" or (
        await session.scalar(
            select(
                exists().where(
                    NotificationTask.root_task_id == source.id,
                    NotificationTask.status.in_(("queued", "sending", "submitted")),
                )
            )
        )
    ):
        raise ManualResendError("NOTIFICATION_RESEND_STATE_INVALID")

    event = await session.get(DomainEvent, source.event_id)
    if event is None:
        raise ManualResendError("NOTIFICATION_RECORD_MISSING")
    record_id = (event.snapshot.get("event") or {}).get("record_id")
    record = await session.get(Record, record_id) if record_id else None
    if record is None:
        raise ManualResendError("NOTIFICATION_RECORD_MISSING")
    client = await session.get(Client, record.client_id) if record.client_id else None
    if (
        client is None
        or not client.is_active
        or client.phone is None
        or not client.phone.strip()
    ):
        raise ManualResendError("NOTIFICATION_RESEND_NO_RECIPIENT")

    snapshot = await build_new_record_snapshot(session, record)
    task = await _new_queued_task(
        session, event, scenario=SCENARIO_MANUAL_SEND, client=client, snapshot=snapshot
    )
    if task is None:
        raise ManualResendError("NOTIFICATION_TEMPLATE_MISSING")
    await session.flush()  # assign the root id before marking the audit row
    mark_audit(
        entity="notification_tasks",
        action="create",
        entity_id=task.id,
        changes={"source_delivery_id": source.id, "new_delivery_id": task.id},
    )
    return task
