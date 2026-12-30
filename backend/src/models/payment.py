"""Payment ORM model."""

from sqlalchemy import CheckConstraint, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModel
from src.models.cashbox import Cashbox
from src.models.enums import PaymentMethod


class Payment(AbstractModel):
    __tablename__ = "payments"

    __table_args__ = (
        CheckConstraint(
            "(record_id IS NOT NULL AND sale_id IS NULL AND amount IS NOT NULL "
            "AND amount_kopecks IS NULL) OR "
            "(record_id IS NULL AND sale_id IS NOT NULL AND amount IS NULL "
            "AND typeof(amount_kopecks) = 'integer' AND amount_kopecks > 0)",
            name="ck_payment_target_amount",
        ),
    )

    record_id: Mapped[str | None] = mapped_column(String(36), ForeignKey("records.id"))
    sale_id: Mapped[str | None] = mapped_column(ForeignKey("shop_orders.id"), unique=True)
    amount_kopecks: Mapped[int | None]
    amount: Mapped[int | None] = mapped_column(Integer)
    # #850: the ONE cashbox link — nullable only for legacy payments
    # (backfilled rows keep NULL until manually assigned). The old
    # ``method`` DB column is gone (dropped by the #850 migration); the
    # API v1 ``method`` string stays as an adapter from
    # cashbox.legacy_code (the PaymentMethod enum survives for it).
    cashbox_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("cashboxes.id"), nullable=True
    )
    # The assigned cashbox row — the source of the API v1 response
    # adapter (``cashbox_name`` / ``method`` below). ``selectin`` eager
    # loading: every payment SELECT fetches its cashbox in one extra
    # query, so the response validation never lazy-loads outside a
    # greenlet (the response schemas read these properties).
    cashbox: Mapped[Cashbox | None] = relationship(lazy="selectin")

    @property
    def cashbox_name(self) -> str | None:
        """Snapshot-free display name (#850): the assigned cashbox's
        CURRENT name; ``None`` for a legacy payment without a cashbox.
        (The ledger keeps its own per-operation name snapshot; the
        payment response shows the live directory name.)"""
        return self.cashbox.name if self.cashbox is not None else None

    @property
    def method(self) -> str | None:
        """API v1 ``method`` adapter (#850): the built-in cashbox's
        ``legacy_code`` (cash/card/transfer); ``None`` for a custom
        cashbox or a legacy payment. The response schema coerces the
        plain string into the ``PaymentMethod`` enum at the boundary."""
        code = self.cashbox.legacy_code if self.cashbox is not None else None
        if code is None:
            return None
        return PaymentMethod(code).value
