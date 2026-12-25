"""The operator «clear the queue» service (#818, spec §3.5) — unit contour.

The service half only (the API endpoint is a later dispatch); the queue
runs on ``FakeQueue`` — the Redis-streams mechanics of the snapshot/XDEL
live in the sibling ``test_notification_redis_queue_clear.py`` contour.

Covered (spec §3.5 contract):

* not paused → :class:`QueueClearError` with the stable code (the future
  HTTP-409 path) — the queue and the task rows stay untouched;
* paused → every snapshot record's task is cleared the #570 cap-out way
  (``failed`` + the chain ROOT closes ``not_sent``) with the journal
  reason «очищено оператором», the records leave the queue, the answer
  is N (deleted records);
* an already-outcome'd chain (``sent``) is left untouched — no second
  outcome, no reason row — while its stale record still leaves the
  stream; a second clear over the emptied queue answers 0;
* an in-flight sibling keeps its chain open (the SAME #570 close rule):
  the cleared task itself is ``failed`` with the reason, the root
  outcome stays NULL — the sibling delivers normally later;
* the race window: a record inserted after the snapshot is neither
  closed nor deleted (stale-snapshot wrapper simulating the
  dispatcher's insert) — it stays in the queue and delivers normally;
* the journal stays honest: the cleared delivery reads back with state
  ``not_sent`` and ``last_error`` «очищено оператором».
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import select

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.domain_events.models import DomainEvent
from src.notification.deliveries import get_delivery
from src.notification.models import NotificationTask, NotificationTaskAttempt
from src.notification.queue import FakeQueue
from src.notification.queue_clear import (
    CLEAR_REASON,
    CLEAR_REQUIRES_PAUSE,
    QueueClearError,
    clear_queue,
)
from src.notification.settings import set_sending_paused

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = pytest.mark.integration


# ── staging (the local analogue of the dispatcher suite's helpers) ───────────


async def _stage_task(
    db_session: AsyncSession,
    *,
    status: str = "queued",
    channel: str | None = "telegram",
    send_outcome: str | None = None,
    root_task_id: str | None = None,
    parent_task_id: str | None = None,
) -> NotificationTask:
    """One channel task with frozen payload fields; the first task of a
    chain omits the chain knobs (the ORM default fills the root id)."""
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
        status=status,
        channel=channel,
        address="+79990001122",
        payload={"client": {"name": "Анна"}},
        template_id=str(uuid.uuid4()),
        template_body="{{ client.name }}",
        root_task_id=root_task_id,
        parent_task_id=parent_task_id,
        send_outcome=send_outcome,
    )
    db_session.add(task)
    await db_session.commit()
    return task


def _payload(task: NotificationTask) -> dict[str, Any]:
    """The §4.2 stream payload of a staged row (the fields the clear
    service reads: ``task_id``)."""
    return {"task_id": task.id}


async def _attempts(db_session: AsyncSession, task_id: str) -> list[NotificationTaskAttempt]:
    rows = await db_session.scalars(
        select(NotificationTaskAttempt).where(NotificationTaskAttempt.task_id == task_id)
    )
    return list(rows)


async def _refresh(db_session: AsyncSession, task: NotificationTask) -> NotificationTask:
    """Re-read the row through a clean identity-map access (the service
    commits its own transaction)."""
    await db_session.commit()
    return await db_session.get(NotificationTask, task.id)


class _StaleSnapshotQueue(FakeQueue):
    """The one-record race window (§3.5) as a queue: ``snapshot_task_records``
    answers a snapshot captured BEFORE an extra enqueue — exactly what the
    real XRANGE sees when the dispatcher inserts a record mid-clear."""

    def __init__(self) -> None:
        super().__init__()
        self._stale: list[tuple[str, dict[str, Any]]] | None = None

    def freeze_snapshot(self) -> None:
        self._stale = super().snapshot_task_records()

    def snapshot_task_records(self) -> list[tuple[str, dict[str, Any]]]:
        if self._stale is not None:
            return self._stale
        return super().snapshot_task_records()


class TestClearRequiresPause:
    async def test_not_paused_is_rejected(self, db_session) -> None:
        """The defensive 409 path: with the stop-crane open the service
        refuses BEFORE touching anything — the queue and the rows stay
        exactly as they were."""
        task = await _stage_task(db_session)
        queue = FakeQueue()
        queue.enqueue_task(_payload(task))
        assert await set_sending_paused(db_session, False) is False
        await db_session.commit()

        with pytest.raises(QueueClearError) as exc_info:
            await clear_queue(db_session, queue)

        assert exc_info.value.code == CLEAR_REQUIRES_PAUSE
        assert queue.tasks == [_payload(task)]
        fresh = await db_session.get(NotificationTask, task.id)
        assert fresh.send_outcome is None
        assert fresh.status == "queued"


class TestClearOnPause:
    async def test_clears_queue_and_closes_roots(self, db_session) -> None:
        """Paused (the settings default): each record's task is cleared
        the cap-out way — ``failed`` + the chain root closes
        ``not_sent`` — the reason lands in the attempt journal of the
        cleared task, the records leave the queue, the answer is N."""
        first = await _stage_task(db_session)
        second = await _stage_task(db_session)
        queue = FakeQueue()
        queue.enqueue_task(_payload(first))
        queue.enqueue_task(_payload(second))

        cleared = await clear_queue(db_session, queue)

        assert cleared == 2
        assert queue.tasks == []
        for task in (first, second):
            row = await _refresh(db_session, task)
            assert row.status == "failed"
            assert row.send_outcome == "not_sent"
            attempts = await _attempts(db_session, task.id)
            assert len(attempts) == 1
            assert attempts[0].stage == "failed"
            assert attempts[0].error == CLEAR_REASON
            assert attempts[0].channel == "telegram"

    async def test_duplicate_records_of_one_task_clear_once(
        self, db_session
    ) -> None:
        """The re-enqueue history leaves several records of one task in
        the stream: the task is cleared ONCE — one reason row, one
        ``failed`` — while every record leaves the queue."""
        task = await _stage_task(db_session)
        queue = FakeQueue()
        queue.enqueue_task(_payload(task))
        queue.enqueue_task(_payload(task))

        cleared = await clear_queue(db_session, queue)

        assert cleared == 2
        assert queue.tasks == []
        row = await _refresh(db_session, task)
        assert row.status == "failed"
        assert row.send_outcome == "not_sent"
        assert len(await _attempts(db_session, task.id)) == 1

    async def test_already_outcome_chain_untouched(self, db_session) -> None:
        """A ``sent`` chain is never re-closed (first-sent-wins): no
        second outcome, no reason row, the row keeps its status — its
        stale stream record still leaves the queue (it was already
        delivered)."""
        sent = await _stage_task(
            db_session, status="sent", send_outcome="sent"
        )
        queued = await _stage_task(db_session)
        queue = FakeQueue()
        queue.enqueue_task(_payload(sent))
        queue.enqueue_task(_payload(queued))

        cleared = await clear_queue(db_session, queue)

        assert cleared == 2
        assert queue.tasks == []
        row = await _refresh(db_session, sent)
        assert row.send_outcome == "sent"
        assert row.status == "sent"
        assert await _attempts(db_session, sent.id) == []
        closed = await _refresh(db_session, queued)
        assert closed.status == "failed"
        assert closed.send_outcome == "not_sent"

    async def test_second_clear_returns_zero(self, db_session) -> None:
        """Idempotent: the emptied queue answers 0 and touches nothing —
        the cleared tasks keep their terminal state."""
        task = await _stage_task(db_session)
        queue = FakeQueue()
        queue.enqueue_task(_payload(task))
        assert await clear_queue(db_session, queue) == 1

        assert await clear_queue(db_session, queue) == 0
        row = await _refresh(db_session, task)
        assert row.status == "failed"
        assert row.send_outcome == "not_sent"
        assert len(await _attempts(db_session, task.id)) == 1

    async def test_inflight_sibling_keeps_chain_open(self, db_session) -> None:
        """The SAME #570 close rule: a live sibling (queued — its own
        record is not in the snapshot) keeps the chain OPEN — the root
        outcome stays NULL (the sibling delivers on unpause and its
        terminal report closes the chain) — while the cleared root task
        itself is dead: ``failed`` with the reason row."""
        root = await _stage_task(db_session)
        sibling = await _stage_task(
            db_session,
            channel="sms",
            root_task_id=root.id,
            parent_task_id=root.id,
        )
        queue = FakeQueue()
        queue.enqueue_task(_payload(root))

        cleared = await clear_queue(db_session, queue)

        assert cleared == 1
        assert queue.tasks == []
        cleared_root = await _refresh(db_session, root)
        assert cleared_root.status == "failed"
        assert cleared_root.send_outcome is None
        assert len(await _attempts(db_session, root.id)) == 1
        live = await _refresh(db_session, sibling)
        assert live.status == "queued"
        assert live.send_outcome is None
        assert await _attempts(db_session, sibling.id) == []


class TestClearRaceWindow:
    async def test_record_inserted_after_snapshot_survives(
        self, db_session
    ) -> None:
        """The dispatcher's insert between the snapshot and the delete
        (§3.5, one-record window): the fresh record is not in the
        snapshot — neither closed nor deleted — stays in the queue and
        delivers normally later."""
        first = await _stage_task(db_session)
        second = await _stage_task(db_session)
        late = await _stage_task(db_session)
        queue = _StaleSnapshotQueue()
        queue.enqueue_task(_payload(first))
        queue.enqueue_task(_payload(second))
        queue.freeze_snapshot()
        # The dispatcher's insert AFTER the snapshot (XADD during the clear).
        queue.enqueue_task(_payload(late))

        cleared = await clear_queue(db_session, queue)

        assert cleared == 2
        assert queue.tasks == [_payload(late)]
        late_row = await _refresh(db_session, late)
        assert late_row.send_outcome is None
        assert late_row.status == "queued"
        assert await _attempts(db_session, late.id) == []
        for closed in (first, second):
            row = await _refresh(db_session, closed)
            assert row.status == "failed"
            assert row.send_outcome == "not_sent"


class TestJournalVisibility:
    async def test_cleared_delivery_reads_back_with_outcome_and_reason(
        self, db_session
    ) -> None:
        """The delivery journal stays honest (§3.5): the cleared chain
        reads back with state ``not_sent`` and ``last_error`` = the
        clear reason — nothing disappears silently."""
        task = await _stage_task(db_session)
        queue = FakeQueue()
        queue.enqueue_task(_payload(task))
        assert await clear_queue(db_session, queue) == 1

        item = await get_delivery(db_session, task.id)

        assert item is not None
        assert item["state"] == "not_sent"
        assert item["last_error"] == CLEAR_REASON
