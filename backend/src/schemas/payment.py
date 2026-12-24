"""Pydantic schemas for the payments domain."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.domain.errors import CashboxRequiredError
from src.models.enums import PaymentMethod
from src.schemas.pagination import PaginationParams


class PaymentBase(BaseModel):
    """Shared fields for payment creation and updates.

    #850: ``cashbox_id`` is the ONE income-source link (``UUID | None``
    — legacy payments keep ``None``). ``method`` STAYS in the schemas as
    the API v1 compatibility bridge — it is NEVER persisted (the DB
    column is gone); the service resolves it into the built-in cashbox
    by ``legacy_code``. On the RESPONSE side the adapter runs the other
    way (see :class:`PaymentResponse`).
    """

    record_id: str
    amount: int = Field(gt=0)
    cashbox_id: UUID | None = None
    method: PaymentMethod | None = None


class PaymentCreate(PaymentBase):
    """Request schema for creating a new payment.

    ``created_at`` is optional: when provided, the payment uses the
    client-supplied timestamp; when omitted, the DB default (now) applies.

    #850 cashbox contract: EXACTLY ONE of ``cashbox_id`` / ``method`` —
    neither → 422 ``CASHBOX_REQUIRED``; both → 422 (validation error).
    A legacy body (no cashbox at all) is NOT valid for POST — the seed's
    no-cashbox payments exist as DB rows, not through the API.
    """

    created_at: datetime | None = None

    @model_validator(mode="after")
    def _exactly_one_cashbox_source(self) -> "PaymentCreate":
        """Enforce «ровно одно из cashbox_id/method» (#850 spec «API и
        безопасность»). Explicit ``null`` counts as absent — a POST must
        CHOOSE a cashbox, so a legacy-shaped body cannot slip through."""
        chosen = [v for v in (self.cashbox_id, self.method) if v is not None]
        if not chosen:
            raise CashboxRequiredError()
        if len(chosen) > 1:
            raise ValueError(
                "cashbox_id and method are mutually exclusive — pass exactly one"
            )
        return self


class PaymentUpdate(PaymentBase):
    """Request schema for updating a payment (full replacement via PUT).

    #850: both ``cashbox_id`` and ``method`` MAY be absent — an absent
    pair leaves the cashbox unchanged («отсутствие поля оставляет кассу
    прежней»). Passing BOTH together is forbidden → 422 (validation
    error). An explicit ``cashbox_id: null`` on a payment that HAS a
    cashbox → 422 ``CASHBOX_REQUIRED`` (state-dependent — the service
    loads the row to tell; unassigning a cashbox is not a write the
    contract offers).
    """

    @model_validator(mode="after")
    def _cashbox_sources_mutually_exclusive(self) -> "PaymentUpdate":
        """Forbid changing the cashbox two ways at once (#850 spec)."""
        chosen = [v for v in (self.cashbox_id, self.method) if v is not None]
        if len(chosen) > 1:
            raise ValueError(
                "cashbox_id and method are mutually exclusive — pass at most one"
            )
        return self


class PaymentPatch(BaseModel):
    """Request schema for partial update (PATCH /api/v1/payments/{id}).

    All fields optional. None means 'don't change'.
    Setting ``amount: null`` is a no-op (stripped by the service via NOT_NULL_FIELDS).

    #850: same mutual-exclusion as :class:`PaymentUpdate` — ``method``
    resolves to the built-in cashbox, an explicit ``cashbox_id: null``
    is legal only on a legacy (no-cashbox) payment where it is a no-op.
    """

    amount: int | None = Field(default=None, gt=0)
    cashbox_id: UUID | None = None
    method: PaymentMethod | None = None

    @model_validator(mode="after")
    def _cashbox_sources_mutually_exclusive(self) -> "PaymentPatch":
        """Forbid changing the cashbox two ways at once (#850 spec)."""
        chosen = [v for v in (self.cashbox_id, self.method) if v is not None]
        if len(chosen) > 1:
            raise ValueError(
                "cashbox_id and method are mutually exclusive — pass at most one"
            )
        return self


class PaymentResponse(PaymentBase):
    """Response schema with all payment fields.

    #850 adapter: ``cashbox_id`` / ``cashbox_name`` ride from the
    assigned cashbox (both nullable — a legacy payment has neither);
    ``method`` is the read-side bridge — the built-in cashbox's
    ``legacy_code`` (cash/card/transfer), ``None`` for a custom cashbox
    or no cashbox. The ORM properties of the same names feed
    ``from_attributes`` validation.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    cashbox_name: str | None = None
    created_at: datetime
    updated_at: datetime


class PaymentListParams(PaginationParams):
    """Query parameters for GET /api/v1/payments (GH #371 §4.1).

    Composed of the ``PaginationParams`` brick (``page``/``per_page`` and
    the ``id`` set filter, #232 — ``?id=`` starts working on payments).
    The router's former scalar query sibling rides along 1:1:
    ``record_id`` (``str`` — the pre-conversion annotation, no UUID
    tightening: spec §4.1 keeps the annotations, scenario 8 wire
    parity). The master scope is NOT a query field — it stays a
    Depends sibling (``get_scope``; domain rule 8, #371). Injected as
    ``Annotated[PaymentListParams, Query()]`` — scalar query siblings
    are banned (fastapi PR #12481).
    """

    record_id: str | None = None


class PaymentTotalsParams(BaseModel):
    """Query parameters for GET /api/v1/payments/totals (GH #371 §4.2).

    The repeatable ``record_ids`` keys (plain strings — same as the scalar
    signature before the uniform conversion), capped at 200 (too_long →
    422). Injected as ``Annotated[PaymentTotalsParams, Query()]`` — no
    scalar query siblings (fastapi PR #12481; domain rule 8, #371).
    """

    record_ids: list[str] = Field(default_factory=list, max_length=200)


class PaymentTotalsResponse(BaseModel):
    """Response schema for the batch aggregate totals endpoint."""

    totals: dict[str, int]
