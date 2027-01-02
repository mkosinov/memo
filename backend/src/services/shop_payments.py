"""Shop payment registration, authoritative reconciliation and atomic fulfillment.

#913: the online-order payment method lives in
``certificate_settings.online_payment_method_id`` (the admin certificate
settings) instead of an environment variable. The attempt FIXES the
method id AND the account snapshot (``account_id``) at registration —
later account moves of the method re-route NEW attempts only, a
registered attempt posts to the account fixed in the attempt. The
commission is THE payment-date period rate of the method, posted by the
shared engine (``services.account_posting``) — same receipt-minus-
commission ledger rows the record payments use.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import re
from datetime import datetime, timedelta
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit
from uuid import uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import or_, select, text, update
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError, OperationalError

from src.core.config import settings
from src.db import db_manager
from src.models.account import Account
from src.models.account_operation import AccountOperation
from src.models.audit_log import AuditLog
from src.models.payment import Payment
from src.models.payment_method import PaymentMethod
from src.models.payment_method_commission import PaymentMethodCommission
from src.models.shop import (
    CertificateSettings,
    ShopOrder,
    ShopOrderItem,
    ShopPaymentAttempt,
    ShopPaymentNotice,
)
from src.services.account_posting import PostingRefusal, build_payment_posting
from src.services.certificates import CertificateError, issue_shop_certificate
from src.services.modulbank import (
    GatewayError,
    Modulbank,
    completed_at,
    format_kopecks,
    parse_kopecks,
    validate_payment_url,
)
from src.util.utc import utc_now

if TYPE_CHECKING:
    from collections.abc import Sequence

    from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

_OPEN = ("creating", "registration_unknown", "open", "needs_review")


class OrderUnavailableError(Exception):
    pass


class PaymentUnavailableError(Exception):
    pass


class InvalidReceiptContactError(Exception):
    pass


def _validate_profile(gateway: Modulbank, success_url: str, callback_url: str) -> None:
    try:
        _ = gateway.secret
        ZoneInfo(settings.MODULBANK_TIMEZONE)
        for url in (success_url, callback_url):
            parsed = urlsplit(url)
            if (
                len(url) > 128 or parsed.scheme != "https" or parsed.hostname is None
                or parsed.username is not None or parsed.password is not None
                or parsed.fragment or any(char.isspace() or char == "\\" for char in url)
            ):
                raise ValueError("Invalid payment URL")
    except (GatewayError, ValueError, ZoneInfoNotFoundError):
        raise PaymentUnavailableError from None


async def authorized_order(session: AsyncSession, order_id: str, key: str) -> ShopOrder:
    order = await session.get(ShopOrder, order_id)
    digest = hashlib.sha256(key.encode()).hexdigest()
    if not hmac.compare_digest(digest, order.request_digest if order else "0" * 64):
        raise OrderUnavailableError
    if order is None or utc_now() >= order.created_at + timedelta(hours=24):
        raise OrderUnavailableError
    return order


async def current_attempt(session: AsyncSession, order_id: str) -> ShopPaymentAttempt | None:
    return (await session.scalars(
        select(ShopPaymentAttempt).where(
            ShopPaymentAttempt.order_id == order_id,
            ShopPaymentAttempt.state.in_(_OPEN),
        ),
    )).one_or_none()


async def online_payment_method(session: AsyncSession) -> PaymentMethod | None:
    """The configured online-order method row — ``None`` = online
    payment disabled (#913 spec «API и безопасность»): no method
    selected in ``certificate_settings``, the method archived, or the
    method's ONE account archived. The client sees the pre-existing
    «онлайн-оплата отключена» state; the order is not lost. Location
    availability is deliberately NOT checked here — online orders have
    no record, the spec's rule set for this setting is the method and
    its account only."""
    settings_row = await session.get(CertificateSettings, 1)
    method_id = settings_row.online_payment_method_id if settings_row else None
    if method_id is None:
        return None
    method = await session.get(PaymentMethod, method_id)
    if method is None or not method.is_active:
        return None
    account = await session.get(Account, method.account_id)
    if account is None or not account.is_active:
        return None
    return method


def payment_view(
    order: ShopOrder, attempt: ShopPaymentAttempt | None, *, online_ready: bool,
) -> dict[str, Any]:
    result: dict[str, Any] = {"order_id": order.id}
    if order.status == "paid":
        result["status"] = "paid"
    elif attempt and attempt.state in ("needs_review", "registration_unknown"):
        result["status"] = "needs_review"
    elif attempt and attempt.state == "creating":
        result["status"] = "checking"
    elif attempt and attempt.state == "open":
        result["status"] = "failed" if attempt.reason == "bank_declined" else "pending"
        result["payment_url"] = attempt.bill_url
    else:
        result["status"] = "available" if online_ready else "disabled"
        result["receipt_contact_required"] = settings.MODULBANK_RECEIPTS
    return result


def _check_bill(attempt: ShopPaymentAttempt, bill: dict[str, Any]) -> str:
    bill_id = bill.get("id")
    if (
        not isinstance(bill_id, str) or not 1 <= len(bill_id) <= 50
        or (attempt.bill_id is not None and bill_id != attempt.bill_id)
        or bill.get("merchant") != attempt.merchant
        or str(bill.get("testing")) != str(int(attempt.testing))
        or bill.get("description") != f"Memo {attempt.id}"
        or bill.get("currency") != "RUB"
        or parse_kopecks(bill.get("amount")) != attempt.total_kopecks
    ):
        raise GatewayError("bill_mismatch")
    return bill_id


async def start_payment(order_id: str, key: str, email: str | None) -> dict[str, Any]:
    async with db_manager.async_session() as session, session.begin():
        await session.execute(text("BEGIN IMMEDIATE"))
        order = await authorized_order(session, order_id, key)
        attempt = await current_attempt(session, order.id)
        method = await online_payment_method(session)
        online_ready = bool(settings.SHOP_PAYMENTS_ENABLED and method is not None)
        if order.status == "paid" or attempt is not None or not online_ready:
            # No method selected, method archived, or method's account
            # archived (#913): the client sees the pre-existing disabled
            # state — NO attempt is created and the order is not lost.
            return payment_view(order, attempt, online_ready=online_ready)
        gateway = Modulbank(settings.MODULBANK_MERCHANT, settings.MODULBANK_TESTING)
        now = utc_now()
        attempt = ShopPaymentAttempt(
            id=str(uuid4()), order_id=order.id,
            # The method AND the account snapshot fixed at registration
            # (#913): later account moves of the method re-route NEW
            # attempts only.
            payment_method_id=method.id, account_id=method.account_id,
            merchant=gateway.merchant, testing=gateway.testing, total_kopecks=order.total_kopecks,
            created_at=now, state="creating", next_check_at=now + timedelta(seconds=30),
        )
        success_url = f"{settings.SHOP_PAYMENT_ORIGIN}/shop?order={order.id}"
        callback_url = settings.MODULBANK_CALLBACK_URL
        lifetime = int((order.created_at + timedelta(hours=24) - now).total_seconds())
        if lifetime <= 0:
            raise OrderUnavailableError
        _validate_profile(gateway, success_url, callback_url)
        fields: dict[str, Any] = {
            "amount": format_kopecks(order.total_kopecks), "description": f"Memo {attempt.id}",
            "custom_order_id": attempt.id, "reusable": 0, "preauth": 0,
            "send_letter": 0, "lifetime": lifetime, "success_url": success_url,
            "callback_url": callback_url, "callback_on_failure": 1,
        }
        if settings.MODULBANK_RECEIPTS:
            if email is None or len(email) > 64 or not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
                raise InvalidReceiptContactError
            items = (await session.scalars(select(ShopOrderItem).where(
                ShopOrderItem.order_id == order.id,
            ).order_by(ShopOrderItem.position))).all()
            fields["receipt_contact"] = email
            fields["receipt_items"] = receipt_items(items)
        session.add(attempt)

    try:
        bill = await gateway.create_bill(fields)
        bill_id = _check_bill(attempt, bill)
        bill_url = validate_payment_url(bill.get("url"))
    except GatewayError:
        async with db_manager.async_session() as session, session.begin():
            await session.execute(update(ShopPaymentAttempt).where(
                ShopPaymentAttempt.id == attempt.id, ShopPaymentAttempt.state == "creating",
            ).values(state="registration_unknown", reason="registration_unknown", next_check_at=None))
        return {"order_id": order.id, "status": "needs_review"}

    async with db_manager.async_session() as session, session.begin():
        saved = await session.scalar(update(ShopPaymentAttempt).where(
            ShopPaymentAttempt.id == attempt.id, ShopPaymentAttempt.state == "creating",
        ).values(
            state="open", bill_id=bill_id, bill_url=bill_url, next_check_at=utc_now(),
        ).returning(ShopPaymentAttempt.id))
    if saved is None:
        return {"order_id": order.id, "status": "needs_review"}
    return {"order_id": order.id, "status": "pending", "payment_url": bill_url}


def receipt_items(items: Sequence[ShopOrderItem]) -> list[dict[str, Any]]:
    profile = {
        "sno": settings.MODULBANK_RECEIPT_SNO,
        "payment_object": settings.MODULBANK_RECEIPT_OBJECT,
        "payment_method": settings.MODULBANK_RECEIPT_METHOD,
        "vat": settings.MODULBANK_RECEIPT_VAT,
    }
    if not items or not all(profile.values()):
        raise PaymentUnavailableError
    return [
        {
            **profile,
            "name": f"Подарочный сертификат {item.details['nominal_rub']} ₽",
            "price": format_kopecks(item.price_kopecks),
            "quantity": 1,
        }
        for item in items
    ]


async def apply_payment(attempt_id: str, transaction_id: str, paid_at: datetime) -> None:
    for retry in range(3):
        try:
            async with db_manager.async_session() as session, session.begin():
                await session.execute(text("BEGIN IMMEDIATE"))
                attempt = await session.get(ShopPaymentAttempt, attempt_id)
                if attempt is None or attempt.state != "open":
                    return
                order = await session.get(ShopOrder, attempt.order_id)
                if order is None or order.status != "pending_payment":
                    return
                if order.total_kopecks != attempt.total_kopecks:
                    raise GatewayError("order_amount_changed")
                # The account comes from the ATTEMPT's snapshot (#913): a
                # method that moved to another account after registration
                # does not re-route this attempt.
                account_id = attempt.account_id
                account = await session.get(Account, account_id) if account_id is not None else None
                if account_id is None or account is None:
                    raise GatewayError("missing_account")
                method = await session.get(PaymentMethod, attempt.payment_method_id)
                if method is None:  # pragma: no cover — FK guarantees the row
                    raise GatewayError("missing_payment_method")
                payment = Payment(
                    id=str(uuid4()), sale_id=order.id, amount_kopecks=order.total_kopecks,
                    payment_method_id=method.id, created_at=paid_at,
                )
                periods = (await session.scalars(select(PaymentMethodCommission).where(
                    PaymentMethodCommission.payment_method_id == method.id,
                ).order_by(PaymentMethodCommission.effective_from.asc()))).all()
                posting = build_payment_posting(
                    amount_kopecks=order.total_kopecks, payment_source_id=payment.id,
                    payment_method_id=method.id, payment_method_name=method.name,
                    account_id=account_id, account_name=account.name,
                    periods_asc=periods, payment_at=paid_at,
                )
                if isinstance(posting, PostingRefusal):
                    raise GatewayError("commission_exceeds_amount")
                won = await session.scalar(update(ShopOrder).where(
                    ShopOrder.id == order.id, ShopOrder.status == "pending_payment",
                ).values(status="paid", paid_at=paid_at).returning(ShopOrder.id))
                if won is None:
                    return
                session.add(payment)
                session.add_all(AccountOperation(**row) for row in posting.rows)
                items = (await session.scalars(select(ShopOrderItem).where(
                    ShopOrderItem.order_id == order.id,
                ).order_by(ShopOrderItem.position))).all()
                if not items or sum(item.price_kopecks for item in items) != order.total_kopecks:
                    raise GatewayError("order_items_amount_mismatch")
                for item in items:
                    await issue_shop_certificate(
                        session, item_id=item.id, nominal=int(item.details["nominal_rub"]),
                        inscription=str(item.details["inscription"]),
                        expires_at=paid_at + timedelta(days=int(item.details["validity_days"])),
                    )
                attempt.state = "applied"
                attempt.transaction_id = transaction_id
                attempt.reason = None
                return
        except OperationalError as error:
            if (getattr(error.orig, "sqlite_errorcode", 0) & 255) != 5 or retry == 2:
                raise
            await asyncio.sleep(0.01 * (retry + 1))


async def verify_payment(attempt: ShopPaymentAttempt) -> tuple[str, datetime] | None:
    if attempt.bill_id is None:
        return None
    gateway = Modulbank(attempt.merchant, attempt.testing)
    bill = await gateway.bill(attempt.bill_id)
    _check_bill(attempt, bill)
    if str(bill.get("paid")) == "0":
        await reconcile_unpaid(attempt, gateway, bill)
        return None
    if str(bill.get("paid")) != "1":
        raise GatewayError("invalid_bill_status")
    info = bill.get("transaction")
    transaction_id = info.get("transaction_id") if isinstance(info, dict) else None
    if not isinstance(transaction_id, str) or not 1 <= len(transaction_id) <= 50:
        raise GatewayError("missing_transaction")
    transaction = await gateway.transaction(transaction_id)
    meta = transaction.get("meta")
    if (
        transaction.get("transaction_id") != transaction_id
        or str(transaction.get("testing")) != str(int(attempt.testing))
        or transaction.get("currency") != "RUB"
        or parse_kopecks(transaction.get("amount")) != attempt.total_kopecks
        or parse_kopecks(transaction.get("original_amount")) != attempt.total_kopecks
        or transaction.get("refunds") != []
        or (isinstance(meta, dict) and meta.get("bill_id", attempt.bill_id) != attempt.bill_id)
    ):
        raise GatewayError("transaction_mismatch")
    if transaction.get("state") != "COMPLETE":
        return None
    return transaction_id, completed_at(transaction.get("completed_datetime"), settings.MODULBANK_TIMEZONE)


async def reconcile_unpaid(
    attempt: ShopPaymentAttempt, gateway: Modulbank, bill: dict[str, Any],
) -> None:
    related = bill.get("transaction")
    transaction_id = related.get("transaction_id") if isinstance(related, dict) else None
    expired = str(bill.get("expired")) == "1"
    if not transaction_id:
        if expired:
            await flag_review(attempt.id, "expired_bill_requires_confirmation")
        return
    if not isinstance(transaction_id, str) or not 1 <= len(transaction_id) <= 50:
        raise GatewayError("invalid_transaction_id")
    transaction = await gateway.transaction(transaction_id)
    if (
        transaction.get("transaction_id") != transaction_id
        or str(transaction.get("testing")) != str(int(attempt.testing))
        or transaction.get("currency") != "RUB"
        or parse_kopecks(transaction.get("original_amount")) != attempt.total_kopecks
    ):
        raise GatewayError("transaction_mismatch")
    if transaction.get("state") != "FAILED":
        return
    async with db_manager.async_session() as session, session.begin():
        await session.execute(update(ShopPaymentAttempt).where(
            ShopPaymentAttempt.id == attempt.id,
            ShopPaymentAttempt.state == "open",
            ShopPaymentAttempt.generation == attempt.generation,
        ).values(
            state="closed_unpaid" if expired else "open",
            reason="expired_unpaid" if expired else "bank_declined",
        ))


async def reconcile(attempt: ShopPaymentAttempt) -> None:
    try:
        verified = await verify_payment(attempt)
        if verified is not None:
            await apply_payment(attempt.id, *verified)
    except GatewayError as error:
        if str(error) in ("bank_unavailable", "bank_rejected_request"):
            return
        await flag_review(attempt.id, str(error))
    except CertificateError as error:
        if error.code == "invalid_expiry":
            await flag_review(attempt.id, "certificate_expired")
        else:
            raise


async def flag_review(attempt_id: str, reason: str) -> None:
    async with db_manager.async_session() as session, session.begin():
        await session.execute(update(ShopPaymentAttempt).where(
            ShopPaymentAttempt.id == attempt_id,
            ShopPaymentAttempt.state.in_(("open", "needs_review")),
        ).values(state="needs_review", reason=reason, next_check_at=None))


async def accept_notice(fields: dict[str, Any]) -> int:
    meta = fields.get("meta")
    bill_id = meta.get("bill_id") if isinstance(meta, dict) else None
    transaction_id = fields.get("transaction_id")
    if (
        not isinstance(bill_id, str) or not 1 <= len(bill_id) <= 50
        or not isinstance(transaction_id, str) or not 1 <= len(transaction_id) <= 50
    ):
        return 400
    async with db_manager.async_session() as session, session.begin():
        candidates = (await session.scalars(select(ShopPaymentAttempt).where(
            ShopPaymentAttempt.bill_id == bill_id,
        ))).all()
        if not candidates:
            return 200
        match = next((
            attempt for attempt in candidates
            if fields.get("merchant") == attempt.merchant
            and str(fields.get("testing")) == str(int(attempt.testing))
        ), None)
        if match is None:
            return 403
        try:
            valid = Modulbank(match.merchant, match.testing).valid_notice(fields)
        except GatewayError:
            return 503
        if not valid:
            return 403
        now = utc_now()
        await session.execute(insert(ShopPaymentNotice).values(
            attempt_id=match.id, transaction_id=transaction_id, observed_at=now,
        ).on_conflict_do_nothing())
        await session.execute(update(ShopPaymentAttempt).where(
            ShopPaymentAttempt.id == match.id,
        ).values(generation=ShopPaymentAttempt.generation + 1, next_check_at=now))
    return 200


async def request_reconciliation(session: AsyncSession, attempt: ShopPaymentAttempt) -> None:
    await session.execute(update(ShopPaymentAttempt).where(
        ShopPaymentAttempt.id == attempt.id,
        ShopPaymentAttempt.state == "open",
        ShopPaymentAttempt.next_check_at > utc_now() + timedelta(minutes=1),
    ).values(next_check_at=utc_now(), generation=ShopPaymentAttempt.generation + 1))


async def reconcile_due() -> None:
    for _ in range(20):
        now = utc_now()
        async with db_manager.async_session() as session, session.begin():
            await session.execute(text("BEGIN IMMEDIATE"))
            attempt = await session.scalar(select(ShopPaymentAttempt).where(
                ShopPaymentAttempt.next_check_at <= now,
                or_(ShopPaymentAttempt.lease_until.is_(None), ShopPaymentAttempt.lease_until <= now),
            ).order_by(ShopPaymentAttempt.next_check_at).limit(1))
            if attempt is None:
                return
            if attempt.state == "creating":
                attempt.state = "registration_unknown"
                attempt.reason = "registration_unknown"
                attempt.next_check_at = None
                continue
            attempt.lease_until = now + timedelta(minutes=2)
            generation = attempt.generation
            lease = attempt.lease_until
        try:
            if attempt.state == "open":
                await reconcile(attempt)
            await check_notices(attempt)
        except (OperationalError, IntegrityError, GatewayError, CertificateError):
            logger.warning("Shop reconciliation temporarily failed for attempt %s", attempt.id)
        async with db_manager.async_session() as session, session.begin():
            await session.execute(text("BEGIN IMMEDIATE"))
            current = await session.get(ShopPaymentAttempt, attempt.id)
            if current is None or current.lease_until != lease:
                continue
            if current.generation == generation:
                current.retry_count += 1
                pending = await session.scalar(select(ShopPaymentNotice.transaction_id).where(
                    ShopPaymentNotice.attempt_id == current.id,
                    ShopPaymentNotice.checked_at.is_(None),
                ).limit(1))
                if current.state == "open" or (current.state in ("applied", "closed_unpaid") and pending is not None):
                    delay = min(60 * 2 ** min(current.retry_count - 1, 4), 900)
                    current.next_check_at = utc_now() + timedelta(seconds=delay)
                else:
                    current.next_check_at = None
            current.lease_until = None


async def check_notices(attempt: ShopPaymentAttempt) -> None:
    async with db_manager.async_session() as session:
        current = await session.get(ShopPaymentAttempt, attempt.id)
        if current is None or current.state not in ("applied", "closed_unpaid"):
            return
        notices = (await session.scalars(select(ShopPaymentNotice).where(
            ShopPaymentNotice.attempt_id == attempt.id,
            ShopPaymentNotice.checked_at.is_(None),
        ).limit(20))).all()
        winner = current.transaction_id
    gateway = Modulbank(attempt.merchant, attempt.testing)
    for notice in notices:
        result = "winning_transaction"
        if notice.transaction_id != winner:
            transaction = await gateway.transaction(notice.transaction_id)
            meta = transaction.get("meta")
            if (
                transaction.get("transaction_id") != notice.transaction_id
                or str(transaction.get("testing")) != str(int(attempt.testing))
                or not isinstance(meta, dict) or meta.get("bill_id") != attempt.bill_id
            ):
                result = "transaction_unmatched"
            elif transaction.get("state") == "COMPLETE":
                result = "additional_payment"
            elif transaction.get("state") == "FAILED":
                result = "unpaid"
            else:
                continue
        async with db_manager.async_session() as session, session.begin():
            await session.execute(update(ShopPaymentNotice).where(
                ShopPaymentNotice.attempt_id == attempt.id,
                ShopPaymentNotice.transaction_id == notice.transaction_id,
            ).values(result=result, checked_at=utc_now()))


async def payment_worker() -> None:
    while True:
        try:
            await reconcile_due()
        except OperationalError:
            logger.warning("Shop reconciliation database temporarily unavailable")
        await asyncio.sleep(60)


async def resolve_attempt(
    attempt_id: str, *, action: str, actor_id: str, actor_role: str | None,
    evidence: str, bill_id: str | None, transaction_id: str | None = None,
) -> None:
    async with db_manager.async_session() as session:
        attempt = await session.get(ShopPaymentAttempt, attempt_id)
        if attempt is None:
            raise OrderUnavailableError
        original_state = attempt.state
        original_generation = attempt.generation
    gateway = Modulbank(attempt.merchant, attempt.testing)
    if action == "record_refund" and transaction_id and attempt.bill_id:
        transaction = await gateway.transaction(transaction_id)
        meta = transaction.get("meta")
        if (
            transaction.get("transaction_id") != transaction_id
            or str(transaction.get("testing")) != str(int(attempt.testing))
            or not isinstance(meta, dict) or meta.get("bill_id") != attempt.bill_id
            or not transaction.get("refunds")
        ):
            raise GatewayError("refund_not_confirmed")
        async with db_manager.async_session() as session, session.begin():
            updated = await session.scalar(update(ShopPaymentNotice).where(
                ShopPaymentNotice.attempt_id == attempt_id,
                ShopPaymentNotice.transaction_id == transaction_id,
                ShopPaymentNotice.result == "additional_payment",
            ).values(result="refund_recorded").returning(ShopPaymentNotice.transaction_id))
            if updated is None:
                raise GatewayError("refund_already_recorded_or_unmatched")
            session.add(AuditLog(
                user_id=actor_id, user_role=actor_role, action="update", entity="shop_payment_attempts",
                entity_id=attempt_id, entity_label=attempt.order_id,
                changes={"action": action, "transaction_id": transaction_id, "evidence": evidence},
            ))
        return
    changes: dict[str, Any]
    if action == "bind" and attempt.state == "registration_unknown" and bill_id:
        bill = await gateway.bill(bill_id)
        if _check_bill(attempt, bill) != bill_id:
            raise GatewayError("bill_mismatch")
        changes = {
            "bill_id": bill_id, "bill_url": validate_payment_url(bill.get("url")),
            "state": "open", "next_check_at": utc_now(), "reason": None,
        }
    elif action == "check" and attempt.state == "needs_review" and attempt.bill_id:
        changes = {"state": "open", "next_check_at": utc_now(), "reason": None}
    elif action == "close_unpaid" and attempt.state in ("registration_unknown", "open", "needs_review"):
        if attempt.bill_id:
            bill = await gateway.bill(attempt.bill_id)
            _check_bill(attempt, bill)
            if str(bill.get("paid")) != "0" or str(bill.get("expired")) != "1":
                raise GatewayError("bill_not_closed_unpaid")
            related = bill.get("transaction")
            transaction_id = related.get("transaction_id") if isinstance(related, dict) else None
            if transaction_id and (await gateway.transaction(transaction_id)).get("state") != "FAILED":
                raise GatewayError("bill_transaction_unresolved")
        changes = {"state": "closed_unpaid", "reason": "bank_confirmed_unpaid", "next_check_at": None}
    else:
        raise GatewayError("invalid_reconciliation_action")
    async with db_manager.async_session() as session, session.begin():
        await session.execute(text("BEGIN IMMEDIATE"))
        order = await session.get(ShopOrder, attempt.order_id)
        if order is None or order.status != "pending_payment":
            raise GatewayError("order_already_paid")
        transitioned = await session.scalar(update(ShopPaymentAttempt).where(
            ShopPaymentAttempt.id == attempt_id,
            ShopPaymentAttempt.state == original_state,
            ShopPaymentAttempt.generation == original_generation,
            or_(ShopPaymentAttempt.lease_until.is_(None), ShopPaymentAttempt.lease_until <= utc_now()),
        ).values(**changes, generation=original_generation + 1).returning(ShopPaymentAttempt.id))
        if transitioned is None:
            raise GatewayError("reconciliation_changed")
        session.add(AuditLog(
            user_id=actor_id, user_role=actor_role, action="update", entity="shop_payment_attempts",
            entity_id=attempt_id, entity_label=attempt.order_id,
            changes={"action": action, "bill_id": bill_id or attempt.bill_id, "evidence": evidence},
        ))
