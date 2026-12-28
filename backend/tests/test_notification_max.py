from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from telethon.tl.types import UserStatusLastWeek, UserStatusOffline, UserStatusRecently

from src.core.config import settings
from src.notification.channels.base import ChannelTransportError
from src.notification.channels.max import MaxChannel
from src.notification.channels.telegram import TelegramChannel
from src.notification.queue import FakeQueue
from src.notification.routing import channel_order
from src.notification.worker import deliver_task


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "first"),
    [
        (UserStatusLastWeek(), "max"),
        (UserStatusRecently(), "telegram"),
        (UserStatusOffline(datetime.now(UTC) - timedelta(hours=49)), "max"),
        (UserStatusOffline(datetime.now(UTC) - timedelta(hours=47)), "telegram"),
        (None, "telegram"),
    ],
)
async def test_client_channel_order(monkeypatch, status, first):
    monkeypatch.setattr(settings, "NOTIFICATION_CHANNEL_PRIORITY", "telegram,max")
    monkeypatch.setattr(TelegramChannel, "is_available", AsyncMock(return_value=True))
    client = SimpleNamespace(
        is_connected=lambda: True, is_user_authorized=AsyncMock(return_value=True),
        disconnect=AsyncMock(),
    )
    monkeypatch.setattr(TelegramChannel, "_ensure_client", lambda _: client)
    monkeypatch.setattr(TelegramChannel, "_resolve", AsyncMock(return_value=SimpleNamespace(
        status=status,
    )))

    priority = await channel_order("+79990001122", is_client=True)

    assert priority[0] == first
    assert set(priority) == {"telegram", "max"}
    client.disconnect.assert_awaited_once()


@pytest.mark.asyncio
async def test_explicit_max_precedes_automatic_routing(monkeypatch):
    monkeypatch.setattr(settings, "NOTIFICATION_CHANNEL_PRIORITY", "telegram,max,mock2")
    probe = AsyncMock(return_value=False)
    monkeypatch.setattr(TelegramChannel, "prefer_max", probe)
    assert await channel_order("+79990001122", is_client=True, prefer_max=True) == [
        "max", "telegram", "mock2",
    ]
    probe.assert_not_awaited()


@pytest.mark.asyncio
async def test_stage_routes_other_numbers_to_mock(monkeypatch):
    monkeypatch.setattr(settings, "NOTIFICATION_CHANNEL_PRIORITY", "telegram,max,mock")
    monkeypatch.setattr(settings, "NOTIFICATION_REAL_SEND_ALLOWLIST", "+79990001123")
    assert await channel_order("+79990001122", is_client=True, prefer_max=True) == ["mock"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("accepted", "final_stage"), [(True, "submitted"), (False, "uncertain")])
async def test_max_acceptance_and_timeout_do_not_report_sent(monkeypatch, accepted, final_stage):
    import asyncio

    channel = MaxChannel()
    monkeypatch.setattr(channel, "is_available", AsyncMock(return_value=True))
    calls = []

    def submit(operation_id, peer, text):
        calls.append((operation_id, peer, text))
        if not accepted:
            raise ChannelTransportError("MAX: ответ GREEN-API не подтверждён")
        return "123:abc"

    monkeypatch.setattr(channel, "_submit_once", submit)
    events = []
    sleep = AsyncMock()

    async def publish(event):
        events.append(event)

    await deliver_task(
        {"task_id": "test", "channel": "max", "address": "+79990001122",
         "template_body": "Запись", "payload": {}},
        {"max": channel}, FakeQueue(), retries=3, sleep=sleep,
        stop=asyncio.Event(), publish=publish,
    )

    assert calls == [("test", "79990001122@c.us", "Запись")]
    assert [event["stage"] for event in events] == ["sending", final_stage]
    assert events[-1]["terminal"]
    sleep.assert_not_awaited()
