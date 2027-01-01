"""PaymentMethodCommission ORM model (#913) — commission periods by date.

A payment method carries a LIST of commission periods (the #850
cashbox had ONE frozen rule): each period starts on ``effective_from``
and stays in force until the next period's date. The rate for a
payment = the period with the greatest ``effective_from`` not later
than the payment's business-timezone date; a payment older than the
earliest period pays zero commission.

Storage mirrors #850: ``commission_basis_points`` (NOT NULL, 0 = no
commission; meaningful when ``commission_kind == "percent"``) or
``commission_fixed_kopecks`` (set only for ``fixed``). The exactly-one
value-field-per-kind validation is SERVICE-level (#850 pattern) — this
model carries the columns and the DB constraints only.

Immutability is also service-level (#913): a period with at least one
payment posted against it can be neither edited nor deleted
(``COMMISSION_PERIOD_LOCKED``); future and unused periods can, the
LAST period can never be deleted. The DB enforces one period per
(method, start date).
"""

from datetime import date

from sqlalchemy import Date, ForeignKey, Index, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModel


class PaymentMethodCommission(AbstractModel):
    """One commission period of a payment method (#913)."""

    __tablename__ = "payment_method_commissions"
    __table_args__ = (
        # One period per start date (#913 spec «Данные и инварианты»);
        # a duplicate date is a 409
        # ``COMMISSION_PERIOD_CONFLICT`` at the service boundary.
        # Mirrored by the migration so create_all DBs (seed.py dev/E2E
        # path) carry the same contract.
        Index(
            "uq_payment_method_commissions_method_from",
            "payment_method_id",
            "effective_from",
            unique=True,
        ),
    )

    payment_method_id: Mapped[str] = mapped_column(String(36), ForeignKey("payment_methods.id"))
    # The date the period starts (inclusive), business timezone at
    # evaluation time.
    effective_from: Mapped[date] = mapped_column(Date)
    # percent | fixed (CommissionKind) — stored as a plain string
    # (repo convention: status / channel / recipient_type).
    commission_kind: Mapped[str] = mapped_column(String(10))
    # Percent rate in basis points, 0..10000 (250 = 2.50%); meaningful
    # only when commission_kind == "percent". 0 = no commission. Carries
    # the #850 cashbox column contract (NOT NULL, 0 when unused) so the
    # migration copies the cashbox rate verbatim.
    commission_basis_points: Mapped[int] = mapped_column(Integer)
    # Fixed commission in kopecks; meaningful only when
    # commission_kind == "fixed".
    commission_fixed_kopecks: Mapped[int | None] = mapped_column(Integer, nullable=True)
