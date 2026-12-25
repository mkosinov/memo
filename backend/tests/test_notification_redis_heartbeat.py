"""GH #818 (spec §3.3) — the heartbeat ticker against the real Redis
contour: the key is written with a fresh int unix timestamp and
re-written across ticks, the TTL contract (30 s) is on the live key,
the stop-event ends the ticker gracefully, and the streams-convention
client factory round-trips decoded values.

Marked ``redis`` with the declarative ``skipif`` guard over
``REDIS_URL`` (§3.6); each test works in its own key-prefix workspace.
"""

from __future__ import annotations

import asyncio
import contextlib
import time

from src.util.heartbeat import (
    HEARTBEAT_TTL_SECONDS,
    heartbeat_client,
    heartbeat_key,
    heartbeat_ticker,
)
from tests.notification_redis_support import (
    RedisContour,
    contour_fixture,
    redis_marks,
    redis_url,
)

pytestmark = redis_marks

contour = contour_fixture()  # per-test isolated workspace fixture (§3.6)

#: Test cadence (test speed — the production default is 10 s): the int
#: unix-stamp contract advances once per second, the freshness test
#: deliberately crosses a unix-second boundary between its two reads.
TEST_INTERVAL_SECONDS = 0.05


class TestTickerContour:
    async def test_key_written_fresh_and_updated_across_ticks(self, contour: RedisContour) -> None:
        client = contour.client
        name = "worker"
        key = heartbeat_key(name, key_prefix=contour.prefix)
        task = asyncio.create_task(
            heartbeat_ticker(
                name, client, interval=TEST_INTERVAL_SECONDS, key_prefix=contour.prefix
            )
        )
        try:
            await asyncio.sleep(0.3)  # several beats in — the key exists
            first = client.get(key)
            assert first is not None  # the exact §3.3 key shape, under the contour prefix
            await asyncio.sleep(1.1)  # the ticker stays alive across the reads
            second = client.get(key)
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

        assert second is not None
        assert int(second) > int(first)
        # both stamps are fresh unix time — the independent ticker keeps
        # beating regardless of what the (absent) work loop does
        now = int(time.time())
        assert abs(now - int(first)) < 5
        assert abs(now - int(second)) < 5

    async def test_ttl_contract_on_the_live_key(self, contour: RedisContour) -> None:
        name = "dispatcher"
        key = heartbeat_key(name, key_prefix=contour.prefix)
        task = asyncio.create_task(
            heartbeat_ticker(
                name, contour.client, interval=TEST_INTERVAL_SECONDS, key_prefix=contour.prefix
            )
        )
        try:
            await asyncio.sleep(0.2)  # beats in — the key is live
            ttl = contour.client.ttl(key)
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

        assert ttl != -2  # the key exists
        assert ttl != -1  # the expiry IS set — a healthcheck can rely on expiry
        assert 0 < ttl <= HEARTBEAT_TTL_SECONDS

    async def test_stop_event_ends_the_ticker(self, contour: RedisContour) -> None:
        stop = asyncio.Event()
        name = "relay"
        task = asyncio.create_task(
            heartbeat_ticker(
                name,
                contour.client,
                interval=TEST_INTERVAL_SECONDS,
                stop=stop,
                key_prefix=contour.prefix,
            )
        )
        await asyncio.sleep(0.2)
        stop.set()
        await asyncio.wait_for(task, timeout=1.0)  # graceful, no cancellation

        assert contour.client.exists(heartbeat_key(name, key_prefix=contour.prefix)) == 1


class TestClientFactory:
    def test_streams_conventions_roundtrip_decoded(self, contour: RedisContour) -> None:
        probe = f"{contour.prefix}probe-key"
        client = heartbeat_client(redis_url())
        try:
            client.set(probe, "probe-value")
            assert client.get(probe) == "probe-value"  # decode_responses=True
        finally:
            client.delete(probe)
            client.close()
