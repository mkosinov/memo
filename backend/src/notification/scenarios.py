"""GH #482 — scenario-reaction registry + the ``new_record`` handler
(§3.4; per-recipient fan-out — #817).

The registry maps event type codes to handlers; the dispatcher calls
handlers GENERICALLY through this registry — never by import — so a new
event type is one new handler plus one registry line.

Handler contract (§3.4): ``async (event, session, queue) -> None``.

- LIVE reads for the predicates go by identifiers FROM THE SNAPSHOT:
  record by ``event.record_id`` (existence only — records have no
  soft-delete flag), client by ``client.id`` (existence, ``is_active``,
  ``phone``, ``notification_enabled``), the master's staff card and its
  linked user account, the admin cards and their accounts. The snapshot
  stays the ONLY data source for the render — the payload is frozen
  verbatim (rev.5, ADR 014).
- FAN-OUT (#817): ONE domain event ``new_record`` (the registry key and
  the domain code stay ``new_record``) unfolds ATOMICALLY into up to
  three recipient tasks in ONE transaction — the client task always,
  the master task always, the admin tasks only for ``source=site``
  records. Task scenario codes ``new_record_client`` /
  ``new_record_master`` / ``new_record_admin`` are the template lookup
  keys and journal labels; the AUTHORITATIVE recipient is the frozen
  ``recipient_type`` column (+ ``staff_id`` for master/admin) — both
  written in exactly one place, this fan-out.
- Skip predicates of each task are FIXED and cheapest-first (§Матрица):
  client ``notify_off → no_recipient → no_consent → past_event``;
  master/admin ``no_recipient → past_event``. The ``notify_off`` gate
  applies ONLY to ``source=staff`` records — a site booking is the
  client's own action and bypasses the gate (the saved column value
  stays false). ``past_event`` consumes the SNAPSHOT's ``activity.start``
  — the same frozen value the renderer prints, so predicate and text can
  never disagree; a missing start cannot be in the future.
- ATOMICITY (#817): templates of ALL THREE task codes are looked up
  BEFORE any insert; a ``RenderError`` (a code with neither row nor
  default) aborts before ANY row exists → the event attempt ledger owns
  the error exactly as before (3 attempts → parked, no task created).
  All task rows commit in ONE transaction; ``enqueue_task`` runs per
  queued task only AFTER the common commit — an enqueue failure leaves
  the ``queued`` task for the re-enqueue loop (Task 9, §3.8); a
  duplicate delivery is accepted (§4.4).
- IDEMPOTENCY (#817): before each insert the fan-out checks existence by
  ``(event_id, task code, COALESCE(staff_id, ''))`` — mirroring the
  functional partial root index (§4.2). The client branch ADDITIONALLY
  treats legacy ``new_record`` roots as existing: an event already
  handled by the old single-recipient code gets no second client task
  across the rollout boundary.
- ``RenderError`` from :mod:`src.notification.render` PROPAGATES — it is
  not a decision branch. Only the clean branches (deleted record, the
  skip reasons, success) produce rows (or nothing, for the deleted
  record); the attempts ledger of the subscriber (#580
  ``notification_event_attempts``, Task 6) owns render failures.

Rev.5 (#485, ADR 014): on success each task freezes the FIRST priority
channel's values — the render payload (the §4.1 snapshot), the channel's
template (:func:`find_template` — §3.7 lookup) and the address (client →
the live client phone; master/admin → the linked user account's phone).
Text is NOT rendered here: the worker assembles it per channel. The
dispatcher's chain spawner (part 4 Task 5) continues each chain from its
root task.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any, Literal

from sqlalchemy import exists, func, select

from src.core.config import settings
from src.domain_events.models import DomainEvent
from src.models.activity import Activity
from src.models.client import Client
from src.models.enums import NotificationRecipient, RecordSource, UserRole
from src.models.record import Record
from src.models.staff import Staff
from src.models.user import User
from src.notification.channels.registry import parse_channel_priority
from src.notification.models import NotificationTask, NotificationTemplate
from src.notification.queue import build_task_payload
from src.notification.render import RenderError, find_template
from src.notification.routing import channel_order
from src.util.business_time import business_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.notification.queue import NotificationQueue

#: Pilot scenario code — the DOMAIN event and the only registry entry of
#: part 1 (§3.4). The handler fans out into the per-recipient task codes
#: below (#817).
SCENARIO_NEW_RECORD = "new_record"
SCENARIO_MANUAL_SEND = "manual_send"

#: Per-recipient task codes (#817) — template lookup keys and journal
#: labels; the authoritative recipient lives in ``recipient_type``.
SCENARIO_NEW_RECORD_CLIENT = "new_record_client"
SCENARIO_NEW_RECORD_MASTER = "new_record_master"
SCENARIO_NEW_RECORD_ADMIN = "new_record_admin"

#: All three fan-out codes — the template pre-search iterates EXACTLY
#: this tuple (§Сценарная механика: all codes before any insert).
_NEW_RECORD_TASK_CODES = (
    SCENARIO_NEW_RECORD_CLIENT,
    SCENARIO_NEW_RECORD_MASTER,
    SCENARIO_NEW_RECORD_ADMIN,
)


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
    story describes (§3.6). EVERY fan-out task carries it (all three
    roles — the record's client is the journal context, #817).
    """
    client_id = (snapshot.get("client") or {}).get("id")
    if client_id is None:
        return None
    live = await session.get(Client, client_id)
    return client_id if live is not None else None


async def _root_exists(
    session: AsyncSession,
    event_id: str,
    scenario: str,
    staff_id: str | None,
) -> bool:
    """Idempotency guard (#817): does a ROOT task already exist for this
    ``(event, task code, recipient card)``? Mirrors the functional
    partial index ``UNIQUE(event_id, scenario, COALESCE(staff_id, ''))
    WHERE parent_task_id IS NULL AND scenario <> 'manual_send'`` —
    SQLite treats NULLs as distinct, hence the COALESCE both in the
    index and here; ``''`` never collides with a real id."""
    statement = select(NotificationTask.id).where(
        NotificationTask.event_id == event_id,
        NotificationTask.scenario == scenario,
        func.coalesce(NotificationTask.staff_id, "") == (staff_id or ""),
        NotificationTask.parent_task_id.is_(None),
    )
    return (await session.execute(statement)).first() is not None


def _skip_task(
    event: DomainEvent,
    *,
    scenario: str,
    recipient: NotificationRecipient,
    client_id: str | None,
    staff_id: str | None,
    reason: SkipReason,
) -> NotificationTask:
    """Decision «skipped»: a SKIPPED ROOT task row with the reason.
    Nothing is enqueued for it; the row carries the recipient type, the
    record's client (journal context) and the recipient's card when
    known (#817 §Матрица)."""
    return NotificationTask(
        event_id=event.id,
        scenario=scenario,
        client_id=client_id,
        staff_id=staff_id,
        recipient_type=recipient,
        status="skipped",
        skip_reason=reason,
    )


def _queued_task(
    event: DomainEvent,
    *,
    scenario: str,
    recipient: NotificationRecipient,
    client_id: str | None,
    staff_id: str | None,
    address: str,
    payload: dict[str, Any],
) -> NotificationTask:
    """A QUEUED ROOT of the first priority channel: payload/template
    frozen per ADR 014. The template (``template_id``/``template_body``/
    ``template_channel``) is attached by the caller AFTER the common
    pre-insert search of all codes — never looked up per task here."""
    return NotificationTask(
        event_id=event.id,
        scenario=scenario,
        client_id=client_id,
        staff_id=staff_id,
        recipient_type=recipient,
        status="queued",
        channel=_first_priority_channel(),
        address=address,
        payload=payload,
    )


def _is_past(snapshot: dict[str, Any]) -> bool:
    """The ``past_event`` predicate: the SNAPSHOT's ``activity.start`` not
    in the future (§3.4/§817). Interpretation (§3.4 wording:
    «activity.start > business_now()» with activity from the snapshot):
    the time predicate consumes the event's own data — the same frozen
    value the renderer prints (fmt_dt), so predicate and text can never
    disagree. Naive local business time on both sides (§3.2); a missing
    start cannot be in the future (counts as past — #817)."""
    start_raw = (snapshot.get("activity") or {}).get("start")
    if start_raw is None:
        return True
    return datetime.fromisoformat(start_raw) <= business_now()


async def _client_task(
    session: AsyncSession,
    event: DomainEvent,
    record: Record,
    snapshot: dict[str, Any],
    client_id: str | None,
) -> NotificationTask | None:
    """The client task (#817 §Матрица row 1) — every ``new_record`` event.

    FIXED predicate order: ``notify_off`` (ONLY for ``source=staff`` — a
    site booking is the client's own action and bypasses the gate, the
    saved column value stays false) → ``no_recipient`` → ``no_consent``
    → ``past_event``. Success freezes the live client phone (ADR 014).
    """
    # Idempotency: the new-code root OR a legacy ``new_record`` root —
    # an event handled by the old single-recipient code must not get a
    # second client task across the rollout boundary (§Сценарная
    # механика).
    if await _root_exists(session, event.id, SCENARIO_NEW_RECORD_CLIENT, None) or (
        await _root_exists(session, event.id, SCENARIO_NEW_RECORD, None)
    ):
        return None

    if record.source == RecordSource.STAFF and not record.notify:
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_CLIENT,
            recipient=NotificationRecipient.CLIENT, client_id=client_id,
            staff_id=None, reason="notify_off",
        )

    # Live read — client by snapshot id: missing, soft-deleted
    # (is_active=false) or empty-phone (None / strip-empty) means there
    # is nobody to deliver to.
    snapshot_client_id = (snapshot.get("client") or {}).get("id")
    client = await session.get(Client, snapshot_client_id) if snapshot_client_id else None
    if (
        client is None
        or not client.is_active
        or client.phone is None
        or not client.phone.strip()
    ):
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_CLIENT,
            recipient=NotificationRecipient.CLIENT, client_id=client_id,
            staff_id=None, reason="no_recipient",
        )

    # Consent never enters the snapshot: it is read at processing time
    # (§4.1 family).
    if not client.notification_enabled:
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_CLIENT,
            recipient=NotificationRecipient.CLIENT, client_id=client_id,
            staff_id=None, reason="no_consent",
        )

    if _is_past(snapshot):
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_CLIENT,
            recipient=NotificationRecipient.CLIENT, client_id=client_id,
            staff_id=None, reason="past_event",
        )

    return _queued_task(
        event, scenario=SCENARIO_NEW_RECORD_CLIENT,
        recipient=NotificationRecipient.CLIENT, client_id=client_id,
        staff_id=None, address=client.phone, payload=snapshot,
    )


async def _master_staff(session: AsyncSession, record: Record) -> Staff | None:
    """The acting master's card: ``activity.master_id`` → ``staff``
    (``masters.staff_id`` IS the staff id — the 1:0..1 schedule
    extension's PK, GH #266). ``None`` when the activity was deleted
    before processing or the card row is gone — the recipient's card is
    then UNKNOWN and the skip goes out unbound."""
    activity = await session.get(Activity, record.activity_id)
    if activity is None:
        return None
    return await session.get(Staff, activity.master_id)


async def _master_task(
    session: AsyncSession,
    event: DomainEvent,
    record: Record,
    snapshot: dict[str, Any],
    client_id: str | None,
) -> NotificationTask | None:
    """The master's task (#817 §Матрица row 2) — every ``new_record``
    event, resolved via the activity. No consent and no record flag for
    the master; FIXED order ``no_recipient → past_event``. Address: the
    linked user account's phone (``staff.user_id`` → ``users.phone``)."""
    staff = await _master_staff(session, record)
    staff_id = staff.id if staff is not None else None

    # Idempotency by the resolved card (a card-less skip dedupes under
    # the empty COALESCE key).
    if await _root_exists(session, event.id, SCENARIO_NEW_RECORD_MASTER, staff_id):
        return None

    # Inactive card (person archive), missing card/activity or no linked
    # account → nobody to deliver to; the known card stays bound to the
    # skip row.
    if staff is None or not staff.is_active:
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_MASTER,
            recipient=NotificationRecipient.MASTER, client_id=client_id,
            staff_id=staff_id, reason="no_recipient",
        )
    user = await session.get(User, staff.user_id) if staff.user_id else None
    if user is None or user.phone is None or not user.phone.strip():
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_MASTER,
            recipient=NotificationRecipient.MASTER, client_id=client_id,
            staff_id=staff_id, reason="no_recipient",
        )

    if _is_past(snapshot):
        return _skip_task(
            event, scenario=SCENARIO_NEW_RECORD_MASTER,
            recipient=NotificationRecipient.MASTER, client_id=client_id,
            staff_id=staff_id, reason="past_event",
        )

    return _queued_task(
        event, scenario=SCENARIO_NEW_RECORD_MASTER,
        recipient=NotificationRecipient.MASTER, client_id=client_id,
        staff_id=staff_id, address=user.phone, payload=snapshot,
    )


async def _admin_tasks(
    session: AsyncSession,
    event: DomainEvent,
    record: Record,
    snapshot: dict[str, Any],
    client_id: str | None,
) -> list[NotificationTask]:
    """The administrators' tasks (#817 §Матрица row 3) — ONLY for
    ``source=site`` records: for ``source=staff`` the matrix has no admin
    recipients at all (no tasks — NOT a skip). One task per ACTIVE staff
    card whose linked user has ``role='admin'``: with a phone — queued
    (address = the account's phone); without — a ``no_recipient`` skip
    bound to that card. No such cards at all — ONE unbound
    ``no_recipient`` skip."""
    if record.source != RecordSource.SITE:
        return []

    cards = (
        await session.execute(
            select(Staff, User)
            .join(User, User.id == Staff.user_id)
            .where(Staff.is_active.is_(True), User.role == UserRole.ADMIN.value)
            .order_by(Staff.created_at, Staff.id)
        )
    ).all()

    if not cards:
        if await _root_exists(session, event.id, SCENARIO_NEW_RECORD_ADMIN, None):
            return []
        return [
            _skip_task(
                event, scenario=SCENARIO_NEW_RECORD_ADMIN,
                recipient=NotificationRecipient.ADMIN, client_id=client_id,
                staff_id=None, reason="no_recipient",
            )
        ]

    tasks: list[NotificationTask] = []
    for staff, user in cards:
        # Per-card idempotency — the functional index's COALESCE key.
        if await _root_exists(session, event.id, SCENARIO_NEW_RECORD_ADMIN, staff.id):
            continue
        if user.phone is None or not user.phone.strip():
            tasks.append(
                _skip_task(
                    event, scenario=SCENARIO_NEW_RECORD_ADMIN,
                    recipient=NotificationRecipient.ADMIN, client_id=client_id,
                    staff_id=staff.id, reason="no_recipient",
                )
            )
        elif _is_past(snapshot):
            tasks.append(
                _skip_task(
                    event, scenario=SCENARIO_NEW_RECORD_ADMIN,
                    recipient=NotificationRecipient.ADMIN, client_id=client_id,
                    staff_id=staff.id, reason="past_event",
                )
            )
        else:
            tasks.append(
                _queued_task(
                    event, scenario=SCENARIO_NEW_RECORD_ADMIN,
                    recipient=NotificationRecipient.ADMIN, client_id=client_id,
                    staff_id=staff.id, address=user.phone, payload=snapshot,
                )
            )
    return tasks


async def handle_new_record(
    event: DomainEvent,
    session: AsyncSession,
    queue: NotificationQueue,
) -> None:
    """``new_record`` scenario — the §3.4 decision flowchart unfolded into
    the #817 per-recipient fan-out.

    Owns its commit boundaries: templates of ALL THREE codes searched
    BEFORE any insert (a ``RenderError`` aborts before ANY row exists);
    every task row of the fan-out in ONE transaction; ``enqueue_task``
    per queued task AFTER the common commit.
    """
    snapshot: dict[str, Any] = event.snapshot

    # Live read #1 — record by event.record_id (existence only). A record
    # deleted before processing closes the event WITHOUT a task: there is
    # nothing to notify about (§3.4). Nothing is persisted — the closure
    # is the absence of a task; re-issuing such an event is naturally
    # idempotent.
    record_id = (snapshot.get("event") or {}).get("record_id")
    record = await session.get(Record, record_id) if record_id else None
    if record is None:
        return

    client_id = await _client_id_for_task(session, snapshot)

    # The fan-out decisions — pure reads, NO inserts yet (§Сценарная
    # механика). Each branch runs its own fixed predicate order and its
    # own idempotency guard.
    pending: list[NotificationTask] = []
    for task in (
        await _client_task(session, event, record, snapshot, client_id),
        await _master_task(session, event, record, snapshot, client_id),
        *(await _admin_tasks(session, event, record, snapshot, client_id)),
    ):
        if task is not None:
            pending.append(task)

    if not pending:
        return  # fully re-issued event (or nothing applicable) — a no-op

    # Atomicity (§Сценарная механика): templates of ALL THREE codes are
    # looked up BEFORE any insert. A code with neither row nor default →
    # ``RenderError`` here — nothing was inserted, the transaction owns
    # no partial fan-out, the attempts ledger parks the event (3
    # attempts) exactly as before. The scoped defaults of the seeds make
    # this near-dead in real databases (the global-default tier of
    # :func:`find_template` backstops the rest).
    channel_name = _first_priority_channel()
    templates: dict[tuple[str, str], NotificationTemplate] = {}
    for code in _NEW_RECORD_TASK_CODES:
        template = await find_template(session, code, channel_name)
        if template is None:
            raise RenderError(
                f"no notification template for event_type={code!r}"
                f" channel={channel_name!r} and no default (spec §3.7)"
            )
        templates[code, channel_name] = template

    # Freeze each queued task's template, then commit the WHOLE fan-out
    # in one transaction (§4.4 idempotency backstop: the functional root
    # index).
    for task in pending:
        if task.status == "queued":
            task.channel_order = await channel_order(
                task.address or "",
                is_client=task.recipient_type == NotificationRecipient.CLIENT,
                prefer_max=snapshot.get("notification_channel") == "max",
            )
            task.channel = task.channel_order[0]
            key = (task.scenario, task.channel)
            template = templates.get(key)
            if template is None:
                template = await find_template(session, *key)
                if template is None:
                    raise RenderError(f"no notification template for {key!r}")
                templates[key] = template
            task.template_id = template.id
            task.template_body = template.body
            task.template_channel = template.channel
    session.add_all(pending)
    await session.commit()

    # Enqueue AFTER the commit (§3.4): an enqueue failure leaves the
    # queued task without a queue message — the re-enqueue loop (Task 9)
    # picks it up; duplicates are accepted (§4.4). Payload §4.2 rev.5 —
    # the frozen task values verbatim, never re-resolved. Per task, in
    # the fan-out order (client → master → admins).
    for task in pending:
        if task.status == "queued":
            queue.enqueue_task(build_task_payload(task, _utc_now_iso_z()))


SCENARIOS[SCENARIO_NEW_RECORD] = handle_new_record


async def _new_queued_task(
    session: AsyncSession,
    event: DomainEvent,
    *,
    source: NotificationTask,
    snapshot: dict[str, Any],
) -> NotificationTask | None:
    """Freeze first-channel values for the manual resend root — the
    per-recipient spelling (#817; was the client-only legacy form).

    The root INHERITS the source delivery's recipient verbatim —
    ``recipient_type`` / ``client_id`` / ``staff_id`` — and re-resolves
    the address LIVE at resend time (ADR 014 freezes automatic tasks;
    the administrator's manual action re-reads):

    - client → the CURRENT live client phone (missing / soft-deleted /
      empty phone → nobody to deliver to);
    - master / admin → the phone of the account CURRENTLY linked to the
      source's staff card — the card's current binding, so a re-linked
      card resends to the new holder, par with the client behavior (no
      extra ownership re-check). The card row gone / account unlinked /
      empty phone → nobody.

    A disappeared recipient raises ``NOTIFICATION_RESEND_NO_RECIPIENT``
    (#486) — no task row. The TEMPLATE is searched by the SOURCE's
    scenario code (a legacy ``new_record`` delivery resends by the old
    code); ``None`` (no row on any of the 4 tiers) returns None — the
    caller raises ``NOTIFICATION_TEMPLATE_MISSING``. The root's own
    scenario stays ``manual_send`` — outside the functional root index,
    repeated resends of the same source are allowed.
    """
    recipient = NotificationRecipient(source.recipient_type)
    staff_id: str | None = None
    if recipient is NotificationRecipient.CLIENT:
        client = (
            await session.get(Client, source.client_id) if source.client_id else None
        )
        if (
            client is None
            or not client.is_active
            or client.phone is None
            or not client.phone.strip()
        ):
            raise ManualResendError("NOTIFICATION_RESEND_NO_RECIPIENT")
        client_id: str | None = client.id
        address = client.phone
    else:  # master / admin — the CURRENT account binding of the card
        staff = await session.get(Staff, source.staff_id) if source.staff_id else None
        if staff is None:
            raise ManualResendError("NOTIFICATION_RESEND_NO_RECIPIENT")
        user = await session.get(User, staff.user_id) if staff.user_id else None
        if user is None or user.phone is None or not user.phone.strip():
            raise ManualResendError("NOTIFICATION_RESEND_NO_RECIPIENT")
        client_id = source.client_id
        staff_id = source.staff_id
        address = user.phone

    priority = await channel_order(
        address,
        is_client=recipient == NotificationRecipient.CLIENT,
        prefer_max=event.snapshot.get("notification_channel") == "max",
    )
    channel_name = priority[0]
    template = await find_template(session, source.scenario, channel_name)
    if template is None:
        return None
    task = NotificationTask(
        event_id=event.id,
        scenario=SCENARIO_MANUAL_SEND,
        client_id=client_id,
        staff_id=staff_id,
        recipient_type=recipient,
        status="queued",
        channel=channel_name,
        channel_order=priority,
        address=address,
        payload=snapshot,
        template_id=template.id,
        template_body=template.body,
        template_channel=template.channel,
    )
    session.add(task)
    return task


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

    snapshot = await build_new_record_snapshot(session, record)
    # Per-recipient (#817): the root inherits the source's recipient and
    # re-resolves the address LIVE by its type — a disappeared recipient
    # raises NOTIFICATION_RESEND_NO_RECIPIENT inside.
    task = await _new_queued_task(session, event, source=source, snapshot=snapshot)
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
