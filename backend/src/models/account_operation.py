"""AccountOperation ORM model (#913) — the rename of the #850
``cashbox_operations`` ledger (one account instead of a cashbox).

One row is one posted account movement in signed kopecks. Rows are
NEVER updated or deleted (the migration re-creates the BEFORE
UPDATE/DELETE triggers on the renamed table); every payment mutation
posts reversal rows plus fresh rows for the new state, so the balance
is always ``SUM(amount_kopecks)`` over the whole ledger.

Column contract (#913 spec «Данные и инварианты», carried over from
#850):

- ``account_id`` — the account the movement posted to (was
  ``cashbox_id``). Changing a payment's payment method to a method on
  another account posts reversals on the OLD account and fresh rows on
  the NEW one; later account renames / archiving never rewrite history.
- ``payment_source_id`` — the source payment's UUID as a PLAIN string,
  NO FK: the row (and its snapshots) must survive a payment hard
  delete. Shared by the receipt, its commission and every reversal of
  that payment; NULL only on manual rows (withdrawal / adjustment).
- ``posting_revision`` — 1-based version of the payment's posted state;
  bumped on every amount / method / subject change. NULL on manual
  rows — the posting uniqueness
  ``(payment_source_id, posting_revision, slot)`` relies on SQLite
  treating NULLs as distinct, so manual rows are unconstrained.
- ``slot`` — the row's place in a revision: receipt | commission |
  reversal_receipt | reversal_commission; manual rows are ``manual``.
- ``service_id`` / ``service_name`` / ``account_name`` — snapshots of
  the sale subject and the account name at posting time; plain columns,
  no FK (renames/archives/deletes must not rewrite history).
- ``payment_method_id`` / ``payment_method_name`` — NEW (#913)
  snapshots of the payment method behind the movement; plain columns,
  no FK — renaming or archiving a method must not rewrite history.
- ``commission_rate`` — NEW (#913) textual snapshot of the commission
  rule that produced the row («2,50 %» percent / «30,00 ₽» fixed);
  NULL everywhere except ``commission`` rows. The commission AMOUNT
  stays in ``amount_kopecks`` (the #850 column) — this is only its
  display snapshot.
- ``actor_id`` — WHO posted (plain string, no FK; NULL = «Система
  (миграция)» for backfilled rows).
- ``payment_at`` vs ``posted_at`` — the business payment date vs the
  actual ledger posting moment (UTC now at posting; the historical
  backfill keeps the old payment date in both).
"""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModel


class AccountOperation(AbstractModel):
    """One immutable ledger row of an account (#913)."""

    __tablename__ = "account_operations"
    __table_args__ = (
        # Posting uniqueness (carried over from #850): one row per
        # (payment, revision, slot). NULL payment_source_id /
        # posting_revision (manual rows) never conflicts — SQLite NULLs
        # are distinct. Mirrored by the migration so create_all DBs
        # (seed.py dev/E2E path) carry the same contract.
        Index(
            "uq_account_operations_posting",
            "payment_source_id",
            "posting_revision",
            "slot",
            unique=True,
        ),
    )

    account_id: Mapped[str] = mapped_column(String(36), ForeignKey("accounts.id"))
    # Signed: receipts positive, commission / reversal / withdrawal /
    # negative adjustment rows negative.
    amount_kopecks: Mapped[int] = mapped_column(Integer)
    # payment | commission | reversal | withdrawal | adjustment
    # (AccountOperationType) — plain string (repo convention).
    operation_type: Mapped[str] = mapped_column(String(20))
    # receipt | commission | reversal_receipt | reversal_commission |
    # manual (AccountOperationSlot).
    slot: Mapped[str] = mapped_column(String(20))
    # Source payment UUID as a plain string — NO FK on purpose: the row
    # survives the payment's hard delete.
    payment_source_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # 1-based posted-state version; NULL on manual rows.
    posting_revision: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Sale-subject snapshots at posting time — plain columns, no FK.
    service_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    service_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    # Account-name snapshot at posting time (renames don't rewrite
    # history).
    account_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Payment-method snapshots at posting time (#913) — plain columns,
    # no FK (renames/archives don't rewrite history); NULL on manual
    # rows and on rows outside any method's movement.
    payment_method_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    payment_method_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    # Textual commission-rate snapshot (#913): «2,50 %» or «30,00 ₽» —
    # the amount itself lives in ``amount_kopecks``. NULL except on
    # commission rows.
    commission_rate: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # Manual-operation reason (withdrawal / adjustment); NULL elsewhere.
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    # WHO posted — plain string, no FK; NULL = «Система (миграция)».
    actor_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    # Business payment date vs actual posting moment (naive UTC).
    payment_at: Mapped[datetime] = mapped_column(DateTime)
    posted_at: Mapped[datetime] = mapped_column(DateTime)
