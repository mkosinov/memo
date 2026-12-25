"""GH #818 (spec §3.3) — the process health mechanics in ``src/util``:
the heartbeat key naming and contract constants, the ticker's LOOP
mechanics against a recording fake client (beat-first, per-tick
isolation, stop/cancellation shutdown), and the watchdog wrapper over a
``run_loop`` iteration (breach → the exit path, within-bound → no
breach, foreign ``TimeoutError`` passes, ``run_loop`` composition).

The REAL-Redis contract of the ticker (value freshness across ticks,
the 30 s TTL on the live key) is the
``tests/test_notification_redis_heartbeat.py`` contour.
"""

from __future__ import annotations

import asyncio
import logging
import os
from contextlib import contextmanager
from typing import TYPE_CHECKING

import pytest

from src.util.heartbeat import (
    DEFAULT_WATCHDOG_ITERATION_SECONDS,
    HEARTBEAT_INTERVAL_SECONDS,
    HEARTBEAT_TTL_SECONDS,
    WATCHDOG_EXIT_CODE,
    heartbeat_key,
    heartbeat_ticker,
    watchdog_iteration,
)
from src.util.process import run_loop

if TYPE_CHECKING:
    from collections.abc import Iterator

pytestmark = pytest.mark.pure_unit

_LOGGER = logging.getLogger("memo.test.util_heartbeat")


class _ListHandler(logging.Handler):
    """In-memory sink — caplog is unusable in this repo (the session
    schema setup runs alembic/env.py whose ``fileConfig`` defaults to
    ``disable_existing_loggers=True``, silently dropping records from
    collection-time loggers)."""

    def __init__(self) -> None:
        super().__init__()
        self.messages: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.messages.append(record.getMessage())


@contextmanager
def capture_logs(log: logging.Logger) -> Iterator[list[str]]:
    handler = _ListHandler()
    old_level, old_disabled = log.level, log.disabled
    log.setLevel(logging.DEBUG)
    log.disabled = False
    log.addHandler(handler)
    try:
        yield handler.messages
    finally:
        log.removeHandler(handler)
        log.setLevel(old_level)
        log.disabled = old_disabled


class _RecordingClient:
    """Stand-in for the Redis client the ticker beats through: records
    every ``set`` call, can fail one call (a transport outage) and flip
    the stop-event after N beats."""

    def __init__(
        self,
        *,
        fail_on_call: int | None = None,
        stop_after: int | None = None,
        stop: asyncio.Event | None = None,
    ) -> None:
        self.calls: list[tuple[str, int, int]] = []
        self._fail_on_call = fail_on_call
        self._stop_after = stop_after
        self._stop = stop

    def set(self, name: str, value: int, *, ex: int) -> None:
        self.calls.append((name, value, ex))
        if self._fail_on_call is not None and len(self.calls) == self._fail_on_call:
            raise ConnectionError("redis down")
        if (
            self._stop_after is not None
            and self._stop is not None
            and len(self.calls) >= self._stop_after
        ):
            self._stop.set()


class TestContractConstants:
    def test_heartbeat_numbers_are_the_spec_contract(self) -> None:
        assert HEARTBEAT_INTERVAL_SECONDS == 10.0
        assert HEARTBEAT_TTL_SECONDS == 30

    def test_default_watchdog_bound_is_900(self) -> None:
        assert DEFAULT_WATCHDOG_ITERATION_SECONDS == 900

    def test_watchdog_exit_code_is_the_fail_fast_code(self) -> None:
        assert WATCHDOG_EXIT_CODE == 2


class TestHeartbeatKey:
    def test_production_key_shape(self) -> None:
        assert heartbeat_key("worker") == "notification:heartbeat:worker"

    def test_prefix_namespaces_the_key(self) -> None:
        assert heartbeat_key("relay", key_prefix="t818:") == "t818:notification:heartbeat:relay"


class TestTickerLoop:
    async def test_beats_immediately_then_every_interval_until_stop(self) -> None:
        stop = asyncio.Event()
        client = _RecordingClient(stop_after=3, stop=stop)
        await heartbeat_ticker("worker", client, interval=0.01, stop=stop, log=_LOGGER)

        assert len(client.calls) == 3
        key, value, ttl = client.calls[0]
        assert key == heartbeat_key("worker")
        assert ttl == HEARTBEAT_TTL_SECONDS
        assert isinstance(value, int)
        assert all(isinstance(v, int) for _k, v, _t in client.calls)

    async def test_preset_stop_beats_nothing(self) -> None:
        stop = asyncio.Event()
        stop.set()
        client = _RecordingClient()
        await heartbeat_ticker("worker", client, interval=0.01, stop=stop, log=_LOGGER)

        assert client.calls == []

    async def test_failed_beat_is_isolated_and_logged(self) -> None:
        stop = asyncio.Event()
        client = _RecordingClient(fail_on_call=1, stop_after=3, stop=stop)
        with capture_logs(_LOGGER) as messages:
            await heartbeat_ticker("worker", client, interval=0.01, stop=stop, log=_LOGGER)

        assert len(client.calls) == 3  # the outage did not kill the ticker
        assert any("beat failed" in m for m in messages), messages

    async def test_cancellation_propagates(self) -> None:
        client = _RecordingClient()
        task = asyncio.create_task(heartbeat_ticker("worker", client, interval=30.0, log=_LOGGER))
        await asyncio.sleep(0.05)  # first beat done, then it dozes on the interval
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert len(client.calls) == 1

    async def test_non_positive_interval_fails_loudly(self) -> None:
        with pytest.raises(ValueError):
            await heartbeat_ticker("worker", _RecordingClient(), interval=0)


class TestWatchdog:
    async def test_iteration_within_bound_completes_without_breach(self) -> None:
        breaches: list[str] = []
        completed = False

        async def iteration() -> None:
            nonlocal completed
            await asyncio.sleep(0.01)
            completed = True

        wrapped = watchdog_iteration(
            iteration,
            watchdog_iteration_seconds=0.5,
            on_breach=lambda: breaches.append("breach"),
        )
        await wrapped()

        assert completed
        assert breaches == []

    async def test_iteration_over_bound_terminates_via_the_seam(self) -> None:
        """An iteration still running after the bound: cancelled, the seam
        fires, and the wrapper EXITS (``SystemExit`` — through
        ``run_loop``'s ``except Exception`` guard it does not survive)."""
        breaches: list[str] = []
        completed = False

        async def iteration() -> None:
            nonlocal completed
            await asyncio.sleep(0.5)
            completed = True

        wrapped = watchdog_iteration(
            iteration,
            watchdog_iteration_seconds=0.05,
            on_breach=lambda: breaches.append("breach"),
        )
        with pytest.raises(SystemExit) as exit_info:
            await wrapped()

        assert exit_info.value.code == WATCHDOG_EXIT_CODE
        assert breaches == ["breach"]
        assert not completed  # the hung iteration was cancelled, not awaited out

    async def test_foreign_timeout_is_not_a_breach(self) -> None:
        """The iteration's OWN ``wait_for`` timeout must not kill the
        process — only the watchdog's expiry is a breach."""
        breaches: list[str] = []

        async def iteration() -> None:
            await asyncio.sleep(0.01)
            raise TimeoutError("the iteration's own deadline")

        wrapped = watchdog_iteration(
            iteration,
            watchdog_iteration_seconds=5.0,
            on_breach=lambda: breaches.append("breach"),
        )
        with pytest.raises(TimeoutError):
            await wrapped()

        assert breaches == []

    async def test_breach_propagates_through_run_loop(self) -> None:
        """The wiring contract: the wrapper composes with the existing
        ``run_loop`` — a breach exits THROUGH the loop (its per-iteration
        ``except Exception`` must not swallow ``SystemExit``)."""
        stop = asyncio.Event()

        async def iteration() -> None:
            await asyncio.sleep(10.0)

        wrapped = watchdog_iteration(
            iteration, watchdog_iteration_seconds=0.02, on_breach=lambda: None
        )
        with pytest.raises(SystemExit):
            await run_loop("cycle", stop, 0.001, wrapped, log=_LOGGER)

    async def test_default_termination_exits_the_process(
        self, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        """The default breach path (no seam): an immediate ``os._exit``
        with the fail-fast code — patched here so pytest survives."""
        exits: list[int] = []
        monkeypatch.setattr(os, "_exit", lambda code: exits.append(code))

        async def iteration() -> None:
            await asyncio.sleep(0.5)

        wrapped = watchdog_iteration(iteration, watchdog_iteration_seconds=0.02, log=_LOGGER)
        with (
            capture_logs(_LOGGER) as messages,
            pytest.raises(SystemExit) as exit_info,
        ):
            await wrapped()

        assert exits == [WATCHDOG_EXIT_CODE]
        assert exit_info.value.code == WATCHDOG_EXIT_CODE
        assert any("exceeded the bound" in m for m in messages), messages

    def test_non_positive_bound_fails_at_wrap_time(self) -> None:
        async def iteration() -> None:
            return None

        with pytest.raises(ValueError):
            watchdog_iteration(iteration, watchdog_iteration_seconds=0)
