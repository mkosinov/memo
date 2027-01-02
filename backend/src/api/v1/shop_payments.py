"""Public shop payment routes. Authentication is scoped to one checkout."""

import json
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy.exc import OperationalError

from src.core.config import settings
from src.db import SessionDep
from src.services.shop_payments import (
    InvalidReceiptContactError,
    OrderUnavailableError,
    PaymentUnavailableError,
    accept_notice,
    authorized_order,
    current_attempt,
    online_payment_method,
    payment_view,
    request_reconciliation,
    start_payment,
)

router = APIRouter(tags=["shop-payments"])
_NO_STORE = {"Cache-Control": "no-store"}


class CheckoutKey(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: Annotated[str, StringConstraints(max_length=64)] = ""


class PaymentStart(CheckoutKey):
    receipt_contact: Annotated[str, StringConstraints(max_length=64)] | None = None


def _check_origin(request: Request) -> None:
    origin = settings.SHOP_PAYMENT_ORIGIN
    if not origin or request.headers.getlist("origin") != [origin]:
        raise HTTPException(403, detail="Invalid Origin", headers=_NO_STORE)


def _unavailable_order() -> HTTPException:
    return HTTPException(404, detail="Заказ недоступен в этом браузере", headers=_NO_STORE)


@router.post("/shop/orders/{order_id}/pay")
async def pay(
    order_id: UUID, body: PaymentStart, request: Request, response: Response,
) -> dict[str, Any]:
    _check_origin(request)
    response.headers.update(_NO_STORE)
    try:
        return await start_payment(str(order_id), str(body.key), body.receipt_contact)
    except OrderUnavailableError:
        raise _unavailable_order() from None
    except InvalidReceiptContactError:
        raise HTTPException(
            422, detail={"code": "invalid_receipt_contact", "message": "Укажите email для чека"},
            headers=_NO_STORE,
        ) from None
    except PaymentUnavailableError:
        raise HTTPException(422, detail="Оплата временно недоступна", headers=_NO_STORE) from None
    except OperationalError:
        raise HTTPException(503, detail="Оплата на проверке", headers=_NO_STORE) from None


@router.post("/shop/orders/{order_id}/payment-status")
async def payment_status(
    order_id: UUID, body: CheckoutKey, request: Request, response: Response, session: SessionDep,
) -> dict[str, Any]:
    _check_origin(request)
    response.headers.update(_NO_STORE)
    try:
        order = await authorized_order(session, str(order_id), str(body.key))
    except OrderUnavailableError:
        raise _unavailable_order() from None
    attempt = await current_attempt(session, order.id)
    if attempt is not None:
        await request_reconciliation(session, attempt)
    method = await online_payment_method(session)
    online_ready = bool(settings.SHOP_PAYMENTS_ENABLED and method is not None)
    return payment_view(order, attempt, online_ready=online_ready)


def _unique_json(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    values = dict(pairs)
    if len(values) != len(pairs):
        raise ValueError("Duplicate JSON fields")
    return values


@router.post("/shop/modulbank/callback")
async def callback(request: Request) -> Response:
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 32768:
            return Response(status_code=413)
        body.extend(chunk)
    try:
        fields = json.loads(body, object_pairs_hook=_unique_json)
        if not isinstance(fields, dict):
            return Response(status_code=400)
    except (ValueError, RecursionError):
        return Response(status_code=400)
    try:
        status = await accept_notice(fields)
    except OperationalError:
        status = 503
    return Response(status_code=status, headers=_NO_STORE)
