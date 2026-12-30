"""Pydantic schemas for the cashboxes directory (GH #850 Task 2).

Vertical canon mirror of the specialties dictionary (schemas → service →
router): a paginated admin list (``name ASC, id ASC`` fixed order, the
archive-status filter riding the ``PaginationParams`` brick), the bare
``/active`` dropdown source (admin + master — id/name only, NO balances
and NO commission rules), the create/patch pair, and the ledger-history
read (``CashboxOperationView`` — Task 3, the ``PaginationParams`` brick
as-is, no extra filters).

The write-side contract (#850 spec «API и безопасность»): PATCH accepts
ONLY ``name``, ``commission_kind`` and the ONE rate field matching the
kind — everything else (status, balance) moves through its own routes/
operations. The rate-field exclusivity rules are SCHEMA-level (422 at
validation, no DB round-trip):

* an explicit ``null`` rate field is a validation error — no "blank the
  rate" intent exists (a rate is 0 or greater, never absent);
* both rate fields in one request → 422;
* a rate field that does not match the request's ``commission_kind``
  → 422 (the inactive field must stay absent);
* basis points live in 0..10000 (250 = 2.50%), the fixed amount is
  non-negative — out-of-range → 422.

``name`` normalization reuses the specialties ``NormalizedTitle``
validator (single source — trim + internal-whitespace collapse + NFC),
so the stored name matches what the active-name uniqueness index
(``lower(trim(name))``, the next dispatch's 409 rule) will key on.

The manual-operation request (#850 Task 3, the POST half of the
ledger) is a discriminated union on ``kind`` (422 on a missing/unknown
kind; ``extra="forbid"`` keeps the two shapes strict — a withdrawal
carrying an adjustment field is a validation error, not a silent
ignore):

* ``withdrawal`` — a POSITIVE ``amount_kopecks`` (the server writes the
  NEGATIVE ledger row) + a non-blank ``reason``;
* ``adjustment`` — ``expected_balance_kopecks`` (any integer: the
  balance may legitimately be negative after a payment cancellation)
  and a NON-negative ``target_balance_kopecks`` (a manual operation
  never lands below zero); the server posts the nonzero signed
  difference after re-reading the actual balance.

``reason`` is trim-normalized (edges only — internal whitespace is the
author's wording) and must survive the trim non-empty: a blank reason
is a validation error before any DB round-trip. ``operation_id`` is
the client-supplied UUID that becomes the ledger row's primary key —
the idempotency key of the whole operation («Сбои и восстановление»).
"""

from __future__ import annotations

from datetime import datetime  # noqa: TC003 — pydantic resolves field types at runtime
from typing import Annotated, Literal
from uuid import UUID  # noqa: TC003 — pydantic resolves field types at runtime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from src.models.enums import ArchiveStatus, CashboxCommissionKind
from src.schemas.pagination import PaginationParams
from src.schemas.specialty import NormalizedTitle  # noqa: TC001 — runtime pydantic model field

# Commission-rate ceiling (#850 spec «Данные и инварианты»): basis
# points are hundredths of a percent — 10000 = 100% of the payment,
# nothing above is a valid share. Declared once for both the create and
# the patch field constraints (the MAX_LIST_IDS single-source idiom).
MAX_BASIS_POINTS = 10000


class CashboxListParams(PaginationParams):
    """Query parameters for GET /api/v1/cashboxes (GH #371 §4.1).

    The brick carries ``page``/``per_page`` (``per_page`` > 100 → 422 via
    the shared ``MAX_LIST_IDS`` ceiling) and the ``?id=`` set filter;
    the entity's own filter is the archive status (ACTIVE default — the
    directory page opens on live cashboxes, ``archived``/``all`` widen
    it, spec «API и безопасность»). NO ``sort_by`` — the order is fixed
    by contract (``name ASC, id ASC``). Injected as
    ``Annotated[CashboxListParams, Query()]``.
    """

    status: ArchiveStatus = ArchiveStatus.ACTIVE


class CashboxCreate(BaseModel):
    """Request schema for POST /api/v1/cashboxes.

    ``commission_kind`` picks which rate column is meaningful: percent →
    ``commission_basis_points`` (defaults 0 = no commission — the three
    built-in cashboxes are seeded with exactly that); fixed →
    ``commission_fixed_kopecks`` REQUIRED (a fixed rule without an
    amount is an incomplete rule, not a zero one).
    """

    model_config = ConfigDict(extra="forbid")

    name: NormalizedTitle = Field(min_length=1, max_length=100)
    commission_kind: CashboxCommissionKind
    commission_basis_points: int = Field(default=0, ge=0, le=MAX_BASIS_POINTS)
    commission_fixed_kopecks: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _rate_matches_kind(self) -> CashboxCreate:
        """The kind/field pairing — the inactive rate field must be absent.

        Field-level checks cannot see sibling fields, so the pairing
        lives in a model validator (the run-at-construction caveats of
        query models do not apply here — a BODY model's ValueError maps
        to 422 by pydantic's normal request-validation path). An
        explicit ``null`` rate field fails the same way: either the type
        error on the non-optional ``commission_basis_points`` or the
        "requires an amount" branch below.
        """
        sent = self.model_fields_set
        if self.commission_kind is CashboxCommissionKind.FIXED:
            if self.commission_fixed_kopecks is None:
                raise ValueError(
                    "a fixed cashbox requires commission_fixed_kopecks"
                )
            if "commission_basis_points" in sent:
                raise ValueError(
                    "a fixed cashbox must not carry commission_basis_points"
                )
        else:
            if "commission_fixed_kopecks" in sent:
                raise ValueError(
                    "a percent cashbox must not carry commission_fixed_kopecks"
                )
        return self


class CashboxPatch(BaseModel):
    """Request schema for PATCH /api/v1/cashboxes/{id}.

    Every field is optional (absent = keep); an explicit ``null`` on a
    rate field is REJECTED (422) — the generic PATCH "null means don't
    change" idiom is narrowed here because a rate is never nullable (the
    ``NOT_NULL_FIELDS`` stripping stays as the service-level second
    line for ``name``/``commission_kind``).
    """

    model_config = ConfigDict(extra="forbid")

    name: NormalizedTitle | None = Field(default=None, min_length=1, max_length=100)
    commission_kind: CashboxCommissionKind | None = None
    commission_basis_points: int | None = Field(default=None, ge=0, le=MAX_BASIS_POINTS)
    commission_fixed_kopecks: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _rate_exclusivity(self) -> CashboxPatch:
        """One request may touch at most ONE rate field, matching the kind.

        Distinguishes sent-vs-absent via ``model_fields_set`` (a plain
        ``is None`` check cannot tell an explicit ``null`` from an
        omitted field). Status and balance have NO fields here at all —
        they move only through archive/restore and the ledger (#850
        spec: «статус и баланс меняются только своими операциями»).
        """
        sent = self.model_fields_set
        bp_sent = "commission_basis_points" in sent
        fx_sent = "commission_fixed_kopecks" in sent
        if bp_sent and self.commission_basis_points is None:
            raise ValueError("commission_basis_points must not be null")
        if fx_sent and self.commission_fixed_kopecks is None:
            raise ValueError("commission_fixed_kopecks must not be null")
        if bp_sent and fx_sent:
            raise ValueError("send only the one rate field matching commission_kind")
        if bp_sent and self.commission_kind is CashboxCommissionKind.FIXED:
            raise ValueError(
                "a fixed cashbox takes commission_fixed_kopecks, not basis points"
            )
        if fx_sent and self.commission_kind is CashboxCommissionKind.PERCENT:
            raise ValueError(
                "a percent cashbox takes commission_basis_points, not the fixed amount"
            )
        return self


class _ManualOperationBase(BaseModel):
    """Shared manual-operation fields (#850 Task 3): the client UUID key
    and the mandatory reason.

    ``operation_id`` is supplied by the client and becomes the ledger
    row's primary key — the idempotency key: a repeat with the same
    UUID + the same body returns the ORIGINAL operation, a divergent
    body/author → 409 ``CASHBOX_OPERATION_CONFLICT`` (spec «Сбои и
    восстановление»; a separate key table is deliberately not needed —
    the PK is the key). ``reason`` is edge-trimmed and must survive the
    trim (a blank/whitespace reason → 422 before any DB round-trip).
    """

    model_config = ConfigDict(extra="forbid")

    operation_id: UUID
    reason: str = Field(min_length=1)

    @field_validator("reason")
    @classmethod
    def _reason_not_blank(cls, value: str) -> str:
        """Edge-trim; reject a reason that is blank after the trim."""
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("reason must not be blank")
        return trimmed


class CashboxWithdrawalCreate(_ManualOperationBase):
    """``kind="withdrawal"`` — take money OUT of the cashbox.

    ``amount_kopecks`` is the POSITIVE amount to withdraw (``gt=0`` — a
    zero withdrawal is not a movement, fractional kopecks are not
    money); the server writes the NEGATIVE ledger row of that amount.
    """

    kind: Literal["withdrawal"]
    amount_kopecks: int = Field(gt=0)


class CashboxAdjustmentCreate(_ManualOperationBase):
    """``kind="adjustment"`` — reconcile the balance to a target.

    ``expected_balance_kopecks`` is the balance the form was opened
    with (any integer — the balance may legitimately be negative after
    a payment cancellation); the server re-reads the ACTUAL balance
    inside the transaction and demands equality (else 409
    ``CASHBOX_STALE``). ``target_balance_kopecks`` is non-negative
    (``ge=0`` — a manual operation never lands below zero); the server
    posts the nonzero signed difference (zero difference → 422
    ``CASHBOX_NO_CHANGE``).
    """

    kind: Literal["adjustment"]
    expected_balance_kopecks: int
    target_balance_kopecks: int = Field(ge=0)


# The discriminated union of POST /api/v1/cashboxes/{id}/operations —
# ``kind`` picks the shape; a missing/unknown kind fails discrimination
# with 422 (pydantic's discriminator error path, no DB round-trip).
CashboxOperationCreate = Annotated[
    CashboxWithdrawalCreate | CashboxAdjustmentCreate,
    Field(discriminator="kind"),
]


class CashboxView(BaseModel):
    """Response schema for a directory row (read shape, #850 spec «API и безопасность»).

    ``balance_kopecks`` / ``operations_count`` are the ledger aggregates
    (``SUM(amount_kopecks)`` and the row count — computed by the
    repository, not columns); they default to 0 so a fresh create /
    ``model_validate(orm)`` path stays valid, and every route that can
    return a cashbox WITH history re-fetches through the stats query.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    commission_kind: CashboxCommissionKind
    commission_basis_points: int
    commission_fixed_kopecks: int | None
    is_active: bool
    balance_kopecks: int = 0
    operations_count: int = 0
    created_at: datetime
    updated_at: datetime


class CashboxActiveItem(BaseModel):
    """``GET /active`` row — id/name ONLY.

    The deliberate narrowing of the spec: masters pick a cashbox on the
    payment form and must not see balances or commission rules («общий
    список для него закрыт», #850 spec «API и безопасность»).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str


class CashboxOperationPaymentLink(BaseModel):
    """The originating-payment link of a ledger row (#850 Task 3).

    Exposed ONLY while the payment still exists: the service builds it
    from the ``payment_source_id`` → payments LEFT JOIN and omits the
    object for a hard-deleted payment (the row itself always stays —
    «ссылка … показывается только пока платёж существует», spec «Данные
    и инварианты»). ``record_id`` is the admin-UI link target (the
    payment's record).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    record_id: str


class CashboxOperationView(BaseModel):
    """One row of ``GET /api/v1/cashboxes/{id}/operations`` (#850 Task 3).

    ``amount_kopecks`` is SIGNED (receipts positive; commission /
    reversal / withdrawal / negative adjustment rows negative);
    ``balance_after_kopecks`` is the server-computed running balance —
    ``SUM(amount_kopecks)`` over the full ledger in the chronological
    order ``posted_at ASC, id ASC`` (independent of the issued order
    ``posted_at DESC, id DESC`` the rows arrive in). Service and
    cashbox-name fields are POSTING-TIME snapshots (plain columns, no
    FK — renames/archives/deletes must not rewrite history); ``reason``
    belongs to manual rows (NULL elsewhere); ``actor_id`` NULL reads as
    «Система (миграция)» in the UI (the backfill's system author).
    ``payment`` is the originating-payment link (None when the payment
    was deleted, see :class:`CashboxOperationPaymentLink`).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    posted_at: datetime
    operation_type: str
    amount_kopecks: int
    balance_after_kopecks: int = 0
    service_id: str | None = None
    service_name: str | None = None
    cashbox_name: str | None = None
    reason: str | None = None
    actor_id: str | None = None
    sale_id: str | None = None
    payment: CashboxOperationPaymentLink | None = None
