"""Business logic for the accounts directory (#913 — the renamed #850
cashbox).

:class:`ArchiveService` CRUD (the account is a soft-delete row:
archive/restore pair + the archive-status list filter are inherited —
idempotent no-op re-archive/re-restore, explicit journal marks, spec
«API и безопасность» follows the services dictionary pattern) plus the
directory's own reads and the ONE directory business rule:

* name uniqueness among ACTIVE accounts, case- and edge-space-
  insensitive (the partial unique index ``ux_accounts_active_lower_name``
  keys on ``lower(trim(name))`` WHERE is_active = 1 — an archived row
  never blocks create/restore, its name is free).

The #850 rate lock is GONE (#913): the commission rule moved to the
payment method (its immutable periods live in the payment-methods
vertical), so PATCH accepts only ``name`` and the 409 #850 rate-lock
path disappeared with it (its error code and exception class are
deleted from the catalogue).

The rule follows the specialty 409 mechanics: the SELECT precheck is
ONLY the UX-fast path, the authoritative defense is the
``IntegrityError`` catch around the repository flush — TOCTOU-proof.
The 409 → response mapping needs NO router code: the global
``AccountDomainError`` handler (``src/main.py``) already converts each
subclass to its contract ``status_code`` + ``ErrorDetail`` envelope
(the #913 dispatch renamed the CLASSES and codes to the ``ACCOUNT_*``
family — the raise sites stay mechanical).

Audit (#850 spec «API и безопасность», carried over): create/update
journal rows are AUTO-COLLECTED by the repository (``_stage_auto`` —
``changes`` carries the name pair via the ``accounts`` signature in
``ENTITY_SIGNATURES``); archive/restore keep the inherited explicit
marks (action-only, changes=None — the §4.6 snapshot-free idiom); log
and mutation share the ``@transactional`` commit. Manual-operation
rows are EXPLICIT marks under the ledger's own entity
``account_operations`` (the renamed table — the same «the entity is
the transaction target's table» rule).

The factory is a zero-arg ``get_account_service()`` — the
``src/events/entities.py`` import-walk picks it up and maps
``Account → "accounts"`` (the audit/SSE entity name) automatically.
"""

from __future__ import annotations

from functools import lru_cache
from typing import TYPE_CHECKING, Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from src.domain.errors import (
    AccountBalanceNegativeError,
    AccountNameTakenError,
    AccountNoChangeError,
    AccountNotFoundError,
    AccountOperationConflictError,
    AccountStaleError,
)
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.models.enums import AccountOperationSlot, ArchiveStatus
from src.repositories.account import AccountRepository, get_account_repository
from src.schemas.account import (
    AccountAdjustmentCreate,
    AccountCreate,
    AccountOperationPaymentLink,
    AccountOperationView,
    AccountPatch,
    AccountView,
    AccountWithdrawalCreate,
)
from src.schemas.common import PaginatedResponse
from src.services.decorators import transactional
from src.services.generic import ArchiveService
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Sequence
    from uuid import UUID

    from pydantic import BaseModel
    from sqlalchemy.engine import Row
    from sqlalchemy.ext.asyncio import AsyncSession


class AccountService(ArchiveService[AccountCreate, AccountPatch, AccountView]):
    """Directory CRUD + ledger-aggregate reads + the active-name rule
    (#913): the #850 pair minus the rate lock (the commission rule
    moved to the payment method)."""

    # NOT NULL columns the generic patch must never blank: an explicit
    # ``null`` name means "don't change".
    NOT_NULL_FIELDS = {"name"}  # noqa: RUF012

    # Narrowed contracts (annotation-only; the SpecialtyService idiom):
    # the factory below always injects ``Account`` + the account
    # repository — the typed column access in the stats reads and the
    # rule precheck needs it.
    _model: type[Account]
    _repository: AccountRepository

    # ─── Name uniqueness among ACTIVE accounts (#913 spec «Данные и
    # инварианты», the #850 rule carried over) ────────────────────────

    async def _ensure_name_free(
        self,
        db_session: AsyncSession,
        name: str,
        exclude_id: str | None = None,
    ) -> None:
        """UX-fast SELECT precheck — NOT the only defense (the specialty
        409 mechanics).

        Both sides key on the SAME expression the partial unique index
        ``ux_accounts_active_lower_name`` keys on — ``lower(trim(name))``
        — so Cyrillic case-variants and edge-space variants collide
        identically. ONLY active rows count (the index's ``is_active = 1``
        WHERE clause): an archived account never blocks a create or a
        restore with its name. ``exclude_id`` skips the renamed row
        itself — a rename to its own case-variant must succeed (and a
        restoring row is archived anyway, never counted). Raises
        :class:`AccountNameTakenError` on a collision; a racing writer
        past this probe is still stopped by the index (the
        ``IntegrityError`` catch in the writers below).
        """
        stmt = (
            select(func.count())
            .select_from(Account)
            .where(
                func.lower(func.trim(Account.name)) == name.strip().lower(),
                Account.is_active.is_(True),
            )
        )
        if exclude_id is not None:
            stmt = stmt.where(Account.id != exclude_id)
        taken = (await db_session.execute(stmt)).scalar_one()
        if taken:
            raise AccountNameTakenError(name)

    # ─── Writers: rule + TOCTOU fallback around the flush ─────────────

    @transactional
    async def create(self, db_session: AsyncSession, data: AccountCreate) -> AccountView:
        """Create an account; an active-name collision → 409.

        The repository ``flush()`` surfaces the partial index's
        ``IntegrityError`` INSIDE this method (before the decorator's
        commit): caught, rolled back, and re-raised as the domain
        error — never a 500 and never the generic 422
        ``INTEGRITY_VIOLATION`` handler. The auto-collected ``create``
        journal row (name snapshot in ``changes``) rides the same
        transaction via the repository.
        """
        await self._ensure_name_free(db_session, data.name)
        try:
            orm = await self._repository.create(db_session, data, self._model)
        except IntegrityError as exc:
            await db_session.rollback()
            raise AccountNameTakenError(data.name) from exc
        return self._response_schema.model_validate(orm)

    @transactional
    async def patch(
        self, db_session: AsyncSession, id: str, data: BaseModel
    ) -> AccountView | None:
        """Patch the name (the ONLY writable field, #913).

        Accepts the supertype's ``BaseModel`` (LSP: the generic patch
        signature must stay substitutable); the router always passes an
        ``AccountPatch``. Order: the row is loaded first (a missing id →
        ``None`` → the router's 404), then the name precheck. Returns
        ``None`` when the row is missing.
        """
        payload = self._patch_payload(data)
        row = await self._repository.get(db_session, self._model, id)
        if row is None:
            return None
        if "name" in payload:
            await self._ensure_name_free(db_session, payload["name"], exclude_id=id)
        try:
            orm = await self._repository.patch(db_session, self._model, id, payload)
        except IntegrityError as exc:
            await db_session.rollback()
            raise AccountNameTakenError(str(payload.get("name", ""))) from exc
        if orm is None:
            return None
        return self._response_schema.model_validate(orm)

    @transactional
    async def restore(self, db_session: AsyncSession, id: str) -> bool:
        """Restore an archived account — unless an ACTIVE account now
        holds its name (409, state unchanged).

        The inherited body + the restore-time name conflict: the
        precheck counts active rows only (the restoring row itself is
        archived, never counted), so a free name restores; a taken name
        raises BEFORE the flip and BEFORE the journal mark. The
        ``IntegrityError`` catch stays as the TOCTOU line (a racing
        creator between the probe and the flush). The explicit
        ``restore`` mark (§4.6 snapshot-free) and the no-op guard are
        the inherited ArchiveService semantics, kept verbatim.
        """
        row = await self._repository.get(db_session, self._model, id)
        if row is None or row.is_active:
            return row is not None
        # Capture the name BEFORE any write: a TOCTOU loss rolls the
        # transaction back, which EXPIRES the ORM row's attributes — a
        # ``row.name`` read inside the except branch would trigger an
        # async lazy refresh (greenlet) instead of building the 409.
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
            raise AccountNameTakenError(name) from exc

    @staticmethod
    def _row_to_view(row: Row[tuple[Account, int, int]]) -> AccountView:
        """Map an ``(Account, balance, operations_count)`` row to the view.

        The ORM part validates through ``from_attributes`` (aggregate
        fields keep their schema defaults), then the aggregates overwrite
        the defaults via ``model_copy`` — the values are trusted ints
        straight from SQL, no second validation pass.
        """
        orm, balance, operations_count = row
        view = AccountView.model_validate(orm)
        return view.model_copy(
            update={"balance_kopecks": balance, "operations_count": operations_count}
        )

    async def list_with_stats(
        self,
        db_session: AsyncSession,
        *,
        page: int = 1,
        per_page: int = 20,
        status: ArchiveStatus = ArchiveStatus.ACTIVE,
        ids: Sequence[UUID] | None = None,
    ) -> PaginatedResponse[AccountView]:
        """Paginated admin page with balance + operations count per row.

        Fixed contract order ``name ASC, id ASC`` (no ``sort_by``); the
        status filter and the ``?id=`` narrowing ride the repository's
        stats statement — ``total`` counts the filtered account rows,
        never the exploded join (the grouped subquery is one row per
        account by construction).
        """
        rows, total = await self._repository.list_with_stats(
            db_session,
            status=status,
            ids=ids,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [self._row_to_view(row) for row in rows]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    async def get_with_stats(self, db_session: AsyncSession, id: str) -> AccountView | None:
        """One directory row with real aggregates — the refetch source.

        Every write route that returns an account WITH possible history
        (patch / archive / restore) re-fetches through here instead of
        the generic ``get`` — the view's aggregate defaults (0) would
        silently blank a real balance in the response body.
        """
        row = await self._repository.get_with_stats(db_session, id)
        if row is None:
            return None
        return self._row_to_view(row)

    # ─── The operations ledger history (#850 Task 3 → #913) ───────────

    @staticmethod
    def _operation_row_to_view(
        row: Row[tuple[AccountOperation, int, str | None, str | None, str | None]],
    ) -> AccountOperationView:
        """Map an ``(AccountOperation, balance, payment_id, record_id)`` row.

        The ORM part validates through ``from_attributes`` (the balance
        field keeps its schema default), then the server-computed
        balance overwrites it via ``model_copy`` — the value is a
        trusted int straight from SQL, no second validation pass (the
        ``_row_to_view`` idiom). The method/commission snapshots
        (``payment_method_id`` / ``payment_method_name`` /
        ``commission_rate``) are plain ledger columns — they ride the
        ORM validation as-is, NULL where not applicable (#913). The
        payment link is built ONLY when the originating payment still
        EXISTS (the LEFT JOIN columns are NULL after its hard delete) —
        the row itself always survives.
        """
        operation, balance, payment_id, record_id, sale_id = row
        update: dict[str, Any] = {"balance_after_kopecks": balance}
        if payment_id is not None and record_id is not None:
            update["payment"] = AccountOperationPaymentLink(id=payment_id, record_id=record_id)
        if sale_id is not None:
            update["sale_id"] = sale_id
        return AccountOperationView.model_validate(operation).model_copy(update=update)

    async def list_operations(
        self,
        db_session: AsyncSession,
        account_id: str,
        *,
        page: int = 1,
        per_page: int = 20,
        ids: Sequence[UUID] | None = None,
    ) -> PaginatedResponse[AccountOperationView] | None:
        """Paginated ledger history of ONE account (admin, #913).

        Issued order ``posted_at DESC, id DESC`` (newest first — the UI
        keeps the API order); the running balance is computed by the
        repository over the FULL chronological set (``posted_at ASC,
        id ASC``), so any page boundary stays exact. Works for archived
        accounts too — the history outlives the directory status
        (spec: «Архивирование … сохраняет историю»). Returns ``None``
        when the account id is unknown → the router's 404
        ``ACCOUNT_NOT_FOUND``.
        """
        account = await self._repository.get(db_session, self._model, account_id)
        if account is None:
            return None
        rows, total = await self._repository.list_operations(
            db_session,
            account_id,
            ids=ids,
            limit=per_page,
            offset=(page - 1) * per_page,
        )
        items = [self._operation_row_to_view(row) for row in rows]
        return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)

    # ─── Manual operations — the POST half of the ledger (#850 → #913) ─

    @staticmethod
    def _replay_matches(
        row: AccountOperation,
        data: AccountWithdrawalCreate | AccountAdjustmentCreate,
        actor_id: str | None,
    ) -> bool:
        """Same ``operation_id`` + same body + same author? (idempotency probe)

        The stored row IS the canonical state of the original posting:
        kind, trimmed reason and author must equal the request, and the
        signed amount must equal what THIS request would have posted —
        for a withdrawal the negated request amount, for an adjustment
        the ``target - expected`` difference (the original posting wrote
        exactly that difference, because a posting requires
        ``expected == actual`` at its moment). Any divergence → 409
        ``ACCOUNT_OPERATION_CONFLICT`` (spec «Сбои и восстановление»).
        """
        if row.operation_type != data.kind or row.reason != data.reason:
            return False
        if row.actor_id != actor_id:
            return False
        if isinstance(data, AccountWithdrawalCreate):
            return row.amount_kopecks == -data.amount_kopecks
        return row.amount_kopecks == (
            data.target_balance_kopecks - data.expected_balance_kopecks
        )

    @transactional
    async def create_operation(
        self,
        db_session: AsyncSession,
        account_id: str,
        data: AccountWithdrawalCreate | AccountAdjustmentCreate,
    ) -> tuple[AccountOperationView, bool]:
        """Post ONE manual ledger row — withdrawal or adjustment (#913).

        Gates, in order (every rejection leaves the state unchanged —
        the domain errors roll the whole ``@transactional`` Unit of
        Work back):

        1. the account must exist (unknown id → 404
           ``ACCOUNT_NOT_FOUND``); an ARCHIVED account is fine —
           closing out its balance is exactly what the manual
           operations are for;
        2. idempotency FIRST (spec «Сбои и восстановление»): a repeat
           with the same client ``operation_id`` returns the ORIGINAL
           row (``created=False`` → the router answers 200) even when
           the balance gates below would now reject a second posting —
           the money already moved once. Same UUID with another
           payload or another author → 409
           ``ACCOUNT_OPERATION_CONFLICT``;
        3. the ACTUAL balance is re-read INSIDE the transaction: a
           withdrawal must land at ≥ 0 (so at an already-negative
           balance every withdrawal fails — 422
           ``ACCOUNT_BALANCE_NEGATIVE``; a payment cancellation going
           negative is Task 4's legitimate flow, untouched here); an
           adjustment demands ``expected == actual`` (409
           ``ACCOUNT_STALE``) and a nonzero difference (422
           ``ACCOUNT_NO_CHANGE``). The row's unique PK is the backstop
           of the probe — a racing duplicate dies on the flush;
        4. the row is written manual-style: ``slot='manual'``,
           ``posting_revision``/``payment_source_id`` NULL, the account
           NAME snapshot, ``actor_id`` = the current admin (the audit
           actor staged by the session guard — never request data),
           ``payment_at = posted_at`` = naive UTC now;
        5. the journal mark (``entity=account_operations``,
           ``changes`` carries amount/type/reason) rides the SAME
           transaction — log and operation commit together or not at
           all (spec «API и безопасность»).

        Returns ``(view, created)``: the row WITH its server-computed
        running balance (fetched back through the history window — the
        same balance the ledger GET would report) and whether THIS call
        posted it.
        """
        # LAZY import — the audit module is off-limits at services top
        # level (cycle hazard, see src/events/entities.py WARNING).
        from src.events.audit import current_actor, mark_audit

        account = await self._repository.get(db_session, self._model, account_id)
        if account is None:
            raise AccountNotFoundError(account_id)

        operation_id = str(data.operation_id)
        actor = current_actor()
        actor_id = actor.user_id if actor else None

        existing = await self._repository.get_operation(
            db_session, account_id, operation_id
        )
        if existing is not None:
            if self._replay_matches(existing[0], data, actor_id):
                return self._operation_row_to_view(existing), False
            raise AccountOperationConflictError(operation_id)

        balance = await self._repository.balance(db_session, account_id)
        if isinstance(data, AccountWithdrawalCreate):
            amount = -data.amount_kopecks
            if balance - data.amount_kopecks < 0:
                raise AccountBalanceNegativeError(account_id, balance)
        else:
            if data.expected_balance_kopecks != balance:
                raise AccountStaleError(account_id, data.expected_balance_kopecks)
            amount = data.target_balance_kopecks - balance
            if amount == 0:
                raise AccountNoChangeError(data.target_balance_kopecks)

        now = utc_now()
        operation = AccountOperation(
            id=operation_id,
            account_id=account_id,
            amount_kopecks=amount,
            operation_type=data.kind,
            slot=AccountOperationSlot.MANUAL.value,
            payment_source_id=None,
            posting_revision=None,
            account_name=account.name,
            reason=data.reason,
            actor_id=actor_id,
            payment_at=now,
            posted_at=now,
        )
        db_session.add(operation)
        # Flush INSIDE the method: the unique PK is the authoritative
        # backstop of the idempotency probe, and the balance re-fetch
        # below must see the row (same transaction).
        await db_session.flush()
        mark_audit(
            entity="account_operations",
            action="create",
            entity_id=operation.id,
            changes={
                "operation_type": [None, data.kind],
                "amount_kopecks": [None, amount],
                "reason": [None, data.reason],
            },
        )
        row = await self._repository.get_operation(db_session, account_id, operation_id)
        if row is None:
            raise RuntimeError(  # pragma: no cover — flushed one line above
                f"Operation {operation_id!r} vanished after its flush"
            )
        return self._operation_row_to_view(row), True


@lru_cache
def get_account_service() -> AccountService:
    return AccountService(get_account_repository(), Account, AccountView)
