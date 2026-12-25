"""The operator «clear the queue» service (#818, spec §3.5) — the real
RedisQueue contour: XRANGE snapshot / XDEL mechanics over the real
streams (the FakeQueue unit contour is ``test_notification_queue_clear.py``).

Covered (spec §3.5 contract over the real transport):

* paused → the snapshot records leave the stream (XRANGE reads empty
  after the clear), the chain roots close ``not_sent`` with the journal
  reason, the answer is N;
* not paused → the stable-code rejection, the stream is untouched;
* the one-record race window: a record the dispatcher inserts after the
  snapshot is NOT deleted (deletion is by snapshot ids only) and its
  task row is NOT closed — it stays in the stream and delivers normally;
* a second clear over the emptied stream answers 0.

Marked ``redis`` with the declarative ``REDIS_URL`` guard (§3.6): each
test works in its own key-prefix workspace (``contour`` fixture) and
cleans up after itself.
"""

from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import pytest

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.domain_events.models import DomainEvent
from src.notification.models import NotificationTask
from src.notification.queue_clear import QueueClearError, clear_queue
from src.notification.redis_queue import TASKS_STREAM
from src.notification.settings import set_sending_paused
from tests.notification_redis_support import (
    RedisContour,
    contour_fixture,
    make_task,
    redis_marks,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

pytestmark = redis_marks

contour = contour_fixture()  # per-test isolated workspace fixture (§3.6)


async def _stage_task(db_session: AsyncSession) -> NotificationTask:
    """One queued channel task row (the local staging analogue of the
    dispatcher suite's helpers — the FK pragma needs the event row)."""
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
        address="+79990001122",
        payload={},
        template_id=str(uuid.uuid4()),
        template_body="Готовый текст",
    )
    db_session.add(task)
    await db_session.commit()
    return task


def _stream_entries(contour: RedisContour) -> list[tuple[str, dict[str, str]]]:
    """Every entry currently in the contour's task stream (XRANGE)."""
    return contour.client.xrange(f"{contour.prefix}{TASKS_STREAM}", min="-", max="+")  # type: ignore[return-value]


def _stream_task_ids(contour: RedisContour) -> list[str]:
    return [json.loads(fields["payload"])["task_id"] for _id, fields in _stream_entries(contour)]


class _StaleSnapshotQueue:
    """The one-record race window (§3.5) over the real queue: the
    snapshot is frozen BEFORE the dispatcher's insert, the delete still
    goes to the real stream — only the snapshot ids are deleted."""

    def __init__(self, inner: Any, stale: list[tuple[str, dict[str, Any]]]) -> None:
        self._inner = inner
        self._stale = stale

    def snapshot_task_records(self) -> list[tuple[str, dict[str, Any]]]:
        return self._stale

    def delete_task_records(self, entry_ids: list[str]) -> int:
        return self._inner.delete_task_records(entry_ids)


class TestClearOnPause:
    async def test_snapshot_records_deleted_and_roots_closed(
        self, db_session, contour
    ) -> None:
        """Paused: both records leave the stream, both roots close
        ``not_sent`` with the reason row, the answer is N = 2."""
        first = await _stage_task(db_session)
        second = await _stage_task(db_session)
        queue = contour.queue()
        queue.enqueue_task(make_task(first.id))
        queue.enqueue_task(make_task(second.id))

        cleared = await clear_queue(db_session, queue)

        assert cleared == 2
        assert _stream_task_ids(contour) == []
        for task in (first, second):
            row = await db_session.get(NotificationTask, task.id)
            assert row.send_outcome == "not_sent"


class TestClearRequiresPause:
    async def test_not_paused_rejection_keeps_stream(
        self, db_session, contour
    ) -> None:
        """The 409 path over the real queue: the refusal happens before
        any Redis touch — the records stay deliverable."""
        task = await _stage_task(db_session)
        queue = contour.queue()
        queue.enqueue_task(make_task(task.id))
        assert await set_sending_paused(db_session, False) is False
        await db_session.commit()

        try:
            await clear_queue(db_session, queue)
        except QueueClearError as exc:
            assert exc.code == "NOTIFICATION_QUEUE_CLEAR_REQUIRES_PAUSE"
        else:
            pytest.fail("clear without pause must be rejected")

        assert _stream_task_ids(contour) == [task.id]
        row = await db_session.get(NotificationTask, task.id)
        assert row.send_outcome is None


class TestClearRaceWindow:
    async def test_record_inserted_after_snapshot_survives(
        self, db_session, contour
    ) -> None:
        """The dispatcher's XADD between the snapshot and the delete:
        the fresh record is not in the snapshot — it stays in the stream
        and its task row stays untouched (delivered normally later)."""
        first = await _stage_task(db_session)
        late = await _stage_task(db_session)
        queue = contour.queue()
        queue.enqueue_task(make_task(first.id))
        stale = queue.snapshot_task_records()
        # The dispatcher's insert AFTER the snapshot (§3.5, one-record window).
        queue.enqueue_task(make_task(late.id))

        cleared = await clear_queue(db_session, _StaleSnapshotQueue(queue, stale))

        assert cleared == 1
        assert _stream_task_ids(contour) == [late.id]
        late_row = await db_session.get(NotificationTask, late.id)
        assert late_row.send_outcome is None
        assert late_row.status == "queued"


class TestClearIdempotent:
    async def test_second_clear_answers_zero(self, db_session, contour) -> None:
        """The emptied stream answers 0 — no second close, no error."""
        task = await _stage_task(db_session)
        queue = contour.queue()
        queue.enqueue_task(make_task(task.id))
        assert await clear_queue(db_session, queue) == 1

        assert await clear_queue(db_session, queue) == 0
        assert _stream_task_ids(contour) == []
