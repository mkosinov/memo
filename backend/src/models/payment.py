"""Payment ORM model."""

from sqlalchemy import CheckConstraint, ForeignKey, Integer, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from src.models.abstract import AbstractModel
from src.models.enums import PaymentMethod
from src.models.payment_method import PaymentMethod as PaymentMethodModel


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
    # #913: the ONE payment-method link (the #850 ``cashbox_id``
    # renamed) — nullable only for legacy payments (backfilled rows keep
    # NULL until manually assigned). The account is reached THROUGH the
    # method. The API v1 ``method`` string stays as an adapter from
    # payment_method.legacy_code (the PaymentMethod enum survives for
    # it).
    payment_method_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("payment_methods.id"), nullable=True
    )
    # The assigned payment-method row — the source of the API v1
    # response adapter (``payment_method_name`` / ``method`` below).
    # ``selectin`` eager loading: every payment SELECT fetches its
    # method in one extra query, so the response validation never
    # lazy-loads outside a greenlet (the response schemas read these
    # properties).
    payment_method: Mapped[PaymentMethodModel | None] = relationship(lazy="selectin")

    @property
    def payment_method_name(self) -> str | None:
        """Snapshot-free display name (#913): the assigned method's
        CURRENT name; ``None`` for a legacy payment without a method.
        (The ledger keeps its own per-operation name snapshot; the
        payment response shows the live directory name.)"""
        return self.payment_method.name if self.payment_method is not None else None

    @property
    def account_id(self) -> str | None:
        """The account the money posts to (#913): reached THROUGH the
        method (a plain loaded column — no extra query); ``None`` for a
        legacy payment without a method."""
        return self.payment_method.account_id if self.payment_method is not None else None

    @property
    def account_name(self) -> str | None:
        """The account's CURRENT display name (#913 response adapter):
        read through the method's selectin-loaded account; ``None`` for
        a legacy payment without a method. (The ledger keeps its own
        per-operation name snapshot; the payment response shows the live
        directory name.)"""
        if self.payment_method is None:
            return None
        return self.payment_method.account.name

    @property
    def method(self) -> str | None:
        """API v1 ``method`` adapter (#850 → #913): the built-in
        method's ``legacy_code`` (cash/card/transfer); ``None`` for a
        custom method or a legacy payment. The response schema coerces
        the plain string into the ``PaymentMethod`` enum at the
        boundary."""
        code = (
            self.payment_method.legacy_code
            if self.payment_method is not None
            else None
        )
        if code is None:
            return None
        return PaymentMethod(code).value
