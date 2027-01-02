"""Unit tests for the ``delete_activity`` scenario (GH #325 Task 3).

Behavior-preserving extraction of the cascade half of
``ActivityService.delete`` (Corridor 2 — canon docs/domain-rules/
service-layer.md rule 2): the scenario composes the owners'
non-transactional bulk helpers — visits → payments → record_tags+rows →
photo unlink → activity_tags + the activity row — while the ROUTE keeps
transport (the #286 D2 contract: form 422s, dry-run preview, 409/404
mapping) and its ``expected`` verification (fail-closed BEFORE the
scenario runs; not re-done here).

These tests pin the new shape:

- the scenario is decorated ``@transactional`` (ONE transaction + ONE
  event batch) and is called selfless: ``delete_activity(
  db_session=..., id=...)``;
- a missing id → ``False`` (the route maps that to 404);
- success: records (with their visits/payments/record_tags links),
  activity_tags links, and the activity row are hard-deleted; photos
  SURVIVE unlinked (activity_id := NULL — #194 G1b);
- event grids (GH #239 §3.3), byte-identical to the former bound-method
  flow: with records — ``{"records", "visits", "payments", "tags",
  "photos", "activities"}``; CLEAN activity (no records) — EXACTLY
  ``{"photos", "tags", "activities"}`` (photos and activity_tags are
  unconditional; the "activities" mark is explicit — the selfless
  wrapper starts with an EMPTY accumulator).

The deferred-delete commit's audit row (GH #344 §4.5) is pinned in
``tests/test_audit_explicit.py`` via this scenario (GH #325 Task 4 —
the former ``ActivityService.delete`` pin moved here with the method's
demolition; the ROUTE now calls this scenario too).
"""

from __future__ import annotations

import pytest
from sqlalchemy import select

from src.models.activity import Activity
from src.models.payment import Payment
from src.models.photo import Photo
from src.models.record import Record
from src.models.tag import Tag, activity_tags, record_tags
from src.models.visit import Visit
from src.services.decorators import _TRANSACTIONAL_MARKER

pytestmark = pytest.mark.asyncio


async def _orm_activity(db_session, create_activity) -> Activity:
    """The ``create_activity`` factory rides the API (returns a dict);
    tests here need the ORM row — fetch it by the factory's id."""
    payload = create_activity()
    activity = await db_session.get(Activity, payload["id"])
    assert activity is not None
    return activity


async def _ids(db_session, stmt) -> list[str]:
    return list((await db_session.execute(stmt)).scalars().all())


async def _seed_record(db_session, activity, *, payments: int = 0, tag_ids=()) -> Record:
    """Insert a record + 2 visits (+ optional payments/tag links) directly."""
    from src.schemas.record import VisitItem
    from src.services.record import get_record_service
    from src.services.visit import get_visit_service

    record = await get_record_service().create_row(
        db_session,
        activity_id=activity.id,
        client_id=None,
        seats=2,
        comment=None,
        custom_price=None,
    )
    await get_visit_service().create_visits_bulk(
        db_session,
        record.id,
        [VisitItem(price=1000), VisitItem(price=2000)],
    )
    for _ in range(payments):
        db_session.add(Payment(record_id=record.id, amount=500, payment_method_id=None))
    for tag_id in tag_ids:
        await db_session.execute(record_tags.insert().values(record_id=record.id, tag_id=tag_id))
    await db_session.commit()
    return record


def _drain(q) -> list[tuple[set[str], object]]:
    """Collect everything currently sitting in the hub queue (the same
    drain helper pattern as tests/test_events_emit.py)."""
    events = []
    while not q.empty():
        events.append(q.get_nowait())
    return events


@pytest.fixture
def subscriber():
    """Subscribe to the module-level event hub for ONE test; drain on exit."""
    from src.events.hub import hub

    q = hub.subscribe()
    try:
        yield q
    finally:
        hub.unsubscribe(q)


# ─── Shape ────────────────────────────────────────────────────────────────────


async def test_usecases_delete_activity_is_transactional():
    """The scenario owns the transaction boundary — it must be wrapped."""
    from src.usecases.activities import delete_activity

    assert hasattr(delete_activity, _TRANSACTIONAL_MARKER), (
        "delete_activity is a Corridor-2 scenario — it must be wrapped by "
        "@transactional (one transaction + one event batch per action)"
    )


async def test_delete_activity_missing_returns_false(db_session):
    """A missing id → False (the route maps that to 404)."""
    from src.usecases.activities import delete_activity

    assert await delete_activity(db_session=db_session, id="nonexistent") is False


# ─── Cascade (activity WITH records) ──────────────────────────────────────────


async def test_delete_activity_cascades_hard_deletes_and_unlinks(
    db_session,
    create_activity,
):
    """With records: the activity, its records (with visits/payments/
    record_tags links), and its activity_tags links are hard-deleted;
    photos survive unlinked. Return value True (route → 204)."""
    from src.usecases.activities import delete_activity

    activity = await _orm_activity(db_session, create_activity)
    tag = Tag(title="act-tag")
    db_session.add(tag)
    await db_session.flush()
    await db_session.execute(activity_tags.insert().values(activity_id=activity.id, tag_id=tag.id))
    await db_session.commit()
    r1 = await _seed_record(db_session, activity, payments=1)
    r2 = await _seed_record(db_session, activity)
    photo = Photo(filename="p.jpg", is_public=False, activity_id=activity.id)
    db_session.add(photo)
    await db_session.commit()
    record_ids = [r1.id, r2.id]
    photo_id = photo.id

    result = await delete_activity(db_session=db_session, id=activity.id)

    assert result is True
    assert await db_session.get(Activity, activity.id) is None
    assert (
        await _ids(
            db_session,
            select(Record.id).where(Record.activity_id == activity.id),
        )
        == []
    )
    assert (
        await _ids(
            db_session,
            select(Visit.id).where(Visit.record_id.in_(record_ids)),
        )
        == []
    )
    assert (
        await _ids(
            db_session,
            select(Payment.id).where(Payment.record_id.in_(record_ids)),
        )
        == []
    )
    assert (
        await db_session.execute(select(record_tags).where(record_tags.c.record_id.in_(record_ids)))
    ).all() == []
    assert (
        await db_session.execute(
            select(activity_tags).where(activity_tags.c.activity_id == activity.id)
        )
    ).all() == []
    # Photo survives, unlinked (#194 G1b)
    surviving = await db_session.get(Photo, photo_id)
    assert surviving is not None
    assert surviving.activity_id is None


# ─── Event grids (GH #239 §3.3) ───────────────────────────────────────────────


async def test_delete_activity_with_records_grid(
    db_session,
    create_activity,
    subscriber,
):
    """With records the success batch is EXACTLY {"records", "visits",
    "payments", "tags", "photos", "activities"} — the pre-refactor grid
    of ``ActivityService.delete``: the helpers mark THEIRS, the scenario
    marks "activities" explicitly (empty selfless accumulator)."""
    from src.usecases.activities import delete_activity

    activity = await _orm_activity(db_session, create_activity)
    await _seed_record(db_session, activity, payments=1)

    # Discard setup noise: the create_activity API factory publishes its
    # own batches (staff/masters, services, locations, activities).
    _drain(subscriber)

    result = await delete_activity(db_session=db_session, id=activity.id)
    assert result is True

    events = _drain(subscriber)
    assert len(events) == 1, f"ONE @transactional = ONE event batch, got {events}"
    published_entities, origin = events[0]
    assert published_entities == {
        "records",
        "visits",
        "payments",
        "tags",
        "photos",
        "activities",
    }
    assert origin is None  # direct scenario call — no middleware envelope


async def test_delete_clean_activity_grid_is_photos_tags_activities(
    db_session,
    create_activity,
    subscriber,
):
    """CLEAN activity (no records): the batch is EXACTLY {"photos",
    "tags", "activities"} — the unconditional half (photo unlink +
    activity_tags) plus the explicit own-entity mark. This grid was NOT
    covered before GH #325 (spec «Марки событий»)."""
    from src.usecases.activities import delete_activity

    activity = await _orm_activity(db_session, create_activity)
    photo = Photo(filename="clean.jpg", is_public=False, activity_id=activity.id)
    db_session.add(photo)
    await db_session.commit()
    photo_id = photo.id

    _drain(subscriber)

    result = await delete_activity(db_session=db_session, id=activity.id)
    assert result is True

    # The clean path still unlinks photos (unconditional helper)
    surviving = await db_session.get(Photo, photo_id)
    assert surviving is not None
    assert surviving.activity_id is None
    assert await db_session.get(Activity, activity.id) is None

    events = _drain(subscriber)
    assert len(events) == 1, f"ONE @transactional = ONE event batch, got {events}"
    published_entities, origin = events[0]
    assert published_entities == {"photos", "tags", "activities"}
    assert origin is None


# ─── #850 Task 5 — the bulk cascade compensates the ledger (#913 names) ──────


async def _seed_method(db_session, name: str) -> str:
    """Insert one account + payment-method pair directly; return the
    METHOD id (the #913 convention keeps them under the same UUID)."""
    import uuid as _uuid

    from src.models.account import Account
    from src.models.payment_method import PaymentMethod

    method_id = str(_uuid.uuid4())
    db_session.add(Account(id=method_id, name=name, is_active=True))
    db_session.add(
        PaymentMethod(id=method_id, account_id=method_id, name=name, is_active=True)
    )
    await db_session.commit()
    return method_id


async def _seed_method_payment(
    db_session,
    record_id: str,
    method_id: str,
    method_name: str,
    *,
    amount_kopecks: int,
    commission_kopecks: int = 0,
) -> str:
    """Insert a payment WITH its revision-1 posting rows directly (#913).

    Same seeding idiom as the records-delete suite: receipt + (positive)
    commission rows with frozen snapshots — what a real posting would
    have written (the method's account is where the rows land). Returns
    the payment id."""
    import uuid as _uuid
    from datetime import datetime

    from src.models.account_operation import AccountOperation
    from src.models.enums import AccountOperationSlot, AccountOperationType

    payment_id = str(_uuid.uuid4())
    db_session.add(
        Payment(
            id=payment_id,
            record_id=record_id,
            amount=amount_kopecks // 100,
            payment_method_id=method_id,
        )
    )
    moment = datetime(2026, 6, 1, 12, 0, 0)
    rows = [
        AccountOperation(
            account_id=method_id,
            amount_kopecks=amount_kopecks,
            operation_type=AccountOperationType.PAYMENT.value,
            slot=AccountOperationSlot.RECEIPT.value,
            payment_source_id=payment_id,
            posting_revision=1,
            service_id="svc-snapshot-1",
            service_name="Живопись",
            account_name=method_name,
            payment_method_id=method_id,
            payment_method_name=method_name,
            reason=None,
            actor_id=None,
            payment_at=moment,
            posted_at=moment,
        )
    ]
    if commission_kopecks > 0:
        rows.append(
            AccountOperation(
                account_id=method_id,
                amount_kopecks=-commission_kopecks,
                operation_type=AccountOperationType.COMMISSION.value,
                slot=AccountOperationSlot.COMMISSION.value,
                payment_source_id=payment_id,
                posting_revision=1,
                service_id="svc-snapshot-1",
                service_name="Живопись",
                account_name=method_name,
                payment_method_id=method_id,
                payment_method_name=method_name,
                commission_rate="2,50 %",
                reason=None,
                actor_id=None,
                payment_at=moment,
                posted_at=moment,
            )
        )
    for row in rows:
        db_session.add(row)
    await db_session.commit()
    return payment_id


async def _ledger_rows(db_session, payment_id: str):
    """All ledger rows of one payment, ordered (revision, slot canon) —
    the engine's within-revision order: reversals first (receipt before
    commission), then the fresh rows."""
    from src.models.account_operation import AccountOperation

    slot_order = {
        "reversal_receipt": 0,
        "reversal_commission": 1,
        "receipt": 2,
        "commission": 3,
    }
    rows = await _ids(
        db_session,
        select(AccountOperation).where(
            AccountOperation.payment_source_id == payment_id,
        ),
    )
    return sorted(
        rows,
        key=lambda r: (r.posting_revision or 0, slot_order.get(r.slot, 9)),
    )


async def _account_balance(db_session, account_id: str) -> int:
    """SUM(amount_kopecks) over one account's whole ledger."""
    from sqlalchemy import func

    from src.models.account_operation import AccountOperation

    return (
        await db_session.execute(
            select(func.coalesce(func.sum(AccountOperation.amount_kopecks), 0))
            .select_from(AccountOperation)
            .where(AccountOperation.account_id == account_id)
        )
    ).scalar_one()


async def test_delete_activity_compensates_method_payments(
    db_session, create_activity,
):
    """Activity deletion cascades ALL its records' payments WITH ledger
    compensation (#913): every payment of every record gets its current
    revision negated BEFORE the bulk DELETE; both accounts' balances
    return to zero; legacy payments contribute no rows."""
    from src.models.account_operation import AccountOperation
    from src.models.enums import AccountOperationSlot
    from src.usecases.activities import delete_activity

    activity = await _orm_activity(db_session, create_activity)
    box_a = await _seed_method(db_session, "Комиссионная")
    box_b = await _seed_method(db_session, "Наличные")
    r1 = await _seed_record(db_session, activity)
    r2 = await _seed_record(db_session, activity)
    p1 = await _seed_method_payment(
        db_session, r1.id, box_a, "Комиссионная",
        amount_kopecks=100100, commission_kopecks=2503,
    )
    p2 = await _seed_method_payment(
        db_session, r2.id, box_b, "Наличные", amount_kopecks=50000,
    )
    # The legacy payment on r2 (no method, no ledger rows).
    await _seed_record(db_session, activity, payments=300)

    result = await delete_activity(db_session=db_session, id=activity.id)
    assert result is True
    assert (
        await _ids(db_session, select(Payment.id).where(Payment.record_id.in_([r1.id, r2.id])))
        == []
    )

    # Per-payment compensation on BOTH accounts — p1's revision-1 pair
    # negated at revision 2 with the SAVED snapshots.
    rows_a = await _ledger_rows(db_session, p1)
    assert len(rows_a) == 4
    assert rows_a[2].slot == AccountOperationSlot.REVERSAL_RECEIPT.value
    assert rows_a[2].amount_kopecks == -100100
    assert rows_a[2].posting_revision == 2
    assert rows_a[2].payment_source_id == p1
    assert rows_a[2].service_id == "svc-snapshot-1"
    assert rows_a[2].account_name == "Комиссионная"
    assert rows_a[2].payment_method_name == "Комиссионная"
    assert rows_a[3].slot == AccountOperationSlot.REVERSAL_COMMISSION.value
    assert rows_a[3].amount_kopecks == 2503

    rows_b = await _ledger_rows(db_session, p2)
    assert len(rows_b) == 2  # receipt + its exact negation
    assert rows_b[1].slot == AccountOperationSlot.REVERSAL_RECEIPT.value
    assert rows_b[1].amount_kopecks == -50000

    # The legacy payment — no compensation rows exist for anything else.
    all_sources = await _ids(
        db_session,
        select(AccountOperation.payment_source_id).distinct(),
    )
    assert set(all_sources) == {p1, p2}

    # Both accounts back to zero.
    assert await _account_balance(db_session, box_a) == 0
    assert await _account_balance(db_session, box_b) == 0
