"""GH #482 Task 8 (spec §3.4; family #476 §4.2/§4.4) — ``new_record``
scenario; per-recipient ATOMIC fan-out since #817.

The scenario registry maps event type codes to handlers; the entry stays
``new_record`` — the handler fans the ONE domain event out into up to
three recipient tasks (client / master / admins) in ONE transaction
(#817 §Сценарная механика). The handler receives the event (snapshot),
a session and the queue port, does its own commit boundaries (templates
of ALL codes searched BEFORE any insert; task rows in ONE transaction;
enqueue AFTER commit) and materializes its decisions as
``notification_tasks`` rows — the chain ROOTS, whose existence is the
deduplication key since #580 (functional index
``(event_id, scenario, COALESCE(staff_id,''))`` since #817).

Covered (#817 §Матрица + §Сценарная механика):

- deleted record → nothing persisted at all (no task, no mark — the
  event simply yields no notification);
- CLIENT (both sources): ``notify_off`` gate only for ``source=staff``
  (site bookings bypass it — the saved column stays false), then
  ``no_recipient`` → ``no_consent`` → ``past_event``;
- MASTER (via ``activity.master_id → staff → user``): account+phone →
  queued; no card / inactive card / no account / empty phone →
  ``no_recipient`` (bound to the card when known); deleted activity →
  unbound skip; then ``past_event``;
- ADMINS (only ``source=site``): one task per active card with an
  admin-role account (queued with the account phone / bound
  ``no_recipient`` skip); no cards at all → ONE unbound skip;
  ``source=staff`` → NO admin tasks at all (not a skip);
- ``past_event`` closes ALL tasks of the event (per-task fixed order:
  ``no_recipient`` beats ``past_event``);
- ATOMIC fan-out: a missing template aborts before ANY insert — no
  partial fan-out, nothing enqueued (the attempts ledger owns the
  error);
- idempotency (§4.4 + #817): reprocessing creates no duplicates; an
  event handled by the OLD ``new_record`` code gets no second client
  task across the rollout boundary (master/admin tasks still fill in);
- enqueue strictly AFTER the commit, queued tasks only;
- 4-tier template fallback: a code without scoped rows is backstopped
  by the global default tier (#817).

#580 Task 6 (spec §5.2 scenario 2): ``TestGroupEntry`` re-runs the SAME
decisions through the dispatcher's GROUP entry — claim of the
``notification`` group on ``domain_events:new_record`` → scenario → ack
(real Redis, contour workspace).

US-6 (#854): the manual resend REBUILDS the snapshot from the LIVE
record — a fresh ``date_line`` on the resend-time clock and the new
fields (seats, the service price list, location.payment) in the
payload and the assembled text. Existing behavior pinned by a test.
"""

import importlib.util
import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.core.config import settings
from src.domain_events.models import DomainEvent
from src.domain_events.subscribe import Subscriber
from src.models.activity import Activity
from src.models.client import Client
from src.models.record import Record
from src.notification import dispatcher
from src.notification.assembly import assemble_text
from src.notification.channels.registry import parse_channel_priority
from src.notification.models import NotificationTask, NotificationTemplate
from src.notification.queue import FakeQueue
from src.notification.render import RenderError
from src.notification.scenarios import (
    SCENARIOS,
    ManualResendError,
    handle_new_record,
    resend_notification,
)
from src.streams.transport import StreamTransport
from src.usecases import record_snapshots
from src.usecases.record_snapshots import (
    _MONTHS_GENITIVE_RU,
    _WEEKDAYS_RU,
    build_new_record_snapshot,
)
from tests.conftest import insert_user, query_db_params
from tests.notification_redis_support import contour_fixture, redis_marks, redis_url

pytestmark = pytest.mark.integration

contour = contour_fixture()  # per-test Redis workspace (group-entry tests)

_BACKEND_DIR = Path(__file__).resolve().parents[1]
_MIGRATION_FILE = (
    _BACKEND_DIR / "alembic" / "versions" / "c970adc6b3d6_notify_subsystem_tables.py"
)

# The actual §3.5 seed body — the success-path text assertions run against
# the REAL default template, not a test-local substitute.
def _load_default_body() -> str:
    spec = importlib.util.spec_from_file_location("notify_seed_migration", _MIGRATION_FILE)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module._DEFAULT_TEMPLATE_BODY


#: The three per-recipient task codes (#817) + the legacy event code —
#: the production-like seed set (the migration seeds the three, the
#: original seed keeps ``new_record``).
_ALL_CODES = (
    "new_record_client",
    "new_record_master",
    "new_record_admin",
    "new_record",
)

_UTC_ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$")

#: US-6 (#854): the client-code template carrying the NEW variables —
#: the manual resend freezes THIS body, and the REBUILT snapshot fills
#: the fields into the text.
_NEW_FIELDS_BODY = (
    "Вы записаны на «{{ service.title }}» — {{ activity.date_line }}, "
    "{{ activity.start | fmt_time }}, гостей: {{ seats }}. "
    "{% if service.tariffs %}Прайс:{% for t in service.tariffs %} "
    "«{{ t.title }}» — {{ t.price | money }};{% endfor %}{% endif %} "
    "{% if location.payment %}Оплата: {{ location.payment }}.{% endif %}"
)


async def _seed_default_templates(
    db_session, codes: tuple[str, ...] = _ALL_CODES
) -> None:
    """Seed ``is_default`` rows (universal, channel NULL) for the given
    codes — production carries exactly this set after the #817
    migration. All bodies share the real default text."""
    for code in codes:
        db_session.add(
            NotificationTemplate(
                event_type=code,
                title=f"seed {code}",
                body=_load_default_body(),
                is_default=True,
            )
        )
    await db_session.commit()


async def _tasks(db_session) -> list[NotificationTask]:
    return list((await db_session.execute(select(NotificationTask))).scalars().all())


def _audit_rows() -> list[dict]:
    from tests.conftest import query_db

    return query_db(
        "SELECT user_id, action, entity, entity_id, changes FROM audit_logs "
        "WHERE entity = 'notification_tasks'"
    )


def _of_recipient(tasks: list[NotificationTask], recipient: str) -> list[NotificationTask]:
    return [task for task in tasks if task.recipient_type == recipient]


def _one(tasks: list[NotificationTask], recipient: str) -> NotificationTask:
    """The single task of a recipient kind (asserts uniqueness)."""
    matched = _of_recipient(tasks, recipient)
    assert len(matched) == 1, f"expected ONE {recipient} task, got {len(matched)}"
    return matched[0]


async def _fetch_event(db_session, event_id: str) -> DomainEvent:
    # plain re-select (no expire_all — it would expire OTHER identity-map
    # objects, e.g. the task row, whose later attribute access would then
    # hit lazy IO outside greenlet)
    event = (
        await db_session.execute(select(DomainEvent).where(DomainEvent.id == event_id))
    ).scalar_one()
    assert event is not None
    return event


# Relative time bounds (repo precedent — conftest.py activity factory).
# The 1-day margin dwarfs the Europe/Moscow shift of business_now()
# (src/util/business_time.py), so past/future predicates hold on any run date — no expiry.
_PAST = datetime.now(UTC) - timedelta(days=1)
_FUTURE = datetime.now(UTC) + timedelta(days=1)


def _link_staff_account(staff_id: str, phone: str, role: str) -> dict:
    """A user row bound to a staff card (``staff.user_id`` — #611 link
    lives on the card). No user API exists — direct insert, repo
    precedent."""
    return insert_user(phone, "x", role=role, master_id=staff_id)


async def _stage_event(
    db_session,
    create_activity,
    create_record,
    *,
    start: datetime,
    notify: bool = True,
    client: dict | None = None,
    visits: list[dict] | None = None,
    source: str = "staff",
    activity_master_id: str | None = None,
    start_none: bool = False,
) -> tuple[DomainEvent, dict]:
    """Create the full chain via API and journal a ``new_record`` event.

    ``start`` is the SNAPSHOT's activity start: the activity row is
    flipped to it via SQL AFTER the record is created (booking rules see
    a valid future activity; the predicate reads the snapshot, spec
    §3.4). ``start_none`` blanks the snapshot's ``activity.start`` —
    the nullable-value invariant of the snapshot (the key stays
    present); ``source`` shapes the LIVE record's provenance column
    (the snapshot does not carry it — the handler reads the live row).
    """
    payload_visits = visits if visits is not None else [
        {"name": "Гость", "price": 3500, "status": "waiting"},
    ]
    # booking rules see a valid future activity; the snapshot start is
    # shaped by the SQL flip below
    activity_overrides: dict = {"start": _FUTURE}
    if activity_master_id is not None:
        activity_overrides["master_id"] = activity_master_id
    activity = create_activity(**activity_overrides)
    record_overrides: dict = {"notify": notify}
    if client is not None:
        record_overrides["client_id"] = client["id"]
    record = create_record(
        activity_id=activity["id"], visits=payload_visits, **record_overrides
    )

    # shape the snapshot's activity.start without fighting booking rules
    query_db_params(
        "UPDATE activities SET start = :s WHERE id = :aid",
        {"s": start.strftime("%Y-%m-%d %H:%M:%S"), "aid": record["activity_id"]},
    )
    if source != "staff":
        query_db_params(
            "UPDATE records SET source = :src WHERE id = :rid",
            {"src": source, "rid": record["id"]},
        )

    db_session.expire_all()
    rec = await db_session.get(Record, record["id"])
    assert rec is not None
    snapshot = await build_new_record_snapshot(db_session, rec)
    if start_none:
        snapshot["activity"]["start"] = None
    event = DomainEvent(
        type="new_record",
        occurred_at=datetime.now(UTC).replace(tzinfo=None),
        snapshot=snapshot,
    )
    db_session.add(event)
    await db_session.commit()
    return event, record


class TestRegistry:
    def test_pilot_entry_is_new_record_handler(self) -> None:
        assert {"new_record": handle_new_record} == SCENARIOS


class TestManualResend:
    async def test_manual_root_and_audit_share_actor_and_ids(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        from src.events import audit

        actor = insert_user("+79990009998", "x", role="admin")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        await _seed_default_templates(db_session)
        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)
        source = _one(await _tasks(db_session), "client")
        source.status = "sent"
        source.send_outcome = "sent"
        await db_session.commit()
        source_id = source.id
        token = audit.set_actor(actor["id"], ["admin"])
        try:
            new_root = await resend_notification(db_session, queue, source_id)
        finally:
            audit.reset_actor(token)
        rows = _audit_rows()
        assert len(rows) == 1
        assert rows[0]["user_id"] == actor["id"]
        assert rows[0]["action"] == "create"
        assert rows[0]["entity_id"] == new_root.id
        assert json.loads(rows[0]["changes"]) == {
            "source_delivery_id": source_id,
            "new_delivery_id": new_root.id,
        }

    async def test_twice_uses_fresh_record_and_address(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        await _seed_default_templates(db_session)
        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)
        source = _one(await _tasks(db_session), "client")
        source.status = "sent"
        source.send_outcome = "sent"
        await db_session.commit()

        live_client = await db_session.get(Client, client["id"])
        live_client.phone = "+79990003344"
        await db_session.commit()
        first = await resend_notification(db_session, queue, source.id)
        second = await resend_notification(db_session, queue, source.id)

        assert first.id != second.id != source.id
        assert first.scenario == second.scenario == "manual_send"
        assert first.event_id == second.event_id == event.id
        assert first.address == second.address == "+79990003344"
        assert first.payload["event"]["record_id"] == record["id"]
        assert source.address == "+79990001122"

    async def test_rebuilds_snapshot_from_live_record_with_fresh_fields(
        self, db_session, create_activity, create_record, create_client, monkeypatch
    ) -> None:
        """US-6 (#854): the manual resend REBUILDS the snapshot from the
        LIVE record — the event's frozen snapshot is not reused. After
        the first delivery the world moves: the activity start flips to
        a day the fixed snapshot clock reads as «tomorrow», the location
        gains its payment text, the service gains an active tariff, the
        record gains a guest. The new root's payload carries the FRESH
        ``date_line`` (computed at resend time via the snapshot module's
        own ``business_now`` seam — the past-event predicate's clock is
        NOT touched, the flipped start stays future on the real clock)
        and the new fields, and they reach the assembled text through
        the frozen template. Existing behavior — pinned by this test,
        not new logic (spec, User Scenario 6)."""
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        # the client code's template carries the new variables; the
        # other codes keep the §3.5 seed default
        await _seed_default_templates(
            db_session, codes=("new_record_master", "new_record_admin", "new_record")
        )
        db_session.add(
            NotificationTemplate(
                event_type="new_record_client",
                title="Клиентский шаблон с новыми полями",
                body=_NEW_FIELDS_BODY,
                is_default=True,
            )
        )
        await db_session.commit()

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)
        source = _one(await _tasks(db_session), "client")
        initial_payload = source.payload  # the frozen §4.1 snapshot
        source_id = source.id  # before expire_all: an expired attr read is sync IO
        source.status = "sent"
        source.send_outcome = "sent"
        await db_session.commit()

        # the live world moves AFTER the original snapshot froze
        activity = await db_session.get(Activity, record["activity_id"])
        assert activity is not None
        flip_start = (
            datetime.now(UTC).replace(tzinfo=None) + timedelta(days=2)
        ).replace(hour=17, minute=0, second=0, microsecond=0)
        query_db_params(
            "UPDATE activities SET start = :s WHERE id = :aid",
            {"s": flip_start.strftime("%Y-%m-%d %H:%M:%S"), "aid": activity.id},
        )
        query_db_params(
            "UPDATE locations SET payment = :p WHERE id = :l",
            {"p": "наличными или картой в студии", "l": activity.location_id},
        )
        query_db_params(
            "UPDATE records SET seats = 3 WHERE id = :rid", {"rid": record["id"]}
        )
        tariff_id = f"tariff-{uuid.uuid4().hex[:8]}"
        query_db_params(
            "INSERT INTO tariffs (id, service_id, title, price, is_active, "
            "created_at, updated_at) VALUES (:id, :sid, :title, :price, 1, "
            "datetime('now'), datetime('now'))",
            {
                "id": tariff_id,
                "sid": activity.service_id,
                "title": "Дошкольники",
                "price": 1900,
            },
        )
        db_session.expire_all()

        # fix the snapshot clock: the flipped date reads as «tomorrow»
        monkeypatch.setattr(
            record_snapshots, "business_now", lambda: flip_start - timedelta(days=1)
        )

        new_root = await resend_notification(db_session, queue, source_id)

        assert new_root.scenario == "manual_send"
        assert new_root.template_body == _NEW_FIELDS_BODY
        payload = new_root.payload
        expected_line = (
            f"ЗАВТРА, {_WEEKDAYS_RU[flip_start.weekday()]}, "
            f"{flip_start.day} {_MONTHS_GENITIVE_RU[flip_start.month - 1]}"
        )
        assert payload["activity"]["date_line"] == expected_line
        # the rebuild is real: the fresh line differs from the frozen one
        assert payload["activity"]["date_line"] != initial_payload["activity"]["date_line"]
        assert payload["seats"] == 3
        assert payload["location"]["payment"] == "наличными или картой в студии"
        assert [t["title"] for t in payload["service"]["tariffs"]] == ["Дошкольники"]
        # the source task stayed on ITS frozen snapshot — the rebuild is
        # the resend's own work, not an edit of the old rows
        assert initial_payload["location"]["payment"] is None
        assert initial_payload["seats"] == 1
        assert initial_payload["service"]["tariffs"] == []
        # the fresh fields reach the assembled TEXT through the frozen body
        text = assemble_text(new_root.template_body, new_root.payload)
        assert expected_line in text
        assert "17:00" in text
        assert "гостей: 3" in text
        assert "«Дошкольники» — 1\u00a0900 ₽" in text
        assert "Оплата: наличными или картой в студии." in text

    async def test_missing_live_record_does_not_create_root(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        await _seed_default_templates(db_session)
        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)
        source = _one(await _tasks(db_session), "client")
        source.status = "failed"
        source.send_outcome = "not_sent"
        await db_session.commit()
        source_id = source.id
        query_db_params("DELETE FROM visits WHERE record_id = :rid", {"rid": record["id"]})
        query_db_params("DELETE FROM records WHERE id = :rid", {"rid": record["id"]})
        db_session.expire_all()

        with pytest.raises(ManualResendError, match="NOTIFICATION_RECORD_MISSING"):
            await resend_notification(db_session, queue, source_id)
        assert len(await _tasks(db_session)) == 2  # the fan-out of the staged event


class TestDeletedRecord:
    async def test_deleted_record_closes_event_without_task(
        self, db_session, create_activity, create_record
    ) -> None:
        event, record = await _stage_event(
            db_session, create_activity, create_record, start=_FUTURE
        )
        # the record is gone by processing time (hard delete: records
        # have no soft-delete flag)
        query_db_params("DELETE FROM visits WHERE record_id = :rid", {"rid": record["id"]})
        query_db_params("DELETE FROM records WHERE id = :rid", {"rid": record["id"]})

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        assert await _tasks(db_session) == []  # nothing to send — NO task row
        # #580: no processed_at mark exists anymore — the closure of a
        # deleted-record event is the ABSENCE of a task (nothing persisted)
        assert queue.tasks == []


class TestClientFanOut:
    """The client row of the #817 matrix — both sources, fixed order
    ``notify_off → no_recipient → no_consent → past_event``."""

    async def test_staff_source_flag_on_creates_queued_client_task(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )

        queue = FakeQueue()
        await SCENARIOS["new_record"](event, db_session, queue)

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        assert client_task.status == "queued"
        assert client_task.scenario == "new_record_client"
        assert client_task.event_id == event.id
        assert client_task.client_id == client["id"]
        assert client_task.staff_id is None
        assert client_task.address == "+79990001122"
        assert client_task.channel is not None  # first priority channel
        assert client_task.root_task_id == client_task.id
        assert client_task.parent_task_id is None
        assert client_task.payload is not None
        # the default master (no account) skips as no_recipient — the
        # fan-out still runs
        master_task = _one(tasks, "master")
        assert master_task.status == "skipped"
        assert master_task.skip_reason == "no_recipient"
        assert len(queue.tasks) == 1

    async def test_staff_source_flag_off_skips_client_not_master(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client,
        )

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        assert client_task.status == "skipped"
        assert client_task.skip_reason == "notify_off"
        assert client_task.scenario == "new_record_client"
        assert client_task.client_id == client["id"]
        # a skipped task carries no channel payload (rev.5)
        assert client_task.channel is None and client_task.address is None
        assert client_task.payload is None and client_task.template_body is None
        # the skip is a ROOT (the dedup key of the partial root index)
        assert client_task.root_task_id == client_task.id
        assert client_task.parent_task_id is None
        assert queue.tasks == []

    async def test_site_source_bypasses_flag_gate_value_stays_false(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        """A site booking is the client's own action: the ``notify_off``
        gate is bypassed even though the saved column is false — and the
        saved value STAYS false (#817 §Матрица)."""
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client, source="site",
        )

        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "queued"
        assert client_task.address == "+79990001122"
        # the gate bypass touches the GATE, not the saved column value
        stored = await db_session.get(Record, record["id"])
        assert stored is not None
        assert stored.notify is False

    @pytest.mark.parametrize(
        "break_recipient",
        ["soft_deleted", "phone_none", "phone_whitespace", "row_deleted"],
    )
    async def test_no_recipient(
        self, db_session, create_activity, create_record, create_client, break_recipient
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )

        cid = client["id"]
        if break_recipient == "soft_deleted":
            query_db_params("UPDATE clients SET is_active = 0 WHERE id = :c", {"c": cid})
        elif break_recipient == "phone_none":
            query_db_params("UPDATE clients SET phone = NULL WHERE id = :c", {"c": cid})
        elif break_recipient == "phone_whitespace":
            query_db_params("UPDATE clients SET phone = '   ' WHERE id = :c", {"c": cid})
        else:  # row_deleted — the live read by snapshot client.id finds nothing
            query_db_params(
                "UPDATE records SET client_id = NULL WHERE id = :r", {"r": record["id"]}
            )
            query_db_params("DELETE FROM visits WHERE record_id = :r", {"r": record["id"]})
            query_db_params("DELETE FROM visitors WHERE client_id = :c", {"c": cid})
            query_db_params("DELETE FROM clients WHERE id = :c", {"c": cid})

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "skipped"
        assert client_task.skip_reason == "no_recipient"
        # FK integrity: client_id never dangles on a deleted client row
        if break_recipient == "row_deleted":
            assert client_task.client_id is None
        else:
            assert client_task.client_id == cid
        assert queue.tasks == []

    async def test_no_consent_skips_client_master_unaffected(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        query_db_params(
            "UPDATE clients SET notification_enabled = 0 WHERE id = :c", {"c": client["id"]}
        )

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "skipped"
        assert client_task.skip_reason == "no_consent"
        assert queue.tasks == []


class TestMasterFanOut:
    """The master row of the #817 matrix — resolution via
    ``activity.master_id → staff → user``, order ``no_recipient →
    past_event``."""

    async def _stage_with_master(
        self,
        db_session,
        create_master,
        create_activity,
        create_record,
        create_client,
        *,
        start: datetime = _FUTURE,
    ):
        master = create_master(first_name="Мария", last_name="Иванова")
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record,
            start=start, client=client, activity_master_id=master["id"],
        )
        return master, client, event, record

    async def test_account_with_phone_creates_queued_master_task(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        master, client, event, _ = await self._stage_with_master(
            db_session, create_master, create_activity, create_record, create_client
        )
        _link_staff_account(master["id"], "+79990005566", "master")

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        master_task = _one(tasks, "master")
        assert client_task.status == "queued"
        assert master_task.status == "queued"
        assert master_task.scenario == "new_record_master"
        assert master_task.recipient_type == "master"
        assert master_task.staff_id == master["id"]
        assert master_task.client_id == client["id"]  # the record's client — context
        assert master_task.address == "+79990005566"  # the USER's phone, frozen
        assert master_task.address != client_task.address
        assert master_task.root_task_id == master_task.id
        assert master_task.parent_task_id is None

    async def test_no_account_skips_bound_to_card(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        master, client, event, _ = await self._stage_with_master(
            db_session, create_master, create_activity, create_record, create_client
        )
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        master_task = _one(await _tasks(db_session), "master")
        assert master_task.status == "skipped"
        assert master_task.skip_reason == "no_recipient"
        assert master_task.recipient_type == "master"
        assert master_task.staff_id == master["id"]  # the known card stays bound
        assert master_task.client_id == client["id"]

    async def test_inactive_card_skips_bound_to_card(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        master, _, event, _ = await self._stage_with_master(
            db_session, create_master, create_activity, create_record, create_client
        )
        _link_staff_account(master["id"], "+79990005566", "master")
        query_db_params("UPDATE staff SET is_active = 0 WHERE id = :s", {"s": master["id"]})
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        master_task = _one(await _tasks(db_session), "master")
        assert master_task.status == "skipped"
        assert master_task.skip_reason == "no_recipient"
        assert master_task.staff_id == master["id"]

    async def test_empty_user_phone_skips_bound_to_card(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        master, _, event, _ = await self._stage_with_master(
            db_session, create_master, create_activity, create_record, create_client
        )
        _link_staff_account(master["id"], "   ", "master")
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        master_task = _one(await _tasks(db_session), "master")
        assert master_task.status == "skipped"
        assert master_task.skip_reason == "no_recipient"
        assert master_task.staff_id == master["id"]

    async def test_deleted_activity_skips_unbound(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        master, _, event, record = await self._stage_with_master(
            db_session, create_master, create_activity, create_record, create_client
        )
        _link_staff_account(master["id"], "+79990005566", "master")
        # the activity is gone by processing time (raw SQL: records have
        # no live use for it beyond the id reference). NO expire_all —
        # the event row must stay USABLE (an expired attribute access
        # would leave the async greenlet); the identity map holds only
        # weak references, so the handler's session.get(Activity) reads
        # the DB fresh.
        query_db_params(
            "DELETE FROM activities WHERE id = :aid", {"aid": record["activity_id"]}
        )
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        master_task = _one(await _tasks(db_session), "master")
        assert master_task.status == "skipped"
        assert master_task.skip_reason == "no_recipient"
        assert master_task.staff_id is None  # the card is UNKNOWN — unbound skip
        # the client branch does not need the activity — it still decides
        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "queued"


class TestAdminFanOut:
    """The admin row of the #817 matrix — ``source=site`` only, one task
    per active card with an admin-role account."""

    async def _stage_site(
        self, db_session, create_activity, create_record, create_client, *, start=_FUTURE
    ):
        client = create_client(phone="+79990001122")
        return await _stage_event(
            db_session, create_activity, create_record,
            start=start, notify=False, client=client, source="site",
        )

    async def test_site_with_mixed_cards_queues_phoned_skips_phoneless(
        self, db_session, create_staff, create_master, create_activity, create_record, create_client
    ) -> None:
        admin_with_phone = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin_with_phone["id"], "+79990007777", "admin")
        admin_phoneless = create_staff(first_name="Пётр", last_name="Безфонов")
        _link_staff_account(admin_phoneless["id"], "", "admin")
        master_role_card = create_staff(first_name="Мастер", last_name="Ролевой")
        _link_staff_account(master_role_card["id"], "+79990008888", "master")
        event, _ = await self._stage_site(
            db_session, create_activity, create_record, create_client
        )
        await _seed_default_templates(db_session)

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        assert client_task.status == "queued"  # site booking bypasses the flag gate
        admin_tasks = _of_recipient(tasks, "admin")
        assert len(admin_tasks) == 2
        queued = [t for t in admin_tasks if t.status == "queued"]
        skipped = [t for t in admin_tasks if t.status == "skipped"]
        assert len(queued) == 1 and len(skipped) == 1
        assert queued[0].scenario == "new_record_admin"
        assert queued[0].staff_id == admin_with_phone["id"]
        assert queued[0].address == "+79990007777"
        assert queued[0].client_id is not None  # the record's client — context
        assert skipped[0].skip_reason == "no_recipient"
        assert skipped[0].staff_id == admin_phoneless["id"]  # bound to ITS card
        # master-role and inactive cards are not admin recipients
        assert all(t.staff_id != master_role_card["id"] for t in admin_tasks)
        # the QUEUED tasks only cross the queue after the commit
        assert {p["task_id"] for p in queue.tasks} == {client_task.id, queued[0].id}

    async def test_site_without_admin_cards_single_unbound_skip(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        event, _ = await self._stage_site(
            db_session, create_activity, create_record, create_client
        )
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        admin_tasks = _of_recipient(await _tasks(db_session), "admin")
        assert len(admin_tasks) == 1
        assert admin_tasks[0].status == "skipped"
        assert admin_tasks[0].skip_reason == "no_recipient"
        assert admin_tasks[0].staff_id is None  # no card to bind
        assert admin_tasks[0].scenario == "new_record_admin"

    async def test_staff_source_creates_no_admin_tasks_at_all(
        self, db_session, create_staff, create_activity, create_record, create_client
    ) -> None:
        """For ``source=staff`` the matrix has NO admin recipients — no
        tasks, and NOT a skip row either."""
        admin = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin["id"], "+79990007777", "admin")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,  # source=staff (default)
        )
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        assert _of_recipient(tasks, "admin") == []  # no admin rows at all
        assert {t.recipient_type for t in tasks} == {"client", "master"}


class TestPastEventAllRoles:
    """``past_event`` — the snapshot start not in the future; ALL tasks of
    the event close as past_event skips (each in its own fixed order)."""

    async def _full_world(
        self, db_session, create_master, create_staff, create_activity, create_record,
        create_client, *, start,
    ):
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        admin = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin["id"], "+79990007777", "admin")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=start, notify=False, client=client,
            activity_master_id=master["id"], source="site",
        )
        return admin, event

    async def test_past_event_closes_all_roles(
        self, db_session, create_master, create_staff, create_activity, create_record, create_client
    ) -> None:
        admin, event = await self._full_world(
            db_session, create_master, create_staff, create_activity, create_record,
            create_client, start=_PAST,
        )
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        assert len(tasks) == 3
        for task in tasks:
            assert task.status == "skipped"
            assert task.skip_reason == "past_event"
            assert task.recipient_type in ("client", "master", "admin")
        admin_task = _one(tasks, "admin")
        assert admin_task.staff_id == admin["id"]

    async def test_missing_start_counts_as_past(
        self, db_session, create_master, create_staff, create_activity, create_record, create_client
    ) -> None:
        _, event = await self._full_world(
            db_session, create_master, create_staff, create_activity, create_record,
            create_client, start=_FUTURE,
        )
        # blank the snapshot's activity.start (the nullable-value
        # invariant: the key stays present, the value may be null) — a
        # fresh dict reassignment keeps the JSON column dirty-tracked
        event.snapshot = {
            **event.snapshot,
            "activity": {**event.snapshot["activity"], "start": None},
        }
        await db_session.commit()
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        assert len(tasks) == 3
        assert all(t.skip_reason == "past_event" for t in tasks)

    async def test_admin_phoneless_card_skips_no_recipient_not_past(
        self, db_session, create_master, create_staff, create_activity, create_record, create_client
    ) -> None:
        """Per-task fixed order: ``no_recipient`` beats ``past_event`` —
        the phone-less card records ITS reason even on a past event."""
        admin = create_staff(first_name="Пётр", last_name="Безфонов")
        _link_staff_account(admin["id"], "   ", "admin")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_PAST, notify=False, client=client, source="site",
        )
        await _seed_default_templates(db_session)

        await handle_new_record(event, db_session, FakeQueue())

        admin_tasks = _of_recipient(await _tasks(db_session), "admin")
        assert len(admin_tasks) == 1
        assert admin_tasks[0].skip_reason == "no_recipient"  # NOT past_event
        assert admin_tasks[0].staff_id == admin["id"]


class TestAtomicFanOut:
    """A missing template aborts the WHOLE fan-out before ANY insert
    (§Сценарная механика) — no partial fan-out, nothing enqueued; the
    attempts ledger of the subscriber owns the error."""

    async def _stage_full_site_event(self, db_session, create_staff, create_master, create_activity, create_record, create_client):
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        admin = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin["id"], "+79990007777", "admin")
        client = create_client(phone="+79990001122")
        return await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client,
            activity_master_id=master["id"], source="site",
        )

    async def test_no_templates_rolls_back_everything(
        self, db_session, create_master, create_staff, create_activity, create_record, create_client
    ) -> None:
        # deliberately NO template seeded at all
        event, _ = await self._stage_full_site_event(
            db_session, create_staff, create_master, create_activity, create_record, create_client
        )

        queue = FakeQueue()
        with pytest.raises(RenderError):
            await handle_new_record(event, db_session, queue)

        assert await _tasks(db_session) == []  # NOT A SINGLE row of the fan-out
        assert queue.tasks == []  # nothing enqueued on the rollback path
        # the event row survives — the attempts ledger writer (Task 6)
        # owns the failure
        assert await _fetch_event(db_session, event.id) is not None

    async def test_global_default_backstops_a_code_without_scoped_rows(
        self, db_session, create_master, create_staff, create_activity, create_record, create_client
    ) -> None:
        """The 4-tier lookup (#817): codes without scoped rows are
        resolved by the GLOBAL default tier — the fan-out still runs
        (this is the tier that saves ``manual_send`` chain continuations)."""
        event, _ = await self._stage_full_site_event(
            db_session, create_staff, create_master, create_activity, create_record, create_client
        )
        # ONE scoped default only — master; client/admin have no rows of
        # their own
        await _seed_default_templates(db_session, codes=("new_record_master",))

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        assert len(tasks) == 3  # client + master + admin — all resolved
        for task in tasks:
            assert task.status == "queued"
            # every task froze the global default body (the ONLY
            # is_default row in the DB)
            assert task.template_body == _load_default_body()


class TestFixedReasonOrder:
    """Multiple client failures at once — the FIRST branch of the fixed
    order wins (notify_off → no_recipient → no_consent → past_event)."""

    async def test_all_four_fail_first_branch_wins(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_PAST, notify=False, client=client,
        )
        query_db_params("UPDATE clients SET is_active = 0 WHERE id = :c", {"c": client["id"]})
        query_db_params(
            "UPDATE clients SET notification_enabled = 0 WHERE id = :c", {"c": client["id"]}
        )

        await handle_new_record(event, db_session, FakeQueue())

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.skip_reason == "notify_off"

    async def test_recipient_beats_consent_and_past(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_PAST, client=client,
        )
        query_db_params(
            "UPDATE clients SET notification_enabled = 0, is_active = 0 WHERE id = :c",
            {"c": client["id"]},
        )

        await handle_new_record(event, db_session, FakeQueue())

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.skip_reason == "no_recipient"

    async def test_consent_beats_past(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_PAST, client=client,
        )
        query_db_params(
            "UPDATE clients SET notification_enabled = 0 WHERE id = :c", {"c": client["id"]}
        )

        await handle_new_record(event, db_session, FakeQueue())

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.skip_reason == "no_consent"


class TestSuccessPath:
    """US-1/US-3 server mechanics: the full fan-out freezes per-recipient
    values; the payload §4.2 rev.5 crosses the queue per QUEUED task."""

    async def test_full_fan_out_freezes_per_recipient_and_enqueues(
        self,
        db_session,
        create_master,
        create_staff,
        create_service,
        create_location,
        create_client,
        create_activity,
        create_record,
    ) -> None:
        await _seed_default_templates(db_session)

        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        admin = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin["id"], "+79990007777", "admin")
        service = create_service(title="Гончарный мастер-класс")
        location = create_location(
            title="Студия «Горы»",
            address="ул. Ленина, 1",
            yandex_map_url="https://map.yandex.example/hory",
        )
        activity = create_activity(
            master_id=master["id"],
            service_id=service["id"],
            location_id=location["id"],
            start=_FUTURE,
        )
        client = create_client(name="Анна", phone="+79990001122")
        record = create_record(
            activity_id=activity["id"],
            client_id=client["id"],
            notify=True,
            visits=[
                {"name": "Анна", "price": 3500, "status": "waiting"},
                {"name": "Гость", "price": 2500, "status": "waiting"},
            ],
        )
        # attach tariffs to the visits (snapshots-test precedent)
        for visit, title, price in (
            (record["visits"][0], "Взрослый", 3500),
            (record["visits"][1], "Детский", 2500),
        ):
            tariff_id = f"tariff-{uuid.uuid4().hex[:8]}"
            query_db_params(
                "INSERT INTO tariffs (id, service_id, title, price, is_active, "
                "created_at, updated_at) VALUES (:id, :sid, :title, :price, 1, "
                "datetime('now'), datetime('now'))",
                {"id": tariff_id, "sid": service["id"], "title": title, "price": price},
            )
            query_db_params(
                "UPDATE visits SET tariff_id = :t WHERE id = :v",
                {"t": tariff_id, "v": visit["id"]},
            )

        db_session.expire_all()
        rec = await db_session.get(Record, record["id"])
        snapshot = await build_new_record_snapshot(db_session, rec)
        event = DomainEvent(
            type="new_record", occurred_at=datetime.now(UTC).replace(tzinfo=None), snapshot=snapshot
        )
        db_session.add(event)
        await db_session.commit()

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        tasks = await _tasks(db_session)
        assert len(tasks) == 2  # client + master; admins are staff-source excluded
        client_task = _one(tasks, "client")
        master_task = _one(tasks, "master")

        # client task — the same frozen shape as before #817
        assert client_task.status == "queued"
        assert client_task.skip_reason is None
        assert client_task.scenario == "new_record_client"
        assert client_task.event_id == event.id
        assert client_task.client_id == client["id"]
        assert client_task.reenqueues == 0
        assert client_task.channel == "telegram"
        assert client_task.address == "+79990001122"
        assert client_task.root_task_id == client_task.id
        assert client_task.parent_task_id is None
        assert client_task.payload is not None
        for key in (
            "event", "client", "activity", "service",
            "tariffs", "total_price", "location", "master",
        ):
            assert key in client_task.payload, f"payload lost the {key!r} snapshot key"
        assert client_task.payload["service"]["title"] == "Гончарный мастер-класс"
        assert client_task.template_body == _load_default_body()
        assert client_task.template_id is not None
        assert client_task.template_channel is None  # universal default row

        # master task — its own code, the USER's phone, same snapshot
        assert master_task.status == "queued"
        assert master_task.scenario == "new_record_master"
        assert master_task.staff_id == master["id"]
        assert master_task.address == "+79990005566"
        assert master_task.payload == client_task.payload  # the §4.1 snapshot verbatim

        # payloads §4.2 rev.5 — one per QUEUED task, frozen values
        assert [p["task_id"] for p in queue.tasks] == [client_task.id, master_task.id]
        for payload, task in zip(queue.tasks, (client_task, master_task), strict=True):
            assert set(payload) == {
                "task_id",
                "channel",
                "address",
                "payload",
                "template_id",
                "template_body",
                "template_channel",
                "root_task_id",
                "created_at",
                "supported_receipts",
                "telegram_random_id",
                "supports_idempotent_retry",
            }
            assert payload["channel"] == task.channel
            assert payload["address"] == task.address
            assert payload["payload"] == task.payload
            assert payload["template_body"] == task.template_body
            assert payload["template_channel"] == task.template_channel
            assert payload["root_task_id"] == task.id
            assert _UTC_ISO_Z.match(payload["created_at"]), payload["created_at"]

    async def test_channel_template_freezes_its_origin_per_recipient(
        self,
        db_session,
        create_master,
        create_service,
        create_location,
        create_client,
        create_activity,
        create_record,
    ) -> None:
        """#485 Task 4 shape, per recipient (#817): a CHANNEL template
        under the CLIENT code wins the client lookup, the master still
        resolves its own code's rows — origins freeze per task."""
        db_session.add(
            NotificationTemplate(
                event_type="new_record_client",
                channel="telegram",
                title="Канальный шаблон",
                body="Канальный текст: {{ client.name }}",
                is_default=False,
            )
        )
        await _seed_default_templates(db_session, codes=("new_record_master", "new_record"))

        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        service = create_service(title="Гончарный мастер-класс")
        location = create_location(title="Студия «Горы»", address="ул. Ленина, 1")
        activity = create_activity(
            master_id=master["id"],
            service_id=service["id"],
            location_id=location["id"],
            start=_FUTURE,
        )
        client = create_client(name="Анна", phone="+79990001122")
        record = create_record(
            activity_id=activity["id"],
            client_id=client["id"],
            notify=True,
            visits=[{"name": "Анна", "price": 3500, "status": "waiting"}],
        )
        db_session.expire_all()
        rec = await db_session.get(Record, record["id"])
        snapshot = await build_new_record_snapshot(db_session, rec)
        event = DomainEvent(
            type="new_record", occurred_at=datetime.now(UTC).replace(tzinfo=None), snapshot=snapshot
        )
        db_session.add(event)
        await db_session.commit()

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        master_task = _one(tasks, "master")
        assert client_task.template_body == "Канальный текст: {{ client.name }}"
        assert client_task.template_channel == "telegram"
        assert master_task.template_channel is None  # its code's universal default
        assert [p["task_id"] for p in queue.tasks] == [client_task.id, master_task.id]
        assert queue.tasks[0]["template_channel"] == "telegram"


class TestIdempotency:
    """§4.4 + #817: a re-issued event creates no duplicates; an event
    handled by the OLD ``new_record`` code gets no second client task."""

    async def test_success_reprocess_creates_no_duplicate(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        await _seed_default_templates(db_session)
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client, activity_master_id=master["id"],
        )

        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)
        first_count = len(await _tasks(db_session))
        first_queue = list(queue.tasks)
        # re-fetch as the dispatcher would and process again
        stale = await _fetch_event(db_session, event.id)
        await handle_new_record(stale, db_session, queue)

        tasks = await _tasks(db_session)
        assert len(tasks) == first_count == 2  # client + master (staff source: no admins)
        assert queue.tasks == first_queue  # nothing enqueued again

    async def test_skip_reprocess_creates_no_duplicate(
        self, db_session, create_activity, create_record
    ) -> None:
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False,
        )
        await _seed_default_templates(db_session)
        queue = FakeQueue()
        await handle_new_record(event, db_session, queue)
        stale = await _fetch_event(db_session, event.id)
        await handle_new_record(stale, db_session, queue)

        assert len(await _tasks(db_session)) == 2  # client skip + master skip
        assert queue.tasks == []

    async def test_legacy_new_record_root_blocks_client_task_not_master(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        """Rollout boundary (#817 §Сценарная механика): an event already
        handled by the OLD code has a legacy ``new_record`` root — the
        client branch treats it as existing; the master branch fills in
        (its code never existed before the fan-out)."""
        await _seed_default_templates(db_session)
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client, activity_master_id=master["id"],
        )
        # the OLD handler's artifact: one legacy root, client-scoped
        db_session.add(
            NotificationTask(
                event_id=event.id,
                scenario="new_record",  # the old code
                client_id=client["id"],
                status="sent",
                channel="telegram",
                address="+79990001122",
                payload=event.snapshot,
            )
        )
        await db_session.commit()

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        # NO second client task — the legacy root counts as existing
        assert not any(t.scenario == "new_record_client" for t in tasks)
        master_task = _one(tasks, "master")
        assert master_task.status == "queued"
        assert len(tasks) == 2  # the legacy root + the master task

    async def test_legacy_skip_root_blocks_client_task_master_still_queued(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        """A legacy notify_off SKIP also blocks the client branch — while
        the master (never gated by the record flag) still gets its task."""
        await _seed_default_templates(db_session)
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client, activity_master_id=master["id"],
        )
        db_session.add(
            NotificationTask(
                event_id=event.id,
                scenario="new_record",
                client_id=client["id"],
                status="skipped",
                skip_reason="notify_off",
            )
        )
        await db_session.commit()

        await handle_new_record(event, db_session, FakeQueue())

        tasks = await _tasks(db_session)
        # the legacy SKIP also blocks the client branch; the master is
        # never gated by the record flag
        assert not any(t.scenario == "new_record_client" for t in tasks)
        assert _one(tasks, "master").status == "queued"


# ── group entry — #580 Task 6 (spec §5.2 scenario 2) ────────────────────────


def _session_factory(db_engine) -> async_sessionmaker:
    return async_sessionmaker(db_engine, expire_on_commit=False)


def _publish_record(contour, event: DomainEvent) -> None:
    """XADD the §4.1 record of ``event`` into the contour's stream — the
    relay-side stand-in (a raw producer transport, no group)."""
    StreamTransport(redis_url(), key_prefix=contour.prefix).publish(
        dispatcher.NEW_RECORD_STREAM,
        {
            "event_id": event.id,
            "type": event.type,
            "occurred_at": event.occurred_at.isoformat(),
            "snapshot": event.snapshot,
        },
    )


async def _through_group(db_engine, contour, event: DomainEvent) -> tuple[FakeQueue, Subscriber]:
    """Run ONE claim iteration of the dispatcher's events cycle over
    ``event``: publish its record → ``events_once`` (claim batch →
    scenario → ack, §5.2 scenario 2). Returns the task queue (payload
    captures) and the subscriber (drain assertions)."""
    subscriber = Subscriber(
        redis_url(), group=dispatcher.NOTIFICATION_GROUP, key_prefix=contour.prefix
    )
    subscriber.ensure([dispatcher.NEW_RECORD_STREAM])
    _publish_record(contour, event)
    queue = FakeQueue()
    await dispatcher.events_once(_session_factory(db_engine), queue, subscriber)
    return queue, subscriber


def _drained(subscriber: Subscriber) -> bool:
    """The group is drained: no new deliveries AND an empty PEL (a
    ``min_idle_ms=0`` return finds nothing) — the entry was ACKED."""
    return subscriber.claim([dispatcher.NEW_RECORD_STREAM], 10) == [] and (
        subscriber.reclaim([dispatcher.NEW_RECORD_STREAM], 0) == []
    )


class TestGroupEntry:
    """#580 Task 6 (spec §5.2 scenario 2): the SAME §3.4 decisions with
    the dispatcher's input switched from journal polling to the consumer
    group ``notification`` on ``domain_events:new_record`` — success and
    every skip reason through the group entry, each acknowledged after
    its decision materializes. Real Redis (contour workspace)."""

    pytestmark = redis_marks

    async def test_success_creates_queued_task_and_enqueues(
        self, db_engine, db_session, create_activity, create_record, create_client, contour
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )

        queue, subscriber = await _through_group(db_engine, contour, event)

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        assert client_task.status == "queued"
        assert client_task.skip_reason is None
        # the FIRST priority channel (the contour may override the
        # setting — the decision, not the channel name, is the object)
        assert client_task.channel == parse_channel_priority(
            settings.NOTIFICATION_CHANNEL_PRIORITY
        )[0]
        assert client_task.address == "+79990001122"
        assert client_task.root_task_id == client_task.id
        assert client_task.parent_task_id is None
        # the §4.2 payload crossed the task queue AFTER the commit
        assert [p["task_id"] for p in queue.tasks] == [client_task.id]
        assert queue.tasks[0]["channel"] == client_task.channel
        # acked after materialization — the group is drained
        assert _drained(subscriber)

    async def test_notify_off(
        self, db_engine, db_session, create_activity, create_record, create_client, contour
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client,
        )

        queue, subscriber = await _through_group(db_engine, contour, event)

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "skipped"
        assert client_task.skip_reason == "notify_off"
        assert client_task.root_task_id == client_task.id
        assert queue.tasks == []
        assert _drained(subscriber)

    async def test_no_recipient(
        self, db_engine, db_session, create_activity, create_record, create_client, contour
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        query_db_params(
            "UPDATE clients SET is_active = 0 WHERE id = :c", {"c": client["id"]}
        )

        queue, subscriber = await _through_group(db_engine, contour, event)

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "skipped"
        assert client_task.skip_reason == "no_recipient"
        assert queue.tasks == []
        assert _drained(subscriber)

    async def test_no_consent(
        self, db_engine, db_session, create_activity, create_record, create_client, contour
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client,
        )
        query_db_params(
            "UPDATE clients SET notification_enabled = 0 WHERE id = :c", {"c": client["id"]}
        )

        queue, subscriber = await _through_group(db_engine, contour, event)

        client_task = _one(await _tasks(db_session), "client")
        assert client_task.status == "skipped"
        assert client_task.skip_reason == "no_consent"
        assert queue.tasks == []
        assert _drained(subscriber)

    async def test_past_event(
        self, db_engine, db_session, create_activity, create_record, create_client, contour
    ) -> None:
        await _seed_default_templates(db_session)
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_PAST, client=client,
        )

        queue, subscriber = await _through_group(db_engine, contour, event)

        tasks = await _tasks(db_session)
        client_task = _one(tasks, "client")
        assert client_task.skip_reason == "past_event"
        assert all(t.status == "skipped" for t in tasks)  # nothing enqueued
        assert queue.tasks == []
        assert _drained(subscriber)

    async def test_deleted_record_closes_without_task(
        self, db_engine, db_session, create_activity, create_record, contour
    ) -> None:
        event, record = await _stage_event(
            db_session, create_activity, create_record, start=_FUTURE
        )
        query_db_params("DELETE FROM visits WHERE record_id = :rid", {"rid": record["id"]})
        query_db_params("DELETE FROM records WHERE id = :rid", {"rid": record["id"]})

        queue, subscriber = await _through_group(db_engine, contour, event)

        assert await _tasks(db_session) == []  # no task — the closure is the absence
        assert queue.tasks == []
        assert _drained(subscriber)  # acked: redelivery stays idempotent
