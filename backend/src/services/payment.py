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
    CashboxNotFoundError,
    CashboxRequiredError,
    CashboxUnavailableError,
    PaymentServiceUnavailableError,
)
from src.errors import ErrorCode, ErrorDetail
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.cashbox import Cashbox
from src.models.cashbox_operation import CashboxOperation
from src.models.enums import CashboxOperationSlot, PaymentMethod
from src.models.payment import Payment
from src.models.record import Record
from src.models.service import Service
from src.repositories.payment import PaymentRepository, get_payment_repository
from src.repositories.search import ids_in_predicate, search_predicate
from src.schemas.common import PaginatedResponse
from src.schemas.payment import PaymentCreate, PaymentResponse, PaymentUpdate
from src.services.cashbox_posting import (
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
    """Persistence payload for the payment writers (#850).

    The API ``method`` field is an adapter ONLY — the DB column is gone,
    so the writers dump into this ORM-valid shape (``cashbox_id`` is the
    single persisted link, resolved from ``cashbox_id``/``method``). The
    update variant carries NO ``created_at``: PUT replaces the client
    fields, the creation timestamp stays untouched.
    """

    record_id: str
    amount: int
    cashbox_id: str | None = None


class _PaymentCreatePersist(_PaymentPersist):
    """Create variant — adds the optional client-supplied ``created_at``."""

    created_at: datetime | None = None


class PaymentService(GenericService[PaymentCreate, PaymentUpdate, PaymentResponse]):
    """Payment service. Strips null for NOT NULL fields (amount) in PATCH.

    Overrides the three writers for the #850 cashbox contract: the
    schema-enforced «ровно одно из cashbox_id/method» choice is resolved
    into the persisted ``cashbox_id`` (built-in by ``legacy_code`` for a
    legacy ``method``; 404 ``CASHBOX_NOT_FOUND`` / 422
    ``CASHBOX_UNAVAILABLE`` on a bad explicit id). ``create`` keeps the
    explicit ``created_at`` default rule (client omits it → ``utc_now()``).

    #850 Task 4 postings: every payment mutation that CHANGES the posted
    state (create; an effective amount/cashbox/record change on a payment
    WITH a cashbox; a cashbox assignment to a legacy payment) posts to
    the immutable ledger inside the same ``@transactional`` — reversals
    of the current revision + fresh rows at revision+1 with a fresh
    service snapshot. A legacy payment that stays legacy gets NO
    postings and NO service-link check. An identical PATCH/PUT is a
    no-op (200, no rows).

    #850 Task 5 deletion: EVERY payment-deleting path compensates the
    ledger FIRST — the single delete (``delete``) and the two bulk
    cascade helpers (``delete_by_record``/``delete_by_record_ids``)
    stage reversal rows built from the SAVED ledger rows and snapshots
    (no service-link check, no cashbox config re-derivation) before the
    row(s) disappear, all inside the caller's transaction.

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

    # ── #850 — cashbox resolution + the posting writers ─────────────────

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

    async def _resolve_cashbox(
        self,
        db_session: AsyncSession,
        *,
        cashbox_id: str | None,
        method: PaymentMethod | None,
    ) -> Cashbox:
        """Resolve the incoming cashbox choice into its ``Cashbox`` ROW.

        An explicit ``cashbox_id`` must exist (unknown → 404
        ``CASHBOX_NOT_FOUND``) and be ACTIVE (archived → 422
        ``CASHBOX_UNAVAILABLE`` — the error is only for NEW inflows, an
        already-assigned cashbox may still be re-sent unchanged... unless
        it was archived meanwhile: the contract rejects the WRITE, the UI
        keeps the previous selection). A legacy ``method`` resolves to
        the built-in cashbox by ``legacy_code`` (the same 404 shape when
        the row is missing — only migration-seeded built-ins carry a
        code) with the same active check. ``None, None`` (no choice — the
        caller keeps the payment's current cashbox instead) NEVER reaches
        here: the callers probe the absence themselves; a slip → 422
        ``CASHBOX_REQUIRED`` (defensive, not a real path).
        """
        if cashbox_id is not None:
            row = await db_session.get(Cashbox, cashbox_id)
            if row is None:
                raise CashboxNotFoundError(cashbox_id)
            if not row.is_active:
                raise CashboxUnavailableError(cashbox_id)
            return row
        if method is not None:
            row = (
                await db_session.execute(
                    select(Cashbox).where(Cashbox.legacy_code == method.value)
                )
            ).scalar_one_or_none()
            if row is None:
                raise CashboxNotFoundError(method.value)
            if not row.is_active:
                raise CashboxUnavailableError(str(row.id))
            return row
        raise CashboxRequiredError()

    async def _service_snapshot(
        self, db_session: AsyncSession, record_id: str
    ) -> tuple[str, str]:
        """The live record → activity → service chain's snapshot pair.

        ONE query over the chain; a broken/missing link (foreign record
        id re-pointed by hand, orphaned activity, deleted service row —
        the same predicate the #850 migration pre-checks) → 409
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
    ) -> Sequence[CashboxOperation]:
        """The payment's CURRENT posted state: receipt/commission rows of
        the TOP posting revision (the reversals of older revisions stay
        untouched history). Receipt sorts before commission — the engine's
        build order."""
        rows = (
            await db_session.execute(
                select(CashboxOperation).where(
                    CashboxOperation.payment_source_id == payment_id,
                    CashboxOperation.slot.in_(
                        [
                            CashboxOperationSlot.RECEIPT.value,
                            CashboxOperationSlot.COMMISSION.value,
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
        return sorted(current, key=lambda row: row.slot != CashboxOperationSlot.RECEIPT.value)

    @staticmethod
    def _posting_dict(row: CashboxOperation) -> dict[str, Any]:
        """One posted row as the engine's dict shape (settable columns
        ONLY — ``id``/timestamps must NOT ride into the reversal, or
        ``CashboxOperation(**row)`` would reuse the ORIGINAL's PK)."""
        return {
            "cashbox_id": row.cashbox_id,
            "amount_kopecks": row.amount_kopecks,
            "operation_type": row.operation_type,
            "slot": row.slot,
            "payment_source_id": row.payment_source_id,
            "posting_revision": row.posting_revision,
            "service_id": row.service_id,
            "service_name": row.service_name,
            "cashbox_name": row.cashbox_name,
            "reason": None,
            "actor_id": row.actor_id,
            "payment_at": row.payment_at,
            "posted_at": row.posted_at,
        }

    async def _stage_posting(
        self,
        db_session: AsyncSession,
        *,
        payment_id: str,
        payment_at: datetime,
        amount: int,
        cashbox: Cashbox,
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
        plan = build_payment_posting(
            amount_rub=amount,
            payment_source_id=payment_id,
            cashbox_id=str(cashbox.id),
            cashbox_name=cashbox.name,
            posting_revision=revision,
            commission_kind=cashbox.commission_kind,
            commission_basis_points=cashbox.commission_basis_points,
            commission_fixed_kopecks=cashbox.commission_fixed_kopecks,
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
                        "Фиксированная комиссия кассы не может превышать "
                        "сумму платежа"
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
            db_session.add(CashboxOperation(**row))

    async def _stage_posting_if_needed(
        self,
        db_session: AsyncSession,
        *,
        payment_id: str,
        payment_at: datetime,
        amount: int,
        record_id: str,
        effective_cashbox_id: str | None,
        resolved_cashbox: Cashbox | None,
    ) -> None:
        """Link-check + posting for one payment mutation that CHANGED.

        A legacy payment that stays legacy (no cashbox either side) gets
        NO postings and NO service-link check (spec «Наследие без кассы»
        — its amount may be corrected freely). Everything else posts:
        the resolved cashbox row (a re-resolved assignment) or the
        CURRENT one (kept through an amount/record edit) supplies the
        commission rule and the name snapshot; the service snapshot is
        taken fresh from the LIVE chain (409 on a broken link — before
        any write).
        """
        if effective_cashbox_id is None:
            return
        cashbox = resolved_cashbox
        if cashbox is None:
            # The cashbox is KEPT (absent cashbox fields / explicit-null
            # legacy no-op) — load it for the snapshot and the fresh
            # commission check. Archived is FINE here: the active check
            # gates NEW assignments only, an assigned cashbox keeps
            # taking revisions (rate is locked after the first payment).
            cashbox = await db_session.get(Cashbox, effective_cashbox_id)
            if cashbox is None:  # pragma: no cover — FK guarantees the row
                raise CashboxNotFoundError(str(effective_cashbox_id))
        snapshot = await self._service_snapshot(db_session, record_id)
        await self._stage_posting(
            db_session,
            payment_id=payment_id,
            payment_at=payment_at,
            amount=amount,
            cashbox=cashbox,
            snapshot=snapshot,
        )

    async def _stage_delete_compensation(
        self,
        db_session: AsyncSession,
        *,
        payment_id: str,
        cashbox_id: str | None,
    ) -> None:
        """Reversal rows negating the payment's CURRENT posted revision,
        ADDED to the session — the delete-time compensation (#850 Task 5).

        Built FROM THE SAVED LEDGER ROWS AND SNAPSHOTS ONLY: no cashbox
        config is consulted and NO record → activity → service link is
        probed — the payment row itself is being deleted, the snapshots
        already live in the ledger, so a broken/deleted record→service
        link must NOT block compensation (spec «Данные и инварианты»,
        deletion paragraph). A legacy payment (``cashbox_id=None``) —
        and, defensively, a cashbox payment with no posted rows —
        contributes NOTHING. The engine stamps exact negations
        (``reversal_receipt``/``reversal_commission``) with the NEW
        revision (max+1), a fresh ``posted_at`` and the current actor;
        ``payment_source_id`` and the snapshots carry over verbatim.
        Only INSERTs — the ledger's immutability triggers never fire.
        """
        if cashbox_id is None:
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
            db_session.add(CashboxOperation(**row))

    @transactional
    async def create(
        self, db_session: AsyncSession, data: PaymentCreate
    ) -> PaymentResponse:
        payment = await self.add_payment(db_session, data)
        return self._response_schema.model_validate(payment)

    async def add_payment(
        self, db_session: AsyncSession, data: PaymentCreate
    ) -> Payment:
        """Stage a payment and its postings in the caller's transaction (#850).

        Business rule: if the client does not supply ``created_at``, the
        service sets it to ``utc_now()`` (matching the ORM column
        default on ``AbstractModel``). The schema has already enforced
        «ровно одно из cashbox_id/method»; this method resolves the
        choice (404/422 on a bad target — state unchanged), checks the
        live record → activity → service chain (409
        ``PAYMENT_SERVICE_UNAVAILABLE`` otherwise), persists the
        ORM-valid :class:`_PaymentPersist` shape — the ``method``
        adapter never reaches the database — and posts revision 1
        (receipt + commission>0 rows) with ``payment_at`` = the payment's
        business date and ``posted_at`` = UTC now, all in ONE
        transaction.
        """
        mark_changed("payments")
        cashbox = await self._resolve_cashbox(
            db_session,
            cashbox_id=str(data.cashbox_id) if data.cashbox_id is not None else None,
            method=data.method,
        )
        snapshot = await self._service_snapshot(db_session, data.record_id)
        created_at = data.created_at if data.created_at is not None else utc_now()
        persist = _PaymentCreatePersist(
            record_id=data.record_id,
            amount=data.amount,
            cashbox_id=str(cashbox.id),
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
            cashbox=cashbox,
            snapshot=snapshot,
        )
        return orm

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: PaymentUpdate
    ) -> PaymentResponse | None:
        """Full-update a payment (#850 cashbox contract + postings).

        The schema allowed BOTH cashbox sources to be absent — an absent
        pair leaves the current cashbox unchanged. A present source is
        resolved (404/422 on a bad target); an explicit
        ``cashbox_id: null`` is refused with 422 ``CASHBOX_REQUIRED``
        when the payment HAS a cashbox (unassigning is not a write the
        contract offers) and is a no-op on a legacy one. An IDENTICAL
        PUT (no effective change to record/amount/cashbox) is a NO-OP —
        200, no ledger rows, revision unchanged. An effective change on
        a payment WITH a cashbox reverses the current revision and posts
        revision+1 with a FRESH service snapshot; on a legacy payment an
        amount/record edit stays posting-free. ``payment_at`` never
        changes (the creation date is immutable). Returns ``None`` when
        the payment does not exist.
        """
        row = await db_session.get(Payment, id)
        if row is None or row.record_id is None:
            return None
        if data.method is not None:
            cashbox = await self._resolve_cashbox(
                db_session, cashbox_id=None, method=data.method
            )
        elif "cashbox_id" in data.model_fields_set and data.cashbox_id is None:
            if row.cashbox_id is not None:
                raise CashboxRequiredError()
            cashbox = None  # legacy payment — already unassigned, no-op
        elif data.cashbox_id is not None:
            cashbox = await self._resolve_cashbox(
                db_session, cashbox_id=str(data.cashbox_id), method=None
            )
        else:
            cashbox = None  # both absent — keep the current cashbox
        effective_cashbox_id = str(cashbox.id) if cashbox is not None else row.cashbox_id
        changed = (
            data.record_id != row.record_id
            or data.amount != row.amount
            or effective_cashbox_id != row.cashbox_id
        )
        if not changed:
            return self._response_schema.model_validate(row)  # identical — NO-OP
        await self._stage_posting_if_needed(
            db_session,
            payment_id=str(row.id),
            payment_at=row.created_at,  # the business date is immutable
            amount=data.amount,
            record_id=data.record_id,
            effective_cashbox_id=effective_cashbox_id,
            resolved_cashbox=cashbox,
        )
        persist = _PaymentPersist(
            record_id=data.record_id,
            amount=data.amount,
            cashbox_id=effective_cashbox_id,
        )
        orm = await self._repository.update(db_session, self._model, id, persist)
        if orm is None:  # pragma: no cover — the row existed one probe above
            return None
        return self._response_schema.model_validate(orm)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> PaymentResponse | None:
        """Partial-update a payment (PATCH, #850 cashbox contract).

        ``exclude_unset`` semantics: a payment PATCHed without cashbox
        fields keeps its cashbox. ``method`` (legacy bridge) resolves to
        the built-in cashbox; an explicit ``cashbox_id`` is resolved with
        the 404/422 checks; an explicit ``cashbox_id: null`` follows the
        PUT rule (422 ``CASHBOX_REQUIRED`` on an assigned payment, no-op
        on a legacy one). The ``method`` key never reaches persistence.
        An IDENTICAL PATCH (amount and cashbox unchanged) is a NO-OP —
        200, no ledger rows. An effective change on a payment WITH a
        cashbox posts reversals + revision+1 (fresh snapshot); a legacy
        amount-only edit stays posting-free.
        """
        payload = self._patch_payload(data)
        row = await db_session.get(Payment, id)
        if row is None or row.record_id is None or row.amount is None:
            return None
        method = payload.pop("method", None)
        cashbox: Cashbox | None = None
        if isinstance(method, PaymentMethod):  # coerced by the schema enum
            cashbox = await self._resolve_cashbox(
                db_session, cashbox_id=None, method=method
            )
            payload["cashbox_id"] = str(cashbox.id)
        elif "cashbox_id" in payload:
            if payload["cashbox_id"] is None:
                if row.cashbox_id is not None:
                    raise CashboxRequiredError()
                del payload["cashbox_id"]  # legacy — no-op
            else:
                cashbox = await self._resolve_cashbox(
                    db_session, cashbox_id=str(payload["cashbox_id"]), method=None
                )
                payload["cashbox_id"] = str(cashbox.id)
        effective_cashbox_id = str(cashbox.id) if cashbox is not None else row.cashbox_id
        effective_amount = payload.get("amount", row.amount)
        if (
            effective_amount == row.amount
            and effective_cashbox_id == row.cashbox_id
        ):
            return self._response_schema.model_validate(row)  # identical — NO-OP
        await self._stage_posting_if_needed(
            db_session,
            payment_id=str(row.id),
            payment_at=row.created_at,  # the business date is immutable
            amount=effective_amount,
            record_id=row.record_id,  # PATCH cannot re-parent
            effective_cashbox_id=effective_cashbox_id,
            resolved_cashbox=cashbox,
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
        rows are staged from the SAVED ledger (a payment WITH a cashbox
        gets its current revision negated; a legacy payment changes no
        journal), and only then the row is hard-deleted through the
        owner repository (the generic delete's auto-audit snapshot is
        preserved). Preview (``?dry_run=true``) and the rejected body
        forms never reach this method — the route forks BEFORE it — so
        those paths stage nothing.
        """
        row = await db_session.get(Payment, id)
        if row is None or row.record_id is None:
            return False
        await self._stage_delete_compensation(
            db_session, payment_id=str(row.id), cashbox_id=row.cashbox_id
        )
        return await self._repository.delete(db_session, self._model, id)

    # ── GH #171 Task 2 — scenario building block (no transaction) ───────

    async def delete_by_record(self, db_session: AsyncSession, record_id: str) -> None:
        """Remove ALL payments of one record — WITH compensation, no commit.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4): the caller's
        scenario owns the transaction boundary and the commit. #850
        Task 5 replaced the bare bulk DELETE: FIRST a pass over the
        record's payments stages every cashbox payment's delete
        compensation (per-payment reversal rows built from the SAVED
        ledger — a broken record→service link cannot block it; legacy
        payments contribute nothing), THEN the set-based DELETE runs
        through the owner repository (``PaymentRepository.delete_by_record_id``
        — one statement, no per-row loop). Both halves ride the caller's
        ONE transaction — a mid-way failure rolls the reversals back
        together with the deletes. Marks the helper's OWN entity
        ("payments") so the scenario publishes one consistent event
        batch; outside an active transaction the mark is a no-op.
        """
        rows = (
            await db_session.execute(
                select(Payment).where(Payment.record_id == record_id)
            )
        ).scalars().all()
        for row in rows:
            await self._stage_delete_compensation(
                db_session, payment_id=str(row.id), cashbox_id=row.cashbox_id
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
        #850 Task 5 replaced the bare bulk DELETE: a pass over ALL the
        affected payments stages the per-payment ledger compensation
        BEFORE ``PaymentRepository.delete_by_record_ids`` (ONE
        ``IN``-statement) removes the rows — same transaction as the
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
                db_session, payment_id=str(row.id), cashbox_id=row.cashbox_id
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
