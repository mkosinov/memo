"""Process health mechanics of the headless daemons (GH #818 spec §3.3).

The three production processes of the notification pipeline (``relay``,
``dispatcher``, ``worker``) expose no HTTP endpoints and will not — a
compose healthcheck needs another channel. Two mechanisms live here, next
to ``src/util/process.py`` whose ``run_loop`` they augment:

- :func:`heartbeat_ticker` — an INDEPENDENT background asyncio task per
  process: it refreshes the Redis key ``notification:heartbeat:<name>``
  (value: int unix timestamp, TTL 30 s, interval 10 s). The ticker is
  deliberately decoupled from the work loop — a long legitimate iteration
  (the worker's worst legal one is ≈4 min: the channel pause and retry
  pauses ride inside it) never produces a stale key, so health signals do
  not flap on slow sends. A dead process stops beating: the key expires
  and the compose healthcheck (spec §3.3) sees an unhealthy container.
- :func:`watchdog_iteration` — the process watches ITSELF: the wrapper
  bounds ONE ``run_loop`` iteration; an iteration exceeding the bound is
  cancelled and the process terminates itself — the Docker restart policy
  then restarts it, so a hang is detected within minutes without an
  autoheal sidecar. The production bound rides the
  ``NOTIFICATION_WATCHDOG_ITERATION_SECONDS`` setting (the wiring passes
  it; this module only carries the default).

Home: ``src/util``, NOT ``src/notification`` — the domain-events relay
must heartbeat too, and ``src/domain_events`` is forbidden to import
``src/notification`` (docs/domain-rules/domain-events.md). The Redis
client construction follows the streams-core conventions
(``src/streams/transport.py``): decoded responses, retries OFF (a quiet
retry would hide the outage the caller must see), explicit pool ceiling,
socket timeout.

Accepted boundary (spec §3.3): an in-process watcher cannot see an
iteration that froze the event loop itself (a sync call with no await) —
neither the watchdog timer nor the ticker can run then. That case
surfaces through the STALE heartbeat key, the other half of the pair.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import time
from typing import TYPE_CHECKING, Protocol

from redis import Redis
from redis.backoff import NoBackoff
from redis.connection import ConnectionPool
from redis.retry import Retry

from src.streams.transport import MAX_POOL_CONNECTIONS, SOCKET_TIMEOUT_SECONDS

if TYPE_CHECKING:
    from collections.abc import Awaitable, Callable

#: Default logger/prefix of this module; daemons pass their own family
#: logger (the notification convention: "memo.notification.<module>").
logger = logging.getLogger("memo.util.heartbeat")

# ── contracts (spec §3.3 — the numbers are the contract) ─────────────────────

#: Beat interval: the key is refreshed every 10 s while the process lives.
HEARTBEAT_INTERVAL_SECONDS = 10.0

#: TTL of the heartbeat key: x3 the interval — a couple of missed beats
#: keep the key alive, a dead process expires it within 30 s.
HEARTBEAT_TTL_SECONDS = 30

#: Default watchdog bound — the ``NOTIFICATION_WATCHDOG_ITERATION_SECONDS``
#: setting of the wiring: x4 margin over the worst legal worker iteration
#: (~4 min). The wiring passes the setting; this default stands alone.
DEFAULT_WATCHDOG_ITERATION_SECONDS = 900.0

#: Exit code of the watchdog self-termination — the repo's fail-fast code.
WATCHDOG_EXIT_CODE = 2


class HeartbeatClient(Protocol):
    """The ONE Redis operation the ticker needs — the structural seam of
    the ticker's client parameter: the streams-convention
    :class:`redis.Redis` (see :func:`heartbeat_client`) satisfies it,
    tests bring recording fakes (the relay's ``_Publisher`` pattern)."""

    def set(self, name: str, value: int, *, ex: int) -> object: ...


def heartbeat_key(name: str, *, key_prefix: str = "") -> str:
    """The heartbeat key of one process (spec §3.3:
    ``notification:heartbeat:<name>``); ``key_prefix`` namespaces the key
    for the test contour — production keeps the default (no prefix), the
    ``RedisQueue`` convention."""
    return f"{key_prefix}notification:heartbeat:{name}"


def heartbeat_client(url: str) -> Redis:
    """A dedicated Redis client for the heartbeat contour — the streams-core
    construction conventions (decoded responses, retries OFF, socket
    timeout, explicit pool ceiling) in ONE place: a process builds it once
    over its ``REDIS_URL`` and passes the result straight into
    :func:`heartbeat_ticker`."""
    pool = ConnectionPool.from_url(
        url,
        max_connections=MAX_POOL_CONNECTIONS,
        socket_timeout=SOCKET_TIMEOUT_SECONDS,
        decode_responses=True,
        retry=Retry(NoBackoff(), 0),
    )
    return Redis(connection_pool=pool)


async def heartbeat_ticker(
    name: str,
    client: HeartbeatClient,
    *,
    interval: float = HEARTBEAT_INTERVAL_SECONDS,
    stop: asyncio.Event | None = None,
    key_prefix: str = "",
    log: logging.Logger = logger,
) -> None:
    """The beat loop (spec §3.3) — run as its OWN task next to the work
    loop (``asyncio.create_task(heartbeat_ticker(...))`` or a TaskGroup
    child): every ``interval`` seconds it writes ``int(unix now)`` into
    the process's heartbeat key with the 30 s TTL — beat first, wait
    second, so the key exists from the first moment of the process.

    ``stop`` — the same stop-event the signal handlers flip (a graceful
    SIGTERM ends the ticker without cancellation); ``None`` (the default)
    runs until the task is cancelled — both shutdown styles work. One
    failed beat never kills the ticker (the ``run_loop`` isolation rule):
    the key goes stale for this interval — the honest signal while Redis
    answers nothing — and the next tick retries; cancellation itself
    propagates. The caller owns the client's lifecycle (close it after
    the ticker has stopped)."""
    if interval <= 0:
        raise ValueError(f"heartbeat interval must be positive, got {interval}")
    stop = stop if stop is not None else asyncio.Event()
    key = heartbeat_key(name, key_prefix=key_prefix)
    while not stop.is_set():
        try:
            await asyncio.to_thread(client.set, key, int(time.time()), ex=HEARTBEAT_TTL_SECONDS)
        except Exception:
            log.exception(
                "heartbeat %s: beat failed — the key goes stale until the next tick",
                key,
            )
        with contextlib.suppress(asyncio.TimeoutError):
            await asyncio.wait_for(stop.wait(), timeout=interval)


def watchdog_iteration(
    iteration: Callable[[], Awaitable[None]],
    *,
    watchdog_iteration_seconds: float = DEFAULT_WATCHDOG_ITERATION_SECONDS,
    on_breach: Callable[[], None] | None = None,
    log: logging.Logger = logger,
) -> Callable[[], Awaitable[None]]:
    """The internal watchdog (spec §3.3) over ONE ``run_loop`` iteration —
    the wrapper the wiring wraps the existing loop callables with:
    ``run_loop``, ``install_signal_handlers`` and their callers stay
    untouched, a SIGTERM mid-iteration stays a clean shutdown
    cancellation (the timeout conversion only fires for the watchdog's
    own expiry).

    An iteration still running after ``watchdog_iteration_seconds`` is
    cancelled and the process terminates itself: the breach raises
    ``SystemExit`` THROUGH ``run_loop`` — its per-iteration
    ``except Exception`` guard does not catch ``BaseException`` — and out
    of the process entry; the Docker restart policy brings the process
    back. A ``TimeoutError`` raised by the iteration ITSELF (its own
    ``wait_for`` deadlines) passes through untouched — not a hang.

    ``on_breach`` — the termination-act seam (tests assert the exit path
    without killing the pytest runner; a wiring may journal before
    exiting). The default (``None``) is an immediate ``os._exit`` — no
    unwinding: the iteration is already cancelled and a hung process
    cannot be trusted to clean up. A handler that RETURNS instead of
    terminating does not resume the loop — the wrapper exits anyway."""
    if watchdog_iteration_seconds <= 0:
        raise ValueError(f"watchdog bound must be positive, got {watchdog_iteration_seconds}")

    async def guarded() -> None:
        timeout_cm = asyncio.timeout(watchdog_iteration_seconds)
        try:
            async with timeout_cm:
                await iteration()
        except TimeoutError:
            if not timeout_cm.expired():  # a plain METHOD on py312, not a property
                raise  # the iteration's own wait_for timeout — not a hang
        else:
            return
        log.error(
            "watchdog: one run_loop iteration exceeded the bound of %.1fs"
            " — terminating the process (the restart policy takes over)",
            watchdog_iteration_seconds,
        )
        if on_breach is not None:
            on_breach()
        else:
            os._exit(WATCHDOG_EXIT_CODE)
        raise SystemExit(WATCHDOG_EXIT_CODE)

    return guarded
