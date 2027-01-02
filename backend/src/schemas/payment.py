"""Pydantic schemas for the payments domain."""

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.domain.errors import PaymentMethodRequiredError
from src.models.enums import PaymentMethod
from src.schemas.pagination import PaginationParams


class PaymentBase(BaseModel):
    """Shared fields for payment creation and updates.

    #913: ``payment_method_id`` is the ONE income link (``UUID | None``
    — legacy payments keep ``None``; the account is reached THROUGH the
    method). ``method`` STAYS in the schemas as the API v1
    compatibility bridge — it is NEVER persisted (the DB column is
    gone); the service resolves it into the built-in payment method by
    ``legacy_code``. On the RESPONSE side the adapter runs the other
    way (see :class:`PaymentResponse`).
    """

    record_id: str
    amount: int = Field(gt=0)
    payment_method_id: UUID | None = None
    method: PaymentMethod | None = None


class PaymentCreate(PaymentBase):
    """Request schema for creating a new payment.

    ``created_at`` is optional: when provided, the payment uses the
    client-supplied timestamp; when omitted, the DB default (now) applies.

    #913 payment-method contract: EXACTLY ONE of ``payment_method_id`` /
    ``method`` — neither → 422 ``PAYMENT_METHOD_REQUIRED``; both → 422
    (validation error). A legacy body (no method at all) is NOT valid
    for POST — the seed's no-method payments exist as DB rows, not
    through the API.
    """

    created_at: datetime | None = None

    @model_validator(mode="after")
    def _exactly_one_method_source(self) -> "PaymentCreate":
        """Enforce «ровно одно из payment_method_id/method» (#913 spec
        «API и безопасность»). Explicit ``null`` counts as absent — a
        POST must CHOOSE a payment method, so a legacy-shaped body
        cannot slip through."""
        chosen = [v for v in (self.payment_method_id, self.method) if v is not None]
        if not chosen:
            raise PaymentMethodRequiredError()
        if len(chosen) > 1:
            raise ValueError(
                "payment_method_id and method are mutually exclusive — "
                "pass exactly one"
            )
        return self


class PaymentUpdate(PaymentBase):
    """Request schema for updating a payment (full replacement via PUT).

    #913: both ``payment_method_id`` and ``method`` MAY be absent — an
    absent pair leaves the payment method unchanged («отсутствие поля
    оставляет метод прежним»). Passing BOTH together is forbidden → 422
    (validation error). An explicit ``payment_method_id: null`` on a
    payment that HAS a method → 422 ``PAYMENT_METHOD_REQUIRED``
    (state-dependent — the service loads the row to tell; unassigning a
    method is not a write the contract offers).
    """

    @model_validator(mode="after")
    def _method_sources_mutually_exclusive(self) -> "PaymentUpdate":
        """Forbid changing the payment method two ways at once (#913)."""
        chosen = [v for v in (self.payment_method_id, self.method) if v is not None]
        if len(chosen) > 1:
            raise ValueError(
                "payment_method_id and method are mutually exclusive — "
                "pass at most one"
            )
        return self


class PaymentPatch(BaseModel):
    """Request schema for partial update (PATCH /api/v1/payments/{id}).

    All fields optional. None means 'don't change'.
    Setting ``amount: null`` is a no-op (stripped by the service via NOT_NULL_FIELDS).

    #913: same mutual-exclusion as :class:`PaymentUpdate` — ``method``
    resolves to the built-in method, an explicit ``payment_method_id:
    null`` is legal only on a legacy (no-method) payment where it is a
    no-op.
    """

    amount: int | None = Field(default=None, gt=0)
    payment_method_id: UUID | None = None
    method: PaymentMethod | None = None

    @model_validator(mode="after")
    def _method_sources_mutually_exclusive(self) -> "PaymentPatch":
        """Forbid changing the payment method two ways at once (#913)."""
        chosen = [v for v in (self.payment_method_id, self.method) if v is not None]
        if len(chosen) > 1:
            raise ValueError(
                "payment_method_id and method are mutually exclusive — "
                "pass at most one"
            )
        return self


class PaymentResponse(PaymentBase):
    """Response schema with all payment fields.

    #913 adapter: ``payment_method_id`` / ``payment_method_name`` /
    ``account_id`` / ``account_name`` ride from the assigned payment
    method and its ONE account (all nullable — a legacy payment without
    a method has none of them); ``method`` is the read-side bridge —
    the built-in method's ``legacy_code`` (cash/card/transfer), ``None``
    for a custom method or no method. The ORM properties of the same
    names feed ``from_attributes`` validation.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    payment_method_name: str | None = None
    account_id: str | None = None
    account_name: str | None = None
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
