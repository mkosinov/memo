"""GH #818 Task 5 (spec §3.7/§3.8) — the canary command
(``python -m src.notification.canary``): ONE trial delivery through the
штатный pipeline, working while the stop-crane is PAUSED.

Covered (spec §4 scenario 3 and the refusal contract of §3.8):

- refusals put NOTHING into the queue: the subsystem flags off (the
  trio's quiet-exit flags — sending into nowhere is forbidden), the
  recipient unset/invalid («получатель не настроен» — the NORMAL stage
  answer, §3.7), the worker heartbeat missing/stale («worker не живой —
  проверь compose ps»); the phone is MASKED in every printed line
  (last 4 digits visible, the full value never appears);
- the success path THROUGH the real loop, on the pause (the bypass:
  the canary-pass control key gets the stream entry id, the worker's
  targeted claim delivers ONLY the canary task — the seeded backlog
  stays untouched — and the dispatcher's status cycle closes the
  chain): the verdict is «доставлено», exit 0, the attempts + the
  derived ``sent`` outcome live in the DB journal, the pass key is
  cleared; the crane OPEN — the same success through normal claiming
  (the pass key is redundant) and also cleared;
- the bounded budget: no worker → the timeout verdict with the runbook
  hint, exit 1, the task row stays ``queued`` (it may still deliver
  later), and the aborted canary leaves NO open pass (the ``finally``
  clears the key);
- one command = one task: exactly one anchor event + one task row.
"""

import asyncio
import time
import uuid
from collections.abc import Callable

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

import src.models  # noqa: F401 — registration first (the dispatcher test idiom)
from src.core.config import settings
from src.domain_events.models import DomainEvent
from src.notification import canary, dispatcher, worker
from src.notification.channels.mock import InMemoryRecorder, MockChannel
from src.notification.channels.telegram import telegram_random_id
from src.notification.models import NotificationTask, NotificationTaskAttempt
from src.notification.queue import FakeQueue, TaskPayload

pytestmark = pytest.mark.integration

#: The test recipient — masked in output as the last-4-digits form.
PHONE = "+79991234567"
PHONE_MASKED = "********4567"


# ── seams and helpers ────────────────────────────────────────────────────────


def _enable(monkeypatch: pytest.MonkeyPatch, *, phone: str | None = PHONE) -> None:
    """The enabled pipeline for the canary checks: the trio flags on and
    the admin phone set."""
    monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", True)
    monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", True)
    monkeypatch.setattr(settings, "TELEGRAM_ADMIN_PHONE", phone)


class _FakeHeartbeat:
    """The ``HeartbeatReader`` seam: a canned ``GET`` returning the
    canned value (a fresh unix beat when ``alive``)."""

    def __init__(self, value: str | None) -> None:
        self.value = value

    def get(self, name: str) -> str | None:
        return self.value


def _alive_heartbeat() -> _FakeHeartbeat:
    return _FakeHeartbeat(str(int(time.time())))


def _backlog_payload(task_id: str, address: str) -> TaskPayload:
    """A VALID §4.2 telegram payload — the paused-backlog stand-in that
    must stay untouched while the canary passes."""
    return {
        "task_id": task_id,
        "channel": "telegram",
        "address": address,
        "payload": {},
        "template_id": None,
        "template_body": "Накопленный бэклог — не трогать",
        "template_channel": None,
        "root_task_id": task_id,
        "created_at": "2026-12-22T10:00:00Z",
        "telegram_random_id": telegram_random_id(task_id),
        "supported_receipts": ["read"],
        "supports_idempotent_retry": True,
    }


async def _until(condition: Callable[[], bool], *, what: str, timeout: float = 5.0) -> None:
    """Poll ``condition`` every 10 ms until true — the worker-test
    polling idiom (the unit contour never sleeps real seconds)."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not condition():
        if loop.time() > deadline:
            raise AssertionError(f"timeout waiting for {what}")
        await asyncio.sleep(0.01)


async def _count(session_factory, model, *where) -> int:
    async with session_factory() as session:
        return len((await session.execute(select(model).where(*where))).scalars().all())


def _fast_wait(monkeypatch: pytest.MonkeyPatch, *, wait: float = 5.0) -> None:
    """Shrink the outcome budget for the test clock (module constants —
    deliberately not settings)."""
    monkeypatch.setattr(canary, "CANARY_WAIT_SECONDS", wait)
    monkeypatch.setattr(canary, "CANARY_POLL_SECONDS", 0.01)


# ── refusals: nothing enters the queue, the phone never leaks ────────────────


class TestRefusals:
    async def test_subsystem_off_notification_flag(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", False)
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", True)
        queue = FakeQueue()

        code = await canary.run_canary(queue=queue, heartbeat=_alive_heartbeat())

        assert code == canary.EXIT_FAILED
        out = capsys.readouterr()
        assert "подсистема оповещений выключена" in out.err
        assert "NOTIFICATION_ENABLED=False" in out.err
        assert queue.tasks == []  # nothing enqueued
        assert queue.read_canary_pass() is None  # no pass opened

    async def test_subsystem_off_domain_events_flag(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", True)
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", False)
        queue = FakeQueue()

        code = await canary.run_canary(queue=queue, heartbeat=_alive_heartbeat())

        assert code == canary.EXIT_FAILED
        assert "подсистема оповещений выключена" in capsys.readouterr().err
        assert queue.tasks == []

    async def test_recipient_unset_is_the_normal_stage_answer(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        _enable(monkeypatch, phone=None)
        queue = FakeQueue()

        code = await canary.run_canary(queue=queue, heartbeat=_alive_heartbeat())

        assert code == canary.EXIT_FAILED
        out = capsys.readouterr()
        assert "получатель не настроен" in out.err
        assert "TELEGRAM_ADMIN_PHONE не задан" in out.err
        assert queue.tasks == []
        assert queue.read_canary_pass() is None

    async def test_recipient_invalid_is_masked(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        invalid = "79991234567"  # no leading + — malformed
        _enable(monkeypatch, phone=invalid)
        queue = FakeQueue()

        code = await canary.run_canary(queue=queue, heartbeat=_alive_heartbeat())

        assert code == canary.EXIT_FAILED
        out = capsys.readouterr()
        assert "получатель не настроен" in out.err
        assert "*******4567" in out.err  # the mask keeps the last 4 digits
        assert invalid not in out.err  # the full value never appears
        assert queue.tasks == []

    async def test_worker_dead_refusal_with_masked_phone(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        _enable(monkeypatch)
        queue = FakeQueue()

        code = await canary.run_canary(
            queue=queue, heartbeat=_FakeHeartbeat(None)  # the key is missing
        )

        assert code == canary.EXIT_FAILED
        out = capsys.readouterr()
        assert "worker не живой — проверь compose ps" in out.err
        assert "в очередь ничего не поставлено" in out.err
        assert PHONE_MASKED in out.err
        assert PHONE not in out.err
        assert queue.tasks == []
        assert queue.read_canary_pass() is None

    async def test_worker_stale_heartbeat_refusal(
        self, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
    ) -> None:
        _enable(monkeypatch)
        stale = _FakeHeartbeat(str(int(time.time()) - 10_000))
        queue = FakeQueue()

        code = await canary.run_canary(queue=queue, heartbeat=stale)

        assert code == canary.EXIT_FAILED
        assert "worker не живой" in capsys.readouterr().err
        assert queue.tasks == []

    async def test_usage_rejects_arguments(self, capsys: pytest.CaptureFixture[str]) -> None:
        code = await canary.main(["extra"])
        assert code == canary.EXIT_USAGE
        assert canary.USAGE_LINE in capsys.readouterr().err


# ── the success path through the real loop ──────────────────────────────────


class TestSuccessPath:
    async def test_delivered_while_paused_backlog_untouched(
        self,
        db_engine,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        """The bypass (spec §3.8): on PAUSE the seeded backlog stays
        unclaimed, the pass key routes ONLY the canary task through the
        targeted claim, the dispatcher closes the chain — verdict
        «доставлено», exit 0, the journal carries the attempts."""
        _enable(monkeypatch)
        _fast_wait(monkeypatch)
        factory = async_sessionmaker(db_engine, expire_on_commit=False)
        queue = FakeQueue()
        queue.write_sending_paused(True)
        backlog = _backlog_payload(str(uuid.uuid4()), "+70000000001")
        queue.enqueue_task(backlog)

        recorder = InMemoryRecorder()
        channels = {"telegram": MockChannel(recorder)}

        process = asyncio.create_task(
            canary.run_canary(
                session_factory=factory, queue=queue, heartbeat=_alive_heartbeat()
            )
        )
        # the pass key is set AFTER the enqueue — the worker may claim
        await _until(lambda: queue.read_canary_pass() is not None, what="the pass key")
        out_mid = capsys.readouterr()
        assert PHONE_MASKED in out_mid.out
        assert PHONE not in out_mid.out
        assert "пауза" in out_mid.out  # the crane state line

        await worker.delivery_once(queue, channels, asyncio.Event())
        await dispatcher.statuses_once(factory, queue)

        code = await process
        out = capsys.readouterr()
        assert code == canary.EXIT_SENT
        assert "доставлено" in out.out

        # ONLY the canary task was delivered — the backlog untouched
        assert len(recorder.deliveries) == 1
        delivery = recorder.deliveries[0]
        assert delivery["address"] == PHONE
        assert "Canary" in delivery["text"]
        assert queue.tasks == [backlog]  # unclaimed, waiting for the release
        queue.reclaim_hanging_tasks()
        assert queue.tasks == [backlog]  # and not hidden in a PEL either
        assert queue.read_canary_pass() is None  # the pass closed behind it

        task_id = delivery["text"].rsplit(" ", 1)[1]
        async with factory() as session:
            task = await session.get(NotificationTask, task_id)
        assert task is not None
        assert task.status == "sent"
        assert task.send_outcome == "sent"
        assert task.channel == "telegram"
        assert task.scenario == canary.CANARY_SCENARIO
        assert await _count(
            factory, NotificationTaskAttempt, NotificationTaskAttempt.task_id == task_id
        ) == 2  # sending + sent
        # one command = one task: exactly one anchor event and one row
        assert await _count(
            factory, NotificationTask, NotificationTask.scenario == canary.CANARY_SCENARIO
        ) == 1
        assert await _count(
            factory, DomainEvent, DomainEvent.type == canary.CANARY_EVENT_TYPE
        ) == 1

    async def test_delivered_while_open_through_normal_claiming(
        self,
        db_engine,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        """Crane OPEN: normal claiming picks the canary task like any
        task (the pass key is redundant) — same verdict, and the pass
        key is still cleaned up."""
        _enable(monkeypatch)
        _fast_wait(monkeypatch)
        factory = async_sessionmaker(db_engine, expire_on_commit=False)
        queue = FakeQueue()
        queue.write_sending_paused(False)
        recorder = InMemoryRecorder()
        channels = {"telegram": MockChannel(recorder)}

        process = asyncio.create_task(
            canary.run_canary(
                session_factory=factory, queue=queue, heartbeat=_alive_heartbeat()
            )
        )
        await _until(lambda: queue.read_canary_pass() is not None, what="the pass key")
        await worker.delivery_once(queue, channels, asyncio.Event())
        await dispatcher.statuses_once(factory, queue)

        code = await process
        assert code == canary.EXIT_SENT
        assert "доставлено" in capsys.readouterr().out
        assert len(recorder.deliveries) == 1
        assert queue.tasks == []  # claimed and acked the normal way
        assert queue.read_canary_pass() is None


# ── the bounded budget: timeout leaves no open pass ─────────────────────────


class TestTimeout:
    async def test_budget_exhaustion_verdict_and_closed_pass(
        self,
        db_engine,
        monkeypatch: pytest.MonkeyPatch,
        capsys: pytest.CaptureFixture[str],
    ) -> None:
        """No worker comes: the budget runs out — the timeout verdict
        with the runbook hint, exit 1, the task stays queued (it may
        still deliver later), and the aborted canary leaves NO open
        pass."""
        _enable(monkeypatch)
        _fast_wait(monkeypatch, wait=0.05)
        factory = async_sessionmaker(db_engine, expire_on_commit=False)
        queue = FakeQueue()
        queue.write_sending_paused(True)

        code = await canary.run_canary(
            session_factory=factory, queue=queue, heartbeat=_alive_heartbeat()
        )

        assert code == canary.EXIT_FAILED
        out = capsys.readouterr().out
        assert "время ожидания" in out
        assert "доставиться позже" in out
        assert "notifications-runbook.md" in out
        assert "создана и в очереди" in out  # the task WAS enqueued
        assert queue.read_canary_pass() is None  # the finally closed the pass
        assert len(queue.tasks) == 1  # the queued canary task (may deliver later)
        assert await _count(
            factory,
            NotificationTask,
            NotificationTask.scenario == canary.CANARY_SCENARIO,
            NotificationTask.status == "queued",
        ) == 1
