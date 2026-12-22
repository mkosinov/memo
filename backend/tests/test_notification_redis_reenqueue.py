"""GH #483 Task 6 (spec §4 S4, §3.1; family #476 §4.2/§4.4): surviving a
FULL Redis wipe — the dispatcher's DB re-enqueue cycle against the real
adapter.

The scenario: a «queued» notification task lives in the DB (part-1 models);
its payload was already handed to the real stream (the enqueue point).
The transport is then wiped COMPLETELY — ``FLUSHDB`` of the contour's
own dedicated DB index, harder than any partial failure: no streams, no
groups, no PEL. Once ``updated_at`` ages past
``NOTIFICATION_REENQUEUE_AFTER`` (aged directly via raw SQL — determinism, no
two-minute wait), one run of ``reenqueue_stale_tasks`` must bring the
task back into the stream: ≥ 1 entry with the correct §4.2 payload —
NOT an exact count (an at-least-once duplicate is accepted, family
§4.4). A task whose ``updated_at`` is fresh is NOT re-enqueued by the
same sweep — nothing crosses the threshold «не раньше
NOTIFICATION_REENQUEUE_AFTER».

Isolation (§3.6): the module owns a DEDICATED DB index of the
``REDIS_URL`` instance (``_WIPE_DB_INDEX``) — the FLUSHDB target, wiped
before AND after every test. A dev contour on the default index
(dev.sh uses db 0) is untouched; redis defaults to 16 databases.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit, urlunsplit

import pytest
from redis import Redis
from sqlalchemy.ext.asyncio import async_sessionmaker

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.domain_events.models import DomainEvent
from src.notification import dispatcher
from src.notification.models import NotificationSettings, NotificationTask
from src.notification.redis_queue import (
    AUTOCLAIM_COUNT,
    SENDING_PAUSED_KEY,
    NotificationTransportError,
    RedisQueue,
)
from tests.conftest import query_db, query_db_params
from tests.notification_redis_support import make_task, redis_marks, redis_url

if TYPE_CHECKING:
    from collections.abc import Iterator

pytestmark = redis_marks

#: The S4 full-wipe DB index — FLUSHDB target owned by this module alone
#: (spec §3.6 dedicated-index isolation; a dev contour lives on db 0).
_WIPE_DB_INDEX = 15
#: Key prefix of the contour's streams inside the dedicated index.
_PREFIX = "t483s4:"
#: Re-enqueue window crossing is staged via raw SQL aging (300 s ≫ the
#: 120 s default of ``NOTIFICATION_REENQUEUE_AFTER``) — no waiting (§4 S4).
_AGE_SECONDS = 300


def _flush_url() -> str:
    """``REDIS_URL`` rewritten to the dedicated full-wipe index."""
    parts = urlsplit(redis_url())
    return urlunsplit(parts._replace(path=f"/{_WIPE_DB_INDEX}"))


@pytest.fixture
def wipe_client() -> Iterator[Redis]:
    """Raw client of the dedicated index — flushed before and after each
    test (the module owns the whole index: FLUSHDB is its own cleanup)."""
    client = Redis.from_url(_flush_url(), decode_responses=True)
    client.flushdb()
    yield client
    client.flushdb()
    client.close()


@pytest.fixture
def wipe_queue() -> Iterator[RedisQueue]:
    """The real adapter bound to the dedicated index — the producer of
    the pre-wipe enqueue and the queue the dispatcher cycle runs on."""
    queue = RedisQueue(_flush_url(), key_prefix=_PREFIX)
    yield queue
    queue.close()


def _session_factory(db_engine) -> async_sessionmaker:
    return async_sessionmaker(db_engine, expire_on_commit=False)


async def _stage_queued_task(db_session) -> NotificationTask:
    """A «queued» task row with frozen payload fields (the part-1
    shape); aging to the re-enqueue window is a separate raw-SQL step."""
    event = DomainEvent(
        type="new_record",
        occurred_at=datetime.now(UTC).replace(tzinfo=None),
        snapshot={},
    )
    db_session.add(event)
    await db_session.flush()
    task = NotificationTask(
        event_id=event.id,
        scenario="new_record",
        status="queued",
        channel="telegram",
        address="+7OLD",
        payload={"client": {"name": "Анна"}},
        template_id="06bd742e-56a7-4e4e-9f0e-3d5c0b6a1e11",
        template_body="{{ client.name }}",
        reenqueues=0,
    )
    db_session.add(task)
    await db_session.commit()
    return task


def _age_task(task_id: str, age_seconds: int = _AGE_SECONDS) -> None:
    """Rewind ``updated_at`` behind the re-enqueue predicate (raw SQL —
    determinism without waiting out ``NOTIFICATION_REENQUEUE_AFTER``, §4 S4)."""
    stale = datetime.now(UTC).replace(tzinfo=None) - timedelta(seconds=age_seconds)
    query_db_params(
        "UPDATE notification_tasks SET updated_at = :u WHERE id = :i",
        {"u": stale.strftime("%Y-%m-%d %H:%M:%S.%f"), "i": task_id},
    )


def _dispatcher_payload(task: NotificationTask) -> dict[str, Any]:
    """The §4.2 rev.5 shape the dispatcher's enqueue point hands the
    adapter (one channel, frozen render data + template)."""
    return {
        "task_id": task.id,
        "channel": task.channel,
        "address": task.address,
        "payload": task.payload,
        "template_id": task.template_id,
        "template_body": task.template_body,
        "root_task_id": task.root_task_id,
        "created_at": "2026-10-21T10:00:00Z",
    }


def _stream_payloads(client: Redis) -> list[dict[str, Any]]:
    """Everything currently in the task stream — the observation surface
    (XRANGE; after a FLUSHDB every entry can only come from the cycle)."""
    stream = f"{_PREFIX}notification:tasks"
    return [
        json.loads(fields["payload"])
        for _entry_id, fields in client.xrange(stream, min="-", max="+")
    ]


class TestRedisWipeSurvival:
    """S4: a full transport wipe is survived by the DB re-enqueue cycle."""

    async def test_aged_queued_task_returns_to_stream_after_full_wipe(
        self, db_engine, db_session, wipe_client, wipe_queue
    ) -> None:
        stale = await _stage_queued_task(db_session)
        fresh = await _stage_queued_task(db_session)
        for task in (stale, fresh):
            wipe_queue.enqueue_task(_dispatcher_payload(task))

        assert _stream_payloads(wipe_client) != []  # setup sanity: transport held both

        wipe_client.flushdb()  # THE wipe: streams, groups, PEL — everything
        assert _stream_payloads(wipe_client) == []  # the wipe actually wiped

        _age_task(stale.id)  # crosses the window; the fresh task does not

        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        payloads = _stream_payloads(wipe_client)
        assert len(payloads) >= 1  # ≥ 1, NOT an exact count — duplicates accepted (§4.4)
        for payload in payloads:
            assert payload["task_id"] == stale.id  # «не раньше»: fresh never crosses
            assert payload["channel"] == "telegram"
            assert payload["address"] == "+7OLD"
            assert payload["template_body"] == "{{ client.name }}"
            assert payload["created_at"]
        row = query_db(f"SELECT status, reenqueues FROM notification_tasks WHERE id = '{stale.id}'")
        assert row == [{"status": "queued", "reenqueues": 1}]
        fresh_row = query_db(f"SELECT reenqueues FROM notification_tasks WHERE id = '{fresh.id}'")
        assert fresh_row[0]["reenqueues"] == 0

    async def test_immediate_second_sweep_does_not_reenqueue_again(
        self, db_engine, db_session, wipe_client, wipe_queue
    ) -> None:
        """«Не раньше NOTIFICATION_REENQUEUE_AFTER»: the re-enqueue stamp
        (``updated_at`` refresh) holds against the real transport — the
        very next sweep after the wipe adds no duplicate churn."""
        task = await _stage_queued_task(db_session)
        wipe_queue.enqueue_task(_dispatcher_payload(task))
        wipe_client.flushdb()  # full wipe, the task survives in the DB only
        _age_task(task.id)

        factory = _session_factory(db_engine)
        await dispatcher.reenqueue_stale_tasks(factory, wipe_queue)
        first = _stream_payloads(wipe_client)
        assert len(first) >= 1

        await dispatcher.reenqueue_stale_tasks(factory, wipe_queue)  # the next tick

        assert _stream_payloads(wipe_client) == first


class TestReenqueueWorkerPEL:
    """#485 Task 5 (family §3.3 rev.5): the predicate leg «не в PEL группы
    worker» — over the REAL adapter. A task the worker claimed and holds
    (channel pause, retry sleep) is NOT re-enqueued however stale its
    ``updated_at`` is; once the worker acks, the next sweep picks it up
    (no stamp was written while held)."""

    async def test_held_task_skipped_released_task_reenqueued(
        self, db_engine, db_session, wipe_client, wipe_queue
    ) -> None:
        task = await _stage_queued_task(db_session)
        wipe_queue.ensure_worker_group()
        wipe_queue.enqueue_task(_dispatcher_payload(task))

        claimed = wipe_queue.claim_tasks()  # the PEL of the worker group
        assert [p["task_id"] for p in claimed] == [task.id]
        _age_task(task.id)

        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        # held: exactly the ORIGINAL entry — no duplicate, no counter
        assert len(_stream_payloads(wipe_client)) == 1
        row = query_db(f"SELECT reenqueues FROM notification_tasks WHERE id = '{task.id}'")
        assert row[0]["reenqueues"] == 0

        wipe_queue.ack_task(claimed[0])  # the worker is done — ticket released
        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        assert len(_stream_payloads(wipe_client)) == 2  # the re-enqueue landed
        row = query_db(f"SELECT reenqueues FROM notification_tasks WHERE id = '{task.id}'")
        assert row[0]["reenqueues"] == 1

    async def test_missing_worker_group_probes_empty_and_proceeds(
        self, db_engine, db_session, wipe_client, wipe_queue
    ) -> None:
        """NOGROUP (a wiped transport, the worker group never created):
        the probe reads an EMPTY PEL — nothing was ever claimed — and
        the sweep proceeds (wipe survival, §4.4)."""
        task = await _stage_queued_task(db_session)
        wipe_queue.enqueue_task(_dispatcher_payload(task))
        wipe_client.flushdb()  # streams AND groups gone
        _age_task(task.id)

        assert wipe_queue.pending_worker_task_ids() == set()

        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        assert [p["task_id"] for p in _stream_payloads(wipe_client)] == [task.id]

    async def test_pel_over_one_page_returns_every_entry(
        self, wipe_client, wipe_queue
    ) -> None:
        """The probe's pagination leg (#485 Task 6 review gap): a PEL
        bigger than ONE ``XPENDING`` page (``AUTOCLAIM_COUNT``) is
        drained WHOLE — the inclusive cursor walks every page, no entry
        dropped. Pure adapter level: claims that never ack populate the
        PEL (no DB rows — the probe reads the transport only)."""
        total = AUTOCLAIM_COUNT + 1
        ids = {str(uuid.uuid4()) for _ in range(total)}
        wipe_queue.ensure_worker_group()
        for task_id in ids:
            wipe_queue.enqueue_task(make_task(task_id))

        held: list[dict[str, Any]] = []
        while batch := wipe_queue.claim_tasks():
            held.extend(batch)  # claimed, never acked — the whole PEL
        assert len(held) == total  # the PEL spans MORE than one page
        assert len(ids) == total

        assert wipe_queue.pending_worker_task_ids() == ids


class TestStopCraneMirrorSelfHeal:
    """#818 (spec §3.5; the ADR 009 seam) — the dispatcher cycle rewrites
    the stop-crane mirror from the DB truth over the REAL adapter: a
    deleted or lying mirror (a Redis restart, an API race, a manual DB
    edit) self-heals within one cycle; a transport down at the write is
    owned and the cycle survives."""

    _MIRROR_KEY = f"{_PREFIX}{SENDING_PAUSED_KEY}"

    async def _stage_released(self, db_session) -> None:
        """The DB truth «sending allowed» (the API PATCH's result)."""
        db_session.add(NotificationSettings(id=1, sending_paused=False))
        await db_session.commit()

    async def test_deleted_mirror_restored_from_db_truth(
        self, db_engine, db_session, wipe_client, wipe_queue
    ) -> None:
        await self._stage_released(db_session)
        wipe_queue.write_sending_paused(False)
        wipe_client.delete(self._MIRROR_KEY)  # the mirror is GONE
        assert wipe_queue.read_sending_paused() is True  # fail-safe paused

        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        assert wipe_client.get(self._MIRROR_KEY) == "0"  # healed from the DB
        assert wipe_queue.read_sending_paused() is False  # the crane is open again

    async def test_lying_mirror_healed_from_db_truth(
        self, db_engine, db_session, wipe_client, wipe_queue
    ) -> None:
        """The DB says PAUSED (the default/missing row re-seeds to it),
        but a stale mirror says «0» — the next cycle rewrites the truth
        (the worker stops claiming within one cycle)."""
        wipe_queue.write_sending_paused(False)  # the stale lie

        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        assert wipe_client.get(self._MIRROR_KEY) == "1"
        assert wipe_queue.read_sending_paused() is True

    async def test_cycle_survives_dead_transport_at_mirror_write(
        self, db_engine, db_session, wipe_client, wipe_queue, monkeypatch
    ) -> None:
        """A transport failure at the mirror write is owned by the cycle
        (logged, next tick retries) — the sweep's own work is done and
        the process keeps rotating."""

        def dead_write(paused: bool) -> None:
            raise NotificationTransportError(
                "streams transport failed during set"
                " notification:control:sending_paused:"
                " ConnectionError: mock-dead-redis"
            )

        monkeypatch.setattr(wipe_queue, "write_sending_paused", dead_write)
        task = await _stage_queued_task(db_session)
        _age_task(task.id)

        await dispatcher.reenqueue_stale_tasks(_session_factory(db_engine), wipe_queue)

        # the sweep's own enqueue went through despite the dead mirror write
        assert [p["task_id"] for p in _stream_payloads(wipe_client)] == [task.id]
        assert wipe_client.get(self._MIRROR_KEY) is None  # the write did
        # not land — the next cycle retries
