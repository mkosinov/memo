"""Payment ORM model."""

from sqlalchemy import ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from src.models.abstract import AbstractModel


class Payment(AbstractModel):
    __tablename__ = "payments"

    record_id: Mapped[str] = mapped_column(String(36), ForeignKey("records.id"))
    amount: Mapped[int] = mapped_column(Integer)
    # #850: the ONE cashbox link — nullable only for legacy payments
    # (backfilled rows keep NULL until manually assigned). The old
    # ``method`` DB column is gone (dropped by the #850 migration); the
    # API v1 ``method`` string stays as an adapter from
    # cashbox.legacy_code (the PaymentMethod enum survives for it).
    cashbox_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("cashboxes.id"), nullable=True
    )
