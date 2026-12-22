"""GH #580 Task 4 (spec §3.3/§4.4) — the relay process entry ``main()``
and the ``DOMAIN_EVENTS_*`` settings.

Mirrors the notification dispatcher's gate tests (``TestMain`` /
``TestMainTransportGates`` of ``test_notification_dispatcher.py``):

- disabled (``DOMAIN_EVENTS_ENABLED=false``, the default) → log and
  return WITHOUT touching the transport;
- enabled + empty ``REDIS_URL`` → the fail-fast gate ``SystemExit(2)``
  with a stable message (the URL value never appears);
- adapter selection: no injected transport → ``connect_or_exit`` over
  the unwrapped ``REDIS_URL``; the transport it builds is what the loop
  runs;
- the settings mirror ``NOTIFICATION_ENABLED``: default off, and the testing
  profile forces an accidental opt-in off (a standard pytest pass must
  not require Redis — family US-7/S2).
"""

from __future__ import annotations

import asyncio
import logging
from contextlib import contextmanager
from typing import TYPE_CHECKING

import pytest
from pydantic import SecretStr

from src.core.config import Settings, settings
from src.domain_events import relay

if TYPE_CHECKING:
    from collections.abc import Callable, Iterator

pytestmark = pytest.mark.integration

_LOGGER_NAME = "memo.domain_events.relay"


class _ListHandler(logging.Handler):
    """In-memory sink — caplog is unusable in this repo (see
    tests/test_notification_dispatcher.py for the alembic fileConfig story)."""

    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


@contextmanager
def capture_relay_logs() -> Iterator[list[str]]:
    lg = logging.getLogger(_LOGGER_NAME)
    handler = _ListHandler()
    old_level, old_disabled = lg.level, lg.disabled
    lg.setLevel(logging.DEBUG)
    lg.disabled = False
    lg.addHandler(handler)
    try:
        yield handler.messages
    finally:
        lg.removeHandler(handler)
        lg.setLevel(old_level)
        lg.disabled = old_disabled


class _ForbiddenTransport:
    """Stand-in that fails the test if the gate ever touches it."""

    def publish(self, stream: str, payload: dict) -> None:
        raise AssertionError("the disabled relay must not publish anything")


class TestMainGate:
    async def test_disabled_main_logs_and_returns_without_transport(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", False)

        def forbidden_connect(*args: object, **kwargs: object) -> None:
            raise AssertionError("adapter selection must not run when disabled")

        def forbidden_heartbeat_client(url: str) -> None:
            raise AssertionError("the disabled relay must not start a heartbeat")

        monkeypatch.setattr(relay, "connect_or_exit", forbidden_connect)
        monkeypatch.setattr(relay, "heartbeat_client", forbidden_heartbeat_client)

        with capture_relay_logs() as messages:
            await relay.main()

        assert any("DOMAIN_EVENTS_ENABLED" in m for m in messages), messages

    async def test_enabled_empty_url_exits_code_2_with_stable_message(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", True)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr(""))

        with (
            capture_relay_logs() as messages,
            pytest.raises(SystemExit) as exit_info,
        ):
            await relay.main()

        assert exit_info.value.code == 2
        assert any(relay.RELAY_NOT_CONFIGURED_MESSAGE in m for m in messages), messages

    async def test_enabled_unreachable_redis_exits_code_2_without_url_leak(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", True)
        monkeypatch.setattr(
            settings, "REDIS_URL", SecretStr("redis://default:topsecret@127.0.0.1:1/0")
        )

        with (
            capture_relay_logs() as messages,
            pytest.raises(SystemExit) as exit_info,
        ):
            await relay.main()

        assert exit_info.value.code == 2
        assert any("unavailable" in m for m in messages), messages
        # hygiene: the URL value never appears (the §3.6 failure volume)
        assert all("topsecret" not in m for m in messages)

    async def test_adapter_selection_unwraps_secret_url_and_runs_built_transport(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """No injected transport → ``connect_or_exit(<unwrapped url>)``;
        the transport it returns is what the relay loop runs."""
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", True)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr("redis://localhost:6379/0"))
        built = _ForbiddenTransport()  # never publishes: the loop is faked
        seen: dict[str, str] = {}
        ran: dict[str, object] = {}

        def fake_connect(url: str, **kwargs: object) -> _ForbiddenTransport:
            seen["url"] = url
            return built

        async def fake_run(
            session_factory: object, transport: _ForbiddenTransport, stop: asyncio.Event
        ) -> None:
            ran["transport"] = transport

        monkeypatch.setattr(relay, "connect_or_exit", fake_connect)
        monkeypatch.setattr(relay, "run_relay", fake_run)

        await relay.main()

        assert seen["url"] == "redis://localhost:6379/0"
        assert ran["transport"] is built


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
    """#818 (spec §3.3) — the health wiring of the relay process: the
    independent heartbeat ticker task (``notification:heartbeat:relay``)
    started by ``main``, and the self-watchdog bound over one tick of
    ``run_relay``."""

    async def test_enabled_main_starts_ticker_and_beats_the_key(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        monkeypatch.setattr(settings, "DOMAIN_EVENTS_ENABLED", True)
        monkeypatch.setattr(settings, "REDIS_URL", SecretStr("redis://localhost:6379/0"))
        clients: list[_RecordingBeatClient] = []

        def fake_heartbeat_client(url: str) -> _RecordingBeatClient:
            client = _RecordingBeatClient(url)
            clients.append(client)
            return client

        async def fake_run_relay(
            session_factory: object,
            transport: _ForbiddenTransport,
            stop: asyncio.Event,
        ) -> None:
            # the ticker beats FIRST, waits second — the first beat lands
            # while the (faked) publish loop is "running"; the graceful
            # stop ends the ticker without cancellation
            loop = asyncio.get_running_loop()
            deadline = loop.time() + 5.0
            while not clients or not clients[0].beats:
                assert loop.time() < deadline, "timeout waiting for the first heartbeat beat"
                await asyncio.sleep(0.01)
            stop.set()

        monkeypatch.setattr(relay, "heartbeat_client", fake_heartbeat_client)
        monkeypatch.setattr(relay, "run_relay", fake_run_relay)

        await relay.main(transport=_ForbiddenTransport())

        assert clients[0].url == "redis://localhost:6379/0"
        key, value, ttl = clients[0].beats[0]
        assert key == "notification:heartbeat:relay"
        assert isinstance(value, int)
        assert ttl == 30
        # the ticker stops cleanly with the process: the client is closed
        # only AFTER the ticker has stopped (the heartbeat_ticker contract)
        assert clients[0].closed is True

    async def test_run_relay_wraps_iteration_with_watchdog_bound(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The tick ``run_loop`` receives is the ``watchdog_iteration``
        product built with the ``NOTIFICATION_WATCHDOG_ITERATION_SECONDS``
        setting."""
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

        monkeypatch.setattr(relay, "watchdog_iteration", spy_watchdog)
        monkeypatch.setattr(relay, "run_loop", fake_run_loop)

        stop = asyncio.Event()
        stop.set()  # the loop exits immediately; only the wiring is asserted

        await relay.run_relay(object(), _ForbiddenTransport(), stop)  # type: ignore[arg-type]

        assert seen["bound"] == 1234
        assert recorded == produced  # the wrapped iteration is what run_loop got


class TestDomainEventsSettings:
    def test_defaults_mirror_notification_gate(self) -> None:
        s = Settings(_env_file=None, ENV="development")
        assert s.DOMAIN_EVENTS_ENABLED is False
        assert s.DOMAIN_EVENTS_POLL_INTERVAL == 1.0

    def test_testing_profile_forces_an_accidental_opt_in_off(self) -> None:
        s = Settings(_env_file=None, ENV="testing", DOMAIN_EVENTS_ENABLED=True)
        assert s.DOMAIN_EVENTS_ENABLED is False


class TestStreamRecord:
    def test_record_carries_the_section_4_1_contract(self) -> None:
        """§4.1: ``event_id``/``type``/``occurred_at`` (ISO NAIVE UTC)/
        ``snapshot`` — the event is self-sufficient, nothing else rides."""
        from datetime import datetime

        from src.domain_events.models import DomainEvent

        event = DomainEvent(
            type="new_record",
            occurred_at=datetime(2026, 11, 9, 12, 0, 0),
            snapshot={"client": {"name": "Анна"}},
        )
        event.id = "00000000-0000-0000-0000-000000000001"

        record = relay.stream_record(event)

        assert record == {
            "event_id": "00000000-0000-0000-0000-000000000001",
            "type": "new_record",
            "occurred_at": "2026-11-09T12:00:00",
            "snapshot": {"client": {"name": "Анна"}},
        }
