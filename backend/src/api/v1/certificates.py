"""Administrative certificate registry and shop settings."""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, BeforeValidator, Field
from sqlalchemy import func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.api.v1.certificate_payments import (
    Admin,
    CertificateNumber,
    RubleAmount,
    certificate_http_error,
    require_certificate_admin,
)
from src.auth.permissions import verify_fetch_metadata
from src.db import SessionDep, db_manager
from src.models.certificate import Certificate, CertificateOperation
from src.models.record import Record
from src.models.shop import (
    CertificateSettings,
    ShopOffer,
    ShopOrderItem,
    ShopPaymentAttempt,
    ShopPaymentNotice,
)
from src.models.staff import Staff
from src.schemas.common import PaginatedResponse
from src.schemas.pagination import MAX_LIST_IDS, PageParams, PaginationParams, _dedup_ids
from src.services.certificates import (
    CertificateError,
    generate_certificate_number,
    issue_manual_certificate,
    run_certificate_transaction,
)
from src.services.modulbank import GatewayError
from src.services.shop import get_validity_days, save_certificate_settings
from src.services.shop_payments import OrderUnavailableError, resolve_attempt
from src.util.utc import utc_now

router = APIRouter(tags=["certificates"], dependencies=[Depends(require_certificate_admin)])
_WRITE = [Depends(verify_fetch_metadata)]


class PaymentResolution(BaseModel):
    action: Literal["bind", "check", "close_unpaid", "record_refund"]
    evidence: Annotated[str, Field(min_length=8, max_length=500)]
    bill_id: Annotated[str, Field(min_length=1, max_length=50)] | None = None
    transaction_id: Annotated[str, Field(min_length=1, max_length=50)] | None = None


@router.get("/shop-payment-reconciliation")
async def shop_payment_report(session: SessionDep) -> list[dict[str, str | None]]:
    result = []
    attempts = (await session.scalars(select(ShopPaymentAttempt).where(or_(
        ShopPaymentAttempt.state.in_(("needs_review", "registration_unknown")),
        (ShopPaymentAttempt.state.in_(("open", "creating")))
        & (ShopPaymentAttempt.created_at <= utc_now() - timedelta(days=1)),
    )).order_by(ShopPaymentAttempt.created_at.desc()).limit(100))).all()
    for attempt in attempts:
        result.append({
            "attempt_id": attempt.id, "order_id": attempt.order_id, "bill_id": attempt.bill_id,
            "transaction_id": attempt.transaction_id, "reason": attempt.reason or attempt.state,
        })
    extra = (await session.execute(select(ShopPaymentAttempt, ShopPaymentNotice).join(
        ShopPaymentNotice, ShopPaymentNotice.attempt_id == ShopPaymentAttempt.id,
    ).where(ShopPaymentNotice.result.in_(("additional_payment", "transaction_unmatched")))
        .order_by(ShopPaymentNotice.observed_at.desc()).limit(100))).all()
    for attempt, notice in extra:
        result.append({
            "attempt_id": attempt.id, "order_id": attempt.order_id, "bill_id": attempt.bill_id,
            "transaction_id": notice.transaction_id, "reason": notice.result,
        })
    return result


@router.post("/shop-payment-reconciliation/{attempt_id}", dependencies=_WRITE)
async def resolve_shop_payment(attempt_id: UUID, payload: PaymentResolution, admin: Admin) -> dict[str, bool]:
    try:
        await resolve_attempt(
            str(attempt_id), action=payload.action, actor_id=admin.id, actor_role=admin.role,
            evidence=payload.evidence, bill_id=payload.bill_id, transaction_id=payload.transaction_id,
        )
    except OrderUnavailableError:
        raise HTTPException(404, detail="Платёж не найден") from None
    except GatewayError as error:
        raise HTTPException(409, detail=str(error)) from None
    return {"ok": True}


class CertificateListParams(PaginationParams):
    number: CertificateNumber | None = None


class OperationListParams(PageParams):
    id: Annotated[list[Annotated[int, Field(gt=0, le=2**63 - 1)]] | None, BeforeValidator(_dedup_ids)] = Field(
        default=None, max_length=MAX_LIST_IDS,
    )


class CertificateCard(BaseModel):
    id: str
    number: str
    nominal_rub: int
    balance_rub: int
    issued_at: datetime
    expires_at: datetime
    status: Literal["active", "expired", "spent"]


class OperationRow(BaseModel):
    id: int
    kind: str
    amount_rub: int
    balance_after_rub: int
    operation_at: datetime
    actor_id: str | None
    actor_name: str | None
    target_kind: str | None
    target_id: str | None
    record_exists: bool
    reversal_of_id: int | None
    reversal_page: int | None


class ManualIssue(BaseModel):
    request_id: UUID
    number: CertificateNumber
    nominal_rub: RubleAmount
    expires_at: AwareDatetime
    inscription: str = ""


class NumberSuggestion(BaseModel):
    number: str


class OfferPublication(BaseModel):
    published: Annotated[bool, Field(strict=True)]


class CertificateOffer(OfferPublication):
    id: str
    nominal_rub: int
    price_rub: int


class SettingsPatch(BaseModel):
    validity_days: RubleAmount | None
    # #913 (spec «API и безопасность»): the online-order payment method —
    # UUID of an ACTIVE method (the account state is irrelevant at save
    # time) or null = online payment disabled. Anything else — unknown
    # or malformed id, archived method — is ONE 422
    # ``ACCOUNT_UNAVAILABLE``, state unchanged (the rule lives in
    # ``services.shop.save_certificate_settings``; the plain ``str``
    # keeps the single-code contract — a pydantic format gate would
    # split malformed input into a different 422 code).
    online_payment_method_id: str | None = None


class SettingsCard(SettingsPatch):
    offers: list[CertificateOffer]


def _card(certificate: Certificate, now: datetime) -> CertificateCard:
    status: Literal["active", "expired", "spent"] = "active"
    if certificate.expires_at <= now:
        status = "expired"
    elif certificate.balance == 0:
        status = "spent"
    return CertificateCard(
        id=certificate.id, number=certificate.number, nominal_rub=certificate.nominal,
        balance_rub=certificate.balance, issued_at=certificate.issued_at.replace(tzinfo=UTC),
        expires_at=certificate.expires_at.replace(tzinfo=UTC), status=status,
    )


@router.get("")
async def list_certificates(
    session: SessionDep, params: Annotated[CertificateListParams, Query()],
) -> PaginatedResponse[CertificateCard]:
    stmt = select(Certificate)
    if params.number is not None:
        stmt = stmt.where(Certificate.number == params.number)
    if params.id is not None:
        stmt = stmt.where(Certificate.id.in_([str(value) for value in params.id]))
    page, per_page = params.page, params.per_page
    total = await session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    offset = (page - 1) * per_page
    items: list[CertificateCard] = []
    if offset < total:
        certificates = await session.scalars(
            stmt.order_by(Certificate.issued_at.desc(), Certificate.id.desc())
            .offset(offset).limit(per_page),
        )
        now = utc_now()
        items = [_card(certificate, now) for certificate in certificates]
    return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)


@router.post("/generate-number", dependencies=_WRITE)
async def generate_number(session: SessionDep) -> NumberSuggestion:
    try:
        return NumberSuggestion(number=await generate_certificate_number(session))
    except CertificateError as error:
        raise certificate_http_error(error) from error


@router.post("", dependencies=_WRITE)
async def issue_certificate(data: ManualIssue, admin: Admin) -> CertificateCard:
    async def issue(session: AsyncSession) -> Certificate:
        return await issue_manual_certificate(
            session, request_id=data.request_id, number=data.number, nominal=data.nominal_rub,
            inscription=data.inscription, expires_at=data.expires_at.astimezone(UTC), actor_id=admin.id,
        )

    try:
        certificate = await run_certificate_transaction(db_manager.async_session, issue)
    except CertificateError as error:
        raise certificate_http_error(error) from error
    return _card(certificate, utc_now())


@router.get("/settings")
async def get_settings(session: SessionDep) -> SettingsCard:
    offers = await session.scalars(select(ShopOffer).where(
        ShopOffer.kind == "certificate", ShopOffer.nominal_rub.is_not(None),
    ).order_by(ShopOffer.nominal_rub, ShopOffer.id))
    settings_row = await session.get(CertificateSettings, 1)
    return SettingsCard(
        validity_days=await get_validity_days(session),
        online_payment_method_id=(
            settings_row.online_payment_method_id if settings_row else None
        ),
        offers=[CertificateOffer(
            id=offer.id, nominal_rub=offer.nominal_rub, price_rub=offer.price_kopecks // 100,
            published=offer.published,
        ) for offer in offers if offer.nominal_rub is not None],
    )


@router.patch("/settings", dependencies=_WRITE)
async def change_settings(session: SessionDep, data: SettingsPatch) -> SettingsCard:
    # #913: the method rule (active method or null, else 422
    # ACCOUNT_UNAVAILABLE state unchanged) lives in the shop service —
    # the upsert itself is the same singleton-row write as before, now
    # carrying both fields.
    await save_certificate_settings(
        session,
        validity_days=data.validity_days,
        online_payment_method_id=data.online_payment_method_id,
    )
    return await get_settings(session)


@router.patch("/settings/offers/{offer_id}", dependencies=_WRITE)
async def publish_offer(
    session: SessionDep, offer_id: str, data: OfferPublication,
) -> CertificateOffer:
    offer = await session.scalar(update(ShopOffer).where(
        ShopOffer.id == offer_id, ShopOffer.kind == "certificate",
    ).values(published=data.published).returning(ShopOffer))
    if offer is None or offer.nominal_rub is None:
        raise HTTPException(404, detail={"code": "certificate_offer_not_found", "message": "Certificate offer not found"})
    return CertificateOffer(
        id=offer.id, nominal_rub=offer.nominal_rub, price_rub=offer.price_kopecks // 100,
        published=offer.published,
    )


@router.get("/{certificate_id}")
async def get_certificate(session: SessionDep, certificate_id: str) -> CertificateCard:
    certificate = await session.get(Certificate, certificate_id)
    if certificate is None:
        raise HTTPException(404, detail={"code": "certificate_not_found", "message": "Certificate not found"})
    return _card(certificate, utc_now())


@router.get("/{certificate_id}/operations")
async def list_operations(
    session: SessionDep, certificate_id: str, params: Annotated[OperationListParams, Query()],
) -> PaginatedResponse[OperationRow]:
    certificate = await session.get(Certificate, certificate_id)
    if certificate is None:
        raise HTTPException(404, detail={"code": "certificate_not_found", "message": "Certificate not found"})
    online_sale_id = None
    if certificate.shop_order_item_id:
        online_sale_id = await session.scalar(select(ShopOrderItem.order_id).where(
            ShopOrderItem.id == certificate.shop_order_item_id,
        ))
    operation = CertificateOperation
    predicate = operation.certificate_id == certificate_id
    if params.id is not None:
        predicate &= operation.id.in_(params.id)
    page, per_page = params.page, params.per_page
    total = await session.scalar(select(func.count()).select_from(operation).where(predicate)) or 0
    offset = (page - 1) * per_page
    items: list[OperationRow] = []
    if offset < total:
        newer = aliased(CertificateOperation)
        preceding = select(func.count()).where(
            newer.certificate_id == certificate_id, newer.id > operation.reversal_of_id,
        ).correlate(operation).scalar_subquery()
        rows = (await session.execute(
            select(operation, Record.id, Staff.first_name, Staff.last_name, preceding)
            .outerjoin(Record, (operation.target_kind == "record") & (Record.id == operation.target_id))
            .outerjoin(Staff, Staff.user_id == operation.actor_id)
            .where(predicate).order_by(operation.id.desc()).offset(offset).limit(per_page),
        )).all()
        for row, record_id, first_name, last_name, preceding_count in rows:
            actor_name = " ".join(name for name in (first_name, last_name) if name) or None
            sale_id = (online_sale_id or certificate.legacy_sale_id) if row.kind == "issue" else None
            items.append(OperationRow(
                id=row.id, kind=row.kind, amount_rub=row.amount, balance_after_rub=row.balance_after,
                operation_at=row.operation_at.replace(tzinfo=UTC), actor_id=row.actor_id,
                actor_name=actor_name, target_kind="sale" if sale_id else row.target_kind,
                target_id=sale_id or row.target_id, record_exists=record_id is not None,
                reversal_of_id=row.reversal_of_id,
                reversal_page=preceding_count // per_page + 1 if row.reversal_of_id is not None else None,
            ))
    return PaginatedResponse(items=items, total=total, page=page, per_page=per_page)
