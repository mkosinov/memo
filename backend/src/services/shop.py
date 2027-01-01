"""Read the public shop catalog and create atomic checkout snapshots."""

from datetime import UTC, datetime
from hashlib import sha256
from sqlite3 import SQLITE_BUSY, SQLITE_CONSTRAINT_UNIQUE
from typing import Literal, cast
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.ext.asyncio import AsyncSession

from src.core.config import settings as app_settings
from src.domain.errors import AccountUnavailableError
from src.models.payment_method import PaymentMethod
from src.models.shop import CertificateSettings, ShopOffer, ShopOrder, ShopOrderItem
from src.schemas.shop import (
    CertificateSnapshot,
    CertificateTerms,
    ShopCheckout,
    ShopItemView,
    ShopOfferView,
    ShopOrderView,
    ShopSelection,
)


class CheckoutConflictError(Exception):
    def __init__(self, code: str, item_index: int | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.item_index = item_index


class CheckoutBusyError(Exception):
    pass


async def get_validity_days(session: AsyncSession) -> int | None:
    settings = await session.get(CertificateSettings, 1)
    return settings.validity_days if settings else None


async def save_certificate_settings(
    session: AsyncSession,
    *,
    validity_days: int | None,
    online_payment_method_id: str | None,
) -> None:
    """Upsert the singleton settings row (#913 spec «API и
    безопасность» — the online-order method replaces the
    ``SHOP_PAYMENT_CASHBOX_ID`` env var).

    The METHOD rule (this dispatch; the account state is deliberately
    irrelevant at save time per the spec — the method being active is
    the whole condition): a NON-NULL ``online_payment_method_id`` must
    reference an ACTIVE payment method; anything else — unknown UUID,
    malformed string, ARCHIVED method — is ONE 422
    ``ACCOUNT_UNAVAILABLE`` (the spec's chosen code for this rule),
    raised BEFORE the upsert so the stored pair (validity days
    included) stays untouched. ``null`` clears the method (online
    payment disabled — the client-visible «онлайн-оплата отключена»
    state).

    The caller owns the transaction (the router's session dependency
    commits; the settings route has no other write).
    """
    if online_payment_method_id is not None:
        try:
            UUID(online_payment_method_id)
        except (ValueError, AttributeError, TypeError) as exc:
            raise AccountUnavailableError(online_payment_method_id) from exc
        method = await session.get(PaymentMethod, online_payment_method_id)
        if method is None or not method.is_active:
            raise AccountUnavailableError(online_payment_method_id)
    await session.execute(
        insert(CertificateSettings).values(
            id=1,
            validity_days=validity_days,
            online_payment_method_id=online_payment_method_id,
        ).on_conflict_do_update(
            index_elements=[CertificateSettings.id],
            set_={
                "validity_days": validity_days,
                "online_payment_method_id": online_payment_method_id,
            },
        )
    )


async def list_shop_offers(session: AsyncSession) -> list[ShopOfferView]:
    validity_days = await get_validity_days(session)
    offers = await session.scalars(
        select(ShopOffer)
        .where(ShopOffer.published.is_(True), ShopOffer.kind == "certificate")
        .order_by(ShopOffer.nominal_rub, ShopOffer.id)
    )
    return [
        ShopOfferView(
            id=UUID(offer.id),
            price_rub=offer.price_kopecks // 100,
            price_kopecks=offer.price_kopecks,
            details=CertificateTerms.model_validate(
                {
                    "nominal_rub": offer.nominal_rub,
                    "validity_days": validity_days,
                }
            ),
        )
        for offer in offers
    ]


def _certificate_snapshot(
    selection: ShopSelection, offer: ShopOffer, validity_days: int | None, index: int
) -> CertificateSnapshot:
    if validity_days is None:
        raise CheckoutConflictError("certificate_validity_not_configured", index)
    if (
        offer.nominal_rub is None
        or selection.details.expected_nominal_rub != offer.nominal_rub
        or selection.details.expected_validity_days != validity_days
    ):
        raise CheckoutConflictError("offer_changed", index)
    return CertificateSnapshot(
        nominal_rub=offer.nominal_rub,
        validity_days=validity_days,
        inscription=selection.details.inscription,
    )


_item_handlers = {"certificate": _certificate_snapshot}


def _receipt(order: ShopOrder, items: list[ShopOrderItem]) -> ShopOrderView:
    return ShopOrderView(
        id=UUID(order.id),
        currency="RUB",
        total_rub=order.total_kopecks / 100,
        total_kopecks=order.total_kopecks,
        payment_configured=bool(app_settings.SHOP_PAYMENT_ORIGIN),
        created_at=order.created_at.replace(tzinfo=UTC),
        status="paid" if order.status == "paid" else "pending_payment",
        items=[
            ShopItemView(
                id=UUID(item.id),
                offer_id=UUID(item.offer_id),
                kind=cast("Literal['certificate']", item.kind),
                price_rub=item.price_kopecks / 100,
                price_kopecks=item.price_kopecks,
                details=CertificateSnapshot.model_validate(item.details),
            )
            for item in items
        ],
    )


async def checkout(session: AsyncSession, request: ShopCheckout) -> tuple[ShopOrderView, bool]:
    request_digest = sha256(str(request.request_id).encode()).hexdigest()
    items_json = request.model_dump_json(include={"items"})
    items_digest = sha256(items_json.encode()).hexdigest()

    for _ in range(3):
        try:
            async with session.begin():
                # SQLite's legacy transaction mode does not start a DB transaction on SELECT.
                await session.execute(text("BEGIN"))
                existing = await session.scalar(
                    select(ShopOrder).where(ShopOrder.request_digest == request_digest)
                )
                if existing:
                    if existing.items_digest != items_digest:
                        raise CheckoutConflictError("request_conflict")
                    items = list(
                        await session.scalars(
                            select(ShopOrderItem)
                            .where(ShopOrderItem.order_id == existing.id)
                            .order_by(ShopOrderItem.position)
                        )
                    )
                    return _receipt(existing, items), False

                validity_days = await get_validity_days(session)
                items = []
                for index, selection in enumerate(request.items):
                    offer = await session.get(ShopOffer, str(selection.offer_id))
                    if offer is None or not offer.published:
                        raise CheckoutConflictError("offer_unavailable", index)
                    if (
                        selection.kind != offer.kind
                        or selection.expected_price_rub * 100 != offer.price_kopecks
                    ):
                        raise CheckoutConflictError("offer_changed", index)
                    handler = _item_handlers.get(offer.kind)
                    if handler is None:
                        raise CheckoutConflictError("offer_unavailable", index)
                    snapshot = handler(selection, offer, validity_days, index)
                    items.append(
                        ShopOrderItem(
                            offer_id=offer.id,
                            position=index,
                            kind=offer.kind,
                            price_kopecks=offer.price_kopecks,
                            details=snapshot.model_dump(),
                        )
                    )

                order = ShopOrder(
                    request_digest=request_digest,
                    items_digest=items_digest,
                    created_at=datetime.now(UTC).replace(tzinfo=None),
                    currency="RUB",
                    total_kopecks=sum(item.price_kopecks for item in items),
                    status="pending_payment",
                )
                session.add(order)
                await session.flush()
                for item in items:
                    item.order_id = order.id
                session.add_all(items)
                await session.flush()
                return _receipt(order, items), True
        except OperationalError as error:
            if getattr(error.orig, "sqlite_errorcode", 0) & 0xFF != SQLITE_BUSY:
                raise
        except IntegrityError as error:
            if (
                getattr(error.orig, "sqlite_errorcode", 0) != SQLITE_CONSTRAINT_UNIQUE
                or str(error.orig) != "UNIQUE constraint failed: shop_orders.request_digest"
            ):
                raise

    raise CheckoutBusyError()
