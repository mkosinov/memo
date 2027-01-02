"""Task-3 step-3 rules: accounts/locations/settings around methods (#913).

The directory rules that live OUTSIDE the commission machinery:

* ACCOUNT availability — a method is never created onto an ARCHIVED
  account (422 ``ACCOUNT_UNAVAILABLE``) nor re-accounted onto one
  (PATCH); an unknown account stays 404 ``ACCOUNT_NOT_FOUND``; RESTORE
  carries NO account check (the spec's «счёт не трогается»); and
  ``/active`` (the payment-form choice list, the repository's
  ``list_active``) excludes methods whose account is archived — with
  and without the ``?location_id=`` narrowing.
* LOCATION archive cascade — archiving a location REMOVES its rows from
  ``payment_method_locations`` (spec «Данные и инварианты»: «При
  архивировании локации её связи с методами удаляются»); methods keep
  their other links; a method left with zero links reads as «доступен
  везде» (the ``/active`` predicate).
* LOCATION default method — a NON-NULL ``default_payment_method_id``
  must reference a method available in THIS location (method active +
  account active + no links/everywhere or THIS location among them),
  else 422 ``DEFAULT_METHOD_UNAVAILABLE`` (ONE code: unknown and
  malformed ids included), state unchanged; ``null`` clears; an
  absent PUT key / untouched PATCH preserves WITHOUT re-validation —
  archive drift keeps the stored value (spec: the UI shows
  «Недоступен», the row survives).
* SHOP online method — ``services.shop.save_certificate_settings``
  accepts only an ACTIVE method (account state irrelevant at save) or
  ``null``; anything else is ONE 422 ``ACCOUNT_UNAVAILABLE``, the
  stored settings pair untouched.
* METHOD archive guard — archiving the method selected in
  ``certificate_settings.online_payment_method_id`` → 409
  ``PAYMENT_METHOD_IN_USE`` (settings row untouched, no journal row);
  after clearing the setting the same method archives.

Scenario-level DB: the step-2 scratch-DB harness (per-test file-based
SQLite, FULL ``create_all`` schema, no app fixtures — the pytest app
build stays broken until Task 4, so the API-contract layer of these
same rules joins the post-Task-4 pytest run). The audit machinery runs
through the real ``@transactional`` wrapper with the actor staged via
``set_actor``; methods are seeded DIRECTLY (no commission block
needed) — the directory CRUD is the API suite's scope.
"""

from __future__ import annotations

import uuid as _uuid
from contextlib import contextmanager
from typing import TYPE_CHECKING, Any

import pytest
from sqlalchemy import event, func, insert, select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from src.db.base import Base
from src.domain.errors import (
    AccountNotFoundError,
    AccountUnavailableError,
    DefaultMethodUnavailableError,
    PaymentMethodInUseError,
)
from src.events import audit
from src.models.account import Account
from src.models.audit_log import AuditLog
from src.models.location import Location
from src.models.payment_method import PaymentMethod
from src.models.payment_method_location import payment_method_locations
from src.models.shop import CertificateSettings
from src.models.user import User
from src.repositories.payment_method import (
    business_today,
    get_payment_method_repository,
)
from src.schemas.location import LocationPatch, LocationUpdate
from src.schemas.payment_method import PaymentMethodCreate
from src.services.location import get_location_service
from src.services.payment_method import get_payment_method_service
from src.services.shop import save_certificate_settings

if TYPE_CHECKING:
    from collections.abc import AsyncIterator, Iterator
    from pathlib import Path


ADMIN_ID = "77777777-7777-7777-8777-777777777777"


@pytest.fixture
def db_path(tmp_path: Path) -> str:
    """The scratch-DB FILE path (kept for symmetry with the step-2
    suite; these rules need no raw sqlite3 seeding — FK-safe writes
    only)."""
    return str(tmp_path / "rules.db")


@pytest.fixture
async def maker(tmp_path: Path) -> AsyncIterator[async_sessionmaker]:
    """A file-based SQLite with the FULL create_all schema — the
    ``tests/services`` scratch-DB idiom (FK pragma ON, one engine per
    test, no HTTP stack)."""
    db_path = tmp_path / "rules.db"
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


@contextmanager
def _acting_as(user_id: str, role: str = "admin") -> Iterator[None]:
    """The audit actor context — the request guard's service stand-in."""
    token = audit.set_actor(user_id=user_id, roles=[role])
    try:
        yield
    finally:
        audit.reset_actor(token)


# ─── seeders (direct rows; the directory CRUD is the API suite's scope) ────────


async def _seed_admin_inline(session: Any) -> None:
    """The REAL user row the audit ``user_id`` FK needs (the step-2
    harness idiom) — idempotent."""
    if await session.get(User, ADMIN_ID) is None:
        session.add(User(id=ADMIN_ID, phone="+79997777777", role="admin"))


async def _seed_account(
    maker: async_sessionmaker, name: str = "Расчётный счёт", *, active: bool = True
) -> Account:
    async with maker() as session:
        await _seed_admin_inline(session)
        account = Account(name=name)
        account.is_active = active
        session.add(account)
        await session.commit()
        return account


async def _seed_method(
    maker: async_sessionmaker,
    account: Account,
    name: str = "Карта",
    *,
    active: bool = True,
    location_ids: list[str] | None = None,
) -> PaymentMethod:
    """One method (+ optional location links) on the given account."""
    async with maker() as session:
        await _seed_admin_inline(session)
        method = PaymentMethod(name=name, account_id=account.id)
        method.is_active = active
        session.add(method)
        await session.flush()
        if location_ids:
            await session.execute(
                insert(payment_method_locations).values(
                    [
                        {"payment_method_id": method.id, "location_id": location_id}
                        for location_id in location_ids
                    ]
                )
            )
        await session.commit()
        return method


async def _seed_location(
    maker: async_sessionmaker,
    title: str = "Студия",
    *,
    active: bool = True,
) -> Location:
    async with maker() as session:
        await _seed_admin_inline(session)
        location = Location(title=title, capacity=10, short_title=f"s-{_uuid.uuid4().hex[:8]}")
        location.is_active = active
        session.add(location)
        await session.commit()
        return location


async def _seed_settings(
    maker: async_sessionmaker,
    *,
    validity_days: int | None = 30,
    online_payment_method_id: str | None = None,
) -> None:
    """The singleton settings row, seeded directly (the upsert is the
    function under test in the shop block)."""
    async with maker() as session:
        session.add(
            CertificateSettings(
                id=1,
                validity_days=validity_days,
                online_payment_method_id=online_payment_method_id,
            )
        )
        await session.commit()


def _location_update(location: Location, **overrides: Any) -> LocationUpdate:
    """A full PUT payload for the location — ``is_public`` off so the
    link-key required-ness never interferes (the default-method rule is
    the thing under test)."""
    payload: dict[str, Any] = {
        "title": location.title,
        "capacity": location.capacity,
        "is_public": False,
    }
    payload.update(overrides)
    return LocationUpdate(**payload)


# ─── ACCOUNT availability on the methods vertical ─────────────────────────────


async def test_create_on_archived_account_422_state_unchanged(
    maker: async_sessionmaker,
) -> None:
    """A method is never created onto an ARCHIVED account → 422
    ``ACCOUNT_UNAVAILABLE``, no method row (spec «Данные и
    инварианты»)."""
    account = await _seed_account(maker, active=False)
    svc = get_payment_method_service()

    async with maker() as session:
        with (
            pytest.raises(AccountUnavailableError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.create(
                db_session=session,
                data=PaymentMethodCreate(
                    name="Карта",
                    account_id=account.id,
                    commission={
                        "commission_kind": "percent",
                        "commission_basis_points": 0,
                        "effective_from": business_today(),
                    },
                ),
            )
        assert exc_info.value.status_code == 422
        total = (
            await session.execute(select(func.count()).select_from(PaymentMethod))
        ).scalar_one()
        assert total == 0, "the refused create must leave no method row"


async def test_create_on_unknown_account_still_404(maker: async_sessionmaker) -> None:
    """The unknown-account code is UNCHANGED (404
    ``ACCOUNT_NOT_FOUND``) — only the archived side joined in step 3."""
    await _seed_account(maker)
    svc = get_payment_method_service()

    async with maker() as session:
        with (
            pytest.raises(AccountNotFoundError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.create(
                db_session=session,
                data=PaymentMethodCreate(
                    name="Карта",
                    account_id=str(_uuid.uuid4()),
                    commission={
                        "commission_kind": "percent",
                        "commission_basis_points": 0,
                        "effective_from": business_today(),
                    },
                ),
            )
        assert exc_info.value.status_code == 404


async def test_patch_switch_to_archived_account_422_state_unchanged(
    maker: async_sessionmaker,
) -> None:
    """Re-accounting onto an ARCHIVED account → 422
    ``ACCOUNT_UNAVAILABLE``; the method keeps its account. The same
    switch onto an ACTIVE account succeeds (the happy path next
    door)."""
    first = await _seed_account(maker, "Счёт А")
    archived = await _seed_account(maker, "Счёт Б", active=False)
    method = await _seed_method(maker, first)
    svc = get_payment_method_service()

    async with maker() as session:
        with (
            pytest.raises(AccountUnavailableError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.patch(
                db_session=session,
                id=method.id,
                data=PaymentMethodPatchStub(account_id=archived.id),
            )
        assert exc_info.value.status_code == 422
    async with maker() as session:
        kept = await session.get(PaymentMethod, method.id)
        assert kept is not None and kept.account_id == first.id


async def test_patch_switch_to_active_account_ok(maker: async_sessionmaker) -> None:
    """The positive side of the same rule: switching onto an ACTIVE
    account succeeds and the refetched view carries the new account."""
    first = await _seed_account(maker, "Счёт А")
    second = await _seed_account(maker, "Счёт Б")
    method = await _seed_method(maker, first)
    svc = get_payment_method_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            view = await svc.patch(
                db_session=session,
                id=method.id,
                data=PaymentMethodPatchStub(account_id=second.id),
            )
        assert view is not None and view.account.id == second.id


async def test_restore_with_archived_account_allowed(maker: async_sessionmaker) -> None:
    """RESTORE carries NO account check (spec «API и безопасность»:
    «счёт не трогается») — a method whose account is archived restores
    fine and just stays unavailable for payments."""
    account = await _seed_account(maker, active=False)
    method = await _seed_method(maker, account, active=False)
    svc = get_payment_method_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            assert await svc.restore(db_session=session, id=method.id) is True
        row = await session.get(PaymentMethod, method.id)
        assert row is not None and row.is_active is True
        acc = await session.get(Account, account.id)
        assert acc is not None and acc.is_active is False, "the account is not touched"


async def test_active_excludes_archived_account_methods(
    maker: async_sessionmaker,
) -> None:
    """``/active`` (the payment-form list) must NOT return methods
    whose ACCOUNT is archived — the plain list and the
    location-narrowed variant alike; an archived METHOD stays excluded
    too (the pre-existing rule)."""
    live_account = await _seed_account(maker, "Живой счёт")
    gone_account = await _seed_account(maker, "Архивный счёт", active=False)
    location = await _seed_location(maker, "Точка А")
    live = await _seed_method(maker, live_account, "Живой", location_ids=[location.id])
    gone = await _seed_method(maker, gone_account, "Умерший")
    archived_method = await _seed_method(
        maker, live_account, "Заархивированный", active=False
    )
    repo = get_payment_method_repository()

    async with maker() as session:
        plain = await repo.list_active(session)
        assert [m.id for m in plain] == [live.id]

        narrowed = await repo.list_active(session, location_id=location.id)
        assert [m.id for m in narrowed] == [live.id]

        _ = gone, archived_method


# ─── LOCATION archive cascade ──────────────────────────────────────────────────


async def test_archive_location_removes_only_its_links(
    maker: async_sessionmaker,
) -> None:
    """Archiving a location deletes ITS rows from
    ``payment_method_locations``; the method keeps the other links."""
    location_a = await _seed_location(maker, "Точка А")
    location_b = await _seed_location(maker, "Точка Б")
    account = await _seed_account(maker)
    method = await _seed_method(
        maker, account, location_ids=[location_a.id, location_b.id]
    )
    svc = get_location_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            assert await svc.archive(db_session=session, id=location_b.id) is True
        kept = (
            await session.execute(
                select(payment_method_locations.c.location_id).where(
                    payment_method_locations.c.payment_method_id == method.id
                )
            )
        ).scalars().all()
        assert sorted(kept) == [location_a.id], "only the archived side's rows die"
        row = await session.get(Location, location_b.id)
        assert row is not None and row.is_active is False


async def test_archive_location_zero_links_means_everywhere(
    maker: async_sessionmaker,
) -> None:
    """A method whose ONLY link died with the archived location reads
    as «доступен везде» — it shows up for ANY other location in the
    ``/active`` narrowing."""
    location = await _seed_location(maker, "Точка А")
    other = await _seed_location(maker, "Точка Б")
    account = await _seed_account(maker)
    method = await _seed_method(maker, account, location_ids=[location.id])
    svc = get_location_service()
    repo = get_payment_method_repository()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            assert await svc.archive(db_session=session, id=location.id) is True
        links = (
            await session.execute(
                select(func.count())
                .select_from(payment_method_locations)
                .where(payment_method_locations.c.payment_method_id == method.id)
            )
        ).scalar_one()
        assert links == 0
        narrowed = await repo.list_active(session, location_id=other.id)
        assert [m.id for m in narrowed] == [method.id]


async def test_re_archive_archived_location_is_noop(maker: async_sessionmaker) -> None:
    """Re-archiving an archived location is the inherited no-op (True,
    no second journal row) — and never touches the link table."""
    location = await _seed_location(maker)
    account = await _seed_account(maker)
    await _seed_method(maker, account, location_ids=[location.id])
    svc = get_location_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            assert await svc.archive(db_session=session, id=location.id) is True
            assert await svc.archive(db_session=session, id=location.id) is True
        marks = (
            await session.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.action == "archive")
            )
        ).scalar_one()
        assert marks == 1, "the no-op guard writes no second journal row"


# ─── LOCATION default payment method ──────────────────────────────────────────


async def test_put_saves_available_default(maker: async_sessionmaker) -> None:
    """A method with NO location links is available everywhere → the
    default saves; a method explicitly linked to THIS location saves
    too; the response and the row carry the id."""
    account = await _seed_account(maker)
    everywhere = await _seed_method(maker, account, "Везде")
    location = await _seed_location(maker, "Точка А")
    linked = await _seed_method(maker, account, "Только тут", location_ids=[location.id])
    svc = get_location_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            view = await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=everywhere.id),
            )
        assert view is not None
        assert view.default_payment_method_id == everywhere.id
        row = await session.get(Location, location.id)
        assert row is not None and row.default_payment_method_id == everywhere.id

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            view = await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=linked.id),
            )
        assert view is not None
        assert view.default_payment_method_id == linked.id


async def test_put_unlinked_method_422_state_unchanged(
    maker: async_sessionmaker,
) -> None:
    """A method linked ONLY to another location is not available HERE →
    422 ``DEFAULT_METHOD_UNAVAILABLE``; the stored value AND the
    unrelated fields of the refused PUT stay untouched (one
    transaction)."""
    location = await _seed_location(maker, "Точка А")
    other = await _seed_location(maker, "Точка Б")
    account = await _seed_account(maker)
    elsewhere = await _seed_method(maker, account, "Только Б", location_ids=[other.id])
    svc = get_location_service()

    async with maker() as session:
        with (
            pytest.raises(DefaultMethodUnavailableError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(
                    location,
                    title="Переименованная",
                    default_payment_method_id=elsewhere.id,
                ),
            )
        assert exc_info.value.status_code == 422
    async with maker() as session:
        row = await session.get(Location, location.id)
        assert row is not None
        assert row.default_payment_method_id is None
        assert row.title == location.title, "the whole PUT rolled back"


async def test_put_archived_method_422(maker: async_sessionmaker) -> None:
    """An ARCHIVED method is not available — the same 422."""
    account = await _seed_account(maker)
    archived = await _seed_method(maker, account, active=False)
    location = await _seed_location(maker)
    svc = get_location_service()

    async with maker() as session:
        with (
            pytest.raises(DefaultMethodUnavailableError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=archived.id),
            )
        assert exc_info.value.status_code == 422


async def test_put_method_on_archived_account_422(maker: async_sessionmaker) -> None:
    """A method on an ARCHIVED ACCOUNT is not available — the same 422
    (one rule, one code)."""
    archived_account = await _seed_account(maker, active=False)
    method = await _seed_method(maker, archived_account)
    location = await _seed_location(maker)
    svc = get_location_service()

    async with maker() as session:
        with (
            pytest.raises(DefaultMethodUnavailableError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=method.id),
            )
        assert exc_info.value.status_code == 422


async def test_put_unknown_and_malformed_method_422(
    maker: async_sessionmaker,
) -> None:
    """ONE code for the whole rule: an unknown UUID and a malformed
    string both fail with 422 ``DEFAULT_METHOD_UNAVAILABLE`` (no FK at
    the DB level — the probe is the only defense)."""
    location = await _seed_location(maker)
    account = await _seed_account(maker)
    _ = account
    svc = get_location_service()

    async with maker() as session:
        for bad in (str(_uuid.uuid4()), "не-uuid"):
            with (
                pytest.raises(DefaultMethodUnavailableError) as exc_info,
                _acting_as(ADMIN_ID),
            ):
                await svc.update(
                    db_session=session,
                    id=location.id,
                    data=_location_update(location, default_payment_method_id=bad),
                )
            assert exc_info.value.status_code == 422


async def test_put_null_clears_default(maker: async_sessionmaker) -> None:
    """An explicit ``null`` always clears; an ABSENT PUT key preserves
    WITHOUT re-validation."""
    account = await _seed_account(maker)
    method = await _seed_method(maker, account)
    location = await _seed_location(maker)
    svc = get_location_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=method.id),
            )
        row = await session.get(Location, location.id)
        assert row is not None and row.default_payment_method_id == method.id

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=None),
            )
        row = await session.get(Location, location.id)
        assert row is not None and row.default_payment_method_id is None


async def test_archive_drift_keeps_stored_value(maker: async_sessionmaker) -> None:
    """The spec's drift rule: the method archived (or unlinked) AFTER
    the save never re-validates — an unrelated PUT (absent key) and a
    PATCH (absent key) keep the stored value as-is."""
    account = await _seed_account(maker)
    method = await _seed_method(maker, account)
    location = await _seed_location(maker)
    svc = get_location_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=method.id),
            )

    async with maker() as session:  # the drift: archive the method
        method_row = await session.get(PaymentMethod, method.id)
        assert method_row is not None
        method_row.is_active = False
        await session.commit()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            view = await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, title="Переименованная"),
            )
        assert view is not None
        assert view.title == "Переименованная"
        assert view.default_payment_method_id == method.id, "the value survives"

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            patched = await svc.patch(
                db_session=session,
                id=location.id,
                data=LocationPatch(address="Новый адрес"),
            )
        assert patched is not None
        assert patched.default_payment_method_id == method.id
        assert patched.address == "Новый адрес"


async def test_patch_sends_stale_value_422(maker: async_sessionmaker) -> None:
    """PATCH explicitly SENDING the now-stale id is a save → 422, state
    unchanged (the strict reading of «сохранить можно только
    доступный»); the stored stale value survives the refusal."""
    account = await _seed_account(maker)
    method = await _seed_method(maker, account)
    location = await _seed_location(maker)
    svc = get_location_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            await svc.update(
                db_session=session,
                id=location.id,
                data=_location_update(location, default_payment_method_id=method.id),
            )

    async with maker() as session:
        method_row = await session.get(PaymentMethod, method.id)
        assert method_row is not None
        method_row.is_active = False
        await session.commit()

    async with maker() as session:
        with (
            pytest.raises(DefaultMethodUnavailableError),
            _acting_as(ADMIN_ID),
        ):
            await svc.patch(
                db_session=session,
                id=location.id,
                data=LocationPatch(default_payment_method_id=method.id),
            )
        row = await session.get(Location, location.id)
        assert row is not None and row.default_payment_method_id == method.id


async def test_patch_null_clears_and_unknown_422(maker: async_sessionmaker) -> None:
    """PATCH semantics: explicit ``null`` clears; an unknown id → the
    same 422."""
    location = await _seed_location(maker)
    svc = get_location_service()

    async with maker() as session:
        with (
            pytest.raises(DefaultMethodUnavailableError),
            _acting_as(ADMIN_ID),
        ):
            await svc.patch(
                db_session=session,
                id=location.id,
                data=LocationPatch(default_payment_method_id=str(_uuid.uuid4())),
            )
        with _acting_as(ADMIN_ID):
            patched = await svc.patch(
                db_session=session,
                id=location.id,
                data=LocationPatch(default_payment_method_id=None),
            )
        assert patched is not None and patched.default_payment_method_id is None


# ─── SHOP online payment method setting ───────────────────────────────────────


async def test_settings_save_active_method_and_clear(
    maker: async_sessionmaker,
) -> None:
    """An ACTIVE method saves (account state irrelevant at save time);
    a later ``null`` clears the method and keeps the validity days."""
    account = await _seed_account(maker)
    method = await _seed_method(maker, account)

    async with maker() as session:
        await save_certificate_settings(
            session,
            validity_days=30,
            online_payment_method_id=method.id,
        )
        await session.commit()
    async with maker() as session:
        row = await session.get(CertificateSettings, 1)
        assert row is not None
        assert row.online_payment_method_id == method.id
        assert row.validity_days == 30

    async with maker() as session:
        await save_certificate_settings(
            session,
            validity_days=30,
            online_payment_method_id=None,
        )
        await session.commit()
    async with maker() as session:
        row = await session.get(CertificateSettings, 1)
        assert row is not None
        assert row.online_payment_method_id is None
        assert row.validity_days == 30


async def test_settings_save_active_method_on_archived_account_ok(
    maker: async_sessionmaker,
) -> None:
    """The spec saves by the METHOD's state only: a method on an
    ARCHIVED account still saves (its online use is gated at ORDER
    time, not at save time)."""
    archived_account = await _seed_account(maker, active=False)
    method = await _seed_method(maker, archived_account)

    async with maker() as session:
        await save_certificate_settings(
            session,
            validity_days=14,
            online_payment_method_id=method.id,
        )
        await session.commit()
    async with maker() as session:
        row = await session.get(CertificateSettings, 1)
        assert row is not None and row.online_payment_method_id == method.id


# A FIXED unknown id (not a fresh uuid4): the parametrize id must be
# deterministic across processes — a random one makes each xdist worker
# collect a different test id and abort the run ("Different tests were
# collected between gw0 and gw1").
_UNKNOWN_METHOD_ID = "00000000-0000-0000-0000-000000000001"


@pytest.mark.parametrize("bad", ["не-uuid", _UNKNOWN_METHOD_ID])
async def test_settings_save_rejects_bad_id_state_unchanged(
    maker: async_sessionmaker, bad: str
) -> None:
    """Malformed and unknown ids are ONE 422 ``ACCOUNT_UNAVAILABLE``;
    the stored pair (validity days + previous method) stays untouched —
    the refused call wrote nothing."""
    account = await _seed_account(maker)
    current = await _seed_method(maker, account)
    await _seed_settings(maker, validity_days=30, online_payment_method_id=current.id)

    async with maker() as session:
        with (
            pytest.raises(AccountUnavailableError) as exc_info,
        ):
            await save_certificate_settings(
                session,
                validity_days=45,
                online_payment_method_id=bad,
            )
        assert exc_info.value.status_code == 422
    async with maker() as session:
        row = await session.get(CertificateSettings, 1)
        assert row is not None
        assert row.validity_days == 30, "the refused call changed nothing"
        assert row.online_payment_method_id == current.id


async def test_settings_save_rejects_archived_method_state_unchanged(
    maker: async_sessionmaker,
) -> None:
    """An ARCHIVED method is refused with the same 422; the previous
    selection stays."""
    account = await _seed_account(maker)
    current = await _seed_method(maker, account)
    archived = await _seed_method(maker, account, "Архивный", active=False)
    await _seed_settings(maker, validity_days=30, online_payment_method_id=current.id)

    async with maker() as session:
        with pytest.raises(AccountUnavailableError) as exc_info:
            await save_certificate_settings(
                session,
                validity_days=45,
                online_payment_method_id=archived.id,
            )
        assert exc_info.value.status_code == 422
    async with maker() as session:
        row = await session.get(CertificateSettings, 1)
        assert row is not None
        assert row.online_payment_method_id == current.id
        assert row.validity_days == 30


# ─── METHOD archive guard (409 PAYMENT_METHOD_IN_USE) ──────────────────────────


async def test_archive_selected_method_409_settings_untouched(
    maker: async_sessionmaker,
) -> None:
    """Archiving the method selected for online shop orders → 409
    ``PAYMENT_METHOD_IN_USE``; the method stays active, the settings
    row keeps its selection, and no journal row is written for the
    refused archive."""
    account = await _seed_account(maker)
    method = await _seed_method(maker, account)
    await _seed_settings(maker, validity_days=30, online_payment_method_id=method.id)
    svc = get_payment_method_service()

    async with maker() as session:
        with (
            pytest.raises(PaymentMethodInUseError) as exc_info,
            _acting_as(ADMIN_ID),
        ):
            await svc.archive(db_session=session, id=method.id)
        assert exc_info.value.status_code == 409
        row = await session.get(PaymentMethod, method.id)
        assert row is not None and row.is_active is True
        marks = (
            await session.execute(
                select(func.count())
                .select_from(AuditLog)
                .where(AuditLog.entity == "payment_methods")
            )
        ).scalar_one()
        assert marks == 0, "the refused archive journals nothing"


async def test_archive_after_clearing_setting_succeeds(
    maker: async_sessionmaker,
) -> None:
    """The way out: clear (or replace) the setting first — the same
    method then archives normally, with the explicit archive mark."""
    account = await _seed_account(maker)
    method = await _seed_method(maker, account)
    await _seed_settings(maker, validity_days=30, online_payment_method_id=method.id)
    svc = get_payment_method_service()

    async with maker() as session:
        with pytest.raises(PaymentMethodInUseError), _acting_as(ADMIN_ID):
            await svc.archive(db_session=session, id=method.id)
        # the admin clears the setting…
        await save_certificate_settings(
            session,
            validity_days=30,
            online_payment_method_id=None,
        )
        # …and the archive now passes:
        with _acting_as(ADMIN_ID):
            assert await svc.archive(db_session=session, id=method.id) is True
        row = await session.get(PaymentMethod, method.id)
        assert row is not None and row.is_active is False


async def test_archive_unselected_method_unaffected(maker: async_sessionmaker) -> None:
    """A method NOT selected in the settings archives exactly as the
    inherited contract — the guard touches only the selected one."""
    account = await _seed_account(maker)
    selected = await _seed_method(maker, account, "Выбранный")
    other = await _seed_method(maker, account, "Обычный")
    await _seed_settings(
        maker, validity_days=30, online_payment_method_id=selected.id
    )
    svc = get_payment_method_service()

    async with maker() as session:
        with _acting_as(ADMIN_ID):
            assert await svc.archive(db_session=session, id=other.id) is True
        row = await session.get(PaymentMethod, other.id)
        assert row is not None and row.is_active is False


# ─── a tiny typed stub for the patch payloads (annotation-only) ───────────────


class PaymentMethodPatchStub:
    """Minimal patch payload for the service-level patch calls (the
    router always passes the full ``PaymentMethodPatch``; the service
    reads ``model_fields_set`` — a hand-rolled stand-in keeps this suite
    free of the schema's commission-free constructor noise)."""

    def __init__(self, *, account_id: str) -> None:
        self.account_id = account_id
        self.model_fields_set = {"account_id"}

    def model_dump(self, **_kw: Any) -> dict[str, Any]:
        return {"account_id": self.account_id}
