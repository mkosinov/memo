"""Published certificate offers and immutable shop order snapshots (#921)."""

from datetime import datetime
from uuid import uuid4

from sqlalchemy import DDL, JSON, CheckConstraint, ForeignKey, String, UniqueConstraint, event
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base


class ShopOffer(Base):
    __tablename__ = "shop_offers"
    __table_args__ = (
        CheckConstraint("typeof(price_rub) = 'integer' AND price_rub > 0"),
        CheckConstraint(
            "kind <> 'certificate' OR (typeof(nominal_rub) = 'integer' AND nominal_rub > 0)"
        ),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    price_rub: Mapped[int]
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


class ShopOrder(Base):
    __tablename__ = "shop_orders"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    request_digest: Mapped[str] = mapped_column(String(64), unique=True)
    items_digest: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime]
    currency: Mapped[str]
    total_rub: Mapped[int]
    status: Mapped[str]


class ShopOrderItem(Base):
    __tablename__ = "shop_order_items"
    __table_args__ = (UniqueConstraint("order_id", "position"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid4()))
    order_id: Mapped[str] = mapped_column(ForeignKey("shop_orders.id"))
    position: Mapped[int]
    offer_id: Mapped[str] = mapped_column(ForeignKey("shop_offers.id"))
    kind: Mapped[str]
    price_rub: Mapped[int]
    details: Mapped[dict[str, str | int]] = mapped_column(JSON)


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
