"""Published certificate offers and immutable shop order snapshots (#921)."""

from datetime import datetime
from uuid import uuid4

from sqlalchemy import (
    DDL,
    JSON,
    CheckConstraint,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    event,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base


class ShopOffer(Base):
    __tablename__ = "shop_offers"
    __table_args__ = (
        CheckConstraint("typeof(price_kopecks) = 'integer' AND price_kopecks > 0"),
        CheckConstraint(
            "kind <> 'certificate' OR (typeof(nominal_rub) = 'integer' AND nominal_rub > 0)"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    price_kopecks: Mapped[int]
    kind: Mapped[str]
    nominal_rub: Mapped[int | None]
    published: Mapped[bool] = mapped_column(default=False)


class CertificateSettings(Base):
    __tablename__ = "certificate_settings"
    __table_args__ = (
        CheckConstraint("id = 1"),
        CheckConstraint(
            "validity_days IS NULL OR (typeof(validity_days) = 'integer' AND validity_days > 0)"
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True, default=1)
    validity_days: Mapped[int | None]
    # #913: the payment method for online certificate orders — chosen in
    # the admin certificate settings instead of the removed
    # ``SHOP_PAYMENT_CASHBOX_ID`` env var. Plain column, NO DB-level FK
    # (a reference by convention, like the location reference fields);
    # active-method validation and the 409 on archiving a selected
    # method are service-level (#913). NULL / archived method / method
    # on an archived account = online payment disabled.
    online_payment_method_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ShopOrder(Base):
    __tablename__ = "shop_orders"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    request_digest: Mapped[str] = mapped_column(String(64), unique=True)
    items_digest: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime]
    currency: Mapped[str]
    total_kopecks: Mapped[int]
    status: Mapped[str]
    paid_at: Mapped[datetime | None]


class ShopOrderItem(Base):
    __tablename__ = "shop_order_items"
    __table_args__ = (UniqueConstraint("order_id", "position"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    order_id: Mapped[str] = mapped_column(ForeignKey("shop_orders.id"))
    position: Mapped[int]
    offer_id: Mapped[str] = mapped_column(ForeignKey("shop_offers.id"))
    kind: Mapped[str]
    price_kopecks: Mapped[int]
    details: Mapped[dict[str, str | int]] = mapped_column(JSON)


class ShopPaymentAttempt(Base):
    __tablename__ = "shop_payment_attempts"
    __table_args__ = (
        CheckConstraint(
            "state IN ('creating', 'registration_unknown', 'open', 'needs_review', "
            "'closed_unpaid', 'applied')",
            name="ck_shop_payment_attempt_state",
        ),
        CheckConstraint(
            "typeof(total_kopecks) = 'integer' AND total_kopecks > 0",
            name="ck_shop_payment_attempt_amount",
        ),
        UniqueConstraint("merchant", "testing", "bill_id"),
        UniqueConstraint("merchant", "testing", "transaction_id"),
        Index(
            "ux_shop_payment_attempt_open", "order_id", unique=True,
            sqlite_where=text("state IN ('creating', 'registration_unknown', 'open', 'needs_review')"),
        ),
        Index("ix_shop_payment_attempt_reconcile", "next_check_at", "lease_until"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    order_id: Mapped[str] = mapped_column(ForeignKey("shop_orders.id"))
    # #913: the payment method chosen for this attempt (was the #850
    # ``cashbox_id`` → ``cashboxes``; the #913 migration carries the
    # same UUIDs over to ``payment_methods``). New attempts go through
    # the method's CURRENT account.
    payment_method_id: Mapped[str] = mapped_column(ForeignKey("payment_methods.id"))
    # #913: the account SNAPSHOT taken at attempt registration — a plain
    # string, NO FK. If the method later moves to another account,
    # registered attempts still post to the account fixed here.
    account_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    merchant: Mapped[str]
    testing: Mapped[bool]
    total_kopecks: Mapped[int]
    created_at: Mapped[datetime]
    state: Mapped[str]
    bill_id: Mapped[str | None]
    bill_url: Mapped[str | None]
    transaction_id: Mapped[str | None]
    reason: Mapped[str | None]
    next_check_at: Mapped[datetime | None]
    lease_until: Mapped[datetime | None]
    generation: Mapped[int] = mapped_column(default=0)
    retry_count: Mapped[int] = mapped_column(default=0)


class ShopPaymentNotice(Base):
    __tablename__ = "shop_payment_notices"

    attempt_id: Mapped[str] = mapped_column(
        ForeignKey("shop_payment_attempts.id"), primary_key=True,
    )
    transaction_id: Mapped[str] = mapped_column(String(50), primary_key=True)
    observed_at: Mapped[datetime]
    checked_at: Mapped[datetime | None]
    result: Mapped[str | None]


_IMMUTABLE_ITEM_TRIGGER = """
CREATE TRIGGER shop_order_items_immutable
BEFORE UPDATE ON shop_order_items
BEGIN
    SELECT RAISE(ABORT, 'shop order item is immutable');
END
"""
_immutable_item_ddl = DDL(_IMMUTABLE_ITEM_TRIGGER)  # type: ignore[no-untyped-call]
event.listen(
    ShopOrderItem.__table__,
    "after_create",
    _immutable_item_ddl.execute_if(dialect="sqlite"),
)
