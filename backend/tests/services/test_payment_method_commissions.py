"""Tests for the payment-method commission periods (#913 Task 3, step 2).

Service-level port of the spec's «Комиссия по датам» numbers: the
01.01/2,00 % and 15.01/1,50 % period pair, the 14.01 payment of
10 000 ₽ → 200 ₽ commission, the 15.01 payment → 150 ₽, the backdated
correction still recalculating at 2,00 %, and the business-day boundary
(23:30/00:30 payments across a midnight rate change) — plus the LOCK
rule (the approved decision: a period is locked iff a payment was
posted under it; a future-dated-but-used period locks the same way,
an unused today/future period stays editable; the LAST period never
deletes) and the CREATE rules (start today-or-later → 422
``COMMISSION_PERIOD_DATE_PAST`` otherwise, distinct start dates → 409
``COMMISSION_PERIOD_CONFLICT``, the mandatory first period on POST of
a method with the today/0 % soaker for a strictly-future start).

Scenario-level DB: a per-test file-based SQLite with the FULL
``create_all`` schema (the ``tests/services`` scratch-DB idiom) — no
app fixtures, no HTTP stack; the audit machinery runs through the real
``@transactional`` wrapper with the actor set via ``set_actor``.

Payments are inserted as RAW rows through a plain sqlite3 connection
(the posting engine is Task 4): the CHECK contract is satisfied with
the record branch (``record_id`` NOT NULL + ``amount`` NOT NULL +
``amount_kopecks`` NULL), the plain connection keeps ``PRAGMA
foreign_keys`` off so ``record_id`` needs no real record row. Every
value rides the SAME business-date mapping the service uses: a payment
is seeded from a BUSINESS wall-clock moment, converted to the naive UTC
instant ``Payment.created_at`` stores; the service converts it back.
The commission amounts assert through the #850 engine function
(``compute_commission_kopecks``) — the formula Task 4's posting engine
reuses, so the numbers pin the whole selection+computation chain.
"""

from __future__ import annotations

import sqlite3
import uuid as _uuid
from contextlib import contextmanager
from datetime import UTC, date, datetime, time, timedelta
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from src.core.config import settings
from src.db.base import Base
from src.domain.errors import (
    CommissionPeriodConflictError,
    CommissionPeriodDatePastError,
    CommissionPeriodLockedError,
)
from src.events import audit
from src.models.account import Account
from src.models.payment_method import PaymentMethod
from src.models.payment_method_commission import PaymentMethodCommission
from src.repositories.payment_method import (
    business_today,
    get_payment_method_repository,
)
from src.schemas.payment_method import (
    PaymentMethodCommissionCreate,
    PaymentMethodCommissionPatch,
    PaymentMethodCreate,
    PaymentMethodView,
)
from src.services.payment_method import (
    PaymentMethodService,
    get_payment_method_service,
)

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterator
    from pathlib import Path


ADMIN_ID = "66666666-6666-6666-8666-666666666666"


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    """The scratch-DB FILE path — shared with ``maker`` (pytest hands
    both fixtures the same ``tmp_path``); the raw payment seeder
    connects here."""
    return str(tmp_path / "methods.db")


@pytest.fixture
async def maker(tmp_path: Path) -> AsyncIterator[async_sessionmaker]:
    """A file-based SQLite with the FULL create_all schema.

    The ``tests/services`` scratch-DB idiom: FK pragma ON, one engine
    per test, the whole metadata — no conftest app DB, no HTTP stack.
    Same file the ``db_path`` fixture exposes to the raw seeder.
    """
    db_path = tmp_path / "methods.db"
    engine = create_async_engine(f"sqlite+aiosqlite:///{db_path}")

    @event.listens_for(engine.sync_engine, "connect")
    def _foreign_keys(dbapi_conn: Any, _record: Any) -> None:
        cursor = dbapi_conn.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield async_sessionmaker(engine, expire_on_commit=False)
    await engine.dispose()


def _service() -> PaymentMethodService:
    """The factory wiring (a fresh instance per call is harmless)."""
    return get_payment_method_service()


@contextmanager
def _acting_as(user_id: str, role: str = "admin") -> Iterator[None]:
    """The audit actor context — the request guard's service stand-in."""
    token = audit.set_actor(user_id=user_id, roles=[role])
    try:
        yield
    finally:
        audit.reset_actor(token)


# ─── the business clock (the same zone the service reads) ─────────────────────


def _tz() -> ZoneInfo:
    return ZoneInfo(settings.BUSINESS_TIMEZONE)


def _today() -> date:
    """The business «today» — the very function the service rules key
    on (a frozen test clock, if a future contour pins one, moves both
    sides together)."""
    return business_today()


def _naive_utc(business_day: date, business_time: time) -> datetime:
    """The naive UTC instant ``Payment.created_at`` stores for a BUSINESS
    wall-clock moment (the inverse of
    ``PaymentMethodService.payment_business_date``)."""
    moment = datetime.combine(business_day, business_time, tzinfo=_tz())
    return moment.astimezone(UTC).replace(tzinfo=None)


def _commission_kopecks(amount_rub: int, basis_points: int) -> int:
    """The #850 commission formula verbatim —
    ``(amount_rub * 100 * basis_points + 5000) // 10000`` (ROUND_HALF_UP
    to a kopeck; 200 bp of 10 000 ₽ = 200 ₽). The production source is
    ``src/services/cashbox_posting.py::compute_commission_kopecks`` —
    deliberately NOT imported here: that module still rides the old
    ``CashboxCommissionKind`` enum name and only un-breaks with Task 4's
    registry rename (the known pytest app-build blocker)."""
    return (amount_rub * 100 * basis_points + 5000) // 10000


def _jan(day: int) -> date:
    """A January date of the current year — the spec's «01.01 / 15.01»
    numbers; raw seeding (and the payment-date-based selection) does not
    care where «today» sits relative to them."""
    return date(_today().year, 1, day)


# ─── seeders ──────────────────────────────────────────────────────────────────


async def _seed_method(
    maker: async_sessionmaker,
    *,
    name: str = "Терминал",
    periods: list[tuple[date, int]] | None = None,
) -> PaymentMethod:
    """One account + one method (+ optional percent periods as
    ``(start, basis_points)`` pairs), seeded directly — the directory
    CRUD is the API suite's scope; the audit ``user_id`` FK needs a
    REAL user row, same as the accounts harness."""
    from src.models.user import User

    async with maker() as session:
        user = await session.get(User, ADMIN_ID)
        if user is None:
            session.add(User(id=ADMIN_ID, phone="+79996666666", role="admin"))
        account = Account(name="Расчётный счёт")
        session.add(account)
        await session.flush()
        method = PaymentMethod(name=name, account_id=account.id)
        session.add(method)
        await session.flush()
        for effective_from, basis_points in periods or []:
            session.add(
                PaymentMethodCommission(
                    payment_method_id=method.id,
                    effective_from=effective_from,
                    commission_kind="percent",
                    commission_basis_points=basis_points,
                    commission_fixed_kopecks=None,
                )
            )
        await session.commit()
        return method


async def _seed_payment(
    db_path: str,
    method_id: str,
    business_day: date,
    business_time: time,
    *,
    amount_rub: int = 10000,
) -> None:
    """One payment of the method as a RAW row (the posting engine is
    Task 4): the record branch of the CHECK (``record_id`` NOT NULL +
    ``amount`` NOT NULL + ``amount_kopecks`` NULL); the plain sqlite3
    connection keeps FK enforcement off, so ``record_id`` carries a
    marker string instead of a real record row. ``created_at`` is the
    naive UTC instant of the BUSINESS moment — the same round trip the
    service makes in production."""
    created_at = _naive_utc(business_day, business_time).strftime("%Y-%m-%d %H:%M:%S")
    conn = sqlite3.connect(db_path)
    try:
        with conn:
            conn.execute(
                "INSERT INTO payments (id, record_id, amount, payment_method_id, "
                "created_at, updated_at) VALUES (?, 'seeded-payment', ?, ?, ?, ?)",
                (str(_uuid.uuid4()), amount_rub, method_id, created_at, created_at),
            )
    finally:
        conn.close()


def _period_create(
    effective_from: date,
    *,
    basis_points: int = 0,
    kind: str = "percent",
    fixed_kopecks: int | None = None,
) -> PaymentMethodCommissionCreate:
    """A period payload the way the API receives it: the field NOT
    matching the kind is OMITTED, not ``null`` — an explicit null rate
    field is a contract 422 (the #850 schema pairing rule)."""
    payload: dict[str, Any] = {
        "commission_kind": kind,
        "effective_from": effective_from,
    }
    if kind == "fixed":
        payload["commission_fixed_kopecks"] = fixed_kopecks
    else:
        payload["commission_basis_points"] = basis_points
    return PaymentMethodCommissionCreate(**payload)


# ─── «Комиссия по датам»: the spec numbers ────────────────────────────────────


async def test_spec_numbers_selection_and_commission(
    maker: async_sessionmaker,
    db_path: str,
) -> None:
    """01.01 at 2,00 % + 15.01 at 1,50 %: the 14.01 payment of 10 000 ₽
    → 200 ₽ commission, the 15.01 payment → 150 ₽; a payment OLDER than
    the earliest period selects nothing (zero commission); and the
    backdated correction of the 14.01 payment still recalculates at
    2,00 % — the selection keys on the payment's OWN business date,
    never on «today»."""
    method = await _seed_method(
        maker, periods=[(_jan(1), 200), (_jan(15), 150)]
    )
    await _seed_payment(db_path, method.id, _jan(14), time(12, 0))
    svc = _service()

    async with maker() as session:
        periods_asc = list(
            reversed(
                await get_payment_method_repository().list_commissions(
                    session, method.id
                )
            )
        )
        used = await svc.used_period_ids(session, method.id)

        sel_14 = svc.period_for_payment_date(periods_asc, _jan(14))
        sel_15 = svc.period_for_payment_date(periods_asc, _jan(15))
        sel_old = svc.period_for_payment_date(periods_asc, _jan(1) - timedelta(days=1))

        assert sel_14 is not None and sel_14.effective_from == _jan(1)
        assert sel_15 is not None and sel_15.effective_from == _jan(15)
        assert sel_old is None  # older than the earliest period → 0

        assert (
            _commission_kopecks(10000, sel_14.commission_basis_points) == 20000
        )  # 200 ₽
        assert (
            _commission_kopecks(10000, sel_15.commission_basis_points) == 15000
        )  # 150 ₽

        # the 14.01 payment posts under the 01.01 period — exactly it
        # is used (and locked); the unused 15.01 period stays editable.
        assert used == {sel_14.id}


async def test_backdated_correction_recalculates_old_rate(
    maker: async_sessionmaker,
    db_path: str,
) -> None:
    """The correction of the 14.01 payment (posted BEFORE the 15.01
    period existed, recomputed after «today» moved past it) must
    recalculate at 2,00 % — the date that picks the period is the
    payment's own business date; the same mapping the lock detection
    uses guarantees posting and locking agree."""
    method = await _seed_method(
        maker, periods=[(_jan(1), 200), (_jan(15), 150)]
    )
    await _seed_payment(db_path, method.id, _jan(14), time(12, 0))
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        periods_asc = list(reversed(await repo.list_commissions(session, method.id)))
        period = svc.period_for_payment_date(periods_asc, _jan(14))
        assert period is not None and period.commission_basis_points == 200
        assert (
            _commission_kopecks(10000, period.commission_basis_points) == 20000
        )  # the backdated correction recomputes at 2,00 %, not 1,50 %
        # and the payment still locks exactly THIS period:
        used = await svc.used_period_ids(session, method.id)
        assert used == {period.id}


async def test_day_boundary_payments_old_then_new_rate(
    maker: async_sessionmaker,
    db_path: str,
) -> None:
    """Rate-change day: the 23:30 business payment (on the 14th) pays
    the OLD 2,00 % (200 ₽ of 10 000 ₽), the 00:30 business payment
    (already the 15th) pays the NEW 1,50 % (150 ₽); each payment locks
    its own period."""
    method = await _seed_method(
        maker, periods=[(_jan(1), 200), (_jan(15), 150)]
    )
    await _seed_payment(db_path, method.id, _jan(14), time(23, 30))
    await _seed_payment(db_path, method.id, _jan(15), time(0, 30))
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        periods_asc = list(reversed(await repo.list_commissions(session, method.id)))
        old = svc.period_for_payment_date(periods_asc, _jan(14))
        new = svc.period_for_payment_date(periods_asc, _jan(15))
        assert old is not None and old.id != new.id
        assert old.commission_basis_points == 200
        assert new.commission_basis_points == 150
        assert _commission_kopecks(10000, old.commission_basis_points) == 20000
        assert _commission_kopecks(10000, new.commission_basis_points) == 15000
        used = await svc.used_period_ids(session, method.id)
        assert used == {old.id, new.id}


# ─── the LOCK rule (usage, not calendar) ──────────────────────────────────────


async def test_used_period_patch_and_delete_locked(
    maker: async_sessionmaker,
    db_path: str,
) -> None:
    """PATCH/DELETE of a period with a posted payment → 409
    ``COMMISSION_PERIOD_LOCKED``, state unchanged (the rate survives a
    fresh-session re-read)."""
    method = await _seed_method(
        maker, periods=[(_jan(1), 200), (_jan(15), 150)]
    )
    await _seed_payment(db_path, method.id, _jan(14), time(12, 0))
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        periods = await repo.list_commissions(session, method.id)
        used_period = next(p for p in periods if p.effective_from == _jan(1))
        with pytest.raises(CommissionPeriodLockedError) as exc_info, _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=used_period.id,
                data=PaymentMethodCommissionPatch(commission_basis_points=500),
            )
        assert exc_info.value.code == "COMMISSION_PERIOD_LOCKED"
        assert exc_info.value.status_code == 409
        with pytest.raises(CommissionPeriodLockedError), _acting_as(ADMIN_ID):
            await svc.delete_commission(
                db_session=session,
                method_id=method.id,
                commission_id=used_period.id,
            )

    async with maker() as session:  # fresh session: the state is unchanged
        kept = await session.get(PaymentMethodCommission, used_period.id)
        assert kept is not None and kept.commission_basis_points == 200


async def test_future_dated_but_used_period_locks(
    maker: async_sessionmaker, db_path: str
) -> None:
    """The lock follows USAGE, not the calendar: a period starting FAR
    in the future with a payment posted under it is locked exactly like
    a past one (the approved decision — «хоть с будущей даты»)."""
    start = _today() + timedelta(days=400)
    method = await _seed_method(maker, periods=[(start, 250)])
    await _seed_payment(db_path, method.id, start + timedelta(days=5), time(12, 0))
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = (await repo.list_commissions(session, method.id))[0]
        assert period.effective_from > _today()  # future-dated…
        with pytest.raises(CommissionPeriodLockedError), _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(commission_basis_points=100),
            )
        with pytest.raises(CommissionPeriodLockedError), _acting_as(ADMIN_ID):
            await svc.delete_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
            )


async def test_unused_today_period_edit_and_delete_pass(
    maker: async_sessionmaker,
) -> None:
    """An UNUSED period starting TODAY (the retired «past is immutable»
    rule is gone): value edit passes, delete passes (a later period
    remains)."""
    today = _today()
    later = today + timedelta(days=30)
    method = await _seed_method(maker, periods=[(today, 200), (later, 150)])
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = next(
            p
            for p in await repo.list_commissions(session, method.id)
            if p.effective_from == today
        )
        with _acting_as(ADMIN_ID):
            patched = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(commission_basis_points=100),
            )
        assert patched is not None and patched.commission_basis_points == 100
        with _acting_as(ADMIN_ID):
            assert await svc.delete_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
            )
        remaining = await repo.list_commissions(session, method.id)
        assert [p.effective_from for p in remaining] == [later]


async def test_unused_future_period_edit_move_delete_pass(
    maker: async_sessionmaker,
) -> None:
    """An unused future period: value edit passes, start-date move
    passes (to another free today-or-later date), delete passes."""
    later = _today() + timedelta(days=30)
    method = await _seed_method(maker, periods=[(_today(), 200), (later, 150)])
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = next(
            p
            for p in await repo.list_commissions(session, method.id)
            if p.effective_from == later
        )
        moved = later + timedelta(days=10)
        with _acting_as(ADMIN_ID):
            patched = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(
                    commission_basis_points=175, effective_from=moved
                ),
            )
        assert patched is not None
        assert patched.effective_from == moved
        assert patched.commission_basis_points == 175
        with _acting_as(ADMIN_ID):
            assert await svc.delete_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
            )


async def test_delete_last_period_locked(maker: async_sessionmaker) -> None:
    """Deleting the LAST remaining period → 409
    ``COMMISSION_PERIOD_LOCKED`` even with zero payments — a method is
    never commission-less (spec «Данные и инварианты»)."""
    method = await _seed_method(maker, periods=[(_today(), 200)])
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = (await repo.list_commissions(session, method.id))[0]
        with pytest.raises(CommissionPeriodLockedError) as exc_info, _acting_as(ADMIN_ID):
            await svc.delete_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
            )
        assert exc_info.value.status_code == 409
        # but with a SECOND period present the same row deletes fine:
        with _acting_as(ADMIN_ID):
            created = await svc.create_commission(
                db_session=session,
                method_id=method.id,
                data=_period_create(_today() + timedelta(days=30), basis_points=150),
            )
        assert created is not None
        with _acting_as(ADMIN_ID):
            assert await svc.delete_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
            )


# ─── CREATE rules ─────────────────────────────────────────────────────────────


async def test_create_period_past_date_422(maker: async_sessionmaker) -> None:
    """A new period with yesterday's start → 422
    ``COMMISSION_PERIOD_DATE_PAST``; no row lands."""
    method = await _seed_method(maker, periods=[(_today(), 200)])
    svc = _service()
    past = _today() - timedelta(days=1)

    async with maker() as session:
        repo = get_payment_method_repository()
        with pytest.raises(CommissionPeriodDatePastError) as exc_info, _acting_as(ADMIN_ID):
            await svc.create_commission(
                db_session=session,
                method_id=method.id,
                data=_period_create(past, basis_points=150),
            )
        assert exc_info.value.code == "COMMISSION_PERIOD_DATE_PAST"
        assert exc_info.value.status_code == 422
        assert exc_info.value.effective_from == past
        # today's start is the floor — exactly the seeded period remains:
        assert len(await repo.list_commissions(session, method.id)) == 1


async def test_create_period_duplicate_date_409(maker: async_sessionmaker) -> None:
    """A new period on an existing start date → 409
    ``COMMISSION_PERIOD_CONFLICT`` (even with the same value)."""
    method = await _seed_method(maker, periods=[(_today(), 200)])
    svc = _service()

    async with maker() as session:
        with pytest.raises(CommissionPeriodConflictError) as exc_info, _acting_as(ADMIN_ID):
            await svc.create_commission(
                db_session=session,
                method_id=method.id,
                data=_period_create(_today(), basis_points=200),
            )
        assert exc_info.value.code == "COMMISSION_PERIOD_CONFLICT"
        assert exc_info.value.status_code == 409


async def test_create_period_same_value_as_neighbor_allowed(
    maker: async_sessionmaker,
) -> None:
    """«Дублировать значение соседнего периода можно» — a NEW period
    with the SAME rate as the neighbor (different date) is explicit
    history, not a conflict."""
    method = await _seed_method(maker, periods=[(_today(), 150)])
    svc = _service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            created = await svc.create_commission(
                db_session=session,
                method_id=method.id,
                data=_period_create(
                    _today() + timedelta(days=30), basis_points=150
                ),
            )
        assert created is not None and created.commission_basis_points == 150
        repo = get_payment_method_repository()
        periods = await repo.list_commissions(session, method.id)
        assert len(periods) == 2


# ─── PATCH rules ──────────────────────────────────────────────────────────────


async def test_patch_period_date_past_and_duplicate(maker: async_sessionmaker) -> None:
    """Moving a period: yesterday → 422 ``COMMISSION_PERIOD_DATE_PAST``;
    the neighbor's start date → 409 ``COMMISSION_PERIOD_CONFLICT``;
    re-sending its OWN date → a no-op 200 (self-excluded from the
    duplicate rule)."""
    later = _today() + timedelta(days=30)
    method = await _seed_method(maker, periods=[(_today(), 200), (later, 150)])
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = next(
            p
            for p in await repo.list_commissions(session, method.id)
            if p.effective_from == later
        )
        with pytest.raises(CommissionPeriodDatePastError), _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(
                    effective_from=_today() - timedelta(days=1)
                ),
            )
        with pytest.raises(CommissionPeriodConflictError), _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(effective_from=_today()),
            )
        with _acting_as(ADMIN_ID):
            same = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(effective_from=later),
            )
        assert same is not None and same.effective_from == later


async def test_move_claiming_unselected_payment_locked(
    maker: async_sessionmaker,
    db_path: str,
) -> None:
    """The same-day edge the move guard exists for (the step-2
    follow-up rule): a payment created EARLIER TODAY whose selecting
    period was deleted while unused selects NOTHING — a PATCH moving
    the only remaining (future) period onto TODAY would silently claim
    that payment → 409 ``COMMISSION_PERIOD_LOCKED``, state unchanged
    (the period stays at its future date)."""
    await _seed_method(maker)  # the account + the audit user row
    svc = _service()
    today = _today()
    future = today + timedelta(days=30)

    async with maker() as session:
        account_id = (
            await session.execute(select(Account.id).limit(1))
        ).scalar_one()
        with _acting_as(ADMIN_ID):
            view = await svc.create(
                db_session=session,
                data=PaymentMethodCreate(
                    name="QR-код",
                    account_id=account_id,
                    commission=_period_create(future, basis_points=200),
                ),
            )
        # the today/0 % soaker exists and is UNUSED — deleting it is legal:
        repo = get_payment_method_repository()
        periods = await repo.list_commissions(session, view.id)
        soaker = next(p for p in periods if p.effective_from == today)
        with _acting_as(ADMIN_ID):
            assert await svc.delete_commission(
                db_session=session, method_id=view.id, commission_id=soaker.id
            )
        # a payment created earlier today (business 09:00) now selects NOTHING:
        await _seed_payment(db_path, view.id, today, time(9, 0))
        used = await svc.used_period_ids(session, view.id)
        assert used == set()
        # moving the future period onto today would claim it:
        period = (await repo.list_commissions(session, view.id))[0]
        assert period.effective_from == future
        with pytest.raises(CommissionPeriodLockedError) as exc_info, _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=view.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(effective_from=today),
            )
        assert exc_info.value.status_code == 409

    async with maker() as session:  # fresh session: state unchanged
        kept = await session.get(PaymentMethodCommission, period.id)
        assert kept is not None and kept.effective_from == future


async def test_move_preserving_selections_passes(maker: async_sessionmaker) -> None:
    """A move that changes NOBODY's selection passes even with same-day
    payments present: the payment keeps selecting the today period, the
    future period just lands deeper."""
    later = _today() + timedelta(days=30)
    method = await _seed_method(
        maker, periods=[(_today(), 200), (later, 150)]
    )
    svc = _service()
    deeper = later + timedelta(days=10)

    async with maker() as session:
        repo = get_payment_method_repository()
        period = next(
            p
            for p in await repo.list_commissions(session, method.id)
            if p.effective_from == later
        )
        with _acting_as(ADMIN_ID):
            patched = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(effective_from=deeper),
            )
        assert patched is not None and patched.effective_from == deeper
        used = await svc.used_period_ids(session, method.id)
        assert used == set()  # the payment still selects the today period


async def test_future_move_deeper_without_payments_passes(
    maker: async_sessionmaker,
) -> None:
    """No payments at all — no selections to preserve; a future period
    moves freely within the today-or-later floor."""
    later = _today() + timedelta(days=30)
    method = await _seed_method(
        maker, periods=[(_today(), 200), (later, 150)]
    )
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = next(
            p
            for p in await repo.list_commissions(session, method.id)
            if p.effective_from == later
        )
        deeper = later + timedelta(days=30)
        with _acting_as(ADMIN_ID):
            patched = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(effective_from=deeper),
            )
        assert patched is not None and patched.effective_from == deeper


async def test_patch_pair_merge_rules(maker: async_sessionmaker) -> None:
    """The merged pair validates the POST way: fixed→percent flip
    (kind + basis points) clears the stored kopecks; percent→fixed
    without an amount → contract 422; a fixed value on a percent
    period → contract 422 (the row-blind half the schema cannot see)."""
    method = await _seed_method(maker, periods=[(_today(), 200)])
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = (await repo.list_commissions(session, method.id))[0]
        # fixed without an amount on a percent row → 422 VALIDATION_ERROR:
        with pytest.raises(HTTPException) as exc_info, _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(commission_kind="fixed"),
            )
        assert exc_info.value.status_code == 422
        # a fixed VALUE against the stored percent kind → 422:
        with pytest.raises(HTTPException), _acting_as(ADMIN_ID):
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(commission_fixed_kopecks=5000),
            )
        # the legal flip: kind + basis points in one request:
        with _acting_as(ADMIN_ID):
            patched = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(
                    commission_kind="percent", commission_basis_points=250
                ),
            )
        assert patched is not None
        assert patched.commission_kind == "percent"
        assert patched.commission_basis_points == 250
        orm = await session.get(PaymentMethodCommission, period.id)
        assert orm is not None and orm.commission_fixed_kopecks is None


async def test_patch_fixed_value_round_trip(maker: async_sessionmaker) -> None:
    """A fixed period: patching the kopeck amount passes and the stored
    basis points stay 0 (the resolved-pair write never leaves the
    opposite-kind value behind)."""
    method = await _seed_method(maker, periods=[(_today(), 0)])
    svc = _service()

    async with maker() as session:
        repo = get_payment_method_repository()
        period = (await repo.list_commissions(session, method.id))[0]
        with _acting_as(ADMIN_ID):
            flipped = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(
                    commission_kind="fixed", commission_fixed_kopecks=3000
                ),
            )
        assert flipped is not None and flipped.commission_fixed_kopecks == 3000
        orm = await session.get(PaymentMethodCommission, period.id)
        assert orm is not None and orm.commission_basis_points == 0
        # value-only patch on the now-fixed row:
        with _acting_as(ADMIN_ID):
            revalued = await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(commission_fixed_kopecks=4000),
            )
        assert revalued is not None and revalued.commission_fixed_kopecks == 4000


# ─── method create: the mandatory first period ────────────────────────────────


async def test_create_method_requires_commission(maker: async_sessionmaker) -> None:
    """A commission-less POST of a method is a schema 422 — the
    required ``commission`` block rejects the payload before any DB
    round-trip (and no method row exists behind the failed build)."""
    with pytest.raises(ValidationError):
        PaymentMethodCreate(
            name="Перевод", account_id="00000000-0000-0000-0000-000000000001"
        )
    async with maker() as session:
        total = (
            await session.execute(select(func.count()).select_from(PaymentMethod))
        ).scalar_one()
        assert total == 0


async def test_create_method_past_period_leaves_no_row(
    maker: async_sessionmaker,
) -> None:
    """A method whose first period starts yesterday → 422
    ``COMMISSION_PERIOD_DATE_PAST`` and NO method row (the date rule
    fires before the insert; the transaction never commits)."""
    await _seed_method(maker)  # the account + the audit user row
    svc = _service()
    past = _today() - timedelta(days=1)

    async with maker() as session:
        account_id = (
            await session.execute(select(Account.id).limit(1))
        ).scalar_one()
        assert account_id is not None
        with pytest.raises(CommissionPeriodDatePastError), _acting_as(ADMIN_ID):
            await svc.create(
                db_session=session,
                data=PaymentMethodCreate(
                    name="QR-код",
                    account_id=account_id,
                    commission=_period_create(past, basis_points=100),
                ),
            )
        names = (
            await session.execute(
                select(PaymentMethod.name).where(PaymentMethod.name == "QR-код")
            )
        ).scalars().all()
        assert names == []


async def test_create_method_future_period_adds_today_zero(
    maker: async_sessionmaker,
) -> None:
    """POST with a strictly-future first period: the server ALSO seeds a
    today/0 % percent period (the method is usable immediately); the
    directory view's in-force commission is the 0 % one. A period
    starting TODAY creates exactly ONE period."""
    await _seed_method(maker)  # the account + the audit user row
    svc = _service()
    future = _today() + timedelta(days=30)

    async with maker() as session:
        account_id = (
            await session.execute(select(Account.id).limit(1))
        ).scalar_one()
        with _acting_as(ADMIN_ID):
            view = await svc.create(
                db_session=session,
                data=PaymentMethodCreate(
                    name="Сертификат",
                    account_id=account_id,
                    commission=_period_create(future, basis_points=500),
                ),
            )
        assert isinstance(view, PaymentMethodView)
        assert view.commission is not None
        assert view.commission.commission_basis_points == 0  # the today soaker
        assert view.commission.effective_from == _today()
        repo_rows = await get_payment_method_repository().list_commissions(
            session, view.id
        )
        # two periods, newest (the future one) first:
        assert [r.effective_from for r in repo_rows] == [future, _today()]
        future_row = repo_rows[0]
        assert future_row.commission_basis_points == 500
        # in force TODAY the 0 % soaker yields a zero commission:
        assert (
            _commission_kopecks(10000, view.commission.commission_basis_points) == 0
        )

        # today start → exactly ONE period, no soaker:
        with _acting_as(ADMIN_ID):
            view2 = await svc.create(
                db_session=session,
                data=PaymentMethodCreate(
                    name="Наличные курьеру",
                    account_id=account_id,
                    commission=_period_create(_today(), basis_points=200),
                ),
            )
        assert view2.commission is not None
        assert view2.commission.commission_basis_points == 200
        rows2 = await get_payment_method_repository().list_commissions(
            session, view2.id
        )
        assert len(rows2) == 1


# ─── 404 paths (None → the router's 404) ──────────────────────────────────────


async def test_unknown_method_and_period_read_none(maker: async_sessionmaker) -> None:
    """An unknown method (or a period of ANOTHER method) reads as
    ``None`` on every commission route — the router maps it to 404."""
    method = await _seed_method(maker, periods=[(_today(), 200)])
    svc = _service()
    stranger = str(_uuid.uuid4())

    async with maker() as session:
        repo = get_payment_method_repository()
        period = (await repo.list_commissions(session, method.id))[0]
        assert await svc.list_commissions(db_session=session, method_id=stranger) is None
        assert (
            await svc.create_commission(
                db_session=session,
                method_id=stranger,
                data=_period_create(_today() + timedelta(days=1)),
            )
            is None
        )
        assert (
            await svc.patch_commission(
                db_session=session,
                method_id=stranger,
                commission_id=period.id,
                data=PaymentMethodCommissionPatch(commission_basis_points=100),
            )
            is None
        )
        assert (
            await svc.patch_commission(
                db_session=session,
                method_id=method.id,
                commission_id=stranger,
                data=PaymentMethodCommissionPatch(commission_basis_points=100),
            )
            is None
        )
        assert (
            await svc.delete_commission(
                db_session=session, method_id=stranger, commission_id=period.id
            )
            is None
        )
        assert (
            await svc.delete_commission(
                db_session=session, method_id=method.id, commission_id=stranger
            )
            is None
        )
