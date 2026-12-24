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

from pydantic import BaseModel
from sqlalchemy import Select, func, select

from src.domain.errors import (
    CashboxNotFoundError,
    CashboxRequiredError,
    CashboxUnavailableError,
)
from src.events.emitter import mark_changed
from src.models.activity import Activity
from src.models.cashbox import Cashbox
from src.models.enums import PaymentMethod
from src.models.payment import Payment
from src.models.record import Record
from src.repositories.payment import PaymentRepository, get_payment_repository
from src.repositories.search import ids_in_predicate, search_predicate
from src.schemas.common import PaginatedResponse
from src.schemas.payment import PaymentCreate, PaymentResponse, PaymentUpdate
from src.services.decorators import transactional
from src.services.generic import GenericService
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
        stmt = select(Payment)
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

    # ── #850 — cashbox resolution + the contract writers ────────────────

    async def _resolve_cashbox(
        self,
        db_session: AsyncSession,
        *,
        cashbox_id: str | None,
        method: PaymentMethod | None,
    ) -> str | None:
        """Resolve the incoming cashbox choice into a persisted id (#850).

        An explicit ``cashbox_id`` must exist (unknown → 404
        ``CASHBOX_NOT_FOUND``) and be ACTIVE (archived → 422
        ``CASHBOX_UNAVAILABLE`` — the error is only for NEW inflows, an
        already-assigned cashbox may still be re-sent unchanged... unless
        it was archived meanwhile: the contract rejects the WRITE, the UI
        keeps the previous selection). A legacy ``method`` resolves to
        the built-in cashbox by ``legacy_code`` (the same 404 shape when
        the row is missing — only migration-seeded built-ins carry a
        code) with the same active check. ``None, None`` (no choice —
        legal on PATCH/PUT only) keeps the current cashbox.
        """
        if cashbox_id is not None:
            row = await db_session.get(Cashbox, cashbox_id)
            if row is None:
                raise CashboxNotFoundError(cashbox_id)
            if not row.is_active:
                raise CashboxUnavailableError(cashbox_id)
            return cashbox_id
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
            return str(row.id)
        return None

    @transactional
    async def create(
        self, db_session: AsyncSession, data: PaymentCreate
    ) -> PaymentResponse:
        """Create a payment with the ``created_at`` default rule (#850).

        Business rule: if the client does not supply ``created_at``, the
        service sets it to ``utc_now()`` (matching the ORM column
        default on ``AbstractModel``). The schema has already enforced
        «ровно одно из cashbox_id/method»; this method resolves the
        choice into the persisted ``cashbox_id`` (404/422 on a bad
        target — state unchanged) and persists the ORM-valid
        :class:`_PaymentPersist` shape — the ``method`` adapter never
        reaches the database.
        """
        cashbox_id = await self._resolve_cashbox(
            db_session,
            cashbox_id=str(data.cashbox_id) if data.cashbox_id is not None else None,
            method=data.method,
        )
        created_at = data.created_at if data.created_at is not None else utc_now()
        persist = _PaymentCreatePersist(
            record_id=data.record_id,
            amount=data.amount,
            cashbox_id=cashbox_id,
            created_at=created_at,
        )
        orm = await self._repository.create(db_session, persist, self._model)
        return self._response_schema.model_validate(orm)

    @transactional
    async def update(
        self, db_session: AsyncSession, id: str, data: PaymentUpdate
    ) -> PaymentResponse | None:
        """Full-update a payment (#850 cashbox contract).

        The schema allowed BOTH cashbox sources to be absent — an absent
        pair leaves the current cashbox unchanged. A present source is
        resolved (404/422 on a bad target); an explicit
        ``cashbox_id: null`` is refused with 422 ``CASHBOX_REQUIRED``
        when the payment HAS a cashbox (unassigning is not a write the
        contract offers) and is a no-op on a legacy one. Returns ``None``
        when the payment does not exist.
        """
        row = await db_session.get(Payment, id)
        if row is None:
            return None
        if data.method is not None:
            cashbox_id = await self._resolve_cashbox(
                db_session, cashbox_id=None, method=data.method
            )
        elif "cashbox_id" in data.model_fields_set and data.cashbox_id is None:
            if row.cashbox_id is not None:
                raise CashboxRequiredError()
            cashbox_id = None  # legacy payment — already unassigned, no-op
        elif data.cashbox_id is not None:
            cashbox_id = await self._resolve_cashbox(
                db_session, cashbox_id=str(data.cashbox_id), method=None
            )
        else:
            cashbox_id = row.cashbox_id  # both absent — keep the current cashbox
        persist = _PaymentPersist(
            record_id=data.record_id,
            amount=data.amount,
            cashbox_id=cashbox_id,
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
        """
        payload = self._patch_payload(data)
        row = await db_session.get(Payment, id)
        if row is None:
            return None
        method = payload.pop("method", None)
        if isinstance(method, PaymentMethod):  # coerced by the schema enum
            payload["cashbox_id"] = await self._resolve_cashbox(
                db_session, cashbox_id=None, method=method
            )
        elif "cashbox_id" in payload:
            if payload["cashbox_id"] is None:
                if row.cashbox_id is not None:
                    raise CashboxRequiredError()
                del payload["cashbox_id"]  # legacy — no-op
            else:
                payload["cashbox_id"] = await self._resolve_cashbox(
                    db_session, cashbox_id=str(payload["cashbox_id"]), method=None
                )
        orm = await self._repository.patch(db_session, self._model, id, payload)
        if orm is None:  # pragma: no cover — the row existed one probe above
            return None
        return self._response_schema.model_validate(orm)

    # ── GH #171 Task 2 — scenario building block (no transaction) ───────

    async def delete_by_record(self, db_session: AsyncSession, record_id: str) -> None:
        """Remove ALL payments of one record — WITHOUT committing.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4): the caller's
        scenario owns the transaction boundary and the commit. Value-typed
        input (``record_id``), the set-based DELETE itself lives in the
        owner repository (``PaymentRepository.delete_by_record_id`` — one
        statement, no per-row loop); no recalculation happens here. Marks
        the helper's OWN entity ("payments") so the scenario publishes one
        consistent event batch; outside an active transaction the mark is
        a no-op.
        """
        await self._repository.delete_by_record_id(db_session, record_id)
        mark_changed("payments")

    async def delete_by_record_ids(
        self, db_session: AsyncSession, record_ids: ModelList[str],
    ) -> None:
        """Remove ALL payments of the given records — WITHOUT committing.

        Non-transactional service method for the usecases layer (canon
        docs/domain-rules/service-layer.md rules 3-4, GH #325): the
        caller's scenario owns the transaction boundary and the commit.
        Value-typed input (``record_ids``), the set-based DELETE itself
        lives in the owner repository (``PaymentRepository.delete_by_record_ids``
        — ONE ``IN``-statement, no per-row loop); no recalculation
        happens here. An empty id set is a no-op (no query issued).
        Marks the helper's OWN entity ("payments") so the scenario
        publishes one consistent event batch; outside an active
        transaction the mark is a no-op.
        """
        if not record_ids:
            return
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
    stmt = (
        select(Payment.record_id, func.sum(Payment.amount))
        .where(Payment.record_id.in_(record_ids))
        .group_by(Payment.record_id)
    )
    result = await db_session.execute(stmt)
    return {row[0]: row[1] for row in result.all()}
