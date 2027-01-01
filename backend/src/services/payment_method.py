"""Business logic for the payment-methods directory (#913 Task 3).

:class:`ArchiveService` CRUD (the method is a soft-delete row:
archive/restore pair + the archive-status list filter are inherited —
idempotent no-op re-archive/re-restore, explicit journal marks) plus
the directory's own reads and the directory business rules:

* name uniqueness among ACTIVE methods, case- and edge-space-
  insensitive (the partial unique index
  ``ux_payment_methods_active_lower_name`` keys on ``lower(trim(name))``
  WHERE is_active = 1 — an archived method never blocks create/restore,
  its name is free; global, not per-account);

* ``location_ids`` FULL replacement of the link set (spec «API и
  безопасность»): the payload list replaces every link row, an EMPTY
  list = available in every location. The write is part of the create /
  patch transaction — method row and links commit together.

* the commission periods (step 2): a method carries a LIST of periods
  by start date (spec «Комиссия с даты»); POST of a method REQUIRES
  the first period (a method is never commission-less), and a passed
  period starting strictly in the future ALSO seeds a today/0 % percent
  period so the method is usable immediately. Period CRUD lives in the
  dedicated ``…/commissions`` service methods with three rules:

  - a new/moved start date is never earlier than the business-timezone
    today (422 ``COMMISSION_PERIOD_DATE_PAST``) — history is written by
    payments, not by backdating periods;
  - start dates are distinct per method (409
    ``COMMISSION_PERIOD_CONFLICT`` — the SELECT precheck AND the
    ``IntegrityError`` TOCTOU catch, the family idiom; the DB backstop
    is ``uq_payment_method_commissions_method_from``);
  - a period with at least one payment posted under it is LOCKED
    (409 ``COMMISSION_PERIOD_LOCKED``), the last remaining period is
    never deletable (the same 409). The lock follows USAGE, not the
    calendar: an unused period — today-dated or future-dated — stays
    editable until its first payment (the approved decision; the spec
    bullet «periods with effective_from ≤ today are immutable» was a
    retired rule).

The used-period detection is ONE function (:meth:`PaymentMethodService.
used_period_ids`): a payment of the method whose business-timezone date
falls in ``[period.effective_from, next period's effective_from)``
marks the period used. The per-date selection primitive
(:meth:`PaymentMethodService.period_for_payment_date`) is the same
mapping the Task-4 posting engine will apply when it picks the rate
for a payment — one selection, both consumers.

Unknown references fail with the directory codes: an unknown
``account_id`` → 404 ``ACCOUNT_NOT_FOUND``, an ARCHIVED one → 422
``ACCOUNT_UNAVAILABLE`` (step-3 rule — a method is never created or
re-accounted onto an archived account; RESTORE carries no account
check), an unknown id inside ``location_ids`` dies on the
composite-PK FK → 422 ``INTEGRITY_VIOLATION`` — no state change either
way. Archiving a method that is selected for online shop orders
(``certificate_settings.online_payment_method_id``) is refused with 409
``PAYMENT_METHOD_IN_USE`` (step 3) — the setting is cleared or
replaced first.

The rule follows the specialty 409 mechanics (the accounts mirror): the
SELECT precheck is ONLY the UX-fast path, the authoritative defense is
the ``IntegrityError`` catch around the repository flush — TOCTOU-proof.
The 409/404 → response mapping needs NO router code: the global
``PaymentMethodDomainError`` handler (``src/main.py``) converts each
subclass to its contract ``status_code`` + ``ErrorDetail`` envelope.

Restoring a method whose ACCOUNT is archived is ALLOWED (spec «API и
безопасность»: «счёт не трогается» — the method just stays unavailable
for payments until the account is restored; that availability check is
the payment side's, not this directory's).

Audit: create/update journal rows are AUTO-COLLECTED by the repository
(``_stage_auto`` — ``changes`` carries the scalar pairs via the
``payment_methods`` signature in ``ENTITY_SIGNATURES``); archive/restore
keep the inherited explicit marks (action-only, changes=None — the §4.6
snapshot-free idiom). The location-link replacement is a JOIN-TABLE
write — deliberately non-canonical (GH #266), no journal row of its
own; the commission-period writes go through the generic
create/patch/delete with the resolved persist shape, so their journal
rows ride the same staging (the ``payment_method_commissions`` entity
label is Task 4's registry concern, the same deferral as above).
NOTE (Task-3 step-1 state): the ``payment_methods`` signature
entry itself lands with Task 4's audit-registry rename (it owns
``src/events/audit.py`` — the same window the ``accounts`` entry rides,
the accounts vertical deferred it the same way); until then the rows
journal with the entity-name label fallback. The entity NAME mapping
(``PaymentMethod → "payment_methods"``) is data-driven and works NOW:
the ``src/events/entities.py`` import-walk picks up the zero-arg
``get_payment_method_service()`` factory below and reads ``_model``.

The factory is a zero-arg ``get_payment_method_service()`` — the
``src/events/entities.py`` import-walk picks it up and maps
``PaymentMethod → "payment_methods"`` (the audit/SSE entity name)
automatically.
"""  # noqa: RUF002 -- the spec-quoted Russian rule names are domain wording

from __future__ import annotations

from datetime import UTC
from functools import lru_cache
from types import SimpleNamespace
from typing import TYPE_CHECKING
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from src.core.config import settings
from src.domain.errors import (
    AccountNotFoundError,
    AccountUnavailableError,
    CommissionPeriodConflictError,
    CommissionPeriodDatePastError,
    CommissionPeriodLockedError,
    PaymentMethodInUseError,
    PaymentMethodNameTakenError,
)
from src.errors import ErrorCode, ErrorDetail
from src.models.account import Account
from src.models.enums import ArchiveStatus, CommissionKind
from src.models.payment_method import PaymentMethod
from src.models.payment_method_commission import PaymentMethodCommission
from src.models.shop import CertificateSettings
from src.repositories.payment_method import (
    PaymentMethodRepository,
    business_today,
    get_payment_method_repository,
)
from src.schemas.common import PaginatedResponse
from src.schemas.payment_method import (
    PaymentMethodAccountLink,
    PaymentMethodActiveItem,
    PaymentMethodCommissionCreate,
    PaymentMethodCommissionPatch,
    PaymentMethodCommissionPersist,
    PaymentMethodCommissionView,
    PaymentMethodCreate,
    PaymentMethodDetailView,
    PaymentMethodPatch,
    PaymentMethodView,
)
from src.services.decorators import transactional
from src.services.generic import ArchiveService

if TYPE_CHECKING:
    from collections.abc import Sequence
    from datetime import date, datetime
    from typing import Any
    from uuid import UUID

    from pydantic import BaseModel
    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession


class PaymentMethodService(
    ArchiveService[PaymentMethodCreate, PaymentMethodPatch, PaymentMethodView]
):
    """Directory CRUD + location links + the active-name rule (#913
    Task 3) — the accounts mirror with a link table instead of ledger
    aggregates."""

    # NOT NULL columns the generic patch must never blank: an explicit
    # ``null`` name/account_id/show_to_client means "don't change".
    NOT_NULL_FIELDS = {"name", "account_id", "show_to_client"}  # noqa: RUF012

    # Narrowed contracts (annotation-only; the AccountService idiom):
    # the factory below always injects ``PaymentMethod`` + the method
    # repository — the typed column access in the reads and the rule
    # precheck needs it.
    _model: type[PaymentMethod]
    _repository: PaymentMethodRepository

    # ─── Name uniqueness among ACTIVE methods (#913 spec «Данные и
    # инварианты», the account rule carried over) ─────────────────────

    async def _ensure_name_free(
        self,
        db_session: AsyncSession,
        name: str,
        exclude_id: str | None = None,
    ) -> None:
        """UX-fast SELECT precheck — NOT the only defense (the specialty
        409 mechanics).

        Both sides key on the SAME expression the partial unique index
        ``ux_payment_methods_active_lower_name`` keys on —
        ``lower(trim(name))`` — so Cyrillic case-variants and edge-space
        variants collide identically. ONLY active rows count (the
        index's ``is_active = 1`` WHERE clause): an archived method
        never blocks a create or a restore with its name.
        ``exclude_id`` skips the renamed row itself — a rename to its
        own case-variant must succeed (and a restoring row is archived
        anyway, never counted). Raises
        :class:`PaymentMethodNameTakenError` on a collision; a racing
        writer past this probe is still stopped by the index (the
        ``IntegrityError`` catch in the writers below).
        """
        stmt = (
            select(func.count())
            .select_from(PaymentMethod)
            .where(
                func.lower(func.trim(PaymentMethod.name)) == name.strip().lower(),
                PaymentMethod.is_active.is_(True),
            )
        )
        if exclude_id is not None:
            stmt = stmt.where(PaymentMethod.id != exclude_id)
        taken = (await db_session.execute(stmt)).scalar_one()
        if taken:
            raise PaymentMethodNameTakenError(name)

    async def _ensure_account_usable(
        self, db_session: AsyncSession, account_id: str
    ) -> None:
        """The ONE account must exist AND be active (step-3 rule, #913
        spec «Данные и инварианты»).

        Unknown id → 404 ``ACCOUNT_NOT_FOUND`` (the existing directory
        code — the UI keeps the previous selection); an ARCHIVED account
        → 422 ``ACCOUNT_UNAVAILABLE`` (the same code guards a payment
        bound to an archived account — one meaning: the account takes no
        NEW money flows). RESTORE carries no account check on purpose:
        restoring a method whose account is archived stays allowed (the
        method just stays unavailable for payments until the account is
        restored)."""

        account = (
            await db_session.execute(
                select(Account.id, Account.is_active).where(Account.id == account_id)
            )
        ).first()
        if account is None:
            raise AccountNotFoundError(account_id)
        if not account.is_active:
            raise AccountUnavailableError(account_id)

    # ─── Location links — the FULL-replacement helper ─────────────────

    @staticmethod
    def _dedup(location_ids: Sequence[str]) -> list[str]:
        """Order-preserving dedup — a repeated id must not die on the
        composite PK with a misleading integrity error."""
        return list(dict.fromkeys(location_ids))

    # ─── Commission periods — the shared selection machinery (step 2) ─

    @staticmethod
    def payment_business_date(created_at_utc: datetime) -> date:
        """The business-timezone DATE of a payment — the commission
        rule's clock (#913 spec «Данные и инварианты»: «Дата платежа
        берётся в часовом поясе бизнеса (``backend/src/util/
        business_time.py``), а не UTC»).

        ``Payment.created_at`` stores a naive UTC instant (the repo
        convention); the wall-clock date in the business zone is what
        selects the period — so a 23:30 payment and the 00:30 one after
        it can land on DIFFERENT dates (and different rates) across a
        midnight rate change. The zone reads from settings at call
        time, the same clock the repository's ``business_today()`` uses.
        """  # noqa: RUF002 -- the spec-quoted Russian rule text is domain wording
        tz = ZoneInfo(settings.BUSINESS_TIMEZONE)
        return created_at_utc.replace(tzinfo=UTC).astimezone(tz).date()

    @staticmethod
    def period_for_payment_date(
        periods_asc: Sequence[PaymentMethodCommission],
        payment_date: date,
    ) -> PaymentMethodCommission | None:
        """THE period-selection primitive (spec «Данные и инварианты»):
        the period with the greatest ``effective_from`` not later than
        the payment's business date; ``None`` when the payment predates
        EVERY period (zero commission, the spec rule).

        ``periods_asc`` is ascending by ``effective_from``. The SAME
        mapping defines the used-period windows — a payment date falls
        in ``[period.effective_from, next effective_from)`` exactly when
        this selection returns that period — so the lock checks here and
        the Task-4 posting engine share ONE selection semantics by
        calling this one function.
        """
        chosen: PaymentMethodCommission | None = None
        for period in periods_asc:
            if period.effective_from <= payment_date:
                chosen = period
            else:
                break
        return chosen

    async def used_period_ids(
        self, db_session: AsyncSession, payment_method_id: str
    ) -> set[str]:
        """THE used-period detection (ONE function): ids of the periods
        with at least one payment posted under them.

        The approved #913 rule — a period is locked iff it was USED,
        i.e. a payment of this method has a business-timezone date in
        ``[period.effective_from, next period's effective_from)``
        (equivalently: :meth:`period_for_payment_date` returns this
        period for that date). Calendar position does NOT matter: a
        future-dated period with a posted payment is locked the same as
        a past one, an unused today-period stays editable. Payments
        older than the earliest period select no period (zero
        commission) and lock nothing.

        The Task-4 posting engine reuses the same selection (it picks
        the rate for a payment through
        :meth:`period_for_payment_date`), so posting and locking can
        never disagree about which period a payment belongs to.
        """
        periods_asc = list(
            reversed(
                await self._repository.list_commissions(
                    db_session, payment_method_id
                )
            )
        )
        if not periods_asc:
            return set()
        used: set[str] = set()
        for created_at in await self._repository.list_payment_created_at(
            db_session, payment_method_id
        ):
            period = self.period_for_payment_date(
                periods_asc, self.payment_business_date(created_at)
            )
            if period is not None:
                used.add(period.id)
        return used

    @staticmethod
    def _resolve_period_pair(
        kind: CommissionKind,
        basis_points: int,
        fixed_kopecks: int | None,
    ) -> tuple[str, int, int | None]:
        """Normalize a validated (kind, value) payload pair into the
        stored shape: percent carries basis points and NEVER a fixed
        amount (forced ``None``), fixed carries kopecks with 0 basis
        points (the NOT NULL column contract). The writer builds the
        persist row from this — a stale opposite-kind value can never
        survive in the row.
        """
        if kind is CommissionKind.FIXED:
            return CommissionKind.FIXED.value, 0, fixed_kopecks
        return CommissionKind.PERCENT.value, basis_points, None

    def _resolve_patch_pair(
        self,
        stored: PaymentMethodCommission,
        data: PaymentMethodCommissionPatch,
    ) -> tuple[str, int, int | None]:
        """Merge a patch payload onto the stored period and validate the
        pair the POST way (#913 plan: «PATCH validates like POST»).

        The schema already rejected both rate fields in one request and
        a field mismatching a SENT kind; this adds the row-aware half a
        schema cannot see — a sent field against the STORED kind — and
        the completeness rule (a fixed pair needs an amount). Violations
        are contract 422s via the shared ``VALIDATION_ERROR`` envelope
        (the payment-service refusal idiom): a payload problem, not a
        domain state.
        """
        kind = (
            data.commission_kind
            if data.commission_kind is not None
            else CommissionKind(stored.commission_kind)
        )
        sent = data.model_fields_set
        bp_sent = "commission_basis_points" in sent
        fx_sent = "commission_fixed_kopecks" in sent
        if bp_sent and kind is CommissionKind.FIXED:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message=(
                        "Процентная ставка не соответствует типу комиссии "
                        "«фиксированная»"
                    ),
                ).model_dump(),
            )
        if fx_sent and kind is CommissionKind.PERCENT:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message=(
                        "Фиксированная сумма не соответствует типу комиссии "
                        "«процент»"
                    ),
                ).model_dump(),
            )
        basis_points = (
            data.commission_basis_points if bp_sent else stored.commission_basis_points
        )
        fixed_kopecks = (
            data.commission_fixed_kopecks if fx_sent else stored.commission_fixed_kopecks
        )
        if kind is CommissionKind.FIXED and fixed_kopecks is None:
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message="Для фиксированной комиссии укажите сумму",
                ).model_dump(),
            )
        return self._resolve_period_pair(kind, basis_points, fixed_kopecks)

    async def _ensure_commission_date_free(
        self,
        db_session: AsyncSession,
        payment_method_id: str,
        effective_from: date,
        exclude_id: str | None = None,
    ) -> None:
        """UX-fast SELECT precheck for the distinct-start-date rule —
        NOT the only defense (the family idiom; the unique index is the
        TOCTOU line). ``exclude_id`` skips the patched row itself: a
        PATCH re-sending the period's own current date is a no-op, not
        a conflict."""
        stmt = (
            select(func.count())
            .select_from(PaymentMethodCommission)
            .where(
                PaymentMethodCommission.payment_method_id == payment_method_id,
                PaymentMethodCommission.effective_from == effective_from,
            )
        )
        if exclude_id is not None:
            stmt = stmt.where(PaymentMethodCommission.id != exclude_id)
        taken = (await db_session.execute(stmt)).scalar_one()
        if taken:
            raise CommissionPeriodConflictError(payment_method_id, effective_from)

    async def _ensure_move_preserves_selections(
        self,
        db_session: AsyncSession,
        payment_method_id: str,
        commission_id: str,
        new_from: date,
    ) -> None:
        """A start-date MOVE must not change which period ANY existing
        payment of the method selects (the step-2 follow-up rule closing
        the move ambiguity — the same rationale the spec locks periods
        with: a commission amount in an operation was computed under the
        period its payment date selected).

        The ``>= today`` floor already blocks all historical coverage; a
        value-only patch touches no selection (selection reads dates,
        not rates); and DELETE needs NO mirror check — removing an
        unused period can only change the selection of payments that
        selected IT, and by the unused definition there are none. What
        remains is the same-day edge the floor cannot see: a payment
        created earlier today whose selecting period was deleted while
        unused selects NOTHING; a move onto today would silently claim
        it — and a move that jumps a period over another one would
        re-assign that period's payments.

        Simulation (exact guard): every payment's business date is
        selected against the periods BEFORE and AFTER the proposed move
        (the moved row replaced by a same-id proxy at ``new_from``) —
        the same :meth:`period_for_payment_date` mapping the posting
        engine uses. ANY difference, including a ``None`` selection
        turning into the moved period, raises 409
        ``COMMISSION_PERIOD_LOCKED`` — state unchanged.
        """
        periods_asc = list(
            reversed(
                await self._repository.list_commissions(
                    db_session, payment_method_id
                )
            )
        )
        payments = await self._repository.list_payment_created_at(
            db_session, payment_method_id
        )
        if not payments:
            return  # nobody's selection can move — the cheap exit
        moved = next((p for p in periods_asc if p.id == commission_id), None)
        if moved is None:  # pragma: no cover — the caller loaded the row
            return
        proxy = SimpleNamespace(id=moved.id, effective_from=new_from)
        after_asc = sorted(
            [p for p in periods_asc if p.id != commission_id] + [proxy],
            key=lambda p: p.effective_from,
        )
        for created_at in payments:
            payment_date = self.payment_business_date(created_at)
            before = self.period_for_payment_date(periods_asc, payment_date)
            after = self.period_for_payment_date(after_asc, payment_date)
            before_id = before.id if before is not None else None
            after_id = after.id if after is not None else None
            if before_id != after_id:
                raise CommissionPeriodLockedError(
                    commission_id,
                    reason=(
                        "the move would change the period some existing "
                        "payment selects"
                    ),
                )

    # ─── View builders (the ``_row_to_view`` idiom) ───────────────────

    @staticmethod
    def _location_ids(raw: str | None) -> list[str]:
        """Split the ``GROUP_CONCAT`` blob into the sorted id list (NULL
        = no links = «все локации»)."""
        return sorted(raw.split(",")) if raw else []

    @staticmethod
    def _row_to_view(
        row: Row[tuple[PaymentMethod, Account, str | None, PaymentMethodCommission | None]],
    ) -> PaymentMethodView:
        """Map a ``(PaymentMethod, Account, location_ids, commission)``
        row to the directory view.

        Explicit construction (no ``from_attributes`` walk): the
        aggregates are NOT method columns — the account link is a
        joined pair, the location ids arrive as the split blob, the
        commission is the joined in-force period (``None`` when no
        period is in force yet). The commission validates through the
        view schema (trusted SQL row, no second pass).
        """
        orm, account, location_ids, commission = row
        return PaymentMethodView(
            id=orm.id,
            name=orm.name,
            account=PaymentMethodAccountLink(id=account.id, name=account.name),
            location_ids=PaymentMethodService._location_ids(location_ids),
            all_locations=not location_ids,
            commission=(
                PaymentMethodCommissionView.model_validate(commission)
                if commission is not None
                else None
            ),
            show_to_client=orm.show_to_client,
            client_description=orm.client_description,
            is_active=orm.is_active,
            created_at=orm.created_at,
            updated_at=orm.updated_at,
        )

    async def _refetch_view(
        self, db_session: AsyncSession, method_id: str
    ) -> PaymentMethodView:
        """Re-read the directory row after a write (pending state IS
        visible — same transaction) so the response carries the REAL
        location set, account and commission."""

        row = await self._repository.get_with_detail(db_session, method_id)
        if row is None:  # pragma: no cover — flushed one statement above
            raise RuntimeError(f"Payment method {method_id!r} vanished after its write")
        return self._row_to_view(row)

    # ─── Reads ────────────────────────────────────────────────────────

    async def list_directory(
        self,
        db_session: AsyncSession,
        *,
        page: int = 1,
        per_page: int = 20,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        ids: Sequence[UUID] | None = None,
    ) -> PaginatedResponse[PaymentMethodView]:
        """Paginated admin page — ``name ASC, id ASC`` fixed contract
        order; each row carries the account link, the location set and
        the current-today commission."""
        rows, total = await self._repository.list_directory(
            db_session,
            status=status,
            ids=ids,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [self._row_to_view(row) for row in rows]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def get_detail(
        self, db_session: AsyncSession, id: str
    ) -> PaymentMethodDetailView | None:
        """The edit-form source: the directory row + EVERY period
        (newest first). ``None`` when unknown → the router's 404."""
        row = await self._repository.get_with_detail(db_session, id)
        if row is None:
            return None
        commissions = await self._repository.list_commissions(db_session, id)
        view = self._row_to_view(row)
        return PaymentMethodDetailView(
            **view.model_dump(),
            commissions=[
                PaymentMethodCommissionView.model_validate(period)
                for period in commissions
            ],
        )

    async def list_active(
        self,
        db_session: AsyncSession,
        *,
        location_id: UUID | None = None,
    ) -> list[PaymentMethodActiveItem]:
        """The payment-form choice list (admin AND master): ACTIVE
        methods, ``id/name/account_id`` only — no commission, no
        visibility fields (the payload boundary is the separate route,
        the old cashbox ``/active`` idiom). ``location_id`` narrows to
        the methods available in that location; an empty link set
        matches every location."""

        methods = await self._repository.list_active(
            db_session, location_id=location_id
        )
        return [PaymentMethodActiveItem.model_validate(method) for method in methods]

    # ─── Writers: rules + TOCTOU fallback around the flush ────────────

    @transactional
    async def create(
        self, db_session: AsyncSession, data: PaymentMethodCreate
    ) -> PaymentMethodView:
        """Create the method row + its location links + the FIRST
        commission period — one transaction.

        Order: the name precheck (409 fast path), the account
        usability precheck (404 ``ACCOUNT_NOT_FOUND`` unknown / 422
        ``ACCOUNT_UNAVAILABLE`` archived), the first-
        period date rule (422 ``COMMISSION_PERIOD_DATE_PAST`` — a
        period starts today or later; checked BEFORE the insert so any
        validation failure leaves NO method row), the row insert
        (the partial index's ``IntegrityError`` surfaces HERE — caught,
        rolled back, re-raised as the domain error; never a 500), the
        link replacement (an unknown location id dies on the FK →
        422 ``INTEGRITY_VIOLATION``) and the period writes. The
        mandatory ``commission`` block is schema-required (a
        commission-less POST is a 422 before any DB round-trip); when
        the passed period starts strictly in the future the server
        ALSO seeds a today/0 % percent period — the method is usable
        immediately (spec rule), the future rate takes over on its
        date. A duplicate start date cannot happen on a fresh method,
        so no conflict precheck here; the response re-reads the row so
        it carries the persisted links, the account and the in-force
        (today) period.
        """
        await self._ensure_name_free(db_session, data.name)
        await self._ensure_account_usable(db_session, data.account_id)
        today = business_today()
        if data.commission.effective_from < today:
            raise CommissionPeriodDatePastError(data.commission.effective_from)
        kind, basis_points, fixed_kopecks = self._resolve_period_pair(
            data.commission.commission_kind,
            data.commission.commission_basis_points,
            data.commission.commission_fixed_kopecks,
        )
        try:
            orm = await self._repository.create(db_session, data, self._model)
        except IntegrityError as exc:
            await db_session.rollback()
            raise PaymentMethodNameTakenError(data.name) from exc
        # ``location_ids`` is excluded from the schema dump (an input-
        # only link list, not a column) — the links ride their own
        # full-replacement write inside the same transaction.
        await self._repository.replace_locations(
            db_session, orm.id, self._dedup(data.location_ids)
        )
        # ``commission`` is excluded from the dump the same way — the
        # period rows ride the resolved persist shape (audit snapshots
        # see the stored pair, not the payload).
        periods = [
            PaymentMethodCommissionPersist(
                payment_method_id=orm.id,
                commission_kind=kind,
                commission_basis_points=basis_points,
                commission_fixed_kopecks=fixed_kopecks,
                effective_from=data.commission.effective_from,
            )
        ]
        if data.commission.effective_from > today:
            periods.append(
                PaymentMethodCommissionPersist(
                    payment_method_id=orm.id,
                    commission_kind=CommissionKind.PERCENT.value,
                    commission_basis_points=0,
                    commission_fixed_kopecks=None,
                    effective_from=today,
                )
            )
        for persist in periods:
            await self._repository.create(db_session, persist, PaymentMethodCommission)
        return await self._refetch_view(db_session, orm.id)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> PaymentMethodView | None:
        """Patch the writable fields + FULL location replacement.

        Accepts the supertype's ``BaseModel`` (LSP: the generic patch
        signature must stay substitutable); the router always passes a
        ``PaymentMethodPatch``. Order: the row is loaded first (a
        missing id → ``None`` → the router's 404), then the per-field
        prechecks, then the scalar patch, then the link replacement.
        ``location_ids`` rides ``model_fields_set`` — the field is
        excluded from every dump (input-only), an explicit ``null``
        means "don't change" like the other NOT NULL columns. Returns
        ``None`` when the row is missing.
        """
        payload = self._patch_payload(data)
        row = await self._repository.get(db_session, self._model, id)
        if row is None:
            return None
        if "name" in payload:
            await self._ensure_name_free(db_session, payload["name"], exclude_id=id)
        if "account_id" in payload:
            await self._ensure_account_usable(db_session, payload["account_id"])
        replace_locations = (
            "location_ids" in data.model_fields_set and data.location_ids is not None
        )
        try:
            orm = await self._repository.patch(db_session, self._model, id, payload)
        except IntegrityError as exc:
            await db_session.rollback()
            raise PaymentMethodNameTakenError(str(payload.get("name", ""))) from exc
        if orm is None:
            return None
        if replace_locations:
            await self._repository.replace_locations(
                db_session, id, self._dedup(data.location_ids)
            )
        return await self._refetch_view(db_session, id)

    @transactional
    async def archive(self, db_session: AsyncSession, id: str) -> bool:
        """Archive a method — unless it is selected for online shop
        orders (step-3 rule: 409 ``PAYMENT_METHOD_IN_USE``, state
        unchanged; the admin clears or replaces
        ``certificate_settings.online_payment_method_id`` first, the
        spec's «сначала выбирают другой»).

        The inherited ArchiveService body (no-op guard → explicit
        §4.6 archive mark → the ``is_active`` flip) PLUS the settings
        precheck — duplicated, not super()-chained, because the base
        method is ``@transactional``: an inner decorated call commits
        the ``is_active`` flip mid-override and breaks the
        one-transaction contract. The precheck runs BEFORE the journal
        mark, so a refused archive writes no journal row. Every other
        method archives exactly as the inherited contract.

        NOTE: a method whose ACCOUNT is archived archives freely — the
        account state is the payment side's check, not the directory's.
        """
        row = await self._repository.get(db_session, self._model, id)
        if row is None or not row.is_active:
            return row is not None
        selected = (
            await db_session.execute(
                select(CertificateSettings.id).where(
                    CertificateSettings.id == 1,
                    CertificateSettings.online_payment_method_id == id,
                )
            )
        ).first()
        if selected is not None:
            raise PaymentMethodInUseError(id)
        # LAZY import — the audit module is off-limits at services top
        # level (cycle hazard, see src/events/entities.py WARNING).
        from src.events.audit import derive_row_label, mark_audit

        entity = self._audit_entity()
        mark_audit(
            entity=entity,
            action="archive",
            entity_id=id,
            entity_label=derive_row_label(entity, row),
            changes=None,
        )
        return await self._repository.patch(
            db_session, self._model, id, {"is_active": False}
        ) is not None

    @transactional
    async def restore(self, db_session: AsyncSession, id: str) -> bool:
        """Restore an archived method — unless an ACTIVE method now
        holds its name (409, state unchanged). An ARCHIVED ACCOUNT does
        NOT block the restore (spec «API и безопасность»: «счёт не
        трогается» — availability is the payment side's concern).

        The inherited body + the restore-time name conflict: the
        precheck counts active rows only (the restoring row itself is
        archived, never counted), so a free name restores; a taken name
        raises BEFORE the flip and BEFORE the journal mark. The
        ``IntegrityError`` catch stays as the TOCTOU line. The explicit
        ``restore`` mark (§4.6 snapshot-free) and the no-op guard are
        the inherited ArchiveService semantics, kept verbatim.
        """
        row = await self._repository.get(db_session, self._model, id)
        if row is None or row.is_active:
            return row is not None
        # The name is captured BEFORE the flip: the rollback below (the
        # TOCTOU line) expires the mutated row, and a lazy attribute
        # load after it is illegal under async SQLAlchemy.
        name = row.name
        await self._ensure_name_free(db_session, name)
        # LAZY import — the audit module is off-limits at services top
        # level (cycle hazard, see src/events/entities.py WARNING).
        from src.events.audit import derive_row_label, mark_audit

        entity = self._audit_entity()
        mark_audit(
            entity=entity,
            action="restore",
            entity_id=id,
            entity_label=derive_row_label(entity, row),
            changes=None,
        )
        try:
            return await self._repository.patch(
                db_session, self._model, id, {"is_active": True}
            ) is not None
        except IntegrityError as exc:
            await db_session.rollback()
            raise PaymentMethodNameTakenError(name) from exc

    # ─── Commission periods — the period CRUD (step 2) ────────────────
    # Router contract (spec «API и безопасность»): GET/POST
    # ``/{id}/commissions`` and PATCH/DELETE ``/{id}/commissions/
    # {commission_id}``, admin only. Unknown method or period → ``None``
    # up to the router's 404 (the directory idiom); every rule failure
    # raises the domain error BEFORE any write — the @transactional
    # wrapper rolls the transaction back, the state never changes.

    async def list_commissions(
        self, db_session: AsyncSession, method_id: str
    ) -> list[PaymentMethodCommissionView] | None:
        """ALL periods of ONE method, newest first (``effective_from
        DESC, id DESC`` — the same order the detail view embeds).
        ``None`` when the method is unknown → the router's 404."""
        if await self._repository.get(db_session, self._model, method_id) is None:
            return None
        periods = await self._repository.list_commissions(db_session, method_id)
        return [
            PaymentMethodCommissionView.model_validate(period)
            for period in periods
        ]

    @transactional
    async def create_commission(
        self,
        db_session: AsyncSession,
        method_id: str,
        data: PaymentMethodCommissionCreate,
    ) -> PaymentMethodCommissionView | None:
        """Add ONE period to an existing method (admin).

        Rules (spec «API и безопасность» + «Данные и инварианты»): the
        start date is today-or-later (422
        ``COMMISSION_PERIOD_DATE_PAST``), distinct among the method's
        periods (409 ``COMMISSION_PERIOD_CONFLICT`` — the SELECT
        precheck AND the ``IntegrityError`` TOCTOU catch around the
        unique index). An added period — unlike the method-create one —
        never seeds a today/0 % soaker: the current rate keeps working,
        the new period takes over on its date. The kind/value pair is
        schema-validated (#850 idiom) and written through the RESOLVED
        persist shape. Returns ``None`` when the method is unknown.
        """
        if await self._repository.get(db_session, self._model, method_id) is None:
            return None
        if data.effective_from < business_today():
            raise CommissionPeriodDatePastError(data.effective_from)
        await self._ensure_commission_date_free(db_session, method_id, data.effective_from)
        kind, basis_points, fixed_kopecks = self._resolve_period_pair(
            data.commission_kind,
            data.commission_basis_points,
            data.commission_fixed_kopecks,
        )
        try:
            orm = await self._repository.create(
                db_session,
                PaymentMethodCommissionPersist(
                    payment_method_id=method_id,
                    commission_kind=kind,
                    commission_basis_points=basis_points,
                    commission_fixed_kopecks=fixed_kopecks,
                    effective_from=data.effective_from,
                ),
                PaymentMethodCommission,
            )
        except IntegrityError as exc:
            await db_session.rollback()
            raise CommissionPeriodConflictError(method_id, data.effective_from) from exc
        return PaymentMethodCommissionView.model_validate(orm)

    @transactional
    async def patch_commission(
        self,
        db_session: AsyncSession,
        method_id: str,
        commission_id: str,
        data: PaymentMethodCommissionPatch,
    ) -> PaymentMethodCommissionView | None:
        """Edit an UNUSED period (admin) — value, kind and/or start date.

        Order: the method and the period must exist (``None`` twice →
        the router's 404), the payload merges onto the stored pair and
        validates the POST way (contract 422s for a row-blind mismatch
        or an incomplete fixed pair), then the lock (409
        ``COMMISSION_PERIOD_LOCKED`` when a payment already selected
        this period — usage, not calendar), then the date rules for a
        MOVED start (today-or-later, no duplicate — a no-op re-send of
        the row's own date skips both, and the move must not change
        which period ANY existing payment selects —
        :meth:`_ensure_move_preserves_selections`), then the write
        through the resolved pair (a kind flip never leaves the
        opposite-kind value behind). Same value as a neighboring period
        is ALLOWED — the explicit-history rule (spec «Данные и
        инварианты»).
        """
        if await self._repository.get(db_session, self._model, method_id) is None:
            return None
        period = await self._repository.get_commission(
            db_session, method_id, commission_id
        )
        if period is None:
            return None
        # Captured BEFORE any write: the TOCTOU rollback below expires
        # every instance in the session (the restore() idiom).
        original_from = period.effective_from
        kind, basis_points, fixed_kopecks = self._resolve_patch_pair(period, data)
        used = await self.used_period_ids(db_session, method_id)
        if commission_id in used:
            raise CommissionPeriodLockedError(
                commission_id,
                reason="the period already has payments posted under it",
            )
        payload: dict[str, Any] = {
            "commission_kind": kind,
            "commission_basis_points": basis_points,
            "commission_fixed_kopecks": fixed_kopecks,
        }
        if data.effective_from is not None and data.effective_from != original_from:
            if data.effective_from < business_today():
                raise CommissionPeriodDatePastError(data.effective_from)
            await self._ensure_commission_date_free(
                db_session, method_id, data.effective_from, exclude_id=commission_id
            )
            await self._ensure_move_preserves_selections(
                db_session, method_id, commission_id, data.effective_from
            )
            payload["effective_from"] = data.effective_from
        try:
            orm = await self._repository.patch(
                db_session, PaymentMethodCommission, commission_id, payload
            )
        except IntegrityError as exc:
            await db_session.rollback()
            raise CommissionPeriodConflictError(
                method_id, data.effective_from or original_from
            ) from exc
        if orm is None:  # pragma: no cover — loaded two statements above
            return None
        return PaymentMethodCommissionView.model_validate(orm)

    @transactional
    async def delete_commission(
        self,
        db_session: AsyncSession,
        method_id: str,
        commission_id: str,
    ) -> bool | None:
        """Delete an UNUSED period (admin); hard delete — the row has no
        history of its own, the ledger snapshots rates at posting time.

        ``None`` when the method or the period is unknown → the router's
        404. Locked (409 ``COMMISSION_PERIOD_LOCKED``): a period with a
        payment posted under it, or the LAST remaining period — the
        spec's «не меньше одного периода» keeps every method
        commission-complete. Returns ``True`` on success.
        """
        if await self._repository.get(db_session, self._model, method_id) is None:
            return None
        period = await self._repository.get_commission(
            db_session, method_id, commission_id
        )
        if period is None:
            return None
        used = await self.used_period_ids(db_session, method_id)
        if commission_id in used:
            raise CommissionPeriodLockedError(
                commission_id,
                reason="the period already has payments posted under it",
            )
        total = len(await self._repository.list_commissions(db_session, method_id))
        if total <= 1:
            raise CommissionPeriodLockedError(
                commission_id,
                reason="the last remaining period keeps the method commission-complete",
            )
        await self._repository.delete(db_session, PaymentMethodCommission, commission_id)
        return True


@lru_cache
def get_payment_method_service() -> PaymentMethodService:
    return PaymentMethodService(get_payment_method_repository(), PaymentMethod, PaymentMethodView)
