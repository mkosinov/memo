"""Delivery journal query contract for issue #486."""

import uuid
from datetime import datetime

import pytest
from sqlalchemy import event as sa_event

import src.models  # noqa: F401 — ORM registry for integration DB
from src.core.config import settings
from src.domain_events.models import DomainEvent
from src.notification.deliveries import get_delivery, list_deliveries
from src.notification.models import NotificationTask, NotificationTaskAttempt
from src.notification.queue import FakeQueue
from src.notification.scenarios import ManualResendError, resend_notification

pytestmark = pytest.mark.integration


async def _root(session, *, status="failed", outcome="not_sent", at=None):
    at = at or datetime(2026, 12, 19, 10, 0)
    event = DomainEvent(type="new_record", occurred_at=at, snapshot={})
    session.add(event)
    await session.flush()
    root = NotificationTask(
        event_id=event.id, scenario="new_record", status=status,
        channel="mock", address="+79990001122", payload={},
        template_id=str(uuid.uuid4()), template_body="Текст",
        send_outcome=outcome, created_at=at,
    )
    session.add(root)
    await session.commit()
    return root


async def test_filter_state_before_count_and_page_with_active_child(db_session):
    complete = await _root(db_session)
    active = await _root(db_session, outcome="sent")
    child = NotificationTask(
        event_id=active.event_id, scenario="new_record", status="queued",
        channel="mock2", address=active.address, payload={},
        template_id=active.template_id, template_body="Текст",
        root_task_id=active.id, parent_task_id=active.id,
    )
    db_session.add(child)
    await db_session.commit()

    page, total = await list_deliveries(db_session, page=1, per_page=1, state="not_sent")
    assert total == 1 and [item["id"] for item in page] == [complete.id]
    page, total = await list_deliveries(db_session, page=1, per_page=1, state="in_flight")
    assert total == 1 and [item["id"] for item in page] == [active.id]
    assert (await get_delivery(db_session, child.id)) is None


async def test_unknown_null_and_detail_projection_match(db_session):
    root = await _root(db_session, status="uncertain", outcome=None)
    db_session.add(NotificationTaskAttempt(
        task_id=root.id, channel="mock", stage="failed", outcome="timeout",
        error="timeout", sent_text="Текст", occurred_at=datetime(2026, 12, 19, 10, 1),
    ))
    await db_session.commit()
    page, total = await list_deliveries(db_session, page=1, per_page=20, state="unknown")
    detail = await get_delivery(db_session, root.id)
    assert total == 1
    assert page[0]["state"] == detail["state"] == "unknown"
    assert page[0]["recipient_status"] == detail["recipient_status"] is None
    assert detail["text"] == "Текст"
    assert detail["chain"][0]["attempts"][0]["error"] == "timeout"
    assert "provider_reference" not in repr(detail)


async def test_page_query_count_is_constant(db_session):
    for _ in range(20):
        await _root(db_session)
    engine = db_session.bind.sync_engine
    statements = []

    def count(_conn, _cursor, statement, _parameters, _context, _many):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    sa_event.listen(engine, "before_cursor_execute", count)
    try:
        await list_deliveries(db_session, page=1, per_page=1)
        one = len(statements)
        statements.clear()
        await list_deliveries(db_session, page=1, per_page=20)
        twenty = len(statements)
    finally:
        sa_event.remove(engine, "before_cursor_execute", count)
    assert one == twenty


async def test_resend_rechecks_active_child_and_skipped_root(db_session):
    root = await _root(db_session, status="failed", outcome="sent")
    db_session.add(NotificationTask(
        event_id=root.event_id, scenario="new_record", status="queued",
        channel="mock2", address=root.address, payload={},
        template_id=root.template_id, template_body="Текст",
        root_task_id=root.id, parent_task_id=root.id,
    ))
    await db_session.commit()
    root_id = root.id
    with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_STATE_INVALID"):
        await resend_notification(db_session, FakeQueue(), root_id)

    skipped = await _root(db_session, status="skipped", outcome=None)
    skipped_id = skipped.id
    with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_STATE_INVALID"):
        await resend_notification(db_session, FakeQueue(), skipped_id)


def test_send_route_closed_body_and_error_codes(api_client, monkeypatch):
    missing = str(uuid.uuid4())
    monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", False)
    disabled = api_client.post("/api/v1/notifications/send", json={"delivery_id": missing})
    assert disabled.status_code == 503
    assert disabled.json()["detail"]["code"] == "NOTIFICATION_STACK_DISABLED"

    monkeypatch.setattr(settings, "NOTIFICATION_ENABLED", True)
    extra = api_client.post(
        "/api/v1/notifications/send", json={"delivery_id": missing, "bypass": True}
    )
    assert extra.status_code == 422
    absent = api_client.post("/api/v1/notifications/send", json={"delivery_id": missing})
    assert absent.status_code == 404
    assert absent.json()["detail"]["code"] == "NOTIFICATION_DELIVERY_NOT_FOUND"


def test_admin_read_routes_return_empty_journal_and_missing_root(api_client):
    listing = api_client.get("/api/v1/notifications/deliveries")
    assert listing.status_code == 200
    assert listing.json()["items"] == []
    assert listing.json()["total"] == 0
    missing = api_client.get(f"/api/v1/notifications/deliveries/{uuid.uuid4()}")
    assert missing.status_code == 404
    assert missing.json()["detail"]["code"] == "NOTIFICATION_DELIVERY_NOT_FOUND"
