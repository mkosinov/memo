"""Account posting engine (#913 Task 4; the #850 cashbox posting
engine renamed per spec «Переименование в коде» and re-targeted onto
payment methods) — PURE builders, no I/O.

Every payment mutation posts to the immutable ledger
(:class:`~src.models.account_operation.AccountOperation`) as a set of
rows; this module COMPUTES those rows — commission, receipt,
reversal pairs, revisions — and never touches the database or HTTP:
no routers, no sessions, no persistence. The caller (the payment
service, Task 4 dispatch 2) resolves the payment's method and its ONE
account, loads the method's commission periods ascending, persists
``PostingPlan.rows`` inside its own ``@transactional``.

Integer arithmetic ONLY: rubles, kopecks, basis points — no floats
anywhere (spec «Данные и инварианты»). Rows are returned as plain
dicts keyed exactly by the ``AccountOperation`` settable columns, so a
caller constructs ``AccountOperation(**row)``.

Commission rules (spec «Данные и инварианты», «Комиссия с даты»):

- THE rate for a payment = the method's commission period with the
  greatest ``effective_from`` not later than the payment's business
  date. The selection is THE shared primitive
  (:meth:`~src.services.payment_method.PaymentMethodService.
  period_for_payment_date` over
  :meth:`~src.services.payment_method.PaymentMethodService.
  payment_business_date` of ``payment_at``) — the same mapping the
  period-lock checks apply, so posting and locking can never disagree
  about which period a payment belongs to. A payment posted today for
  a backdated business date keeps that date's rate on EVERY revision.
- percent — a single ROUND_HALF_UP rounding to a kopeck:
  ``(amount_rub * 100 * basis_points + 5000) // 10000``
  (``basis_points=250`` = 2.50%, a 0.5 kopeck remainder rounds UP);
- fixed — the selected period's ``commission_fixed_kopecks`` must not
  exceed the payment amount, re-checked fresh on EVERY revision; a
  smaller amount yields :class:`PostingRefusal` (the service maps it
  to the contract error) with NO rows and NO state changes;
- zero commission — the #850 zero-rate case mirrored: 0 basis points,
  a fixed 0, or NO period with ``effective_from <=`` the payment date
  (the payment predates every period of the method) all produce NO
  commission row — the receipt row alone. No commission row means no
  ``commission_rate`` snapshot anywhere: the zero commission is
  expressed by the row's ABSENCE, never by a zero-amount row.

Every posting row carries: ``payment_source_id`` (the payment's id, no
FK), ``posting_revision`` (max revision among the payment's existing
rows + 1; the first posting is 1), ``account_id`` = the method's
account (where the money lives) with the ``account_name``,
``payment_method_id``/``payment_method_name`` and service snapshots at
posting time, ``payment_at`` (business payment date), ``posted_at``
(UTC now at posting time) and ``actor_id`` (who posted). The
``commission_rate`` textual snapshot (``format_commission_rate``:
percent «2,50 %», fixed «30,00 ₽» — byte-identical to the migration's
backfill format) rides ONLY the commission row; every other row keeps
it NULL. Reversal rows are EXACT negations of the original rows being
reversed (same snapshots, negated amount, rate snapshot NULLed per the
column contract), stamped with the NEW revision — the unique index
``uq_account_operations_posting`` separates a revision's fresh
receipt/commission from its reversals by the slot.
"""  # noqa: RUF002 -- the spec-quoted Russian rule names are domain wording

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal

from src.models.enums import (
    AccountOperationSlot,
    AccountOperationType,
    CommissionKind,
)
from src.services.payment_method import PaymentMethodService
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Sequence
    from datetime import datetime

    from src.models.payment_method_commission import PaymentMethodCommission

RefusalReason = Literal["fixed_commission_exceeds_amount"]

# Slot -> its reversal counterpart; a posting revision holds a fresh
# receipt/commission AND the reversals of the previous revision, so the
# posting uniqueness (payment_source_id, posting_revision, slot) never
# collides within one revision.
_REVERSAL_SLOTS: dict[str, str] = {
    AccountOperationSlot.RECEIPT.value: AccountOperationSlot.REVERSAL_RECEIPT.value,
    AccountOperationSlot.COMMISSION.value: AccountOperationSlot.REVERSAL_COMMISSION.value,
}


@dataclass(frozen=True)
class PostingPlan:
    """A computed posting: the rows to persist plus the money totals.

    ``commission_kopecks`` is the magnitude (>= 0); the commission ROW
    stores its negation. ``net_receipt_kopecks`` is what the account
    keeps: ``receipt_kopecks - commission_kopecks``.
    """

    rows: list[dict[str, Any]]
    posting_revision: int
    receipt_kopecks: int
    commission_kopecks: int

    @property
    def net_receipt_kopecks(self) -> int:
        """Amount minus commission, in kopecks (tests/UI helper)."""
        return self.receipt_kopecks - self.commission_kopecks


@dataclass(frozen=True)
class PostingRefusal:
    """A typed refusal to post — NO rows built, NO state changes.

    ``fixed_commission_exceeds_amount``: the SELECTED period's fixed
    commission is larger than the payment being posted. Re-checked on
    EVERY revision, so an amount edit cannot smuggle a payment below
    its commission. The payment service maps the refusal to the
    contract error; the engine itself stays HTTP-free.
    """

    reason: RefusalReason
    amount_kopecks: int
    fixed_commission_kopecks: int
    # Empty by construction — a refusal never carries rows; keeping the
    # attribute lets the caller treat plan/refusal uniformly.
    rows: list[dict[str, Any]] = field(default_factory=list)


def _require_non_negative_amount(amount_rub: int) -> None:
    """Payments are non-negative integer rubles (spec «Данные и инварианты»)."""
    if amount_rub < 0:
        msg = f"payment amount must be a non-negative integer of rubles, got {amount_rub!r}"
        raise ValueError(msg)


def compute_commission_kopecks(
    amount_rub: int,
    *,
    commission_kind: str,
    commission_basis_points: int = 0,
    commission_fixed_kopecks: int | None = None,
) -> int:
    """The commission in kopecks for one payment amount — integers only.

    percent: ``(amount_rub * 100 * basis_points + 5000) // 10000`` —
    the single ROUND_HALF_UP rounding to a kopeck (250 bp = 2.50%).
    fixed: the configured kopeck amount as-is. Zero either way means
    no commission.
    """
    _require_non_negative_amount(amount_rub)
    return _commission_for_kopecks(
        amount_rub * 100, commission_kind=commission_kind,
        commission_basis_points=commission_basis_points,
        commission_fixed_kopecks=commission_fixed_kopecks,
    )


def _commission_for_kopecks(
    amount_kopecks: int, *, commission_kind: str, commission_basis_points: int,
    commission_fixed_kopecks: int | None,
) -> int:
    if commission_kind == CommissionKind.FIXED.value:
        return commission_fixed_kopecks or 0
    return (amount_kopecks * commission_basis_points + 5000) // 10000


def format_commission_rate(
    *,
    commission_kind: str,
    commission_basis_points: int = 0,
    commission_fixed_kopecks: int | None = None,
) -> str:
    """The ledger's textual ``commission_rate`` snapshot (#913).

    Byte-identical to the migration's SQL backfill
    (``e7f2a4c6b8d0_913_accounts_payment_methods``) and to the spec
    examples: percent «2,50 %» (250 basis points), fixed «30,00 ₽»
    (3000 kopecks) — decimal comma, two digits, no floats (integer
    divmod only).
    """
    if commission_kind == CommissionKind.FIXED.value:
        kopecks = commission_fixed_kopecks or 0
        return f"{kopecks // 100},{kopecks % 100:02d} ₽"
    return f"{commission_basis_points // 100},{commission_basis_points % 100:02d} %"


def compute_net_receipt_kopecks(amount_rub: int, commission_kopecks: int) -> int:
    """What the account keeps: ``amount_rub * 100 - commission_kopecks``."""
    return amount_rub * 100 - commission_kopecks


def next_posting_revision(max_existing_revision: int | None) -> int:
    """1-based posting version: max revision among the payment's
    existing ledger rows + 1; the first posting (``None`` max) is 1."""
    return (max_existing_revision or 0) + 1


def _posting_base(
    *,
    amount_kopecks: int,
    operation_type: str,
    slot: str,
    payment_source_id: str,
    account_id: str,
    account_name: str | None,
    payment_method_id: str | None,
    payment_method_name: str | None,
    commission_rate: str | None,
    posting_revision: int,
    service_id: str | None,
    service_name: str | None,
    payment_at: datetime,
    actor_id: str | None,
    posted_at: datetime | None,
) -> dict[str, Any]:
    """One ledger row dict keyed by the ``AccountOperation`` columns."""
    return {
        "account_id": account_id,
        "amount_kopecks": amount_kopecks,
        "operation_type": operation_type,
        "slot": slot,
        "payment_source_id": payment_source_id,
        "posting_revision": posting_revision,
        "service_id": service_id,
        "service_name": service_name,
        "account_name": account_name,
        "payment_method_id": payment_method_id,
        "payment_method_name": payment_method_name,
        "commission_rate": commission_rate,
        "reason": None,
        "actor_id": actor_id,
        "payment_at": payment_at,
        "posted_at": posted_at or utc_now(),
    }


def build_receipt_row(
    *,
    amount_rub: int,
    payment_source_id: str,
    account_id: str,
    account_name: str | None = None,
    payment_method_id: str | None = None,
    payment_method_name: str | None = None,
    posting_revision: int = 1,
    service_id: str | None = None,
    service_name: str | None = None,
    payment_at: datetime,
    actor_id: str | None = None,
    posted_at: datetime | None = None,
) -> dict[str, Any]:
    """The receipt row: positive ``amount_rub * 100`` kopecks."""
    _require_non_negative_amount(amount_rub)
    return _posting_base(
        amount_kopecks=amount_rub * 100,
        operation_type=AccountOperationType.PAYMENT.value,
        slot=AccountOperationSlot.RECEIPT.value,
        payment_source_id=payment_source_id,
        account_id=account_id,
        account_name=account_name,
        payment_method_id=payment_method_id,
        payment_method_name=payment_method_name,
        commission_rate=None,
        posting_revision=posting_revision,
        service_id=service_id,
        service_name=service_name,
        payment_at=payment_at,
        actor_id=actor_id,
        posted_at=posted_at,
    )


def build_commission_row(
    *,
    commission_kopecks: int,
    payment_source_id: str,
    account_id: str,
    account_name: str | None = None,
    payment_method_id: str | None = None,
    payment_method_name: str | None = None,
    commission_rate: str | None = None,
    posting_revision: int = 1,
    service_id: str | None = None,
    service_name: str | None = None,
    payment_at: datetime,
    actor_id: str | None = None,
    posted_at: datetime | None = None,
) -> dict[str, Any]:
    """The commission row: NEGATIVE ``-commission_kopecks`` kopecks.

    The ONLY row carrying the ``commission_rate`` snapshot (#913
    column contract: NULL everywhere else). Build only when the
    computed commission is > 0 — a zero commission produces NO
    commission row (see :func:`build_payment_posting`).
    """
    return _posting_base(
        amount_kopecks=-commission_kopecks,
        operation_type=AccountOperationType.COMMISSION.value,
        slot=AccountOperationSlot.COMMISSION.value,
        payment_source_id=payment_source_id,
        account_id=account_id,
        account_name=account_name,
        payment_method_id=payment_method_id,
        payment_method_name=payment_method_name,
        commission_rate=commission_rate,
        posting_revision=posting_revision,
        service_id=service_id,
        service_name=service_name,
        payment_at=payment_at,
        actor_id=actor_id,
        posted_at=posted_at,
    )


def build_reversal_row(
    original: dict[str, Any],
    *,
    posting_revision: int,
    actor_id: str | None = None,
    posted_at: datetime | None = None,
) -> dict[str, Any]:
    """EXACT negation of one posted payment row (receipt/commission).

    The snapshots (``payment_source_id``, service / account / payment
    method names, ``payment_at``) carry over verbatim — history
    repeats what it undoes; EXCEPT ``commission_rate``: the rate
    snapshot belongs to commission rows only (#913 column contract,
    the migration backfill NULLs it the same way). The reversal is
    stamped with the NEW revision, the fresh ``posted_at`` and the
    acting ``actor_id``.
    """
    slot = original["slot"]
    reversal_slot = _REVERSAL_SLOTS.get(slot)
    if reversal_slot is None:
        msg = f"only receipt/commission rows are reversible, got slot {slot!r}"
        raise ValueError(msg)
    row = dict(original)
    row.update(
        {
            "amount_kopecks": -original["amount_kopecks"],
            "operation_type": AccountOperationType.REVERSAL.value,
            "slot": reversal_slot,
            "commission_rate": None,
            "posting_revision": posting_revision,
            "reason": None,
            "actor_id": actor_id,
            "posted_at": posted_at or utc_now(),
        }
    )
    return row


def build_reversal_rows(
    original_rows: Sequence[dict[str, Any]],
    *,
    posting_revision: int,
    actor_id: str | None = None,
    posted_at: datetime | None = None,
) -> list[dict[str, Any]]:
    """The reversal pair for one posting revision (receipt + commission),
    in the original row order."""
    return [
        build_reversal_row(row, posting_revision=posting_revision, actor_id=actor_id, posted_at=posted_at)
        for row in original_rows
    ]


def build_payment_posting(
    *,
    amount_rub: int | None = None,
    amount_kopecks: int | None = None,
    payment_source_id: str,
    payment_method_id: str,
    payment_method_name: str | None = None,
    account_id: str,
    account_name: str | None = None,
    periods_asc: Sequence[PaymentMethodCommission],
    posting_revision: int = 1,
    service_id: str | None = None,
    service_name: str | None = None,
    payment_at: datetime,
    actor_id: str | None = None,
    posted_at: datetime | None = None,
) -> PostingPlan | PostingRefusal:
    """The full posting for one payment state at one revision.

    The caller resolves the payment's method and its ONE account (the
    engine is pure, no I/O) and passes the method's commission periods
    ASCENDING by ``effective_from``; the engine picks the rate with
    THE shared selection (:meth:`PaymentMethodService.
    period_for_payment_date` on the payment's business date —
    ``payment_at`` converted by :meth:`PaymentMethodService.
    payment_business_date`), so a payment posted today for a backdated
    date recalculates by THAT date's rate on every revision.

    The receipt row is always built onto the method's account with the
    method snapshots; the commission row only when the computed
    commission is > 0 — a selected 0-percent period, a fixed 0, or NO
    period with ``effective_from <=`` the payment date all leave the
    receipt alone (#850 zero-rate case mirrored). The fixed-commission
    guard runs fresh here on EVERY revision: an amount below the
    selected period's fixed commission returns :class:`PostingRefusal`
    and NO rows.
    """
    if (amount_rub is None) == (amount_kopecks is None):
        raise ValueError("Supply exactly one payment amount")
    if amount_kopecks is None:
        assert amount_rub is not None
        amount_kopecks = amount_rub * 100
    if amount_kopecks < 0:
        raise ValueError("Payment amount must be non-negative")
    period = PaymentMethodService.period_for_payment_date(
        periods_asc, PaymentMethodService.payment_business_date(payment_at)
    )
    # No period with effective_from <= the payment date (the payment
    # predates every period of the method) → commission 0 (spec rule);
    # percent with 0 basis points computes the same — the #850
    # zero-rate case, no commission row either way.
    if period is None:
        commission_kind = CommissionKind.PERCENT.value
        commission_basis_points = 0
        commission_fixed_kopecks = None
    else:
        commission_kind = period.commission_kind
        commission_basis_points = period.commission_basis_points
        commission_fixed_kopecks = period.commission_fixed_kopecks
    if (
        commission_kind == CommissionKind.FIXED.value
        and (commission_fixed_kopecks or 0) > amount_kopecks
    ):
        return PostingRefusal(
            reason="fixed_commission_exceeds_amount",
            amount_kopecks=amount_kopecks,
            fixed_commission_kopecks=commission_fixed_kopecks or 0,
        )
    commission_kopecks = _commission_for_kopecks(
        amount_kopecks,
        commission_kind=commission_kind,
        commission_basis_points=commission_basis_points,
        commission_fixed_kopecks=commission_fixed_kopecks,
    )
    rows = [
        _posting_base(
            amount_kopecks=amount_kopecks,
            operation_type=AccountOperationType.PAYMENT.value,
            slot=AccountOperationSlot.RECEIPT.value,
            payment_source_id=payment_source_id,
            account_id=account_id,
            account_name=account_name,
            payment_method_id=payment_method_id,
            payment_method_name=payment_method_name,
            commission_rate=None,
            posting_revision=posting_revision,
            service_id=service_id,
            service_name=service_name,
            payment_at=payment_at,
            actor_id=actor_id,
            posted_at=posted_at,
        )
    ]
    if commission_kopecks > 0:
        rows.append(
            build_commission_row(
                commission_kopecks=commission_kopecks,
                payment_source_id=payment_source_id,
                account_id=account_id,
                account_name=account_name,
                payment_method_id=payment_method_id,
                payment_method_name=payment_method_name,
                commission_rate=format_commission_rate(
                    commission_kind=commission_kind,
                    commission_basis_points=commission_basis_points,
                    commission_fixed_kopecks=commission_fixed_kopecks,
                ),
                posting_revision=posting_revision,
                service_id=service_id,
                service_name=service_name,
                payment_at=payment_at,
                actor_id=actor_id,
                posted_at=posted_at,
            )
        )
    return PostingPlan(
        rows=rows,
        posting_revision=posting_revision,
        receipt_kopecks=amount_kopecks,
        commission_kopecks=commission_kopecks,
    )
