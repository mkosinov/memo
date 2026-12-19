"""Issue #591 evidence flow with a controlled provider and the real database."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

import src.models  # noqa: F401 — register ORM before importing the event model
from src.domain_events.models import DomainEvent
from src.notification.dispatcher import apply_status_event
from src.notification.models import (
    NotificationProviderFact,
    NotificationProviderMessage,
    NotificationTask,
    NotificationTemplate,
)
from src.notification.projection import notification_projection
from src.notification.receipts import (
    apply_provider_fact,
    apply_read_watermark,
    apply_receipt_check_failed,
)

pytestmark = pytest.mark.integration


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


async def _task(session, *, channel="telegram", root=None, peer="41"):
    event = DomainEvent(type="new_record", occurred_at=_now(), snapshot={})
    session.add(event)
    await session.flush()
    task = NotificationTask(
        event_id=event.id,
        scenario="new_record",
        status="queued",
        channel=channel,
        address=f"+7999000{peer:0>4}",
        payload={},
        template_id=str(uuid.uuid4()),
        template_body="Текст",
        root_task_id=root,
    )
    session.add(task)
    await session.commit()
    return task


def _event(task, stage, *, message_id=None, terminal=None, certainty=None):
    event = {
        "version": 2,
        "kind": "task_stage",
        "task_id": task.id,
        "channel": task.channel,
        "stage": stage,
        "outcome": stage,
        "error": None,
        "sent_text": "Текст" if stage == "sent" else None,
        "occurred_at": _now().isoformat() + "Z",
    }
    if message_id is not None:
        event["provider_reference"] = {
            "account": "777",
            "peer": "41",
            "message_id": str(message_id),
            "peer_access_hash": "123",
            "operation_ref": None,
        }
    if terminal is not None:
        event["terminal"] = terminal
    if certainty is not None:
        event["certainty"] = certainty
    return event


async def test_notification_591_telegram_sent_confirmed(db_session):
    task = await _task(db_session)
    before = await notification_projection(db_session, task.id)
    assert before.send_outcome is None and before.messages == ()
    event = _event(task, "sent", message_id=41)
    await apply_status_event(db_session, event)
    await apply_status_event(db_session, event)
    view = await notification_projection(db_session, task.id)
    assert view.send_outcome == "sent"
    assert view.recipient_status is None
    assert len(view.messages) == 1 and view.messages[0].source == "Telegram"
    facts = (
        (
            await db_session.execute(
                select(NotificationProviderFact).where(
                    NotificationProviderFact.fact_key == f"send:{task.id}"
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(facts) == 1


async def test_notification_591_telegram_read_correlated(db_session):
    first = await _task(db_session, peer="0041")
    second = await _task(db_session, peer="0042")
    other = await _task(db_session, peer="0043")
    for task, message_id, peer in ((first, 41, "41"), (second, 42, "41"), (other, 20, "99")):
        event = _event(task, "sent", message_id=message_id)
        event["provider_reference"]["peer"] = peer
        await apply_status_event(db_session, event)
    watermark = {
        "account": "777",
        "peer": "41",
        "max_id": 41,
        "check_id": str(uuid.uuid4()),
        "observed_at": _now().isoformat() + "Z",
    }
    await apply_read_watermark(db_session, watermark)
    await apply_read_watermark(db_session, watermark)
    await db_session.commit()
    assert (await notification_projection(db_session, first.id)).recipient_status == "read"
    assert (await notification_projection(db_session, second.id)).recipient_status is None
    assert (await notification_projection(db_session, other.id)).recipient_status is None
    facts = (
        (
            await db_session.execute(
                select(NotificationProviderFact).where(NotificationProviderFact.kind == "read")
            )
        )
        .scalars()
        .all()
    )
    assert len(facts) == 1


async def test_notification_591_unknown_no_fallback(db_session):
    task = await _task(db_session)
    await apply_status_event(
        db_session,
        _event(task, "uncertain", terminal=True, certainty="ambiguous_after_send_started"),
    )
    assert (await notification_projection(db_session, task.id)).send_outcome == "unknown"
    late_failure = _event(task, "failed", terminal=True, certainty="definite_rejection")
    assert await apply_status_event(db_session, late_failure) is None
    assert (await notification_projection(db_session, task.id)).send_outcome == "not_sent"


async def test_notification_591_pending_fact_and_capability(db_session):
    task = await _task(db_session)
    item = {
        "channel": "telegram",
        "account": "777",
        "peer": "41",
        "message_id": "41",
        "operation_id": task.id,
        "fact": "read",
        "fact_key": f"early-read:{task.id}",
        "source": "telegram:getPeerDialogs",
        "observed_at": _now().isoformat() + "Z",
    }
    await apply_provider_fact(db_session, item)
    await db_session.commit()
    await apply_status_event(db_session, _event(task, "sent", message_id=41))
    assert (await notification_projection(db_session, task.id)).recipient_status == "read"
    foreign = dict(item, fact_key=f"foreign:{task.id}", account="778")
    with pytest.raises(ValueError, match="does not match"):
        await apply_provider_fact(db_session, foreign)
    assert (await notification_projection(db_session, task.id)).recipient_status == "read"


async def test_notification_591_negative_fact_source_and_time(db_session):
    task = await _task(db_session)
    await apply_status_event(db_session, _event(task, "sent", message_id=41))
    when = (_now() + timedelta(seconds=1)).isoformat() + "Z"
    await apply_provider_fact(
        db_session,
        {
            "channel": "telegram",
            "account": "777",
            "peer": "41",
            "message_id": "41",
            "fact": "delivery_failed",
            "fact_key": f"failed:{task.id}",
            "source": "provider:test",
            "observed_at": when,
        },
    )
    await db_session.commit()
    view = await notification_projection(db_session, task.id)
    assert view.send_outcome == "sent"
    assert view.recipient_status == "delivery_failed"
    assert view.status_source == "provider:test"
    assert view.status_observed_at == datetime.fromisoformat(when.rstrip("Z"))


async def test_notification_591_late_sent_fact_promotes_unknown(db_session):
    task = await _task(db_session)
    await apply_status_event(
        db_session,
        _event(task, "uncertain", terminal=True, certainty="ambiguous_after_send_started"),
    )
    fact = {
        "channel": "telegram",
        "account": "777",
        "peer": "41",
        "message_id": "41",
        "operation_id": task.id,
        "fact": "sent",
        "fact_key": f"late-send:{task.id}",
        "source": "provider:correlation",
        "observed_at": _now().isoformat() + "Z",
    }
    await apply_provider_fact(db_session, fact)
    await db_session.commit()
    assert (await notification_projection(db_session, task.id)).send_outcome == "sent"
    message = await db_session.scalar(
        select(NotificationProviderMessage).where(NotificationProviderMessage.task_id == task.id)
    )
    assert message is not None and message.message_id == "41"


async def test_notification_591_lost_response_idempotent_retry():
    from telethon.tl.functions.messages import SendMessageRequest
    from telethon.tl.types import UpdateShortSentMessage

    from src.notification.channels.telegram import TelegramChannel, telegram_random_id
    from tests.test_notification_channel_telegram import StubTelegramClient

    class LostFirstResponse(StubTelegramClient):
        def __init__(self):
            super().__init__()
            self.created: dict[int, int] = {}
            self.random_ids: list[int] = []

        async def __call__(self, request):
            if not isinstance(request, SendMessageRequest):
                return await super().__call__(request)
            self.random_ids.append(request.random_id)
            self.created.setdefault(request.random_id, 41)
            if len(self.random_ids) == 1:
                raise ConnectionError("response lost after send")
            return UpdateShortSentMessage(
                id=self.created[request.random_id],
                pts=1,
                pts_count=1,
                date=datetime.now(UTC),
                out=True,
            )

    client = LostFirstResponse()
    channel = TelegramChannel(client)
    operation = str(uuid.uuid4())
    with pytest.raises(Exception, match="проблема сети"):
        await channel.send("+79990001122", "Текст", operation_id=operation)
    result = await channel.send("+79990001122", "Текст", operation_id=operation)
    assert result.stage == "sent" and result.provider_reference.message_id == "41"
    assert client.random_ids == [telegram_random_id(operation)] * 2
    assert len(client.created) == 1


async def test_notification_591_definite_failure_fallback(db_session, monkeypatch):
    from src.core.config import settings

    monkeypatch.setattr(settings, "NOTIFICATION_CHANNEL_PRIORITY", "telegram,mock")
    db_session.add(
        NotificationTemplate(
            event_type="new_record",
            channel=None,
            title="Test",
            body="Текст",
            is_default=True,
        )
    )
    await db_session.commit()
    task = await _task(db_session)
    continuation = await apply_status_event(
        db_session, _event(task, "failed", terminal=True, certainty="definite_rejection")
    )
    assert continuation is not None and continuation["channel"] == "mock"
    children = (
        (
            await db_session.execute(
                select(NotificationTask).where(
                    NotificationTask.root_task_id == task.id, NotificationTask.channel == "mock"
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(children) == 1
    child = children[0]
    success = _event(child, "sent", message_id="51")
    success["provider_reference"]["account"] = "mock"
    success["provider_reference"]["peer"] = "+79990000041"
    await apply_status_event(db_session, success)
    assert (await notification_projection(db_session, task.id)).send_outcome == "sent"
    messages = (
        (
            await db_session.execute(
                select(NotificationProviderMessage).where(
                    NotificationProviderMessage.task_id.in_([task.id, child.id])
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(messages) == 1 and messages[0].task_id == child.id


async def test_notification_591_read_poll_restart(db_session, monkeypatch):
    from types import SimpleNamespace

    from pydantic import SecretStr
    from sqlalchemy.ext.asyncio import async_sessionmaker
    from telethon.tl.types import PeerUser

    from src.core.config import settings
    from src.notification.channels.telegram import TelegramChannel
    from src.notification.queue import FakeQueue
    from src.notification.receipt_checks import run_receipt_check, schedule_receipt_checks
    from tests.test_notification_channel_telegram import StubTelegramClient

    class ReadClient(StubTelegramClient):
        async def __call__(self, request):
            from telethon.tl.functions.messages import GetPeerDialogsRequest

            if isinstance(request, GetPeerDialogsRequest):
                return SimpleNamespace(
                    dialogs=[
                        SimpleNamespace(
                            peer=PeerUser(41),
                            read_outbox_max_id=41,
                        )
                    ]
                )
            return await super().__call__(request)

    monkeypatch.setattr(settings, "TELEGRAM_API_HASH", SecretStr("receipt-test-key"))
    monkeypatch.setattr(settings, "NOTIFICATION_READ_POLL_ENABLED", True)
    task = await _task(db_session)
    await apply_status_event(db_session, _event(task, "sent", message_id=41))
    message = await db_session.scalar(
        select(NotificationProviderMessage).where(NotificationProviderMessage.task_id == task.id)
    )
    assert message is not None
    message.next_check_at = _now() - timedelta(seconds=1)
    await db_session.commit()
    queue = FakeQueue()
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)
    assert await schedule_receipt_checks(factory, queue) == 1
    claimed = queue.claim_receipt_checks()
    assert len(claimed) == 1
    # The worker died before ack: PEL reclaim gives the same signed job back.
    queue.reclaim_hanging_receipt_checks()
    restarted = queue.claim_receipt_checks()
    assert restarted[0]["check_id"] == claimed[0]["check_id"]
    await run_receipt_check(restarted[0], TelegramChannel(ReadClient()), queue)
    for event in queue.claim_statuses():
        await apply_read_watermark(db_session, event)
    await db_session.commit()
    view = await notification_projection(db_session, task.id)
    assert view.send_outcome == "sent" and view.recipient_status == "read"
    assert view.status_source == "telegram:getPeerDialogs"
    assert view.status_observed_at is not None
    facts = (
        (
            await db_session.execute(
                select(NotificationProviderFact).where(NotificationProviderFact.kind == "read")
            )
        )
        .scalars()
        .all()
    )
    assert len(facts) == 1


async def test_notification_591_read_poll_backoff(db_session):
    task = await _task(db_session)
    await apply_status_event(db_session, _event(task, "sent", message_id=41))
    message = await db_session.scalar(
        select(NotificationProviderMessage).where(NotificationProviderMessage.task_id == task.id)
    )
    assert message is not None
    observed = _now()
    failure = {
        "account": "777",
        "peer": "41",
        "observed_at": observed.isoformat() + "Z",
        "reason": "ConnectionError",
        "retry_after": 120,
    }
    await apply_receipt_check_failed(db_session, failure)
    assert message.check_failures == 1
    assert message.next_check_at == observed + timedelta(seconds=120)
    await apply_receipt_check_failed(db_session, failure)
    assert message.check_failures == 2
    assert message.next_check_at == observed + timedelta(seconds=240)
    await apply_receipt_check_failed(
        db_session, dict(failure, reason="FloodWaitError", retry_after=600)
    )
    assert message.next_check_at == observed + timedelta(seconds=600)


async def test_notification_591_projection_two_messages_no_technical_keys(db_session):
    from dataclasses import asdict

    root = await _task(db_session)
    child = await _task(db_session, channel="mock", root=root.id)
    await apply_status_event(db_session, _event(root, "sent", message_id=41))
    mock_sent = _event(child, "sent", message_id="mock-51")
    mock_sent["provider_reference"].update(account="mock", peer="+79990000041")
    await apply_status_event(db_session, mock_sent)
    await apply_read_watermark(
        db_session,
        {
            "account": "777",
            "peer": "41",
            "max_id": 41,
            "check_id": str(uuid.uuid4()),
            "observed_at": _now().isoformat() + "Z",
        },
    )
    await db_session.commit()
    view = await notification_projection(db_session, root.id)
    assert view.send_outcome == "sent" and view.recipient_status == "read"
    assert len(view.messages) == 2
    exposed = str(asdict(view))
    assert "access_hash" not in exposed
    assert "random_id" not in exposed
    assert "provider_reference" not in exposed


async def test_notification_591_receipt_check_signature_and_batch(monkeypatch):
    from pydantic import SecretStr

    from src.core.config import settings
    from src.notification.receipt_checks import signed_check, validate_check

    monkeypatch.setattr(settings, "TELEGRAM_API_HASH", SecretStr("receipt-test-key"))
    body = {
        "version": 2,
        "kind": "receipt_check",
        "check_id": str(uuid.uuid4()),
        "account": "777",
        "peers": [{"type": "private", "id": "41", "access_hash": "123"}],
    }
    signed = signed_check(body)
    validate_check(signed)
    with pytest.raises(ValueError, match="signature"):
        validate_check(dict(signed, account="778"))
    with pytest.raises(ValueError, match="batch exceeds"):
        validate_check(signed_check(dict(body, peers=body["peers"] * 101)))
    with pytest.raises(ValueError, match="private peer"):
        validate_check(
            signed_check(
                dict(
                    body,
                    peers=[
                        {
                            "type": "channel",
                            "id": "41",
                            "access_hash": "123",
                        }
                    ],
                )
            )
        )


def test_notification_591_telegram_random_id_low_bits_and_zero(monkeypatch):
    from src.notification.channels import telegram

    operation = str(uuid.uuid4())
    digest = telegram.hashlib.sha256(f"memo:telegram:v1:{operation}".encode()).digest()
    assert (
        telegram.telegram_random_id(operation) == (int.from_bytes(digest, "big") & ((1 << 63) - 1))
        or 1
    )

    class ZeroDigest:
        def digest(self):
            return bytes(32)

    monkeypatch.setattr(telegram.hashlib, "sha256", lambda _value: ZeroDigest())
    assert telegram.telegram_random_id(operation) == 1


async def test_notification_591_telegram_worker_dispatcher_e2e(db_session, monkeypatch):
    import asyncio

    from pydantic import SecretStr
    from sqlalchemy.ext.asyncio import async_sessionmaker

    from src.core.config import settings
    from src.notification import dispatcher, worker
    from src.notification.channels.telegram import TelegramChannel
    from src.notification.queue import FakeQueue, build_task_payload
    from tests.test_notification_channel_telegram import StubTelegramClient

    monkeypatch.setattr(settings, "TELEGRAM_API_ID", 123)
    monkeypatch.setattr(settings, "TELEGRAM_API_HASH", SecretStr("test-hash"))
    monkeypatch.setattr(settings, "TELEGRAM_SESSION", SecretStr("test-session"))
    task = await _task(db_session)
    task_id = task.id
    queue = FakeQueue()
    queue.enqueue_task(build_task_payload(task, _now().isoformat() + "Z"))
    before = await notification_projection(db_session, task.id)
    assert before.send_outcome is None and before.messages == ()
    await worker.delivery_once(
        queue, {"telegram": TelegramChannel(StubTelegramClient())}, asyncio.Event()
    )
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)
    await dispatcher.statuses_once(factory, queue)
    db_session.expire_all()
    after = await notification_projection(db_session, task_id)
    assert after.send_outcome == "sent"
    assert len(after.messages) == 1 and after.messages[0].source == "Telegram"
    assert after.recipient_status is None
