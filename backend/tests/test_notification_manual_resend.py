"""Manual resend per recipient (#817 Task 3) — the #486 gates unchanged.

The resend root inherits the source delivery's recipient verbatim
(``recipient_type`` / ``client_id`` / ``staff_id``) and re-resolves the
address LIVE at resend time (the ADR 014 freeze binds automatic tasks;
the administrator's manual action re-reads):

- client → the CURRENT live client phone;
- master / admin → the phone of the account CURRENTLY linked to the
  source's staff card — a re-linked card resends to the NEW holder, par
  with the client behavior (no extra ownership re-check);
- recipient gone (client deleted / card deleted / account unlinked /
  empty phone) → ``NOTIFICATION_RESEND_NO_RECIPIENT``, no task row.

The template is searched by the SOURCE's scenario code (a legacy
``new_record`` delivery resends by the old code); the root's own
scenario stays ``manual_send`` — outside the functional root index, a
source may be resent repeatedly. The #486 rules are NOT softened:
``skipped`` sources and chains in work stay non-resendable
(``NOTIFICATION_RESEND_STATE_INVALID``).

The staging helpers are imported from the sibling fan-out suite (repo
precedent — ``test_delete_matrix_guard`` imports from
``test_auth_contract``): one source of truth for the event/record
staging machinery.
"""

import uuid

import pytest

import src.models  # noqa: F401 — registration first; breaks the models↔notification import cycle
from src.models.client import Client
from src.notification.models import NotificationTask, NotificationTemplate
from src.notification.queue import FakeQueue
from src.notification.scenarios import (
    ManualResendError,
    handle_new_record,
    resend_notification,
)
from tests.conftest import query_db_params
from tests.test_notification_scenarios import (
    _FUTURE,
    _link_staff_account,
    _one,
    _seed_default_templates,
    _stage_event,
    _tasks,
)

pytestmark = pytest.mark.integration


async def _seed_bodies(db_session, bodies: dict[str, str]) -> None:
    """Channel-NULL ``is_default`` rows with DISTINCT per-code bodies —
    the lookup-by-source-code proof must be able to TELL the codes
    apart (the shared seeder gives every code the same text)."""
    for code, body in bodies.items():
        db_session.add(
            NotificationTemplate(
                event_type=code, title=f"seed {code}", body=body, is_default=True
            )
        )
    await db_session.commit()


def _mark_sent(task: NotificationTask) -> str:
    """A finished outcome for the resend gates: sent root, no active
    chain. Returns the id — the caller commits."""
    task.status = "sent"
    task.send_outcome = "sent"
    return task.id


class TestResendGoesToCurrentRecipient:
    """US-7 server mechanics: each role's resend reaches ITS recipient's
    CURRENT address."""

    async def test_client_resend_uses_current_phone_and_repeats(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record, start=_FUTURE, client=client
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "client")
        _mark_sent(source)
        await db_session.commit()

        live = await db_session.get(Client, client["id"])
        live.phone = "+79990003344"  # the phone changed since the delivery
        await db_session.commit()

        queue = FakeQueue()
        first = await resend_notification(db_session, queue, source.id)
        second = await resend_notification(db_session, queue, source.id)

        assert first.id != second.id != source.id
        assert first.scenario == second.scenario == "manual_send"
        assert first.recipient_type == second.recipient_type == "client"
        assert first.staff_id is None and second.staff_id is None
        assert first.client_id == second.client_id == client["id"]
        assert first.address == second.address == "+79990003344"  # CURRENT phone
        assert first.payload["event"]["record_id"] == record["id"]
        assert source.address == "+79990001122"  # the frozen source untouched
        assert {p["task_id"] for p in queue.tasks} == {first.id, second.id}

    async def test_master_resend_follows_relinked_card(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client, activity_master_id=master["id"],
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "master")
        assert source.address == "+79990005566"  # the ORIGINAL holder, frozen
        source_id = _mark_sent(source)
        await db_session.commit()

        # the card is re-linked to ANOTHER account before the resend
        _link_staff_account(master["id"], "+79990006677", "master")
        db_session.expire_all()

        root = await resend_notification(db_session, FakeQueue(), source_id)

        assert root.scenario == "manual_send"
        assert root.recipient_type == "master"
        assert root.staff_id == master["id"]  # the SAME card inherited
        assert root.client_id == client["id"]  # the record's client — context
        assert root.address == "+79990006677"  # the NEW holder's phone

    async def test_admin_resend_follows_relinked_card(
        self, db_session, create_staff, create_activity, create_record, create_client
    ) -> None:
        admin = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin["id"], "+79990007777", "admin")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client, source="site",
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "admin")
        assert source.status == "queued"
        source_id = _mark_sent(source)
        await db_session.commit()

        _link_staff_account(admin["id"], "+79990008888", "admin")
        db_session.expire_all()

        root = await resend_notification(db_session, FakeQueue(), source_id)

        assert root.recipient_type == "admin"
        assert root.staff_id == admin["id"]
        assert root.address == "+79990008888"  # the NEW holder's phone


class TestLegacySourceUsesOldCode:
    async def test_old_code_delivery_resends_by_old_code_template(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record, start=_FUTURE, client=client
        )
        await _seed_bodies(db_session, {
            "new_record": "старый код",
            "new_record_client": "новый код",
            "new_record_master": "новый код",
            "new_record_admin": "новый код",
        })
        # the pre-#817 writer's row shape: the old event code, the
        # recipient backfilled by the #817 migration
        legacy = NotificationTask(
            event_id=event.id, scenario="new_record", recipient_type="client",
            client_id=client["id"], status="sent", send_outcome="sent",
            channel="mock", address="+79990001122", payload={},
            template_id=str(uuid.uuid4()), template_body="Текст",
        )
        db_session.add(legacy)
        await db_session.commit()

        root = await resend_notification(db_session, FakeQueue(), legacy.id)

        assert root.scenario == "manual_send"
        assert root.recipient_type == "client"
        assert root.client_id == client["id"]
        assert root.template_body == "старый код"  # looked up by the OLD code
        assert root.address == "+79990001122"
        assert root.payload["event"]["record_id"] == record["id"]


class TestDisappearedRecipient:
    """The recipient vanished since the source delivery → the #486 error
    ``NOTIFICATION_RESEND_NO_RECIPIENT``, no task row."""

    @pytest.mark.parametrize("breakage", ["soft_deleted", "row_deleted", "phone_none"])
    async def test_client_gone(
        self, db_session, create_activity, create_record, create_client, breakage
    ) -> None:
        client = create_client(phone="+79990001122")
        event, record = await _stage_event(
            db_session, create_activity, create_record, start=_FUTURE, client=client
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "client")
        _mark_sent(source)
        await db_session.commit()
        before = len(await _tasks(db_session))
        source_id = source.id

        cid = client["id"]
        if breakage == "soft_deleted":
            query_db_params("UPDATE clients SET is_active = 0 WHERE id = :c", {"c": cid})
        elif breakage == "phone_none":
            query_db_params("UPDATE clients SET phone = NULL WHERE id = :c", {"c": cid})
        else:  # row_deleted — the hard delete (the task's FK nulls in prod)
            query_db_params(
                "UPDATE records SET client_id = NULL WHERE id = :r", {"r": record["id"]}
            )
            query_db_params("DELETE FROM visits WHERE record_id = :r", {"r": record["id"]})
            query_db_params("DELETE FROM visitors WHERE client_id = :c", {"c": cid})
            query_db_params("DELETE FROM clients WHERE id = :c", {"c": cid})
        db_session.expire_all()

        with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_NO_RECIPIENT"):
            await resend_notification(db_session, FakeQueue(), source_id)
        assert len(await _tasks(db_session)) == before  # NO task row

    @pytest.mark.parametrize("breakage", ["unlinked", "phone_blank", "card_deleted"])
    async def test_master_gone(
        self, db_session, create_master, create_activity, create_record, create_client,
        breakage,
    ) -> None:
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client, activity_master_id=master["id"],
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "master")
        _mark_sent(source)
        await db_session.commit()
        before = len(await _tasks(db_session))
        source_id = source.id

        sid = master["id"]
        if breakage == "unlinked":
            query_db_params("UPDATE staff SET user_id = NULL WHERE id = :s", {"s": sid})
        elif breakage == "phone_blank":
            # users.phone is NOT NULL — the empty-phone case is whitespace
            query_db_params(
                "UPDATE users SET phone = '   ' "
                "WHERE id = (SELECT user_id FROM staff WHERE id = :s)",
                {"s": sid},
            )
        else:  # card_deleted (raw conn: FK off — the task row keeps the id)
            query_db_params("DELETE FROM staff WHERE id = :s", {"s": sid})
        db_session.expire_all()

        with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_NO_RECIPIENT"):
            await resend_notification(db_session, FakeQueue(), source_id)
        assert len(await _tasks(db_session)) == before

    @pytest.mark.parametrize("breakage", ["unlinked", "phone_blank", "card_deleted"])
    async def test_admin_gone(
        self, db_session, create_staff, create_activity, create_record, create_client,
        breakage,
    ) -> None:
        admin = create_staff(first_name="Ольга", last_name="Админова")
        _link_staff_account(admin["id"], "+79990007777", "admin")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client, source="site",
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "admin")
        _mark_sent(source)
        await db_session.commit()
        before = len(await _tasks(db_session))
        source_id = source.id

        sid = admin["id"]
        if breakage == "unlinked":
            query_db_params("UPDATE staff SET user_id = NULL WHERE id = :s", {"s": sid})
        elif breakage == "phone_blank":
            # users.phone is NOT NULL — the empty-phone case is whitespace
            query_db_params(
                "UPDATE users SET phone = '   ' "
                "WHERE id = (SELECT user_id FROM staff WHERE id = :s)",
                {"s": sid},
            )
        else:  # card_deleted (raw conn: FK off — the task row keeps the id)
            query_db_params("DELETE FROM staff WHERE id = :s", {"s": sid})
        db_session.expire_all()

        with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_NO_RECIPIENT"):
            await resend_notification(db_session, FakeQueue(), source_id)
        assert len(await _tasks(db_session)) == before


class TestGatesUnchanged:
    """The #486 rules are NOT softened: ``skipped`` sources and chains in
    work stay non-resendable — now also for the staff-recipient rows."""

    async def test_skipped_source_refused(
        self, db_session, create_activity, create_record, create_client
    ) -> None:
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, notify=False, client=client,  # source=staff → notify_off
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        skipped = _one(await _tasks(db_session), "client")
        assert skipped.status == "skipped"
        skipped_id = skipped.id
        before = len(await _tasks(db_session))

        with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_STATE_INVALID"):
            await resend_notification(db_session, FakeQueue(), skipped_id)
        assert len(await _tasks(db_session)) == before

    async def test_master_chain_in_work_refused(
        self, db_session, create_master, create_activity, create_record, create_client
    ) -> None:
        master = create_master(first_name="Мария", last_name="Иванова")
        _link_staff_account(master["id"], "+79990005566", "master")
        client = create_client(phone="+79990001122")
        event, _ = await _stage_event(
            db_session, create_activity, create_record,
            start=_FUTURE, client=client, activity_master_id=master["id"],
        )
        await _seed_default_templates(db_session)
        await handle_new_record(event, db_session, FakeQueue())
        source = _one(await _tasks(db_session), "master")
        _mark_sent(source)
        # an active chain child hangs off the master root
        db_session.add(NotificationTask(
            event_id=event.id, scenario="manual_send", recipient_type="master",
            staff_id=master["id"], client_id=client["id"],
            status="queued", channel="mock2", address="+79990005566",
            payload={}, root_task_id=source.id, parent_task_id=source.id,
        ))
        await db_session.commit()
        source_id = source.id
        before = len(await _tasks(db_session))

        with pytest.raises(ManualResendError, match="NOTIFICATION_RESEND_STATE_INVALID"):
            await resend_notification(db_session, FakeQueue(), source_id)
        assert len(await _tasks(db_session)) == before
