"""GH #818 (spec §3.8) — the canary-pass seam on the REAL ``RedisQueue``
transport: the control key + the targeted claim of ONE entry, and the
worker gate END-TO-END on a paused pipeline.

Marked ``redis`` with a declarative ``skipif`` guard over ``REDIS_URL``
(§3.6): without the variable every test here skips and the standard
no-Redis run stays green. Each test works in its own key-prefix
workspace (``contour`` fixture) and cleans up after itself.

Covered:

- the control key roundtrip: ``write_canary_pass`` → ``read_canary_pass``
  → ``clear_canary_pass``;
- the TARGETED claim of an UNDISPATCHED entry (the normal canary case —
  a new entry is in no PEL, so the claim reads it by id): exactly the
  pointed entry with the ``_qid`` envelope, a SIBLING entry untouched
  (the accumulated backlog is never released);
- the TARGETED claim of a PENDING entry (claimed but unacked — XCLAIM
  transfers it to this consumer);
- the disposal: ``dispose_canary_task`` removes the delivered record —
  the release-time claim cannot re-deliver it;
- a stale id (already claimed+acked and disposed) claims ``None``
  harmlessly; garbage claims ``None`` — never a Redis error (the
  paused iteration stays silent);
- the PAUSED worker bypass END-TO-END: one ``delivery_once`` with the
  pass key set delivers ONLY the canary entry through the mock channel
  — the seeded backlog record stays in the stream, the PEL ends empty,
  the pass key is cleared.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from datetime import UTC, datetime

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.domain_events.models import DomainEvent
from src.notification import worker
from src.notification.channels.mock import (
    MOCK_DELIVERIES_LIST,
    MockChannel,
    RedisListRecorder,
)
from src.notification.models import NotificationTask
from src.notification.redis_queue import CANARY_PASS_KEY, TASKS_STREAM, WORKER_GROUP
from tests.notification_redis_support import (
    RedisContour,
    contour_fixture,
    redis_marks,
    redis_url,
)

pytestmark = redis_marks

contour = contour_fixture()  # per-test isolated workspace fixture (§3.6)

#: A prefix-FREE canary address — the plain delivery path (the s6 idiom).
_CANARY_ADDRESS = "+79990001188"
#: A DISTINGUISHABLE backlog address — it must NEVER be delivered here.
_BACKLOG_ADDRESS = "+79990001122"


def _canary_payload(task_id: str) -> dict:
    return {
        "task_id": task_id,
        "channel": "mock",
        "address": _CANARY_ADDRESS,
        "payload": {},
        "template_id": None,
        "template_body": "Canary E2E: тестовая доставка",
        "root_task_id": task_id,
        "created_at": "2026-12-22T10:00:00Z",
    }


def _backlog_payload() -> dict:
    return {
        "task_id": "123e4567-e89b-12d3-a456-426614174000",
        "channel": "mock",
        "address": _BACKLOG_ADDRESS,
        "payload": {},
        "template_id": None,
        "template_body": "Накопленный бэклог — не трогать",
        "root_task_id": "123e4567-e89b-12d3-a456-426614174000",
        "created_at": "2026-12-22T10:00:00Z",
    }


async def _stage_task(db_session) -> NotificationTask:
    """A real «queued» task row (the s6 fixture pattern): the enqueued
    payload carries the row's REAL id — a valid §4.2 ``task_id``."""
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
        channel="mock",
        address=_CANARY_ADDRESS,
        payload={},
        template_body="Canary E2E: тестовая доставка",
    )
    db_session.add(task)
    await db_session.commit()
    return task


class TestPassKeyRoundtrip:
    def test_write_read_clear(self, contour: RedisContour) -> None:
        q = contour.queue()
        assert q.read_canary_pass() is None  # no pass open on a fresh key
        q.write_canary_pass("1700000000000-0")
        assert q.read_canary_pass() == "1700000000000-0"
        # the key is namespaced like every control key (visible to a raw client)
        assert contour.client.get(f"{contour.prefix}{CANARY_PASS_KEY}") == "1700000000000-0"
        q.clear_canary_pass()
        assert q.read_canary_pass() is None
        q.clear_canary_pass()  # idempotent — a missing key is a no-op


class TestTargetedClaim:
    def test_undispatched_entry_claimed_by_id_backlog_untouched(
        self, contour: RedisContour
    ) -> None:
        q = contour.queue()
        q.ensure_worker_group()
        backlog_entry = q.enqueue_task(_backlog_payload())
        canary_id = str(uuid.uuid4())
        pass_id = q.enqueue_task(_canary_payload(canary_id))
        q.write_canary_pass(pass_id)
        assert pass_id != backlog_entry

        item = q.claim_canary_task(pass_id)

        assert item is not None
        assert item["task_id"] == canary_id
        assert item["_qid"] == pass_id  # the ack ticket rides the envelope
        assert q.queue_length() == 2  # the record still sits in the stream...
        # the disposal removes the delivered record — the release-time
        # claim cannot re-deliver the canary task
        q.dispose_canary_task(pass_id)
        assert q.queue_length() == 1  # only the backlog record remains
        # and the backlog entry is UNTOUCHED — normal claiming still sees it
        rest = q.claim_tasks()
        assert [entry["task_id"] for entry in rest] == [
            _backlog_payload()["task_id"]
        ]

    def test_pending_entry_claimed_via_xclaim(self, contour: RedisContour) -> None:
        """A PENDING entry (claimed but unacked — a crashed iteration's
        state) transfers to this consumer: XCLAIM sees it, the idle
        clock resets."""
        q = contour.queue()
        q.ensure_worker_group()
        canary_id = str(uuid.uuid4())
        pass_id = q.enqueue_task(_canary_payload(canary_id))
        claimed = q.claim_tasks()  # the entry is now pending (in the PEL)
        assert [entry["task_id"] for entry in claimed] == [canary_id]

        item = q.claim_canary_task(pass_id)

        assert item is not None
        assert item["_qid"] == pass_id
        q.ack_task(item)
        q.dispose_canary_task(pass_id)

    def test_stale_id_claims_none_and_is_harmless(self, contour: RedisContour) -> None:
        q = contour.queue()
        q.ensure_worker_group()
        canary_id = str(uuid.uuid4())
        entry_id = q.enqueue_task(_canary_payload(canary_id))
        first = q.claim_canary_task(entry_id)
        assert first is not None
        q.ack_task(first)  # delivered + acked
        q.dispose_canary_task(entry_id)  # the record is gone

        assert q.claim_canary_task(entry_id) is None

    def test_garbage_id_claims_none_never_raises(self, contour: RedisContour) -> None:
        q = contour.queue()
        q.ensure_worker_group()
        for garbage in ("не-идентификатор", "", "abc", "1-2-3"):
            assert q.claim_canary_task(garbage) is None, garbage


class TestPausedWorkerBypass:
    """The worker gate END-TO-END on the real transport: on PAUSE with
    the pass key set, one ``delivery_once`` delivers ONLY the canary
    entry through the mock channel — the seeded backlog record stays in
    the stream, the PEL ends empty, the pass key is cleared."""

    async def test_delivery_once_on_pause_delivers_only_the_pass_entry(
        self, db_session, contour: RedisContour
    ) -> None:
        task = await _stage_task(db_session)

        q = contour.queue()
        q.write_sending_paused(True)  # the stop-crane: PAUSED
        q.ensure_worker_group()
        backlog_entry = q.enqueue_task(_backlog_payload())
        pass_id = q.enqueue_task(_canary_payload(task.id))
        q.write_canary_pass(pass_id)

        recorder = RedisListRecorder(redis_url(), key_prefix=contour.prefix)
        await worker.delivery_once(q, {"mock": MockChannel(recorder)}, asyncio.Event())

        deliveries = [
            json.loads(raw)
            for raw in contour.client.lrange(
                f"{contour.prefix}{MOCK_DELIVERIES_LIST}", 0, -1
            )
        ]
        # ONLY the canary task was delivered — the backlog address never
        assert [d["address"] for d in deliveries] == [_CANARY_ADDRESS]
        assert deliveries[0]["text"] == "Canary E2E: тестовая доставка"
        # the backlog record is STILL in the stream — untouched
        assert q.queue_length() == 1
        remaining = q.snapshot_task_records()
        assert [entry_id for entry_id, _payload in remaining] == [backlog_entry]
        assert remaining[0][1]["address"] == _BACKLOG_ADDRESS
        # nothing hangs in the PEL; the pass closed behind the delivery
        pending = contour.client.xpending(
            f"{contour.prefix}{TASKS_STREAM}", WORKER_GROUP
        )["pending"]
        assert pending == 0
        assert q.read_canary_pass() is None
