"""Unit tests for the ``delete_record`` scenario (GH #171 Task 5).

Behavior-preserving extraction of the deferred-delete business chain
(Corridor 2 — canon docs/domain-rules/service-layer.md rule 2): the
scenario takes dependency collection, snapshot verification
(``expected``), resolutions validation, and the cascade from the route +
``RecordService.resolve_delete``; the ROUTE keeps transport (form 422s,
scope probe, dry-run preview, 409/404/422 mapping, response format).
The #285 contract is unchanged.

These tests pin the new shape:

- the scenario is decorated ``@transactional``;
- internal order: existence probe (missing id → ``None``, route → 404)
  → collect deps → blocking check (``BlockingDepsError``) → stale
  expected check (``StaleDependenciesError`` carries the tree) →
  resolutions validation (``InvalidResolutionError``) → own-entity mark
  → cascade visits → payments → record_tags → record row;
- a failed branch raises BEFORE the cascade — nothing is deleted and the
  decorator aborts (no commit, NO event batch);
- success publishes EXACTLY ``{"records", "visits", "payments"}`` — the
  pre-refactor grid of ``RecordService.delete`` (auto-mark "records" is
  now the scenario's explicit ``mark_changed``; the visit/payment
  helpers mark THEIRS).

CALLING CONVENTION: scenarios are selfless functions — invoked with
KEYWORD arguments (see the module docstring in
``src/usecases/records.py``).
"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from src.models.activity import Activity
from src.models.payment import Payment
from src.models.record import Record
from src.models.tag import record_tags
from src.models.visit import Visit
from src.schemas.record import VisitItem
from src.services.decorators import _TRANSACTIONAL_MARKER

pytestmark = pytest.mark.asyncio


async def _orm_activity(db_session, create_activity, capacity=10) -> Activity:
    """The ``create_activity`` factory rides the API (returns a dict);
    tests here need the ORM row — fetch it by the factory's id."""
    payload = create_activity(capacity=capacity)
    activity = await db_session.get(Activity, payload["id"])
    assert activity is not None
    return activity


async def _seed_record(db_session, activity, prices, tag_ids=(), payments=()):
    """Insert a record + visits (+ optional payments and tag links) directly."""
    from src.services.record import get_record_service
    from src.services.visit import get_visit_service

    record = await get_record_service().create_row(
        db_session, activity_id=activity.id, client_id=None,
        seats=len(prices), comment=None, custom_price=None,
    )
    await get_visit_service().create_visits_bulk(
        db_session, record.id,
        [VisitItem(price=p) for p in prices],
    )
    for amount in payments:
        db_session.add(Payment(record_id=record.id, amount=amount))
    for tag_id in tag_ids:
        await db_session.execute(
            record_tags.insert().values(record_id=record.id, tag_id=tag_id)
        )
    await db_session.commit()
    return record


async def _insert_tag(db_session) -> str:
    """Insert a tag row directly; return its id (link target for record_tags)."""
    from src.models.tag import Tag

    tag_id = str(uuid.uuid4())
    db_session.add(Tag(id=tag_id, title=f"tag-{tag_id[:8]}"))
    await db_session.commit()
    return tag_id


async def _ids(db_session, stmt) -> list[str]:
    return list((await db_session.execute(stmt)).scalars().all())


async def test_usecases_delete_record_is_transactional():
    """The scenario owns the transaction boundary — it must be wrapped."""
    from src.usecases.records import delete_record

    assert hasattr(delete_record, _TRANSACTIONAL_MARKER), (
        "delete_record is a Corridor-2 scenario — it must be wrapped by "
        "@transactional (one transaction + one event batch per action)"
    )


async def test_delete_missing_returns_none(db_session, create_activity):
    """A missing id → None (the route maps that to 404)."""
    from src.usecases.records import delete_record

    assert await delete_record(
        db_session=db_session, id="nonexistent",
        resolutions=None, expected={},
    ) is None


async def test_delete_stale_expected_raises_and_keeps_rows(
    db_session, create_activity, subscriber,
):
    """A dep ABSENT from ``expected`` → StaleDependenciesError carrying the
    tree; nothing is deleted; NO event batch publishes (the decorator
    aborts on the raise — the 409 branch must not invalidate caches)."""
    from src.domain.deletion import StaleDependenciesError
    from src.usecases.records import delete_record

    activity = await _orm_activity(db_session, create_activity)
    record = await _seed_record(db_session, activity, [100], payments=[500])
    record_id = record.id  # rollback expires ORM objects — keep the id

    # Discard setup noise: the create_activity API factory publishes its own
    # batches (staff/masters, services, locations, activities).
    _drain(subscriber)

    # The caller confirmed NOTHING (empty expected) — the payment is stale.
    with pytest.raises(StaleDependenciesError) as exc_info:
        await delete_record(
            db_session=db_session, id=record_id,
            resolutions={"visits": "cascade", "payments": "cascade"},
            expected={},
        )

    entities = {node.entity for node in exc_info.value.nodes}
    assert "payments" in entities, "the tree must carry the stale dep"

    # Nothing was deleted — the raise aborts before the cascade.
    await db_session.rollback()
    assert await db_session.get(Record, record_id) is not None
    payments_left = await _ids(
        db_session, select(Payment.id).where(Payment.record_id == record_id),
    )
    assert payments_left, "the stale branch must NOT run the cascade"

    # Failure branch publishes NOTHING — the @transactional decorator
    # aborts on the raise before emitting the event batch (GH #239 grid).
    assert _drain(subscriber) == [], (
        "the stale branch must not invalidate caches — no event batch"
    )


async def test_delete_invalid_resolutions_raises_and_keeps_rows(
    db_session, create_activity, subscriber,
):
    """A wrong resolution action → InvalidResolutionError (route → 422);
    nothing is deleted."""
    from src.domain.deletion import InvalidResolutionError
    from src.usecases.records import delete_record

    activity = await _orm_activity(db_session, create_activity)
    record = await _seed_record(db_session, activity, [100])
    record_id = record.id  # rollback expires ORM objects — keep the id
    visit_ids = await _ids(db_session, select(Visit.id).where(Visit.record_id == record_id))

    # Discard setup noise: the create_activity API factory publishes its own
    # batches (staff/masters, services, locations, activities).
    _drain(subscriber)

    with pytest.raises(InvalidResolutionError):
        await delete_record(
            db_session=db_session, id=record_id,
            resolutions={"visits": "archive"},  # not an allowed action
            expected={"visits": visit_ids},
        )

    await db_session.rollback()
    assert await db_session.get(Record, record_id) is not None
    assert await _ids(db_session, select(Visit).where(Visit.record_id == record_id)) != []

    # Failure branch publishes NOTHING (the decorator aborts on the raise).
    assert _drain(subscriber) == [], (
        "the invalid-resolutions branch must not publish an event batch"
    )


async def test_delete_cascades_and_returns_true(db_session, create_activity):
    """Success: visits, payments, record_tags links, and the record row are
    all hard-deleted; the return value is True (route → 204)."""
    from src.usecases.records import delete_record

    activity = await _orm_activity(db_session, create_activity)
    tag_id = await _insert_tag(db_session)
    record = await _seed_record(
        db_session, activity, [100, 200],
        tag_ids=[tag_id], payments=[300],
    )
    visit_ids = await _ids(db_session, select(Visit.id).where(Visit.record_id == record.id))
    payment_ids = await _ids(db_session, select(Payment.id).where(Payment.record_id == record.id))

    result = await delete_record(
        db_session=db_session, id=record.id,
        resolutions={"visits": "cascade", "payments": "cascade"},
        expected={"visits": visit_ids, "payments": payment_ids},
    )
    assert result is True

    assert await db_session.get(Record, record.id) is None
    assert await _ids(db_session, select(Visit).where(Visit.record_id == record.id)) == []
    assert await _ids(db_session, select(Payment).where(Payment.record_id == record.id)) == []
    assert (
        await db_session.execute(
            select(record_tags).where(record_tags.c.record_id == record.id)
        )
    ).all() == []


async def test_delete_clean_path_resolutions_none(db_session, create_activity):
    """Clean commit (no deps, ``resolutions=None``): the clean-path
    declaration — validates trivially and deletes (route: body
    ``{"expected": {}}`` → 204, the pre-refactor flow)."""
    from src.usecases.records import delete_record

    activity = await _orm_activity(db_session, create_activity)
    record = await _seed_record(db_session, activity, [])  # NO visits — clean

    result = await delete_record(
        db_session=db_session, id=record.id,
        resolutions=None, expected={},
    )
    assert result is True
    assert await db_session.get(Record, record.id) is None


# ─── Event grid (GH #239) ────────────────────────────────────────────────────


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


async def test_delete_success_grid_is_records_visits_payments(
    db_session, create_activity, subscriber,
):
    """The success path publishes EXACTLY {"records", "visits", "payments"} —
    the pre-refactor grid of ``RecordService.delete``: the scenario marks
    its own entity ("records"), the visit/payment helpers mark THEIRS."""
    from src.usecases.records import delete_record

    activity = await _orm_activity(db_session, create_activity)
    record = await _seed_record(db_session, activity, [100], payments=[50])
    record_id = record.id
    visit_ids = await _ids(db_session, select(Visit.id).where(Visit.record_id == record_id))
    payment_ids = await _ids(db_session, select(Payment.id).where(Payment.record_id == record_id))

    # Discard setup noise: the create_activity API factory publishes its own
    # batches (staff/masters, services, locations, activities).
    _drain(subscriber)

    result = await delete_record(
        db_session=db_session, id=record_id,
        resolutions={"visits": "cascade", "payments": "cascade"},
        expected={"visits": visit_ids, "payments": payment_ids},
    )
    assert result is True

    events = _drain(subscriber)
    assert len(events) == 1, f"ONE @transactional = ONE event batch, got {events}"
    published_entities, origin = events[0]
    assert published_entities == {"records", "visits", "payments"}
    assert origin is None  # direct scenario call — no middleware envelope


# ─── #850 Task 5 — deletion compensates the ledger (#913 names) ───────────────


async def _seed_method(db_session, name: str) -> str:
    """Insert one account + payment-method pair directly; return the
    METHOD id (the #913 convention keeps them under the same UUID, the
    tests rely on it only as a stable handle for both rows)."""
    from src.models.account import Account
    from src.models.payment_method import PaymentMethod

    method_id = str(uuid.uuid4())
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

    The posting engine is pure (no I/O), so the tests seed the ledger
    the way the posting writers would have: a receipt row plus a
    commission row when the commission is positive — the snapshots
    frozen as a real posting would freeze them (the method's account is
    where the rows land). Returns the payment id.
    """
    from datetime import datetime

    from src.models.account_operation import AccountOperation
    from src.models.enums import AccountOperationSlot, AccountOperationType

    payment_id = str(uuid.uuid4())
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


async def _ids_of_ledger(db_session, payment_id: str):
    """All ledger rows of one payment, ordered by (revision, reversals-first)."""
    from src.models.account_operation import AccountOperation

    rows = await _ids(db_session, select(AccountOperation).where(
        AccountOperation.payment_source_id == payment_id,
    ))
    return sorted(
        rows,
        key=lambda r: (
            r.posting_revision or 0,
            0 if (r.slot or "").startswith("reversal") else 1,
        ),
    )


async def test_delete_record_compensates_method_payments(
    db_session, create_activity,
):
    """Record deletion cascades its payments WITH ledger compensation
    (#913): every payment's CURRENT revision is negated BEFORE the bulk
    DELETE — exact reversal rows at revision+1 — and both accounts'
    balances return to zero; a legacy payment leaves the journal
    untouched."""
    from src.models.enums import AccountOperationSlot
    from src.usecases.records import delete_record

    activity = await _orm_activity(db_session, create_activity)
    box_a = await _seed_method(db_session, "Комиссионная")
    box_b = await _seed_method(db_session, "Наличные")
    record = await _seed_record(db_session, activity, [100])
    p1 = await _seed_method_payment(
        db_session, record.id, box_a, "Комиссионная",
        amount_kopecks=100100, commission_kopecks=2503,
    )
    p2 = await _seed_method_payment(
        db_session, record.id, box_b, "Наличные", amount_kopecks=50000,
    )
    p_legacy = await _seed_record(db_session, activity, [], payments=[300])
    # The legacy payment's id — no method, no ledger rows by construction.
    legacy_id = (await _ids(
        db_session, select(Payment.id).where(Payment.record_id == p_legacy.id),
    ))[0]

    visit_ids = await _ids(db_session, select(Visit.id).where(Visit.record_id == record.id))
    payment_ids = await _ids(db_session, select(Payment.id).where(Payment.record_id == record.id))

    result = await delete_record(
        db_session=db_session, id=record.id,
        resolutions={"visits": "cascade", "payments": "cascade"},
        expected={"visits": visit_ids, "payments": payment_ids},
    )
    assert result is True
    assert await _ids(db_session, select(Payment).where(Payment.record_id == record.id)) == []

    # Per-payment compensation: p1 gets its revision-1 pair negated.
    rows = await _ids_of_ledger(db_session, p1)
    assert sorted(r.slot for r in rows) == sorted([
        AccountOperationSlot.RECEIPT.value,
        AccountOperationSlot.COMMISSION.value,
        AccountOperationSlot.REVERSAL_RECEIPT.value,
        AccountOperationSlot.REVERSAL_COMMISSION.value,
    ])
    by_slot = {r.slot: r for r in rows}
    assert by_slot[AccountOperationSlot.REVERSAL_RECEIPT.value].amount_kopecks == -100100
    assert by_slot[AccountOperationSlot.REVERSAL_COMMISSION.value].amount_kopecks == 2503
    for slot in (
        AccountOperationSlot.REVERSAL_RECEIPT.value,
        AccountOperationSlot.REVERSAL_COMMISSION.value,
    ):
        reversal = by_slot[slot]
        assert reversal.posting_revision == 2  # the NEW revision
        assert reversal.payment_source_id == p1  # unchanged
        assert reversal.service_id == "svc-snapshot-1"  # the SAVED snapshot
        assert reversal.service_name == "Живопись"
        assert reversal.account_name == "Комиссионная"
        assert reversal.payment_method_id == box_a
        assert reversal.payment_method_name == "Комиссионная"
        assert reversal.commission_rate is None  # rate rides commission rows only

    # p2 (no commission) — receipt + its exact negation; legacy — nothing.
    rows_b = await _ids_of_ledger(db_session, p2)
    assert len(rows_b) == 2
    assert await _ids_of_ledger(db_session, legacy_id) == []

    # Both accounts back to zero — the whole point of the compensation.
    assert await _account_balance(db_session, box_a) == 0
    assert await _account_balance(db_session, box_b) == 0


async def test_delete_record_compensates_with_broken_service_link(
    db_session, create_activity,
):
    """A broken record → activity → service link does NOT block the
    compensation (#850 rule, #913 names): the reversal rows are built
    from the SAVED ledger rows and snapshots — no re-derivation from the
    live chain."""
    from src.usecases.records import delete_record
    from tests.conftest import query_db_params

    activity = await _orm_activity(db_session, create_activity)
    box = await _seed_method(db_session, "Карта")
    record = await _seed_record(db_session, activity, [100])
    payment_id = await _seed_method_payment(
        db_session, record.id, box, "Карта", amount_kopecks=30000,
    )

    # Break the chain BEFORE the deletion — drop the service row the
    # activity points at (the pragma-free helper connection idiom of the
    # API posting tests; the db_session engine enforces the FK).
    query_db_params(
        "DELETE FROM services WHERE id = :id", {"id": activity.service_id},
    )

    visit_ids = await _ids(db_session, select(Visit.id).where(Visit.record_id == record.id))
    payment_ids = await _ids(db_session, select(Payment.id).where(Payment.record_id == record.id))
    result = await delete_record(
        db_session=db_session, id=record.id,
        resolutions={"visits": "cascade", "payments": "cascade"},
        expected={"visits": visit_ids, "payments": payment_ids},
    )
    assert result is True

    rows = await _ids_of_ledger(db_session, payment_id)
    assert len(rows) == 2  # receipt + its reversal — compensation happened
    reversal = [r for r in rows if r.posting_revision == 2]
    assert len(reversal) == 1
    assert reversal[0].amount_kopecks == -30000
    assert reversal[0].service_name == "Живопись"  # the snapshot won
    assert await _account_balance(db_session, box) == 0
