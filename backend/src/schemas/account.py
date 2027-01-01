"""Pydantic schemas for the accounts directory (#913 — the renamed #850
cashbox).

Vertical canon mirror of the specialties dictionary (schemas → service →
router): a paginated admin list (``name ASC, id ASC`` fixed order, the
archive-status filter riding the ``PaginationParams`` brick), the
create/patch pair, and the ledger-history read (``AccountOperationView``
— the ``PaginationParams`` brick as-is, no extra filters). The bare
``/active`` dropdown source is GONE (#913): payment-method selection
moved to the payment-methods vertical, an account carries no choice
list of its own.

The write-side contract (#913 spec «API и безопасность»): PATCH accepts
ONLY ``name`` — the commission rule MOVED to the payment method (its
periods live in the payment-methods vertical), and the rate-field
exclusivity 422s plus the 409 #850 rate-lock path left with it.
``extra="forbid"`` keeps the shape strict: any other field (a stale
``commission_*`` payload, status, balance) is a schema-level 422 before
any DB round-trip.

``name`` normalization reuses the specialties ``NormalizedTitle``
validator (single source — trim + internal-whitespace collapse + NFC),
so the stored name matches what the active-name uniqueness index
(``ux_accounts_active_lower_name`` — ``lower(trim(name))`` WHERE
is_active = 1) and the service-level 409 rule key on.

The manual-operation request (#850 Task 3 carried over verbatim, the
POST half of the ledger) is a discriminated union on ``kind`` (422 on a
missing/unknown kind; ``extra="forbid"`` keeps the two shapes strict —
a withdrawal carrying an adjustment field is a validation error, not a
silent ignore):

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

from datetime import datetime  # noqa: TC003
from typing import Annotated, Literal
from uuid import UUID  # noqa: TC003

from pydantic import BaseModel, ConfigDict, Field, field_validator

from src.models.enums import ArchiveStatus
from src.schemas.pagination import PaginationParams
from src.schemas.specialty import NormalizedTitle  # noqa: TC001


class AccountListParams(PaginationParams):
    """Query parameters for GET /api/v1/accounts (GH #371 §4.1).

    The brick carries ``page``/``per_page`` (``per_page`` > 100 → 422 via
    the shared ``MAX_LIST_IDS`` ceiling) and the ``?id=`` set filter;
    the entity's own filter is the archive status (ACTIVE default — the
    directory page opens on live accounts, ``archived``/``all`` widen
    it, spec «API и безопасность»). NO ``sort_by`` — the order is fixed
    by contract (``name ASC, id ASC``). Injected as
    ``Annotated[AccountListParams, Query()]``.
    """

    status: ArchiveStatus = ArchiveStatus.ACTIVE


class AccountCreate(BaseModel):
    """Request schema for POST /api/v1/accounts.

    An account carries a NAME and nothing else business-wise: the
    commission rule lives on the payment method now (#913), the balance
    and the status move through their own routes/operations.
    """

    model_config = ConfigDict(extra="forbid")

    name: NormalizedTitle = Field(min_length=1, max_length=100)


class AccountPatch(BaseModel):
    """Request schema for PATCH /api/v1/accounts/{id}.

    ONLY ``name`` (absent = keep; an explicit ``null`` means "don't
    change" — the generic NOT NULL stripping idiom). The commission
    fields are GONE (#913): a payload carrying one hits
    ``extra="forbid"`` → 422 before any DB round-trip. Status and
    balance have NO fields here at all — they move only through
    archive/restore and the ledger (#850 spec, carried over: «статус и
    баланс меняются только своими операциями»).
    """

    model_config = ConfigDict(extra="forbid")

    name: NormalizedTitle | None = Field(default=None, min_length=1, max_length=100)


class _ManualOperationBase(BaseModel):
    """Shared manual-operation fields (#850 Task 3): the client UUID key
    and the mandatory reason.

    ``operation_id`` is supplied by the client and becomes the ledger
    row's primary key — the idempotency key: a repeat with the same
    UUID + the same body returns the ORIGINAL operation, a divergent
    body/author → 409 ``ACCOUNT_OPERATION_CONFLICT`` (spec «Сбои и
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


class AccountWithdrawalCreate(_ManualOperationBase):
    """``kind="withdrawal"`` — take money OUT of the account.

    ``amount_kopecks`` is the POSITIVE amount to withdraw (``gt=0`` — a
    zero withdrawal is not a movement, fractional kopecks are not
    money); the server writes the NEGATIVE ledger row of that amount.
    """

    kind: Literal["withdrawal"]
    amount_kopecks: int = Field(gt=0)


class AccountAdjustmentCreate(_ManualOperationBase):
    """``kind="adjustment"`` — reconcile the balance to a target.

    ``expected_balance_kopecks`` is the balance the form was opened
    with (any integer — the balance may legitimately be negative after
    a payment cancellation); the server re-reads the ACTUAL balance
    inside the transaction and demands equality (else 409
    ``ACCOUNT_STALE``). ``target_balance_kopecks`` is non-negative
    (``ge=0`` — a manual operation never lands below zero); the server
    posts the nonzero signed difference (zero difference → 422
    ``ACCOUNT_NO_CHANGE``).
    """

    kind: Literal["adjustment"]
    expected_balance_kopecks: int
    target_balance_kopecks: int = Field(ge=0)


# The discriminated union of POST /api/v1/accounts/{id}/operations —
# ``kind`` picks the shape; a missing/unknown kind fails discrimination
# with 422 (pydantic's discriminator error path, no DB round-trip).
AccountOperationCreate = Annotated[
    AccountWithdrawalCreate | AccountAdjustmentCreate,
    Field(discriminator="kind"),
]


class AccountView(BaseModel):
    """Response schema for a directory row (read shape, #913 spec «API и
    безопасность»).

    ``balance_kopecks`` / ``operations_count`` are the ledger aggregates
    (``SUM(amount_kopecks)`` and the row count — computed by the
    repository, not columns); they default to 0 so a fresh create /
    ``model_validate(orm)`` path stays valid, and every route that can
    return an account WITH history re-fetches through the stats query.
    The commission fields are GONE (#913) — the rule moved to the
    payment method.
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    is_active: bool
    balance_kopecks: int = 0
    operations_count: int = 0
    created_at: datetime
    updated_at: datetime


class AccountOperationPaymentLink(BaseModel):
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


class AccountOperationView(BaseModel):
    """One row of ``GET /api/v1/accounts/{id}/operations`` (#913).

    ``amount_kopecks`` is SIGNED (receipts positive; commission /
    reversal / withdrawal / negative adjustment rows negative);
    ``balance_after_kopecks`` is the server-computed running balance —
    ``SUM(amount_kopecks)`` over the full ledger in the chronological
    order ``posted_at ASC, id ASC`` (independent of the issued order
    ``posted_at DESC, id DESC`` the rows arrive in). Service and
    account-name fields are POSTING-TIME snapshots (plain columns, no
    FK — renames/archives/deletes must not rewrite history); ``reason``
    belongs to manual rows (NULL elsewhere); ``actor_id`` NULL reads as
    «Система (миграция)» in the UI (the backfill's system author).
    ``payment`` is the originating-payment link (None when the payment
    was deleted, see :class:`AccountOperationPaymentLink`).

    NEW in #913 — the method/commission snapshots (plain ledger
    columns, NULL where not applicable): ``payment_method_id`` /
    ``payment_method_name`` name the payment method behind the
    movement, ``commission_rate`` is the textual rate snapshot
    («2,50 %» percent / «30,00 ₽» fixed) of the row's ``amount_kopecks``
    commission — NULL everywhere except ``commission`` rows (manual
    rows and receipt rows carry none).
    """

    model_config = ConfigDict(from_attributes=True)

    id: str
    posted_at: datetime
    operation_type: str
    amount_kopecks: int
    balance_after_kopecks: int = 0
    service_id: str | None = None
    service_name: str | None = None
    account_name: str | None = None
    payment_method_id: str | None = None
    payment_method_name: str | None = None
    commission_rate: str | None = None
    reason: str | None = None
    actor_id: str | None = None
    sale_id: str | None = None
    payment: AccountOperationPaymentLink | None = None
