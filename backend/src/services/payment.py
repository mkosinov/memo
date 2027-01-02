"""Business logic for payment CRUD operations.

GH #263 T4 (D5): у оплаты нет своей колонки мастера — скоуп роли
``master`` только через ``payment → record → activity.master_id``
(«всё через записи»). Список строится сервисным stmt-биллдером через
штатную точку расширения generic-механизма (образец — записи/фото,
паттерн #213): сервис собирает stmt, repo-кор (``list_entity``)
делает счёт/сортировку/пагинацию.
"""

from __future__ import annotations

from datetime import datetime  # noqa: TC003 — pydantic resolves field types at runtime
from functools import lru_cache
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from pydantic import BaseModel
from sqlalchemy import Select, select

from src.domain.errors import (
    PaymentMethodNotFoundError,
    PaymentMethodNotInLocationError,
    PaymentMethodRequiredError,
    PaymentMethodUnavailableError,
    PaymentServiceUnavailableError,
)
from src.errors import ErrorCode, ErrorDetail
from src.events.emitter import mark_changed
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.models.activity import Activity
from src.models.enums import AccountOperationSlot, PaymentMethod
from src.models.payment import Payment
from src.models.payment_method import PaymentMethod as PaymentMethodModel
from src.models.payment_method_commission import PaymentMethodCommission
from src.models.payment_method_location import payment_method_locations
from src.models.record import Record
from src.models.service import Service
from src.repositories.payment import PaymentRepository, get_payment_repository
from src.repositories.search import ids_in_predicate, search_predicate
from src.schemas.common import PaginatedResponse
from src.schemas.payment import PaymentCreate, PaymentResponse, PaymentUpdate
from src.services.account_posting import (
    PostingRefusal,
    build_payment_posting,
    build_reversal_rows,
    next_posting_revision,
)
from src.services.decorators import transactional
from src.services.generic import GenericService
from src.services.record_payment_totals import record_paid_amount
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from sqlalchemy.ext.asyncio import AsyncSession

    from src.domain.sorting import SortExpr
    from src.repositories.generic import ModelList


class _PaymentPersist(BaseModel):
    """Persistence payload for the payment writers (#913).

    The API ``method`` field is an adapter ONLY — the DB column is gone,
    so the writers dump into this ORM-valid shape (``payment_method_id``
    is the single persisted link, resolved from
    ``payment_method_id``/``method``). The update variant carries NO
    ``created_at``: PUT replaces the client fields, the creation
    timestamp stays untouched.
    """

    record_id: str
    amount: int
    payment_method_id: str | None = None


class _PaymentCreatePersist(_PaymentPersist):
    """Create variant — adds the optional client-supplied ``created_at``."""

    created_at: datetime | None = None


class PaymentService(GenericService[PaymentCreate, PaymentUpdate, PaymentResponse]):
    """Payment service. Strips null for NOT NULL fields (amount) in PATCH.

    Overrides the three writers for the #913 payment-method contract:
    the schema-enforced «ровно одно из payment_method_id/method» choice
    is resolved into the persisted ``payment_method_id`` (built-in by
    ``legacy_code`` for a legacy ``method``; 404
    ``PAYMENT_METHOD_NOT_FOUND`` on a bad id). EVERY assignment (POST
    create, PUT/PATCH method change) re-checks availability — 422
    ``PAYMENT_METHOD_UNAVAILABLE`` on an archived method or a method
    whose account is archived, 422 ``PAYMENT_METHOD_NOT_IN_LOCATION``
    when the method is not available in the record's location
    (record → activity → location; an empty link set = every location).
    A failure leaves the payment and the ledger UNCHANGED. Fixing the
    amount of, or deleting, an OLD payment whose method later became
    unavailable stays ALLOWED — unavailability gates new assignments
    only (spec «Локации»). ``create`` keeps the explicit ``created_at``
    default rule (client omits it → ``utc_now()``).

    #913 Task 4 postings: every payment mutation that CHANGES the posted
    state (create; an effective amount/method/record change on a payment
    WITH a method; a method assignment to a legacy payment) posts to the
    immutable ledger inside the same ``@transactional`` — reversals of
    the current revision + fresh rows at revision+1 with a fresh service
    snapshot. A method switch to a method on ANOTHER account posts the
    reversals on the OLD account and the fresh rows on the new one
    (spec «Данные и инварианты»). A legacy payment that stays legacy
    gets NO postings and NO service-link check. An identical PATCH/PUT
    is a no-op (200, no rows). The commission rate is picked by THE
    shared period selection on the payment's business date — a backdated
    correction recalculates by THAT date's rate (engine-side).

    #850 Task 5 deletion (carried over): EVERY payment-deleting path
    compensates the ledger FIRST — the single delete (``delete``) and
    the two bulk cascade helpers (``delete_by_record``/
    ``delete_by_record_ids``) stage reversal rows built from the SAVED
    ledger rows and snapshots (no service-link check, no availability
    re-derivation) before the row(s) disappear, all inside the caller's
    transaction.

    ``list`` is overridden (GH #263 T4): a scoped master gets only the
    payments of HIS records — the stmt joins payment → record → activity
    and filters ``activities.master_id``; ``master_key=None`` (admin)
    keeps the generic path's plain equality-filter behaviour.
    """

    NOT_NULL_FIELDS = {"amount"}

    def __init__(
        self,
        repository: PaymentRepository,
        model: type,
        response_schema: type[PaymentResponse],
    ) -> None:
        """Narrow the repository type to the owner repo (GH #171 T1).

        The service's bulk commands (``delete_by_record``) execute through
        ``PaymentRepository`` — the declared attribute type lets mypy see
        the bulk methods without casts.
        """
        super().__init__(repository, model, response_schema)
        self._repository: PaymentRepository = repository

    def _build_list_stmt(
        self,
        master_key: str | None = None,
        **filters: Any,
    ) -> Select[tuple[Payment]]:
        """Assemble the payments-list query (GH #263 T4, pattern #213).

        Server scope first: ``master_key`` (the requester's scope) joins
        payment → record → activity and filters ``activities.master_id`` —
        an own-column-less payment is visible only through its record
        (D5). ``None`` (admin) adds no join and no filter. The generic
        equality filters (``**filters``, e.g. ``record_id=``/``id=`` from
        the shared contract) AND conjunctively with the scope — the base
        ``GenericService._list_stmt`` semantics are preserved.
        """
        stmt = select(Payment).where(Payment.record_id.is_not(None))
        if master_key is not None:
            stmt = (
                stmt.join(Record, Payment.record_id == Record.id)
                .join(Activity, Record.activity_id == Activity.id)
                .where(Activity.master_id == master_key)
            )
        for key, value in filters.items():
            if value is not None:
                stmt = stmt.where(getattr(Payment, key) == value)
        return stmt

    async def list(
        self,
        db_session: AsyncSession,
        page: int = 1,
        per_page: int = 20,
        order_by: Sequence[SortExpr] | None = None,
        q: str | None = None,
        ids: Sequence[UUID] | None = None,
        master_key: str | None = None,
        **filters: Any,
    ) -> PaginatedResponse[PaymentResponse]:
        """Return a paginated page of payments, optionally filtered.

        GH #263 T4: scoped stmt from ``_build_list_stmt``; the repo core
        (``BaseRepository.list_entity``) owns count / order / limit-offset
        (count runs on the unordered stmt, per #213). ``master_key=None``
        (admin) → no join, no scope filter. The base-generic surface is
        kept intact: ``order_by`` sorts after the count, ``q`` narrows via
        ``search_fields`` (fail-fast like the base repo when a field-less
        q arrives), ``ids`` (GH #232 §3.1) is the typed ``?id=`` set
        narrowing, and any ``**filters`` (``record_id=``, …) apply as
        equality predicates conjunctive with the scope.
        """
        stmt = self._build_list_stmt(master_key=master_key, **filters)
        id_pred = ids_in_predicate(Payment.id, ids)
        if id_pred is not None:
            stmt = stmt.where(id_pred)
        if q is not None:
            if not self.search_fields:
                raise ValueError("q received without search_fields (fail-fast)")
            stmt = stmt.where(search_predicate(q, self.search_fields))
        items_orm, total = await self._repository.list_entity(
            db_session,
            stmt,
            order_by=order_by,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [self._response_schema.model_validate(o) for o in items_orm]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def get_scoped(
        self, db_session: AsyncSession, id: str, master_key: str | None
    ) -> Payment | None:
        """Point get with the per-master scope in ONE query (GH #263 T4).

        Scope chain: payment → record → activity — чужой payment is
        indistinguishable from missing (``None`` → route renders 404;
        404-fast-path, plan T7). ``master_key=None`` (admin) → unfiltered.
        """
        stmt = (
            select(Payment)
            .join(Record, Payment.record_id == Record.id)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Payment.id == id)
        )
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    async def get_record_scoped(
        self, db_session: AsyncSession, record_id: str, master_key: str | None
    ) -> Record | None:
        """Parent-record owner gate for payment create (GH #263 T4).

        ONE query: record → activity, ``activities.master_id == master_key``
        when scoped; ``None`` (admin) → unfiltered existence check.
        """
        stmt = (
            select(Record)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Record.id == record_id)
        )
        if master_key is not None:
            stmt = stmt.where(Activity.master_id == master_key)
        return (await db_session.execute(stmt)).scalar_one_or_none()

    # ── #913 — payment-method resolution + the posting writers ────────

    @staticmethod
    def _actor_id() -> str | None:
        """The acting user's id for ledger ``actor_id`` rows (#850).

        Lazy import — the audit module is off-limits at services top
        level (cycle hazard, see src/events/entities.py WARNING). The
        actor is staged by the session guard for EVERY authenticated
        principal (admin and master alike — a master posting his own
        record's payment is the author). ``None`` only outside a request
        (seeds/CLI).
        """
        from src.events.audit import current_actor

        actor = current_actor()
        return actor.user_id if actor else None

    async def _resolve_method(
        self,
        db_session: AsyncSession,
        *,
        payment_method_id: str | None,
        method: PaymentMethod | None,
    ) -> PaymentMethodModel:
        """Resolve the incoming payment-method choice into its ROW.

        An explicit ``payment_method_id`` must exist (unknown → 404
        ``PAYMENT_METHOD_NOT_FOUND``). A legacy ``method`` resolves to
        the built-in method by ``legacy_code`` (the same 404 shape when
        the row is missing — only migration-seeded built-ins carry a
        code). ``None, None`` (no choice — the caller keeps the
        payment's current method instead) NEVER reaches here: the
        callers probe the absence themselves; a slip → 422
        ``PAYMENT_METHOD_REQUIRED`` (defensive, not a real path).
        Availability (archived method / archived account / location) is
        checked by :meth:`_ensure_assignable` on ASSIGNMENTS only.
        """
        if payment_method_id is not None:
            row = await db_session.get(PaymentMethodModel, payment_method_id)
            if row is None:
                raise PaymentMethodNotFoundError(payment_method_id)
            return row
        if method is not None:
            row = (
                await db_session.execute(
                    select(PaymentMethodModel).where(
                        PaymentMethodModel.legacy_code == method.value
                    )
                )
            ).scalar_one_or_none()
            if row is None:
                raise PaymentMethodNotFoundError(method.value)
            return row
        raise PaymentMethodRequiredError()

    async def _ensure_assignable(
        self,
        db_session: AsyncSession,
        method: PaymentMethodModel,
        record_id: str,
    ) -> Account:
        """The ASSIGNMENT availability rules (#913 spec «Локации»).

        Runs on every method assignment — POST create and a PUT/PATCH
        method change — and never on a kept method (fixing the amount
        of, or deleting, an OLD payment whose method later became
        archived/unavailable stays allowed). Order: the method must be
        ACTIVE (archived → 422 ``PAYMENT_METHOD_UNAVAILABLE``), its ONE
        account must be active (archived → the same 422 — the account
        takes no NEW money flows until its methods move), and the method
        must be available in the record's location (record → activity →
        location; an EMPTY method link set = every location, otherwise
        the location must be among the links → 422
        ``PAYMENT_METHOD_NOT_IN_LOCATION``). Any failure raises BEFORE
        any write — the ``@transactional`` caller rolls back with the
        payment and the ledger unchanged. Returns the method's account
        row (the posting target).
        """
        if not method.is_active:
            raise PaymentMethodUnavailableError(method.id)
        account = await db_session.get(Account, method.account_id)
        if account is None:  # pragma: no cover — FK guarantees the row
            raise PaymentMethodNotFoundError(method.id)
        if not account.is_active:
            raise PaymentMethodUnavailableError(method.id)
        location_id = (
            await db_session.execute(
                select(Activity.location_id)
                .join(Record, Record.activity_id == Activity.id)
                .where(Record.id == record_id)
            )
        ).scalar_one_or_none()
        if location_id is not None:
            linked = (
                await db_session.execute(
                    select(payment_method_locations.c.location_id).where(
                        payment_method_locations.c.payment_method_id == method.id
                    )
                )
            ).scalars().all()
            if linked and str(location_id) not in linked:
                raise PaymentMethodNotInLocationError(method.id, str(location_id))
        return account

    async def _resolve_assignment(
        self,
        db_session: AsyncSession,
        *,
        payment_method_id: str | None,
        method: PaymentMethod | None,
        record_id: str,
    ) -> tuple[PaymentMethodModel, Account]:
        """Resolve an incoming assignment fully: the method row (404 on
        an unknown id), then the availability rules (422s) — returning
        the (method, account) posting pair."""
        method_row = await self._resolve_method(
            db_session,
            payment_method_id=payment_method_id,
            method=method,
        )
        account = await self._ensure_assignable(db_session, method_row, record_id)
        return method_row, account

    async def _load_method_state(
        self, db_session: AsyncSession, payment_method_id: str
    ) -> tuple[PaymentMethodModel, Account]:
        """Load a payment's CURRENT method + its account for a re-posting
        of a KEPT method (an amount/record edit). No availability checks:
        archived is FINE here — the active check gates NEW assignments
        only, an assigned method keeps taking revisions (the rate is
        picked by the payment-date period, engine-side)."""
        method = await db_session.get(PaymentMethodModel, payment_method_id)
        if method is None:  # pragma: no cover — FK guarantees the row
            raise PaymentMethodNotFoundError(payment_method_id)
        account = await db_session.get(Account, method.account_id)
        if account is None:  # pragma: no cover — FK guarantees the row
            raise PaymentMethodNotFoundError(method.id)
        return method, account

    async def _service_snapshot(
        self, db_session: AsyncSession, record_id: str
    ) -> tuple[str, str]:
        """The live record → activity → service chain's snapshot pair.

        ONE query over the chain; a broken/missing link (foreign record
        id re-pointed by hand, orphaned activity, deleted service row —
        the same predicate the #913 migration pre-checks) → 409
        ``PAYMENT_SERVICE_UNAVAILABLE`` with the payment and the ledger
        UNCHANGED (the caller raises before any write). The snapshot
        (service id + title) freezes into the posted rows — later
        renames/archives of the service never rewrite history.
        """
        row = (
            await db_session.execute(
                select(Service.id, Service.title)
                .join(Activity, Activity.service_id == Service.id)
                .join(Record, Record.activity_id == Activity.id)
                .where(Record.id == record_id)
            )
        ).first()
        if row is None:
            raise PaymentServiceUnavailableError(record_id)
        return row[0], row[1]

    async def _current_posting_rows(
        self, db_session: AsyncSession, payment_id: str
    ) -> Sequence[AccountOperation]:
        """The payment's CURRENT posted state: receipt/commission rows of
        the TOP posting revision (the reversals of older revisions stay
        untouched history). Receipt sorts before commission — the engine's
        build order."""
        rows = (
            await db_session.execute(
                select(AccountOperation).where(
                    AccountOperation.payment_source_id == payment_id,
                    AccountOperation.slot.in_(
                        [
                            AccountOperationSlot.RECEIPT.value,
                            AccountOperationSlot.COMMISSION.value,
                        ]
                    ),
                )
            )
        ).scalars().all()
        revisions = [
            row.posting_revision for row in rows if row.posting_revision is not None
        ]
        top = max(revisions, default=0)
        current = [row for row in rows if row.posting_revision == top]
        return sorted(current, key=lambda row: row.slot != AccountOperationSlot.RECEIPT.value)

    @staticmethod
    def _posting_dict(row: AccountOperation) -> dict[str, Any]:
        """One posted row as the engine's dict shape (settable columns
        ONLY — ``id``/timestamps must NOT ride into the reversal, or
        ``AccountOperation(**row)`` would reuse the ORIGINAL's PK)."""
        return {
            "account_id": row.account_id,
            "amount_kopecks": row.amount_kopecks,
            "operation_type": row.operation_type,
            "slot": row.slot,
            "payment_source_id": row.payment_source_id,
            "posting_revision": row.posting_revision,
            "service_id": row.service_id,
            "service_name": row.service_name,
            "account_name": row.account_name,
            "payment_method_id": row.payment_method_id,
            "payment_method_name": row.payment_method_name,
            "commission_rate": row.commission_rate,
            "reason": None,
            "actor_id": row.actor_id,
            "payment_at": row.payment_at,
            "posted_at": row.posted_at,
        }

    @staticmethod
    async def _periods_asc(
        db_session: AsyncSession, payment_method_id: str
    ) -> list[PaymentMethodCommission]:
        """The method's commission periods ASCENDING by ``effective_from``
        — the engine's input shape (the shared selection picks THE
        payment-date period). ``effective_from`` is unique per method,
        so the order is total."""
        rows = await db_session.execute(
            select(PaymentMethodCommission)
            .where(PaymentMethodCommission.payment_method_id == payment_method_id)
            .order_by(PaymentMethodCommission.effective_from.asc())
        )
        return list(rows.scalars().all())

    async def _stage_posting(
        self,
        db_session: AsyncSession,
        *,
        payment_id: str,
        payment_at: datetime,
        amount: int,
        method: PaymentMethodModel,
        account: Account,
        snapshot: tuple[str, str],
    ) -> None:
        """Post this payment state to the ledger — reversals of the
        current revision (when any) + fresh rows at revision+1, ADDED to
        the session (the caller's ``@transactional`` commits payment and
        rows together).

        The fixed-commission guard is re-checked fresh on EVERY revision
        (engine-side): a refusal → 422 ``VALIDATION_ERROR`` envelope with
        a clear Russian message, NO rows staged, NO state change. The
        ``posted_at`` is one UTC now for the whole revision (reversals
        and fresh rows of one mutation share the posting moment);
        ``payment_at`` stays the payment's creation date (immutable).
        The rate is picked by the payment-date period — a backdated
        correction recalculates by THAT date's rate. Fresh rows land on
        the method's account with the method snapshots; a method switch
        to another account leaves the reversals on the OLD account
        (built from the saved rows) and posts the fresh rows onto the
        new one.
        """
        old_rows = await self._current_posting_rows(db_session, payment_id)
        revision = next_posting_revision(
            max(
                (
                    row.posting_revision
                    for row in old_rows
                    if row.posting_revision is not None
                ),
                default=None,
            )
        )
        posted_at = utc_now()  # ONE posting moment for the whole revision
        periods = await self._periods_asc(db_session, str(method.id))
        plan = build_payment_posting(
            amount_rub=amount,
            payment_source_id=payment_id,
            payment_method_id=str(method.id),
            payment_method_name=method.name,
            account_id=str(account.id),
            account_name=account.name,
            periods_asc=periods,
            posting_revision=revision,
            service_id=snapshot[0],
            service_name=snapshot[1],
            payment_at=payment_at,
            actor_id=self._actor_id(),
            posted_at=posted_at,
        )
        if isinstance(plan, PostingRefusal):
            raise HTTPException(
                status_code=422,
                detail=ErrorDetail(
                    code=ErrorCode.VALIDATION_ERROR,
                    message=(
                        "Фиксированная комиссия метода оплаты не может "
                        "превышать сумму платежа"
                    ),
                ).model_dump(),
            )
        rows = build_reversal_rows(
            [self._posting_dict(row) for row in old_rows],
            posting_revision=revision,
            actor_id=self._actor_id(),
            posted_at=posted_at,
        ) + plan.rows
        for row in rows:
            db_session.add(AccountOperation(**row))

    async def _stage_posting_if_needed(
        self,
        db_session: AsyncSession,
        *,
        payment_id: str,
        payment_at: datetime,
        amount: int,
        record_id: str,
        effective_method_id: str | None,
        resolved: tuple[PaymentMethodModel, Account] | None = None,
    ) -> None:
        """Link-check + posting for one payment mutation that CHANGED.

        A legacy payment that stays legacy (no method either side) gets
        NO postings and NO service-link check (spec «Наследие без
        метода» — its amount may be corrected freely). Everything else
        posts: the resolved (method, account) pair (a re-resolved
        assignment) or the CURRENT one (kept through an amount/record
        edit) supplies the posting target, the snapshots and the fresh
        commission check; the service snapshot is taken fresh from the
        LIVE chain (409 on a broken link — before any write).
        """
        if effective_method_id is None:
            return
        method, account = (
            resolved
            if resolved is not None
            else await self._load_method_state(db_session, effective_method_id)
        )
        snapshot = await self._service_snapshot(db_session, record_id)
        await self._stage_posting(
            db_session,
            payment_id=payment_id,
            payment_at=payment_at,
            amount=amount,
            method=method,
            account=account,
            snapshot=snapshot,
        )

    async def _stage_delete_compensation(
        self,
        db_session: AsyncSession,
        *,
        payment_id: str,
        payment_method_id: str | None,
    ) -> None:
        """Reversal rows negating the payment's CURRENT posted revision,
        ADDED to the session — the delete-time compensation (#850 Task 5,
        carried into #913).

        Built FROM THE SAVED LEDGER ROWS AND SNAPSHOTS ONLY: no method
        availability is consulted and NO record → activity → service
        link is probed — the payment row itself is being deleted, the
        snapshots already live in the ledger, so a broken/deleted
        record→service link (or a method that became archived or moved
        to another account meanwhile) must NOT block compensation (spec
        «Данные и инварианты», deletion paragraph). A legacy payment
        (``payment_method_id=None``) — and, defensively, a payment with
        no posted rows — contributes NOTHING. The engine stamps exact
        negations (``reversal_receipt``/``reversal_commission``) with
        the NEW revision (max+1), a fresh ``posted_at`` and the current
        actor; ``payment_source_id`` and the snapshots carry over
        verbatim — each reversal lands on the account its original
        posted to. Only INSERTs — the ledger's immutability triggers
        never fire.
        """
        if payment_method_id is None:
            return
        old_rows = await self._current_posting_rows(db_session, payment_id)
        if not old_rows:
            return
        revision = next_posting_revision(
            max(
                (
                    row.posting_revision
                    for row in old_rows
                    if row.posting_revision is not None
                ),
                default=None,
            )
        )
        rows = build_reversal_rows(
            [self._posting_dict(row) for row in old_rows],
            posting_revision=revision,
            actor_id=self._actor_id(),
            posted_at=utc_now(),
        )
        for row in rows:
            db_session.add(AccountOperation(**row))

    @transactional
    async def create(
        self, db_session: AsyncSession, data: PaymentCreate
    ) -> PaymentResponse:
        payment = await self.add_payment(db_session, data)
        return self._response_schema.model_validate(payment)

    async def add_payment(
        self, db_session: AsyncSession, data: PaymentCreate
    ) -> Payment:
        """Stage a payment and its postings in the caller's transaction (#913).

        Business rule: if the client does not supply ``created_at``, the
        service sets it to ``utc_now()`` (matching the ORM column
        default on ``AbstractModel``). The schema has already enforced
        «ровно одно из payment_method_id/method»; this method resolves
        the choice and re-checks the assignment rules (404/422 on a bad
        target — state unchanged), checks the live record → activity →
        service chain (409 ``PAYMENT_SERVICE_UNAVAILABLE`` otherwise),
        persists the ORM-valid :class:`_PaymentCreatePersist` shape —
        the ``method`` adapter never reaches the database — and posts
        revision 1 (receipt + commission>0 rows) with ``payment_at`` =
        the payment's business date and ``posted_at`` = UTC now, all in
        ONE transaction.
        """
        mark_changed("payments")
        method, account = await self._resolve_assignment(
            db_session,
            payment_method_id=(
                str(data.payment_method_id)
                if data.payment_method_id is not None
                else None
            ),
            method=data.method,
            record_id=data.record_id,
        )
        snapshot = await self._service_snapshot(db_session, data.record_id)
        created_at = data.created_at if data.created_at is not None else utc_now()
        persist = _PaymentCreatePersist(
            record_id=data.record_id,
            amount=data.amount,
            payment_method_id=str(method.id),
            created_at=created_at,
        )
        orm = await self._repository.create(db_session, persist, Payment)
        await self._stage_posting(
            db_session,
            # The business payment date = the payment's own created_at
            # (client-supplied for backdating; immutable after create).
            payment_id=orm.id,
            payment_at=orm.created_at,
            amount=data.amount,
            method=method,
            account=account,
            snapshot=snapshot,
        )
        return orm

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: PaymentUpdate
    ) -> PaymentResponse | None:
        """Full-update a payment (#913 payment-method contract + postings).

        The schema allowed BOTH method sources to be absent — an absent
        pair leaves the current method unchanged (no availability
        check: fixing an OLD payment whose method became unavailable is
        allowed). A present source is resolved + re-checked (404/422 on
        a bad target); an explicit ``payment_method_id: null`` is
        refused with 422 ``PAYMENT_METHOD_REQUIRED`` when the payment
        HAS a method (unassigning is not a write the contract offers)
        and is a no-op on a legacy one. An IDENTICAL PUT (no effective
        change to record/amount/method) is a NO-OP — 200, no ledger
        rows, revision unchanged. An effective change on a payment WITH
        a method reverses the current revision and posts revision+1
        with a FRESH service snapshot — the reversals stay on the old
        account, the fresh rows follow the (possibly new) method's
        account; on a legacy payment an amount/record edit stays
        posting-free. ``payment_at`` never changes (the creation date
        is immutable). Returns ``None`` when the payment does not exist.
        """
        row = await db_session.get(Payment, id)
        if row is None or row.record_id is None:
            return None
        resolved: tuple[PaymentMethodModel, Account] | None = None
        if data.method is not None:
            resolved = await self._resolve_assignment(
                db_session,
                payment_method_id=None,
                method=data.method,
                record_id=data.record_id,
            )
        elif (
            "payment_method_id" in data.model_fields_set
            and data.payment_method_id is None
        ):
            if row.payment_method_id is not None:
                raise PaymentMethodRequiredError()
            # legacy payment — already unassigned, no-op
        elif data.payment_method_id is not None:
            resolved = await self._resolve_assignment(
                db_session,
                payment_method_id=str(data.payment_method_id),
                method=None,
                record_id=data.record_id,
            )
        effective_method_id = (
            str(resolved[0].id) if resolved is not None else row.payment_method_id
        )
        changed = (
            data.record_id != row.record_id
            or data.amount != row.amount
            or effective_method_id != row.payment_method_id
        )
        if not changed:
            return self._response_schema.model_validate(row)  # identical — NO-OP
        await self._stage_posting_if_needed(
            db_session,
            payment_id=str(row.id),
            payment_at=row.created_at,  # the business date is immutable
            amount=data.amount,
            record_id=data.record_id,
            effective_method_id=effective_method_id,
            resolved=resolved,
        )
        persist = _PaymentPersist(
            record_id=data.record_id,
            amount=data.amount,
            payment_method_id=effective_method_id,
        )
        orm = await self._repository.update(db_session, self._model, id, persist)
        if orm is None:  # pragma: no cover — the row existed one probe above
            return None
        return self._response_schema.model_validate(orm)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> PaymentResponse | None:
        """Partial-update a payment (PATCH, #913 payment-method contract).

        ``exclude_unset`` semantics: a payment PATCHed without method
        fields keeps its method (no availability check — the
        amount-fix-on-an-unavailable-method path). ``method`` (legacy
        bridge) resolves to the built-in method; an explicit
        ``payment_method_id`` is resolved with the 404/422 checks; an
        explicit ``payment_method_id: null`` follows the PUT rule (422
        ``PAYMENT_METHOD_REQUIRED`` on an assigned payment, no-op on a
        legacy one). The ``method`` key never reaches persistence. An
        IDENTICAL PATCH (amount and method unchanged) is a NO-OP — 200,
        no ledger rows. An effective change on a payment WITH a method
        posts reversals + revision+1 (fresh snapshot); a legacy
        amount-only edit stays posting-free.
        """
        payload = self._patch_payload(data)
        row = await db_session.get(Payment, id)
        if row is None or row.record_id is None or row.amount is None:
            return None
        method = payload.pop("method", None)
        resolved: tuple[PaymentMethodModel, Account] | None = None
        if isinstance(method, PaymentMethod):  # coerced by the schema enum
            resolved = await self._resolve_assignment(
                db_session,
                payment_method_id=None,
                method=method,
                record_id=row.record_id,
            )
            payload["payment_method_id"] = str(resolved[0].id)
        elif "payment_method_id" in payload:
            if payload["payment_method_id"] is None:
                if row.payment_method_id is not None:
                    raise PaymentMethodRequiredError()
                del payload["payment_method_id"]  # legacy — no-op
            else:
                resolved = await self._resolve_assignment(
                    db_session,
                    payment_method_id=str(payload["payment_method_id"]),
                    method=None,
                    record_id=row.record_id,
                )
                payload["payment_method_id"] = str(resolved[0].id)
        effective_method_id = (
            str(resolved[0].id) if resolved is not None else row.payment_method_id
        )
        effective_amount = payload.get("amount", row.amount)
        if (
            effective_amount == row.amount
            and effective_method_id == row.payment_method_id
        ):
            return self._response_schema.model_validate(row)  # identical — NO-OP
        await self._stage_posting_if_needed(
            db_session,
            payment_id=str(row.id),
            payment_at=row.created_at,  # the business date is immutable
            amount=effective_amount,
            record_id=row.record_id,  # PATCH cannot re-parent
            effective_method_id=effective_method_id,
            resolved=resolved,
        )
        orm = await self._repository.patch(db_session, self._model, id, payload)
        if orm is None:  # pragma: no cover — the row existed one probe above
            return None
        return self._response_schema.model_validate(orm)

    @transactional
    async def delete(self, db_session: AsyncSession, id: str) -> bool:
        """Delete ONE payment — WITH ledger compensation (#850 Task 5).

        Contract override of the generic writer: the payment row is
        probed first (missing → ``False``, the route renders 404 — a
        repeat DELETE after success posts NOTHING), then the reversal
        rows are staged from the SAVED ledger (a payment WITH a method
        gets its current revision negated; a legacy payment changes no
        journal — no availability check: deleting a payment whose method
        became unavailable is allowed), and only then the row is
        hard-deleted through the owner repository (the generic delete's
        auto-audit snapshot is preserved). Preview (``?dry_run=true``)
        and the rejected body forms never reach this method — the route
        forks BEFORE it — so those paths stage nothing.
        """
        row = await db_session.get(Payment, id)
        if row is None or row.record_id is None:
            return False
        await self._stage_delete_compensation(
            db_session, payment_id=str(row.id), payment_method_id=row.payment_method_id
        )
        return await self._repository.delete(db_session, self._model, id)

    # ── GH #171 Task 2 — scenario building block (no transaction) ───────

    async def delete_by_record(self, db_session: AsyncSession, record_id: str) -> None:
        """Remove ALL payments of one record — WITH compensation, no commit.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4): the caller's
        scenario owns the transaction boundary and the commit. #850
        Task 5 (carried into #913) replaced the bare bulk DELETE: FIRST
        a pass over the record's payments stages every payment's delete
        compensation (per-payment reversal rows built from the SAVED
        ledger — a broken record→service link or an unavailable method
        cannot block it; legacy payments contribute nothing), THEN the
        set-based DELETE runs through the owner repository
        (``PaymentRepository.delete_by_record_id`` — one statement, no
        per-row loop). Both halves ride the caller's ONE transaction —
        a mid-way failure rolls the reversals back together with the
        deletes. Marks the helper's OWN entity ("payments") so the
        scenario publishes one consistent event batch; outside an
        active transaction the mark is a no-op.
        """
        rows = (
            await db_session.execute(
                select(Payment).where(Payment.record_id == record_id)
            )
        ).scalars().all()
        for row in rows:
            await self._stage_delete_compensation(
                db_session,
                payment_id=str(row.id),
                payment_method_id=row.payment_method_id,
            )
        await self._repository.delete_by_record_id(db_session, record_id)
        mark_changed("payments")

    async def delete_by_record_ids(
        self, db_session: AsyncSession, record_ids: ModelList[str],
    ) -> None:
        """Remove ALL payments of the given records — WITH compensation.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4, GH #325): the
        caller's scenario owns the transaction boundary and the commit.
        #850 Task 5 (carried into #913) replaced the bare bulk DELETE:
        a pass over ALL the affected payments stages the per-payment
        ledger compensation BEFORE ``PaymentRepository.delete_by_record_ids``
        (ONE ``IN``-statement) removes the rows — same transaction as the
        caller's scenario. Legacy payments in the batch contribute
        nothing; an empty id set is a no-op (no query issued). Marks
        the helper's OWN entity ("payments") so the scenario publishes
        one consistent event batch; outside an active transaction the
        mark is a no-op.
        """
        if not record_ids:
            return
        rows = (
            await db_session.execute(
                select(Payment).where(Payment.record_id.in_(record_ids))
            )
        ).scalars().all()
        for row in rows:
            await self._stage_delete_compensation(
                db_session,
                payment_id=str(row.id),
                payment_method_id=row.payment_method_id,
            )
        await self._repository.delete_by_record_ids(db_session, record_ids)
        mark_changed("payments")


@lru_cache
def get_payment_service() -> PaymentService:
    """Singleton PaymentService over the OWNER repository (GH #171 T1).

    The specialized ``PaymentRepository`` subclasses ``BaseRepository``,
    so the generic CRUD surface is unchanged — and the service's bulk
    commands (``delete_by_record``) execute through the owner repo.
    """
    return PaymentService(get_payment_repository(), Payment, PaymentResponse)


async def get_payment_totals(
    db_session: AsyncSession,
    record_ids: list[str],
    master_key: str | None = None,
) -> dict[str, int]:
    """Return {record_id: sum(amount)} for the given record IDs.

    Payments are hard-deleted — no is_active filter needed.

    GH #263 T4: a scoped master's ``record_ids`` are filtered to HIS OWN
    records BEFORE the aggregation (ONE query: record → activity,
    ``activities.master_id == master_key``) — чужие IDs are silently
    excluded; all-foreign (or filtered-to-empty) → ``{}``. The response
    contract is unchanged; ``master_key=None`` (admin) → no filtering.
    """
    if not record_ids:
        return {}
    if master_key is not None:
        own_rows = await db_session.execute(
            select(Record.id)
            .join(Activity, Record.activity_id == Activity.id)
            .where(Record.id.in_(record_ids), Activity.master_id == master_key)
        )
        own_ids = list(own_rows.scalars().all())
        if not own_ids:
            return {}
        record_ids = own_ids
    paid = record_paid_amount()
    has_money = select(Payment.id).where(Payment.record_id == Record.id).exists()
    stmt = select(Record.id, paid).where(Record.id.in_(record_ids), (paid != 0) | has_money)
    result = await db_session.execute(stmt)
    return {row[0]: row[1] for row in result.all()}
