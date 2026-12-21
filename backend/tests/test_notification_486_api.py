"""Delivery journal query contract for issue #486."""

import uuid
from datetime import datetime

import pytest
from sqlalchemy import event as sa_event

import src.models  # noqa: F401 — ORM registry for integration DB
from src.core.config import settings
from src.domain_events.models import DomainEvent
from src.models.client import Client
from src.models.staff import Staff
from src.notification.deliveries import get_delivery, list_deliveries
from src.notification.models import NotificationTask, NotificationTaskAttempt
from src.notification.queue import FakeQueue
from src.notification.scenarios import ManualResendError, resend_notification

pytestmark = pytest.mark.integration


async def _root(session, *, status="failed", outcome="not_sent", at=None,
                recipient_type=None, staff_id=None, client_id=None):
    at = at or datetime(2026, 12, 19, 10, 0)
    event = DomainEvent(type="new_record", occurred_at=at, snapshot={})
    session.add(event)
    await session.flush()
    # recipient kwargs are optional: omitted values fall through to the
    # ORM defaults (recipient_type='client', staff_id NULL) — the legacy
    # row state the migration backfills.
    recipient_kwargs: dict = {}
    if recipient_type is not None:
        recipient_kwargs["recipient_type"] = recipient_type
    if staff_id is not None:
        recipient_kwargs["staff_id"] = staff_id
    root = NotificationTask(
        event_id=event.id, scenario="new_record", status=status,
        channel="mock", address="+79990001122", payload={},
        template_id=str(uuid.uuid4()), template_body="Текст",
        send_outcome=outcome, created_at=at, client_id=client_id,
        **recipient_kwargs,
    )
    session.add(root)
    await session.commit()
    return root


async def _seed_staff(session, *, first_name, last_name):
    staff = Staff(first_name=first_name, last_name=last_name)
    session.add(staff)
    await session.flush()
    return staff


async def _seed_client(session, *, name, phone="+79990001122"):
    client = Client(name=name, phone=phone, channel="telegram")
    session.add(client)
    await session.flush()
    return client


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


async def test_recipient_projection_client_row(db_session):
    client = await _seed_client(db_session, name="Анна Клиентова")
    root = await _root(db_session, client_id=client.id)
    page, total = await list_deliveries(db_session, page=1, per_page=10)
    assert total == 1
    assert page[0]["recipient"] == {"type": "client", "name": "Анна Клиентова"}
    detail = await get_delivery(db_session, root.id)
    assert detail["recipient"] == {"type": "client", "name": "Анна Клиентова"}
    assert detail["client"]["id"] == client.id  # record context untouched


async def test_recipient_projection_master_and_admin_rows(db_session):
    master = await _seed_staff(db_session, first_name="Мария", last_name="Иванова")
    admin = await _seed_staff(db_session, first_name="Ольга", last_name="Админова")
    master_root = await _root(db_session, recipient_type="master", staff_id=master.id)
    admin_root = await _root(db_session, recipient_type="admin", staff_id=admin.id)
    page, _ = await list_deliveries(db_session, page=1, per_page=10)
    by_id = {item["id"]: item for item in page}
    # «Фамилия Имя» — the snapshot builder's display composition
    assert by_id[master_root.id]["recipient"] == {"type": "master", "name": "Иванова Мария"}
    assert by_id[admin_root.id]["recipient"] == {"type": "admin", "name": "Админова Ольга"}


async def test_recipient_projection_skip_with_card(db_session):
    # a bound skip (e.g. admin card without a phone) still names its card
    staff = await _seed_staff(db_session, first_name="Пётр", last_name="Пропусков")
    await _root(
        db_session, status="skipped", outcome=None,
        recipient_type="admin", staff_id=staff.id,
    )
    page, _ = await list_deliveries(db_session, page=1, per_page=10)
    assert page[0]["recipient"] == {"type": "admin", "name": "Пропусков Пётр"}
    assert page[0]["state"] == "skipped"


async def test_recipient_projection_skip_without_card(db_session):
    # unbound skip — no card bound (FK NULL) → empty name
    await _root(db_session, status="skipped", outcome=None, recipient_type="master")
    page, _ = await list_deliveries(db_session, page=1, per_page=10)
    assert page[0]["recipient"] == {"type": "master", "name": ""}


async def test_recipient_projection_legacy_client_only_row(db_session):
    # a row created before the feature: recipient_type backfilled to
    # 'client' (server default), staff_id NULL, client context attached —
    # reads unchanged with the recipient added.
    client = await _seed_client(db_session, name="Легаси Клиент")
    root = await _root(db_session, client_id=client.id)
    assert root.recipient_type == "client" and root.staff_id is None
    page, _ = await list_deliveries(db_session, page=1, per_page=10)
    assert page[0]["recipient"] == {"type": "client", "name": "Легаси Клиент"}
    assert page[0]["client"] == {"id": client.id, "name": "Легаси Клиент", "phone": "+79990001122"}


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


async def test_api_deliveries_carry_recipient_in_list_and_detail(api_client, db_session):
    staff = await _seed_staff(db_session, first_name="Мария", last_name="Иванова")
    client = await _seed_client(db_session, name="Анна Клиентова")
    master_root = await _root(
        db_session, recipient_type="master", staff_id=staff.id, client_id=client.id
    )
    client_root = await _root(db_session, client_id=client.id)

    listing = api_client.get("/api/v1/notifications/deliveries")
    assert listing.status_code == 200
    items = {item["id"]: item for item in listing.json()["items"]}
    assert items[master_root.id]["recipient"] == {"type": "master", "name": "Иванова Мария"}
    assert items[client_root.id]["recipient"] == {"type": "client", "name": "Анна Клиентова"}

    detail = api_client.get(f"/api/v1/notifications/deliveries/{master_root.id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["recipient"] == {"type": "master", "name": "Иванова Мария"}
    # the client block stays the record context for every role
    assert body["client"]["id"] == client.id


async def test_api_admin_and_skip_rows_project_recipient_through_http(api_client, db_session):
    # Matrix cells behind the service-level projection tests: the admin
    # type and both skip shapes survive the HTTP response serialization
    # (DeliveryRecipient keeps an empty name as "" — not null, not dropped).
    admin = await _seed_staff(db_session, first_name="Ольга", last_name="Админова")
    card_skip = await _root(
        db_session, status="skipped", outcome=None,
        recipient_type="admin", staff_id=admin.id,
    )
    bare_skip = await _root(
        db_session, status="skipped", outcome=None, recipient_type="master"
    )

    listing = api_client.get("/api/v1/notifications/deliveries?state=skipped")
    assert listing.status_code == 200
    items = {item["id"]: item for item in listing.json()["items"]}
    assert items[card_skip.id]["recipient"] == {"type": "admin", "name": "Админова Ольга"}
    assert items[bare_skip.id]["recipient"] == {"type": "master", "name": ""}

    for root, expected in (
        (card_skip, {"type": "admin", "name": "Админова Ольга"}),
        (bare_skip, {"type": "master", "name": ""}),
    ):
        detail = api_client.get(f"/api/v1/notifications/deliveries/{root.id}")
        assert detail.status_code == 200
        assert detail.json()["recipient"] == expected


async def test_api_legacy_client_row_reads_unchanged_with_recipient(api_client, db_session):
    client = await _seed_client(db_session, name="Легаси Клиент")
    root = await _root(db_session, status="sent", outcome="sent", client_id=client.id)
    assert root.recipient_type == "client" and root.staff_id is None

    detail = api_client.get(f"/api/v1/notifications/deliveries/{root.id}")
    assert detail.status_code == 200
    body = detail.json()
    assert body["recipient"] == {"type": "client", "name": "Легаси Клиент"}
    assert body["state"] == "sent"  # old read behavior intact
    assert body["client"] == {"id": client.id, "name": "Легаси Клиент", "phone": "+79990001122"}
