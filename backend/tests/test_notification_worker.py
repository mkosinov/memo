"""GH #484 Task 5 (part 3 of the notify family #476; spec §3.1/§3.3/
§3.7) — the worker PROCESS: startup checks, the delivery loop, ack
after the statuses.

Unit contour only — no Redis (the S9 invariant: the whole worker
contract runs under ``-m "not redis"`` without ``REDIS_URL``), no DB,
no real retry pauses (``NOTIFICATION_SEND_RETRIES=1`` in the process tests —
the pause matrix of the core is Task 4's SleepSpy coverage):

- disabled subsystem → journal line + quiet exit 0 (unchanged);
- startup order: parse priority → validate LOUDLY (an unregistered name
  → ``SystemExit(2)`` with the stable registry message BEFORE the group
  is created) → transport gate (``connect_or_exit`` carries
  ``reclaim_min_idle_ms = NOTIFICATION_REENQUEUE_AFTER × 1000``) → injected
  or built channel instances → ``ensure_worker_group`` →
  ``reclaim_hanging_tasks`` → signal handlers → ``run_loop("delivery")``;
- one iteration: claim → validate (brak → identifiers-only journal +
  ack, no status; the batch continues) → the §3.4 core with statuses
  published through the queue seam → ack AFTER the statuses; the batch
  ends with the periodic hanging-task reclaim;
- ``NotificationTransportError`` from ``publish_status`` aborts the iteration
  (the record keeps its delivery ticket — not acked, the periodic
  reclaim returns it) and does NOT kill the process: the ``run_loop``
  guard journals it, a healed queue delivers on a later iteration;
- the S9 mixed matrix through the REAL process: first-attempt success,
  fallback after an exhausted transport budget, ``app_error`` final
  ``not_delivered``, a brak payload, a runtime ``unknown_channel``
  entry — deliveries recorded, full status chains, everything acked;
- ``__main__`` propagates the gates' exit codes (the registry gate
  fires BEFORE the transport gate; disabled → 0).

US-5 (#854): the FULL confirmation text assembles on the NEW snapshot
shape through the delivery loop — the human date line, ``fmt_time``,
the guests count, the per-tariff price list and the location payment
reach the transmitted text (key-substring assertions; exact whitespace
is the owner's acceptance call).
"""

import asyncio
import contextlib
import os
import subprocess
import sys
from collections.abc import Callable
from typing import Any

import pytest
from pydantic import SecretStr

from src.core.config import settings
from src.notification import worker
from src.notification.assembly import validate_template_body
from src.notification.channels.limits import ChannelLimiter
from src.notification.channels.mock import InMemoryRecorder, MockChannel
from src.notification.channels.registry import NOT_REGISTERED_MESSAGE
from src.notification.queue import FakeQueue, StatusEvent, TaskPayload
from src.notification.redis_queue import (
    TRANSPORT_NOT_CONFIGURED_MESSAGE,
    NotificationTransportError,
    sending_paused_from_mirror,
)
from tests.conftest import BACKEND_DIR
from tests.notification_redis_support import capture_notification_logs

pytestmark = pytest.mark.unit

_WORKER_LOGGER = "memo.notification.worker"

#: A ready (§4.2) notification text — the leak probe of every journal
#: assertion: bodies never reach the worker's log.
TEXT = "Готовый текст оповещения: мастер-класс в субботу"

# ── US-5 (#854): the full confirmation text on the NEW snapshot shape ────────

#: A grammar-valid FULL confirmation template: every #854 variable — the
#: human date line, ``fmt_time``, the guests count, the service price
#: list loop (``service.tariffs``) and the location payment line.
_FULL_BODY = (
    "Здравствуйте! Вы записаны на «{{ service.title }}» — "
    "{{ activity.date_line }}, {{ activity.start | fmt_time }} "
    "(длительность {{ activity.duration }} мин), гостей: {{ seats }}. "
    "{% if service.tariffs %}Прайс:{% for t in service.tariffs %} "
    "«{{ t.title }}» — {{ t.price | money }};{% endfor %}{% endif %} "
    "Оплата: {{ location.payment }}."
)

#: The §4.1 render data in the #854 snapshot shape (frozen values; the
#: NBSP in the expected money lines comes from the ``money`` filter).
_FULL_PAYLOAD: dict[str, Any] = {
    "event": {"type": "new_record", "occurred_at": "2026-11-19T10:00:00Z", "record_id": "r-854"},
    "client": {"id": "c-854", "name": "Анна", "phone": "+79990001122"},
    "activity": {
        "start": "2026-11-19T17:00:00",
        "duration": 60,
        "date_line": "СЕГОДНЯ, Четверг, 19 ноября",
    },
    "service": {
        "title": "Гончарный мастер-класс",
        "tariffs": [
            {"title": "Взрослый", "price": 3500},
            {"title": "Детский", "price": 2500},
        ],
    },
    "tariffs": [{"title": "Взрослый", "price": 3500}],
    "total_price": 3500,
    "seats": 2,
    "location": {
        "title": "Студия «Горы»",
        "address": "ул. Ленина, 1",
        "payment": "наличными или картой в студии",
        "map_url": None,
    },
    "master": {"name": "Иванова Мария"},
}

#: Unreachable endpoint: nothing listens on port 1; localhost refusal is
#: immediate. Credentials in the URL double as a leak probe.
_UNREACHABLE_URL = "redis://default:topsecret@127.0.0.1:1/0"
_SECRET = "topsecret"


# ── builders and seams ───────────────────────────────────────────────────────


def _entry(name: str, address: str) -> dict[str, str]:
    return {"name": name, "address": address}


def _task(
    task_id: str = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9c01",
    channel: str = "mock",
    address: str = "+79990001122",
    *,
    brak: bool = False,
    **overrides: Any,
) -> TaskPayload:
    """A family §4.2 rev.5 payload (ONE channel, frozen render data +
    template — the literal template keeps the assembled text == TEXT);
    ``task_id`` — the live seam spelling: a UUID String(36)
    (``NotificationTask.id``, AbstractModel PK — ints are brak, #484
    follow-up). ``brak=True`` → a payload violating the shape (the
    brak-path probe). ``**overrides`` — deep keys of the same shape
    (``template_body``/``payload``), the US-5 full-text seam."""
    if brak:
        return {
            "task_id": task_id,
            "channel": "",
            "created_at": "2026-10-23T10:00:00Z",
            }
    task: TaskPayload = {
        "task_id": task_id,
        "channel": channel,
        "address": address,
        "payload": {},
        "template_id": "06bd742e-56a7-4e4e-9f0e-3d5c0b6a1e11",
        "template_body": TEXT,
        "root_task_id": task_id,
        "created_at": "2026-10-23T10:00:00Z",
    }
    task.update(overrides)
    return task


def _status_item() -> dict:
    return {
        "task_id": "irrelevant",
        "stage": "sending",
        "channel": "telegram",
        "outcome": None,
        "error": None,
        "sent_text": None,
        "occurred_at": "2026-10-20T10:00:05Z",
    }


def _inbound_item() -> dict:
    return {"channel": "telegram", "text": "hi"}


def _mock_channels() -> tuple[dict[str, MockChannel], InMemoryRecorder]:
    recorder = InMemoryRecorder()
    return {"mock": MockChannel(recorder)}, recorder


def _enable(monkeypatch: pytest.MonkeyPatch, *, priority: str = "mock") -> None:
    """The unit contour's enabled worker: mock priority, a fast poll,
    a single-attempt budget (no retry pauses on the real clock seam)."""
    monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", True)
    monkeypatch.setattr(settings, "NOTIFICATION_CHANNEL_PRIORITY", priority)
    monkeypatch.setattr(settings, "NOTIFICATION_POLL_INTERVAL", 0.01)
    monkeypatch.setattr(settings, "NOTIFICATION_SEND_RETRIES", 1)


def _capture_stop(monkeypatch: pytest.MonkeyPatch) -> dict[str, asyncio.Event]:
    """Spy the signal-handler installation and capture the stop-event —
    no real signals in tests; the event stays settable from the test."""
    captured: dict[str, asyncio.Event] = {}

    def spy(stop: asyncio.Event) -> None:
        captured["stop"] = stop

    monkeypatch.setattr(worker, "install_signal_handlers", spy)
    return captured


async def _until(condition: Callable[[], bool], *, what: str, timeout: float = 5.0) -> None:
    """Poll ``condition`` every 10 ms until true — fails loudly with
    ``what`` on timeout (the unit contour never sleeps real seconds)."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while not condition():
        if loop.time() > deadline:
            raise AssertionError(f"timeout waiting for {what}")
        await asyncio.sleep(0.01)


async def _join_worker(process: asyncio.Task, stop: asyncio.Event | None) -> None:
    """Set the captured stop-event (if any) and await the process task —
    the cleanup path of every real-loop test (idempotent)."""
    if stop is not None:
        stop.set()
    with contextlib.suppress(Exception):
        await asyncio.wait_for(process, timeout=5.0)


class RecordingQueue(FakeQueue):
    """FakeQueue + the startup/loop-duty ledger: which worker-side duty
    calls arrived and in what order (the group must exist BEFORE the
    loop starts; the periodic reclaim runs after every batch)."""

    def __init__(self) -> None:
        super().__init__()
        self.duty_calls: list[str] = []

    def ensure_worker_group(self) -> None:
        self.duty_calls.append("ensure_worker_group")

    def reclaim_hanging_tasks(self) -> None:
        self.duty_calls.append("reclaim_hanging_tasks")
        super().reclaim_hanging_tasks()


class FlakyQueue(FakeQueue):
    """Stub transport for the §3.1 outage drill: ``publish_status``
    raises ``NotificationTransportError`` while ``broken`` — claiming and
    acking stay fine, only the publication path is down."""

    def __init__(self) -> None:
        super().__init__()
        self.broken = True

    def publish_status(self, event: StatusEvent) -> None:
        if self.broken:
            raise NotificationTransportError("stub queue: publication transport down")
        super().publish_status(event)


# ── disabled subsystem (unchanged part-2 behavior) ──────────────────────────


class TestMainDisabled:
    async def test_disabled_logs_and_returns_without_touching_queue(self, monkeypatch) -> None:
        monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", False)
        queue = FakeQueue()
        status, inbound = _status_item(), _inbound_item()
        queue.push_status(status)
        queue.push_inbound(inbound)

        def forbidden_connect(url: str, **kwargs: object) -> FakeQueue:
            raise AssertionError("gates must not run while the subsystem is disabled")

        def forbidden_heartbeat_client(url: str) -> None:
            raise AssertionError("the disabled worker must not start a heartbeat")

        monkeypatch.setattr(worker, "connect_or_exit", forbidden_connect)
        monkeypatch.setattr(worker, "heartbeat_client", forbidden_heartbeat_client)

        with capture_notification_logs(_WORKER_LOGGER) as messages:
            await worker.main(queue)

        assert any("NOTIFICATION_ENABLED" in m for m in messages)
        # quiet exit 0 means main returned — and the queue stayed untouched
        assert queue.claim_statuses() == [status]
        assert queue.claim_inbound() == [inbound]


# ── startup checks (spec §3.1/§3.3) ─────────────────────────────────────────


class TestStartupGates:
    async def test_unknown_priority_name_exits_2_before_group_creation(self, monkeypatch) -> None:
        """The registry gate (§3.3): an unregistered priority name is a
        LOUD ``SystemExit(2)`` with the stable message, BEFORE the group
        is created or anything consumed."""
        _enable(monkeypatch, priority="mock,ghost")
        queue = RecordingQueue()
        channels, _ = _mock_channels()

        with (
            capture_notification_logs("memo.notification.registry") as messages,
            pytest.raises(SystemExit) as exit_info,
        ):
            await worker.main(queue=queue, channels=channels)

        assert exit_info.value.code == 2
        assert any(NOT_REGISTERED_MESSAGE.format("ghost") in m for m in messages)
        assert queue.duty_calls == []  # ensure_worker_group never ran

    async def test_enabled_empty_url_exits_code_2_with_stable_message(self, monkeypatch) -> None:
        _enable(monkeypatch)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr(""))
        with (
            capture_notification_logs("memo.notification.redis_queue") as messages,
            pytest.raises(SystemExit) as exit_info,
        ):
            await worker.main()
        assert exit_info.value.code == 2
        assert any(TRANSPORT_NOT_CONFIGURED_MESSAGE in m for m in messages)

    async def test_enabled_unreachable_redis_exits_code_2_loudly_without_url_leak(
        self, monkeypatch
    ) -> None:
        """Configured but dead Redis: the PING gate refuses the process
        loudly, before any loop starts; the URL value never appears."""
        _enable(monkeypatch)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr(_UNREACHABLE_URL))
        with (
            capture_notification_logs("memo.notification.redis_queue") as messages,
            pytest.raises(SystemExit) as exit_info,
        ):
            await worker.main()
        assert exit_info.value.code == 2
        assert any("transport unavailable" in m for m in messages)
        assert all(_SECRET not in m for m in messages)


class TestStartupWiring:
    async def test_gate_passes_reclaim_threshold_in_ms(self, monkeypatch) -> None:
        """``connect_or_exit`` is built with ``reclaim_min_idle_ms =
        NOTIFICATION_REENQUEUE_AFTER × 1000`` (the setting is seconds,
        XAUTOCLAIM wants milliseconds — spec §3.1)."""
        _enable(monkeypatch)
        monkeypatch.setattr(settings, "NOTIFICATION_REENQUEUE_AFTER", 120)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr("redis://localhost:6379/0"))
        seen: dict[str, object] = {}

        def fake_connect(url: str, **kwargs: object) -> RecordingQueue:
            seen["url"] = url
            seen["kwargs"] = kwargs
            return RecordingQueue()

        async def fake_run_loop(
            name: str,
            stop: asyncio.Event,
            interval: float,
            iteration: Callable[[], object],
            log: object = None,
            log_prefix: object = None,
        ) -> None:
            return None

        monkeypatch.setattr(worker, "connect_or_exit", fake_connect)
        monkeypatch.setattr(worker, "run_loop", fake_run_loop)
        _capture_stop(monkeypatch)

        await worker.main()

        assert seen["url"] == "redis://localhost:6379/0"
        assert seen["kwargs"] == {"reclaim_min_idle_ms": 120_000}

    async def test_duties_run_before_loop_with_loop_arguments(self, monkeypatch) -> None:
        """``ensure_worker_group`` → ``reclaim_hanging_tasks`` → the
        delivery loop (§3.1: XAUTOCLAIM needs the group to exist); the
        loop is ``run_loop("delivery", …)`` on the poll interval with
        the worker's own logger."""
        _enable(monkeypatch)
        queue = RecordingQueue()
        channels, _ = _mock_channels()
        ran: dict[str, object] = {}

        async def fake_run_loop(
            name: str,
            stop: asyncio.Event,
            interval: float,
            iteration: Callable[[], object],
            log: object = None,
            log_prefix: object = None,
        ) -> None:
            queue.duty_calls.append(f"run_loop:{name}")
            ran.update(name=name, stop=stop, interval=interval, log=log)

        monkeypatch.setattr(worker, "run_loop", fake_run_loop)
        _capture_stop(monkeypatch)

        await worker.main(queue=queue, channels=channels)

        assert queue.duty_calls == [
            "ensure_worker_group",
            "reclaim_hanging_tasks",
            "run_loop:delivery",
        ]
        assert isinstance(ran["stop"], asyncio.Event)
        assert ran["interval"] == settings.NOTIFICATION_POLL_INTERVAL
        assert ran["log"] is worker.logger

    async def test_channels_built_from_priority_when_not_injected(self, monkeypatch) -> None:
        """Registry-built channels go through the limits mechanism
        (#485 Task 3, spec §4.4/§6.3): ``main`` builds a
        ``ChannelLimiter`` over the ``RedisCapStore`` and hands it to
        ``build_instances`` — every built instance is limited."""
        _enable(monkeypatch)
        built: dict[str, list[str]] = {}
        wiring: dict[str, object] = {}
        channels, _ = _mock_channels()

        def fake_build(
            names: list[str], *, limiter: ChannelLimiter | None = None
        ) -> dict[str, MockChannel]:
            built["names"] = names
            wiring["limiter"] = limiter
            return channels

        class _NoopStore:
            def __init__(self, url: str) -> None:
                wiring["store_url"] = url

        monkeypatch.setattr(worker, "RedisCapStore", _NoopStore)
        monkeypatch.setattr(worker, "build_instances", fake_build)

        async def fake_run_loop(
            name: str,
            stop: asyncio.Event,
            interval: float,
            iteration: Callable[[], object],
            log: object = None,
            log_prefix: object = None,
        ) -> None:
            return None

        monkeypatch.setattr(worker, "run_loop", fake_run_loop)
        _capture_stop(monkeypatch)

        await worker.main(queue=RecordingQueue(), channels=None)

        assert built["names"] == ["mock"]
        assert wiring["store_url"] == settings.REDIS_URL.get_secret_value()
        assert isinstance(wiring["limiter"], ChannelLimiter)

    async def test_injected_channels_skip_building(self, monkeypatch) -> None:
        """Injected channels (the test seam — Task 5) are used AS-IS:
        neither ``build_instances`` nor the limits wiring runs — no cap
        store is even constructed (#485 Task 3: injected channels are
        either raw unit stubs or PRE-wrapped by the contour itself)."""
        _enable(monkeypatch)

        def forbidden_build(
            names: list[str], *, limiter: ChannelLimiter | None = None
        ) -> dict[str, MockChannel]:
            raise AssertionError("injected channels must be used as-is")

        class _ForbiddenStore:
            def __init__(self, url: str) -> None:
                raise AssertionError("injected channels must not build a cap store")

        async def fake_run_loop(
            name: str,
            stop: asyncio.Event,
            interval: float,
            iteration: Callable[[], object],
            log: object = None,
            log_prefix: object = None,
        ) -> None:
            return None

        monkeypatch.setattr(worker, "build_instances", forbidden_build)
        monkeypatch.setattr(worker, "RedisCapStore", _ForbiddenStore)
        monkeypatch.setattr(worker, "run_loop", fake_run_loop)
        _capture_stop(monkeypatch)
        channels, _ = _mock_channels()

        await worker.main(queue=RecordingQueue(), channels=channels)


# ── health wiring (#818 spec §3.3): ticker + watchdog ────────────────────────


class _RecordingBeatClient:
    """Stand-in for the heartbeat client ``main`` builds (the ticker's
    ``HeartbeatClient`` protocol — the ``tests/util/test_heartbeat.py``
    recording-fake pattern): records every beat ``set`` and flags the
    close, so the wiring test asserts the key, the TTL and the clean
    shutdown order without Redis."""

    def __init__(self, url: str) -> None:
        self.url = url
        self.beats: list[tuple[str, int, int]] = []
        self.closed = False

    def set(self, name: str, value: int, *, ex: int) -> None:
        self.beats.append((name, value, ex))

    def close(self) -> None:
        self.closed = True


class TestHealthWiring:
    """#818 (spec §3.3) — the health wiring of the worker process: the
    independent heartbeat ticker task (``notification:heartbeat:worker``)
    and the self-watchdog bound over one delivery iteration."""

    async def test_enabled_main_starts_ticker_and_beats_the_key(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        _enable(monkeypatch)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr("redis://localhost:6379/0"))
        clients: list[_RecordingBeatClient] = []

        def fake_heartbeat_client(url: str) -> _RecordingBeatClient:
            client = _RecordingBeatClient(url)
            clients.append(client)
            return client

        async def fake_run_loop(
            name: str,
            stop: asyncio.Event,
            interval: float,
            iteration: Callable[[], object],
            log: object = None,
            log_prefix: object = None,
        ) -> None:
            # the ticker beats FIRST, waits second — the first beat lands
            # while the (faked) delivery loop is "running"
            await _until(lambda: clients and clients[0].beats, what="the first heartbeat beat")

        monkeypatch.setattr(worker, "heartbeat_client", fake_heartbeat_client)
        monkeypatch.setattr(worker, "run_loop", fake_run_loop)
        _capture_stop(monkeypatch)

        await worker.main(queue=RecordingQueue(), channels=_mock_channels()[0])

        assert clients[0].url == "redis://localhost:6379/0"
        key, value, ttl = clients[0].beats[0]
        assert key == "notification:heartbeat:worker"
        assert isinstance(value, int)
        assert ttl == 30
        # the ticker stops cleanly with the process: the client is closed
        # only AFTER the ticker has stopped (the heartbeat_ticker contract)
        assert clients[0].closed is True

    async def test_watchdog_bound_rides_the_setting(self, monkeypatch: pytest.MonkeyPatch) -> None:
        """The delivery iteration ``run_loop`` receives is the
        ``watchdog_iteration`` product built with the
        ``NOTIFICATION_WATCHDOG_ITERATION_SECONDS`` setting."""
        _enable(monkeypatch)
        monkeypatch.setattr(settings, "NOTIFICATION_WATCHDOG_ITERATION_SECONDS", 1234)
        seen: dict[str, object] = {}
        produced: list[Callable[[], object]] = []
        recorded: list[Callable[[], object]] = []

        def spy_watchdog(
            iteration: Callable[[], object],
            *,
            watchdog_iteration_seconds: float = 0.0,
            **kwargs: object,
        ) -> Callable[[], object]:
            seen["bound"] = watchdog_iteration_seconds

            async def guarded() -> None:
                await iteration()  # type: ignore[misc]

            produced.append(guarded)
            return guarded

        async def fake_run_loop(
            name: str,
            stop: asyncio.Event,
            interval: float,
            iteration: Callable[[], object],
            log: object = None,
            log_prefix: object = None,
        ) -> None:
            recorded.append(iteration)

        monkeypatch.setattr(worker, "watchdog_iteration", spy_watchdog)
        monkeypatch.setattr(worker, "run_loop", fake_run_loop)
        _capture_stop(monkeypatch)

        await worker.main(queue=RecordingQueue(), channels=_mock_channels()[0])

        assert seen["bound"] == 1234
        assert recorded == produced  # the wrapped iteration is what run_loop got


# ── stop-crane gate (#818 spec §3.5): the mirror read before every claim ─────


class TestStopCraneMirrorRule:
    """The adapter parse rule of the dispatcher's mirror (ADR 009 seam:
    the worker gates on the Redis mirror, never on the DB): only the
    exact allowed value opens the crane — a MISSING key or garbage reads
    as PAUSED, fail-safe toward silence. Pure rule — no Redis."""

    def test_missing_mirror_reads_paused(self) -> None:
        assert sending_paused_from_mirror(None) is True

    def test_garbage_mirror_reads_paused(self) -> None:
        for garbage in ("", " ", "0 ", "00", "true", "false", "paused", "1"):
            assert sending_paused_from_mirror(garbage) is True, garbage

    def test_exact_allowed_value_opens_the_crane(self) -> None:
        assert sending_paused_from_mirror("0") is False


class TestStopCraneGate:
    """#818 (spec §3.5) — the delivery loop gates the batch claim on the
    dispatcher's mirror of ``sending_paused``: paused → the iteration
    claims nothing (the backlog accumulates in the stream, the journal
    stays quiet), the heartbeat keeps beating (the independent ticker);
    release → the accumulated tail is claimed and drained (spec §4
    scenario 4)."""

    async def test_paused_mirror_no_claim_heartbeat_still_beats(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Paused mirror: the REAL loop runs (the periodic reclaim fires
        — proof the iteration executed), the task stays unclaimed with
        no statuses, and the ticker keeps beating
        ``notification:heartbeat:worker`` (the wiring test's recording
        client)."""
        _enable(monkeypatch)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr("redis://localhost:6379/0"))
        queue = RecordingQueue()
        queue.write_sending_paused(True)  # the dispatcher's mirror: PAUSED
        task = _task(task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9707")
        queue.enqueue_task(task)
        channels, recorder = _mock_channels()
        clients: list[_RecordingBeatClient] = []

        def fake_heartbeat_client(url: str) -> _RecordingBeatClient:
            client = _RecordingBeatClient(url)
            clients.append(client)
            return client

        monkeypatch.setattr(worker, "heartbeat_client", fake_heartbeat_client)
        captured = _capture_stop(monkeypatch)

        process = asyncio.create_task(worker.main(queue=queue, channels=channels))
        try:
            await _until(
                lambda: "reclaim_hanging_tasks" in queue.duty_calls,
                what="one gated delivery iteration",
            )
            await _until(
                lambda: bool(clients and clients[0].beats), what="a heartbeat beat"
            )
        finally:
            await _join_worker(process, captured.get("stop"))

        # the iteration RAN (its periodic reclaim fired) but claimed nothing
        assert queue.tasks == [task]  # the backlog untouched
        assert recorder.deliveries == []
        assert queue.claim_statuses() == []  # no statuses published either
        queue.reclaim_hanging_tasks()
        assert queue.tasks == [task]  # and nothing was hidden in a PEL
        # the heartbeat never stopped — the gate is the delivery loop's
        # business only
        key, _value, ttl = clients[0].beats[0]
        assert key == "notification:heartbeat:worker"
        assert ttl == 30
        assert clients[0].closed is True  # clean shutdown with the loop

    async def test_open_mirror_claims_normally(self) -> None:
        """Mirror released (the dispatcher wrote the «0» state): the
        batch claim works exactly as before the gate existed."""
        queue = FakeQueue()
        queue.write_sending_paused(False)
        channels, recorder = _mock_channels()
        queue.enqueue_task(_task())

        await worker.delivery_once(queue, channels, asyncio.Event())

        assert [(d["address"], d["text"]) for d in recorder.deliveries] == [
            ("+79990001122", TEXT)
        ]
        statuses = queue.claim_statuses()
        assert [(e["stage"], e["outcome"]) for e in statuses] == [
            ("sending", "attempt"),
            ("sent", "sent"),
        ]
        queue.reclaim_hanging_tasks()
        assert queue.tasks == []  # delivered → acked

    async def test_release_after_pause_drains_accumulated_backlog(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """Spec §4 scenario 4 through the real loop: on pause the tasks
        accumulate untouched; the mirror flips to released (within one
        dispatcher cycle in production) → the whole tail is claimed and
        delivered — the accumulated-salvo norm (§3.5)."""
        _enable(monkeypatch)
        queue = RecordingQueue()
        queue.write_sending_paused(True)
        ids = [f"7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a98{i:02d}" for i in range(3)]
        addresses = ["+70000000001", "+70000000002", "+70000000003"]
        for task_id, address in zip(ids, addresses, strict=True):
            queue.enqueue_task(_task(task_id=task_id, address=address))
        channels, recorder = _mock_channels()
        captured = _capture_stop(monkeypatch)

        process = asyncio.create_task(worker.main(queue=queue, channels=channels))
        try:
            await _until(
                lambda: "reclaim_hanging_tasks" in queue.duty_calls,
                what="one gated delivery iteration",
            )
            assert recorder.deliveries == []  # pause held the whole tail
            queue.write_sending_paused(False)  # the release
            await _until(
                lambda: len(recorder.deliveries) == 3, what="the backlog drain"
            )
        finally:
            await _join_worker(process, captured.get("stop"))

        assert [d["address"] for d in recorder.deliveries] == addresses
        by_task: dict[str, list[tuple[str, str]]] = {}
        for event in queue.claim_statuses():
            by_task.setdefault(event["task_id"], []).append(
                (event["stage"], event["outcome"])
            )
        assert by_task == {
            task_id: [("sending", "attempt"), ("sent", "sent")] for task_id in ids
        }
        queue.reclaim_hanging_tasks()
        assert queue.tasks == []  # every drained task acked


# ── one iteration: claim → validate → deliver → ack after statuses ──────────


class TestDeliveryOnce:
    async def test_brak_payload_acked_without_status_batch_continues(
        self,
    ) -> None:
        """§3.1 brak contract: loud journal (task_id + keys, NEVER the
        text) + ack — no status event; the batch continues with the
        next task."""
        queue = RecordingQueue()
        channels, recorder = _mock_channels()
        good_id = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9101"
        brak_id = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9789"
        good, brak = _task(task_id=good_id), _task(task_id=brak_id, brak=True)
        queue.enqueue_task(brak)
        queue.enqueue_task(good)

        with capture_notification_logs(_WORKER_LOGGER) as messages:
            await worker.delivery_once(queue, channels, asyncio.Event())

        # snapshot BEFORE the manual reclaim below joins the ledger
        assert queue.duty_calls == ["reclaim_hanging_tasks"]  # the periodic one
        queue.reclaim_hanging_tasks()
        assert queue.tasks == []  # BOTH acked — nothing hanging
        assert recorder.deliveries == [{"address": "+79990001122", "text": TEXT}]
        statuses = queue.claim_statuses()
        assert [e["task_id"] for e in statuses] == [good_id, good_id]  # brak published nothing
        assert [(e["stage"], e["outcome"]) for e in statuses] == [
            ("sending", "attempt"),
            ("sent", "sent"),
        ]
        brak_lines = [m for m in messages if "brak" in m]
        assert brak_lines and brak_id in brak_lines[0] and "'channel'" in brak_lines[0]
        assert all(TEXT not in m for m in messages)  # no body leak

    async def test_publish_outage_aborts_iteration_task_keeps_ticket(self) -> None:
        """§3.1: a ``NotificationTransportError`` from ``publish_status``
        aborts the WHOLE iteration — no status-less ack; the record
        keeps its delivery ticket for the periodic reclaim."""
        queue = FlakyQueue()
        channels, _ = _mock_channels()
        task = _task(task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9555")
        queue.enqueue_task(task)

        with pytest.raises(NotificationTransportError):
            await worker.delivery_once(queue, channels, asyncio.Event())

        assert queue.claim_statuses() == []  # nothing was published
        queue.reclaim_hanging_tasks()
        assert queue.tasks == [task]  # NOT acked — back in delivery


class TestFullConfirmationText:
    """US-5 (#854) through the delivery loop: the worker assembles the
    FULL confirmation text on the NEW snapshot shape and every #854
    variable reaches the transmitted text — the human date line,
    ``fmt_time``, the guests count, the per-tariff price lines (the
    ``service.tariffs`` loop) and the location payment line. Assertions
    are by KEY SUBSTRINGS: exact whitespace/line layout stays the
    owner's acceptance call (spec, User Scenario 5)."""

    async def test_new_fields_reach_the_delivered_text(self) -> None:
        # the full body is a legal #854 template — the owner saves it
        validate_template_body(_FULL_BODY)
        queue = FakeQueue()
        queue.enqueue_task(_task(template_body=_FULL_BODY, payload=_FULL_PAYLOAD))
        channels, recorder = _mock_channels()

        await worker.delivery_once(queue, channels, asyncio.Event())

        text = recorder.deliveries[0]["text"]
        for substring in (
            "СЕГОДНЯ, Четверг, 19 ноября",  # date_line with the prefix
            "17:00",  # fmt_time on activity.start
            "гостей: 2",  # seats
            "«Взрослый» — 3\u00a0500 ₽",  # price line 1 (money's NBSP)
            "«Детский» — 2\u00a0500 ₽",  # price line 2 — the loop's second pass
            "Оплата: наличными или картой в студии.",  # location.payment
        ):
            assert substring in text, f"missing {substring!r} in {text!r}"
        # the batch closed normally: the full status chain, acked
        statuses = queue.claim_statuses()
        assert [(e["stage"], e["outcome"]) for e in statuses] == [
            ("sending", "attempt"),
            ("sent", "sent"),
        ]
        queue.reclaim_hanging_tasks()
        assert queue.tasks == []

    async def test_empty_price_list_prints_no_price_lines(self) -> None:
        """The `{% if service.tariffs %}` insurance (spec §Снапшот) on
        the worker seam: an empty price list prints no price lines while
        the rest of the confirmation stays intact."""
        payload = {
            **_FULL_PAYLOAD,
            "service": {"title": "Гончарный мастер-класс", "tariffs": []},
        }
        queue = FakeQueue()
        queue.enqueue_task(_task(template_body=_FULL_BODY, payload=payload))
        channels, recorder = _mock_channels()

        await worker.delivery_once(queue, channels, asyncio.Event())

        text = recorder.deliveries[0]["text"]
        assert "Прайс:" not in text
        assert "Взрослый" not in text
        assert "гостей: 2" in text
        assert "Оплата: наличными или картой в студии." in text


class TestCanaryPass:
    """#818 (spec §3.8) — the canary pass through the PAUSED stop-crane:
    the control key ``notification:control:canary_pass`` names ONE entry;
    the paused gate performs a TARGETED claim of exactly that entry and
    delivers it like any task — the accumulated backlog is never
    released. A stale id (already delivered before the pause) or garbage
    claims nil harmlessly and the key is cleared."""

    async def test_paused_targeted_claim_delivers_only_pass_entry(self) -> None:
        queue = FakeQueue()
        queue.write_sending_paused(True)
        backlog = _task(task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9a01")
        queue.enqueue_task(backlog)
        canary = _task(
            task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9a02", address="+70000000009"
        )
        pass_id = queue.enqueue_task(canary)
        queue.write_canary_pass(pass_id)
        channels, recorder = _mock_channels()

        await worker.delivery_once(queue, channels, asyncio.Event())

        # ONLY the canary entry went through — the backlog stayed queued
        assert [(d["address"], d["text"]) for d in recorder.deliveries] == [
            ("+70000000009", TEXT)
        ]
        assert queue.tasks == [backlog]
        queue.reclaim_hanging_tasks()
        assert queue.tasks == [backlog]  # nothing hidden in a PEL either
        assert queue.read_canary_pass() is None  # single-shot: closed
        statuses = queue.claim_statuses()
        assert {e["task_id"] for e in statuses} == {canary["task_id"]}
        assert [(e["stage"], e["outcome"]) for e in statuses] == [
            ("sending", "attempt"),
            ("sent", "sent"),
        ]

    async def test_paused_stale_pass_id_cleared_nothing_delivered(self) -> None:
        """A stale id — the entry already delivered (the crane was open
        then) — claims nil: nothing delivers, the key is cleared."""
        queue = FakeQueue()
        queue.write_sending_paused(True)
        backlog = _task(task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9a03")
        queue.enqueue_task(backlog)
        queue.write_canary_pass("999-0")  # never an id of a pending entry
        channels, recorder = _mock_channels()

        await worker.delivery_once(queue, channels, asyncio.Event())

        assert recorder.deliveries == []
        assert queue.tasks == [backlog]  # the backlog untouched
        assert queue.read_canary_pass() is None  # the stale pass closed

    async def test_paused_garbage_pass_id_cleared_nothing_delivered(self) -> None:
        """Garbage in the control key reads as "no pass" — the paused
        iteration stays silent (fail-safe, like the crane mirror)."""
        queue = FakeQueue()
        queue.write_sending_paused(True)
        backlog = _task(task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9a04")
        queue.enqueue_task(backlog)
        queue.write_canary_pass("не-идентификатор")
        channels, recorder = _mock_channels()

        await worker.delivery_once(queue, channels, asyncio.Event())

        assert recorder.deliveries == []
        assert queue.tasks == [backlog]
        assert queue.read_canary_pass() is None


# ── the real loop: isolation and recovery through run_loop ──────────────────


class TestProcessLoop:
    async def test_process_survives_publish_outage_and_delivers_after_heal(
        self, monkeypatch
    ) -> None:
        """Iteration isolation (S9): the outage crashes iterations into
        the ``run_loop`` guard (journaled), the task stays unacked, and
        once the queue heals, a later iteration delivers it — exactly
        once, statuses then ack."""
        _enable(monkeypatch)
        queue = FlakyQueue()
        channels, recorder = _mock_channels()
        task = _task(task_id="7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9606")
        queue.enqueue_task(task)
        captured = _capture_stop(monkeypatch)

        process = asyncio.create_task(worker.main(queue=queue, channels=channels))
        try:
            with capture_notification_logs(_WORKER_LOGGER) as messages:
                await _until(
                    lambda: any("delivery loop iteration failed" in m for m in messages),
                    what="the guard journal of the crashed iteration",
                )
                # mid-outage: the record is still in delivery (not acked)
                queue.reclaim_hanging_tasks()
                assert queue.tasks == [task]
                queue.broken = False  # heal the transport
                await _until(lambda: bool(recorder.deliveries), what="delivery after the heal")
            await _join_worker(process, captured.get("stop"))
        finally:
            await _join_worker(process, captured.get("stop"))

        assert recorder.deliveries == [{"address": "+79990001122", "text": TEXT}]
        statuses = queue.claim_statuses()
        assert [(e["stage"], e["outcome"]) for e in statuses] == [
            ("sending", "attempt"),
            ("sent", "sent"),
        ]
        queue.reclaim_hanging_tasks()
        assert queue.tasks == []  # delivered → acked
        assert not process.cancelled() and process.exception() is None

    async def test_full_matrix_one_contour_without_redis(self, monkeypatch) -> None:
        """S9 through the REAL process — one batch, the core matrix plus
        the process rules: first-attempt success, transport-budget
        fallback, ``app_error`` final ``not_delivered``, a brak payload
        (acked, no status), a runtime ``unknown_channel`` entry."""
        _enable(monkeypatch)
        queue = FakeQueue()
        channels, recorder = _mock_channels()
        # Realistic UUID-string ids — the NotificationTask.id seam spelling.
        t1 = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9101"
        t2 = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9202"
        t3 = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9303"
        t4 = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9404"
        t5 = "7f9c24e1-6f4a-4c0e-9a2b-3d1e5f7a9505"
        for task in (
            _task(t1),  # deliverable
            # transport budget exhausted → the channel task terminally
            # fails (rev.5: the NEXT channel is the dispatcher's chain,
            # not another payload record)
            _task(t2, address="fail-transport:+70000000002"),
            _task(t3, address="fail-app:+70000000004"),  # app error → terminal
            _task(t4, brak=True),  # brak
            _task(t5, "ghost", "+70000000005"),  # not a priority instance
        ):
            queue.enqueue_task(task)
        captured = _capture_stop(monkeypatch)

        process = asyncio.create_task(worker.main(queue=queue, channels=channels))
        try:
            await _until(
                lambda: len(recorder.deliveries) == 1,
                what="the deliverable recorded",
            )
        finally:
            await _join_worker(process, captured.get("stop"))

        assert [(d["address"], d["text"]) for d in recorder.deliveries] == [
            ("+79990001122", TEXT),
        ]
        by_task: dict[str, list[tuple[str, object, str]]] = {}
        for event in queue.claim_statuses():
            by_task.setdefault(event["task_id"], []).append(
                (event["stage"], event["outcome"], event["channel"])
            )
        assert by_task[t1] == [
            ("sending", "attempt", "mock"),
            ("sent", "sent", "mock"),
        ]
        # rev.5: one channel per task — the transport budget (1 retry in
        # this contour) burning out terminally fails the channel task;
        # the dispatcher chain spawns the next channel (part 4 Task 5)
        assert by_task[t2] == [
            ("sending", "attempt", "mock"),
            ("uncertain", "transport_error", "mock"),
        ]
        assert by_task[t3] == [
            ("sending", "attempt", "mock"),
            ("failed", "app_error", "mock"),
        ]
        assert t4 not in by_task  # brak → no status
        assert by_task[t5] == [
            ("failed", "unknown_channel", "ghost"),
        ]
        queue.reclaim_hanging_tasks()
        assert queue.tasks == []  # every task (brak included) acked


# ── the process entry: exit codes ARE the contract ──────────────────────────


def _proc_env(**overrides: str) -> dict[str, str]:
    """A hermetic subprocess env: the notification/transport variables
    of the outer shell never leak in — each test pins its own."""
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("REDIS_URL", "ENV", "NOTIFICATION_"))
    }
    env.update(overrides)
    return env


class TestMainExitCodePropagation:
    def test_python_m_registry_gate_exits_2_before_transport_gate(self) -> None:
        """A configured transport does not matter: the registry gate
        fires FIRST (§3.3) — exit 2 with the registry message, no
        transport line."""
        env = _proc_env(
            ENV="development",
            NOTIFICATION_ENABLED="true",
            REDIS_URL="redis://localhost:6379/0",
            NOTIFICATION_CHANNEL_PRIORITY="ghost",
        )
        proc = subprocess.run(
            [sys.executable, "-m", "src.notification.worker"],
            cwd=str(BACKEND_DIR),
            env=env,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
        assert proc.returncode == 2
        output = proc.stdout + proc.stderr
        assert NOT_REGISTERED_MESSAGE.format("ghost") in output
        assert TRANSPORT_NOT_CONFIGURED_MESSAGE not in output

    def test_python_m_exits_code_2_when_transport_not_configured(self) -> None:
        env = _proc_env(
            ENV="development",
            NOTIFICATION_ENABLED="true",
            REDIS_URL="",
            NOTIFICATION_CHANNEL_PRIORITY="mock",
        )
        proc = subprocess.run(
            [sys.executable, "-m", "src.notification.worker"],
            cwd=str(BACKEND_DIR),
            env=env,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
        assert proc.returncode == 2
        assert TRANSPORT_NOT_CONFIGURED_MESSAGE in proc.stdout + proc.stderr

    def test_python_m_disabled_exits_zero_quietly(self) -> None:
        env = _proc_env(ENV="development", NOTIFICATION_ENABLED="false", REDIS_URL="")
        proc = subprocess.run(
            [sys.executable, "-m", "src.notification.worker"],
            cwd=str(BACKEND_DIR),
            env=env,
            capture_output=True,
            text=True,
            timeout=300,
            check=False,
        )
        assert proc.returncode == 0
