"""The operator «clear the queue» service (#818, spec §3.5).

The admin API's destructive queue reset — the SERVICE half; the endpoint
wiring is a separate dispatch. Only meaningful while the stop-crane is
PAUSED: the worker claims nothing, so every record of the stream
``notification:tasks`` is unclaimed backlog and the consumer race is
excluded by construction. Not paused → :class:`QueueClearError` with the
stable code ``NOTIFICATION_QUEUE_CLEAR_REQUIRES_PAUSE`` — the API maps
it to HTTP 409 «сначала поставьте паузу» (the
:class:`~src.notification.scenarios.ManualResendError` idiom).

Mechanism (§3.5, the steps in order):

1. snapshot the record ids of ``notification:tasks`` (XRANGE — via the
   queue port, never Redis directly);
2. for each record: clear ITS task the SAME way the re-enqueue cap-out
   (#570) clears a dead task — ``task.status = "failed"`` + the chain
   ROOT closes ``not_sent`` through ``dispatcher._close_exhausted_chain``
   (an outcome-NULL root with nothing else in flight; ``sent`` is never
   overwritten — first-sent-wins; an already-outcome'd chain is left
   untouched entirely). Failing the task is load-bearing, not cosmetics:
   a left-``queued`` row would be RE-ENQUEUED by the dispatcher's sweep
   (its cycles run during the pause — only the worker gates on the
   crane), resurrecting a cleared task into the stream. The human
   reason «очищено оператором» lands in the append-only attempt journal
   of the cleared task — the reason has no task column, the journal is
   its home (the same rule as the cap-out close);
3. commit the closes, THEN delete the snapshot records (XDEL) — the
   dispatcher's combined DB+Redis canon (``apply_status_event``:
   the result commits before the transport side-effect). A crash in
   between leaves closed roots whose records still deliver on unpause —
   first-sent-wins then corrects the outcome to ``sent``: no silent
   loss, the journal stays honest; a repeated clear deletes the
   leftovers.

Race window (§3.5, one record): a task the dispatcher inserts AFTER the
snapshot carries a fresh entry id — it is not in the snapshot, is
neither closed nor deleted, stays in the stream and is delivered
normally later. Deletion is BY SNAPSHOT IDS ONLY, never a stream-wide
wipe.

Returns the number of deleted stream records N (the API answers
``{cleared: N}``); the operator's confirm dialog counts the same unit
(XLEN, the settings endpoint).
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from src.notification.dispatcher import _chain_root, _close_exhausted_chain
from src.notification.models import NotificationTask, NotificationTaskAttempt
from src.notification.settings import get_sending_paused
from src.util.utc import utc_now

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from src.notification.queue import NotificationQueue, TaskPayload

#: The notification family logger convention ("memo.notification.<module>").
logger = logging.getLogger("memo.notification.queue_clear")

#: Stable rejection code: the clear is refused while the stop-crane is
#: open — the API maps it to HTTP 409 «сначала поставьте паузу».
CLEAR_REQUIRES_PAUSE = "NOTIFICATION_QUEUE_CLEAR_REQUIRES_PAUSE"

#: The journal reason of a cleared task (spec §3.5 verbatim).
CLEAR_REASON = "очищено оператором"


class QueueClearError(Exception):
    """A stable domain error for the administrator's queue-clear API
    (the ``ManualResendError`` idiom: the code travels, the API maps it
    to an HTTP status)."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


async def clear_queue(session: AsyncSession, queue: NotificationQueue) -> int:
    """Close every snapshot record's chain root with ``not_sent`` +
    the journal reason, delete the snapshot records, return N.

    Commits the DB closes itself (the combined DB+Redis service canon —
    the route needs no commit); the XDEL follows the commit. Raises
    :class:`QueueClearError` with ``CLEAR_REQUIRES_PAUSE`` when the
    stop-crane is open — nothing is read, closed or deleted then.
    """
    if not await get_sending_paused(session):
        raise QueueClearError(CLEAR_REQUIRES_PAUSE)
    records = queue.snapshot_task_records()
    if not records:
        return 0
    entry_ids = [entry_id for entry_id, _payload in records]
    handled_tasks: set[str] = set()
    for _entry_id, payload in records:
        task = await _snapshot_task(session, payload)
        if task is None or task.channel is None:
            continue
        if task.id in handled_tasks:
            # A second stream record of the same task (the re-enqueue
            # history leaves duplicates in the stream): the task is
            # cleared once.
            continue
        root = await _chain_root(session, task)
        if root.send_outcome is not None:
            # First-sent-wins: a chain with a PROVED outcome (its record
            # is a stale already-delivered duplicate) is left untouched.
            continue
        handled_tasks.add(task.id)
        # The #570 cap-out shape: the task's record is gone, the task is
        # dead — ``failed`` keeps the re-enqueue sweep (running during
        # the pause) from resurrecting it; the chain root closes by the
        # SAME rule (an in-flight sibling keeps the chain open — its own
        # record delivers on unpause and its terminal report closes it).
        task.status = "failed"
        session.add(
            NotificationTaskAttempt(
                task_id=task.id,
                channel=task.channel,
                stage="failed",
                outcome=None,
                error=CLEAR_REASON,
                sent_text=None,
                occurred_at=utc_now(),
            )
        )
        await _close_exhausted_chain(session, task)
    await session.commit()
    deleted = queue.delete_task_records(entry_ids)
    logger.info(
        "notification queue clear: %d task(s) cleared, %d record(s) deleted",
        len(handled_tasks),
        deleted,
    )
    return deleted


async def _snapshot_task(
    session: AsyncSession, payload: TaskPayload
) -> NotificationTask | None:
    """The task row behind a snapshot record — ``None`` when the record
    is brak (no usable ``task_id``) or the row is gone (the DB is the
    source of truth; there is nothing to close, and the record itself
    is still deleted by the caller)."""
    task_id = payload.get("task_id") if isinstance(payload, dict) else None
    if not isinstance(task_id, str) or not task_id:
        return None
    return await session.get(NotificationTask, task_id)
